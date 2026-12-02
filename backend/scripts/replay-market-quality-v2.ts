import 'reflect-metadata';
import 'dotenv/config';
import { createHash, randomUUID } from 'node:crypto';
import { open, rename, unlink } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import {
	MARKET_LEARNING_ROUND_POLICY,
	MARKET_QUALITY_POLICY,
} from '../../shared/src/config/market';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../src/database/prisma.service';
import {
	MARKET_LEARNING_REPLAY_BATCH_LIMIT,
	MarketLearningRoundsRepository,
	type MarketLearningRoundReplayBoundary,
	type MarketLearningRoundReplayRecord,
} from '../src/market/market-rounds.repository';
import {
	MARKET_QUALITY_REPLAY_V2_SCHEMA_VERSION,
	replayMarketQualityV2,
	type MarketQualityReplayResultV2,
} from '../src/market/market-quality-replay-v2';
import { MARKET_QUALITY_POLICY_V2 } from '../src/market/market-quality-v2';
import {
	buildMarketQualityReplayArtifactManifest,
	serializeMarketQualityReplayArtifactManifest,
} from '../src/market/market-quality-replay-artifact';

export const MARKET_QUALITY_REPLAY_CLI_SCHEMA_VERSION = 'market-quality-replay-cli-v2' as const;
export const MARKET_QUALITY_REPLAY_INPUT_FINGERPRINT_VERSION = 'market-quality-replay-input-v1' as const;
export const DEFAULT_MARKET_QUALITY_REPLAY_MAX_ROUNDS = 43_200;
export const MAX_MARKET_QUALITY_REPLAY_ROUNDS = 43_200;
export const MAX_POSTGRES_BIGINT = 9_223_372_036_854_775_807n;
export const MARKET_QUALITY_REPLAY_TRANSACTION_MAX_WAIT_MS = 10_000;
export const MARKET_QUALITY_REPLAY_TRANSACTION_TIMEOUT_MS = 300_000;

export interface MarketQualityReplayCliOptions {
	maxRounds: number;
	outputPath: string | null;
	throughRoundId: bigint | null;
}

export interface MarketQualityReplayScan {
	source: {
		storage: 'market_learning_rounds';
		pair: typeof MARKET_LEARNING_ROUND_POLICY.pair;
		snapshotSchemaVersion: typeof MARKET_LEARNING_ROUND_POLICY.schemaVersion;
		formulaVersion: typeof MARKET_LEARNING_ROUND_POLICY.formulaVersion;
		qualityPolicyVersion: typeof MARKET_QUALITY_POLICY.version;
	};
	order: 'roundId-ascending';
	consistency:
		| 'fixed-upper-bound-best-effort-live-read'
		| 'postgres-repeatable-read-read-only-snapshot';
	deterministicScope:
		| 'fixed-boundary-and-observed-input-only'
		| 'transaction-snapshot-and-observed-input-only';
	batchLimit: typeof MARKET_LEARNING_REPLAY_BATCH_LIMIT;
	maxRounds: number;
	boundary: {
		mode: 'captured-latest-eligible' | 'explicit-eligible-round';
		requestedRoundId: string | null;
		firstRoundIdAtStart: string | null;
		throughRoundId: string | null;
		inclusive: true;
		eligibleRoundCountAtStart: number;
		roundIdsAboveBoundaryExcluded: true;
		retentionPruneIsolation: boolean;
	};
	scannedRounds: number;
	firstRoundId: string | null;
	lastRoundId: string | null;
	truncated: boolean;
	inputFingerprint: {
		algorithm: 'sha256';
		canonicalization: 'recursive-key-sorted-json-lines-v1';
		scope: 'evaluator-source-boundary-and-ordered-scanned-records';
		value: string;
	};
}

export interface MarketQualityReplayCliDocument {
	schemaVersion: typeof MARKET_QUALITY_REPLAY_CLI_SCHEMA_VERSION;
	purpose: 'historical-replay-evidence';
	activation: {
		activePolicyVersion: typeof MARKET_QUALITY_POLICY.version;
		activePolicyChanged: false;
		replayOnly: true;
		automaticThresholdSelection: false;
	};
	coverage: {
		retainedInput: 'no-input' | 'complete-boundary' | 'truncated-prefix';
		evaluation: 'no-input' | 'complete' | 'has-unavailable-rounds';
	};
	scan: MarketQualityReplayScan;
	replay: MarketQualityReplayResultV2;
}

type ReplayReader = Pick<MarketLearningRoundsRepository, 'captureReplayBoundary' | 'listReplayBatch'>;

function canonicalTimestampMs(value: string, label: string) {
	const milliseconds = Date.parse(value);
	if (!Number.isSafeInteger(milliseconds) || new Date(milliseconds).toISOString() !== value) {
		throw new Error(`${label} is not a canonical timestamp.`);
	}
	return milliseconds;
}

function validateReplayRecordTime(record: MarketLearningRoundReplayRecord) {
	if (record.generatedAt !== record.snapshot.generatedAt) {
		throw new Error('Replay row generation time differs from its frozen snapshot.');
	}
	const bucketMs = canonicalTimestampMs(record.bucketStart, 'Replay bucket start');
	const generatedMs = canonicalTimestampMs(record.generatedAt, 'Replay generation time');
	if (bucketMs % MARKET_LEARNING_ROUND_POLICY.cadenceMs !== 0) {
		throw new Error('Replay bucket is not aligned to the learning-round cadence.');
	}
	if (generatedMs < bucketMs || generatedMs >= bucketMs + MARKET_LEARNING_ROUND_POLICY.cadenceMs) {
		throw new Error('Replay generation time falls outside its learning-round bucket.');
	}
}

function optionValue(argument: string, name: '--max-rounds' | '--output' | '--through-round-id') {
	const prefix = `${name}=`;
	return argument.startsWith(prefix) ? argument.slice(prefix.length) : null;
}

function strictPostgresBigint(value: string, label: string) {
	if (!/^[1-9]\d*$/.test(value)) throw new Error(`${label} must be a canonical positive base-10 integer.`);
	const parsed = BigInt(value);
	if (parsed > MAX_POSTGRES_BIGINT) throw new Error(`${label} exceeds the PostgreSQL BIGINT range.`);
	return parsed;
}

function strictPositiveInteger(value: string, label: string) {
	if (!/^[1-9]\d*$/.test(value)) throw new Error(`${label} must be a positive base-10 integer.`);
	const parsed = Number(value);
	if (!Number.isSafeInteger(parsed)) throw new Error(`${label} is outside the safe integer range.`);
	return parsed;
}

function strictOutputPath(value: string) {
	if (value.length === 0 || value.trim() !== value || /[\0\r\n]/.test(value)) {
		throw new Error('--output must be a non-empty path without surrounding whitespace or control characters.');
	}
	return value;
}

/** Parse only the documented flags; positional and duplicate arguments fail closed. */
export function parseMarketQualityReplayCliArgs(argv: readonly string[]): MarketQualityReplayCliOptions {
	let maxRounds = DEFAULT_MARKET_QUALITY_REPLAY_MAX_ROUNDS;
	let outputPath: string | null = null;
	let throughRoundId: bigint | null = null;
	let sawMaxRounds = false;
	let sawOutput = false;
	let sawThroughRoundId = false;
	for (let index = 0; index < argv.length; index += 1) {
		const argument = argv[index]!;
		const inlineMaxRounds = optionValue(argument, '--max-rounds');
		if (argument === '--max-rounds' || inlineMaxRounds !== null) {
			if (sawMaxRounds) throw new Error('--max-rounds may be provided only once.');
			sawMaxRounds = true;
			const value = inlineMaxRounds ?? argv[++index];
			if (value === undefined || value.startsWith('--')) throw new Error('--max-rounds requires a value.');
			maxRounds = strictPositiveInteger(value, '--max-rounds');
			if (maxRounds > MAX_MARKET_QUALITY_REPLAY_ROUNDS) {
				throw new Error(`--max-rounds must not exceed ${MAX_MARKET_QUALITY_REPLAY_ROUNDS}.`);
			}
			continue;
		}
		const inlineOutput = optionValue(argument, '--output');
		if (argument === '--output' || inlineOutput !== null) {
			if (sawOutput) throw new Error('--output may be provided only once.');
			sawOutput = true;
			const value = inlineOutput ?? argv[++index];
			if (value === undefined || value.startsWith('--')) throw new Error('--output requires a value.');
			outputPath = strictOutputPath(value);
			continue;
		}
		const inlineThroughRoundId = optionValue(argument, '--through-round-id');
		if (argument === '--through-round-id' || inlineThroughRoundId !== null) {
			if (sawThroughRoundId) throw new Error('--through-round-id may be provided only once.');
			sawThroughRoundId = true;
			const value = inlineThroughRoundId ?? argv[++index];
			if (value === undefined || value.startsWith('--')) throw new Error('--through-round-id requires a value.');
			throughRoundId = strictPostgresBigint(value, '--through-round-id');
			continue;
		}
		throw new Error(`Unknown argument: ${argument}`);
	}
	return { maxRounds, outputPath, throughRoundId };
}

export interface MarketQualityReplayScanOptions {
	maxRounds: number;
	throughRoundId: bigint | null;
}

interface MarketQualityReplayCollection {
	rounds: MarketLearningRoundReplayRecord[];
	boundary: MarketLearningRoundReplayBoundary;
	truncated: boolean;
	maxRounds: number;
	requestedThroughRoundId: bigint | null;
}

function canonicalJson(value: unknown): string {
	if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
	if (typeof value === 'number') {
		if (!Number.isFinite(value)) throw new Error('Replay fingerprint input contains a non-finite number.');
		return JSON.stringify(value);
	}
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
	if (typeof value === 'object') {
		return `{${Object.keys(value as Record<string, unknown>).sort().map((key) => {
			const nested = (value as Record<string, unknown>)[key];
			if (nested === undefined) throw new Error('Replay fingerprint input contains an undefined value.');
			return `${JSON.stringify(key)}:${canonicalJson(nested)}`;
		}).join(',')}}`;
	}
	throw new Error('Replay fingerprint input contains an unsupported value.');
}

const scanSource = () => ({
	storage: 'market_learning_rounds' as const,
	pair: MARKET_LEARNING_ROUND_POLICY.pair,
	snapshotSchemaVersion: MARKET_LEARNING_ROUND_POLICY.schemaVersion,
	formulaVersion: MARKET_LEARNING_ROUND_POLICY.formulaVersion,
	qualityPolicyVersion: MARKET_QUALITY_POLICY.version,
});

export function fingerprintMarketLearningRounds(
	rounds: readonly MarketLearningRoundReplayRecord[],
	boundary: MarketLearningRoundReplayBoundary,
	truncated: boolean,
) {
	const hash = createHash('sha256');
	hash.update(`${MARKET_QUALITY_REPLAY_INPUT_FINGERPRINT_VERSION}\n`, 'utf8');
	hash.update(`${canonicalJson({
		evaluator: {
			cliSchemaVersion: MARKET_QUALITY_REPLAY_CLI_SCHEMA_VERSION,
			coreSchemaVersion: MARKET_QUALITY_REPLAY_V2_SCHEMA_VERSION,
			activePolicyVersion: MARKET_QUALITY_POLICY.version,
			replayPolicyVersion: MARKET_QUALITY_POLICY_V2.version,
		},
		source: scanSource(),
		boundary: {
			firstRoundIdAtStart: boundary.firstRoundId,
			throughRoundId: boundary.throughRoundId,
			eligibleRoundCountAtStart: boundary.eligibleRoundCountAtStart,
		},
		scannedRounds: rounds.length,
		truncated,
	})}\n`, 'utf8');
	for (const round of rounds) {
		hash.update(`${canonicalJson({
			roundId: round.roundId,
			bucketStart: round.bucketStart,
			generatedAt: round.generatedAt,
			snapshot: round.snapshot,
		})}\n`, 'utf8');
	}
	return hash.digest('hex');
}

function validateBoundary(
	boundary: MarketLearningRoundReplayBoundary,
	requestedThroughRoundId: bigint | null,
) {
	if (!Number.isSafeInteger(boundary.eligibleRoundCountAtStart) || boundary.eligibleRoundCountAtStart < 0) {
		throw new Error('Replay boundary has an invalid eligible round count.');
	}
	for (const value of [boundary.firstRoundId, boundary.throughRoundId]) {
		if (value !== null && !/^[1-9]\d*$/.test(value)) throw new Error('Replay boundary has an invalid round ID.');
	}
	if (boundary.eligibleRoundCountAtStart === 0) {
		if (boundary.firstRoundId !== null || boundary.throughRoundId !== null || requestedThroughRoundId !== null) {
			throw new Error('Replay boundary is inconsistent with an empty history.');
		}
		return;
	}
	if (boundary.firstRoundId === null || boundary.throughRoundId === null) {
		throw new Error('Replay boundary is missing a non-empty history endpoint.');
	}
	if (BigInt(boundary.firstRoundId) > BigInt(boundary.throughRoundId)) {
		throw new Error('Replay boundary endpoints are reversed.');
	}
	if (requestedThroughRoundId !== null && BigInt(boundary.throughRoundId) !== requestedThroughRoundId) {
		throw new Error('Replay repository did not honor the requested boundary.');
	}
}

async function collectMarketLearningRounds(
	repository: ReplayReader,
	options: MarketQualityReplayScanOptions,
): Promise<MarketQualityReplayCollection> {
	const { maxRounds, throughRoundId: requestedThroughRoundId } = options;
	if (!Number.isSafeInteger(maxRounds) || maxRounds < 1 || maxRounds > MAX_MARKET_QUALITY_REPLAY_ROUNDS) {
		throw new RangeError(`Replay maximum must be between 1 and ${MAX_MARKET_QUALITY_REPLAY_ROUNDS}.`);
	}
	if (requestedThroughRoundId !== null
		&& (requestedThroughRoundId < 1n || requestedThroughRoundId > MAX_POSTGRES_BIGINT)) {
		throw new RangeError('Replay boundary is outside the PostgreSQL BIGINT range.');
	}
	const boundary = await repository.captureReplayBoundary(requestedThroughRoundId ?? undefined);
	validateBoundary(boundary, requestedThroughRoundId);
	const rounds: MarketLearningRoundReplayRecord[] = [];
	let afterRoundId: bigint | undefined;
	let lastRoundId: bigint | undefined;
	const truncated = boundary.eligibleRoundCountAtStart > maxRounds;
	const expectedRounds = Math.min(boundary.eligibleRoundCountAtStart, maxRounds);
	const effectiveThroughRoundId = boundary.throughRoundId === null ? null : BigInt(boundary.throughRoundId);
	while (rounds.length < expectedRounds) {
		if (effectiveThroughRoundId === null) throw new Error('Replay boundary disappeared before paging.');
		const limit = Math.min(MARKET_LEARNING_REPLAY_BATCH_LIMIT, expectedRounds - rounds.length);
		const page = await repository.listReplayBatch({ limit, afterRoundId, throughRoundId: effectiveThroughRoundId });
		if (page.rounds.length > limit) throw new Error('Replay repository exceeded the requested batch limit.');
		if (page.rounds.length === 0) throw new Error('Replay history changed before the captured manifest was read.');
		for (const round of page.rounds) {
			validateReplayRecordTime(round);
			if (!/^[1-9]\d*$/.test(round.roundId)) throw new Error('Replay repository returned an invalid round ID.');
			const roundId = BigInt(round.roundId);
			if (roundId > effectiveThroughRoundId) throw new Error('Replay repository returned a round above the fixed boundary.');
			if (lastRoundId !== undefined && roundId <= lastRoundId) {
				throw new Error('Replay repository rounds are not strictly ascending.');
			}
			lastRoundId = roundId;
		}
		rounds.push(...page.rounds);
		if (page.nextCursor !== null) {
			if (!/^[1-9]\d*$/.test(page.nextCursor)) throw new Error('Replay repository returned an invalid cursor.');
			const nextCursor = BigInt(page.nextCursor);
			if (nextCursor !== lastRoundId) throw new Error('Replay repository cursor does not identify the final returned round.');
			if (nextCursor >= effectiveThroughRoundId) throw new Error('Replay repository cursor reached or exceeded the fixed boundary.');
			if (afterRoundId !== undefined && nextCursor <= afterRoundId) {
				throw new Error('Replay repository cursor did not advance.');
			}
			afterRoundId = nextCursor;
		}
		if (rounds.length < expectedRounds && page.nextCursor === null) {
			throw new Error('Replay history was pruned or changed before the captured manifest was complete.');
		}
		if (rounds.length === expectedRounds) {
			if (truncated !== (page.nextCursor !== null)) {
				throw new Error('Replay truncation does not match the captured manifest.');
			}
			break;
		}
	}
	if (rounds.length !== expectedRounds) throw new Error('Replay scan count does not match the captured manifest.');
	if (expectedRounds > 0 && rounds[0]?.roundId !== boundary.firstRoundId) {
		throw new Error('Replay scan first round does not match the captured manifest.');
	}
	if (!truncated && expectedRounds > 0) {
		if (rounds.at(-1)?.roundId !== boundary.throughRoundId) {
			throw new Error('Replay scan final round does not match the captured manifest.');
		}
	} else if (truncated && lastRoundId !== undefined && effectiveThroughRoundId !== null && lastRoundId >= effectiveThroughRoundId) {
		throw new Error('Truncated replay prefix unexpectedly reached the fixed boundary.');
	}
	return { rounds, boundary, truncated, maxRounds, requestedThroughRoundId };
}

function finalizeMarketLearningRoundScan(
	collection: MarketQualityReplayCollection,
): { rounds: MarketLearningRoundReplayRecord[]; scan: MarketQualityReplayScan } {
	const { rounds, boundary, truncated, maxRounds, requestedThroughRoundId } = collection;
	const fingerprint = fingerprintMarketLearningRounds(rounds, boundary, truncated);
	return {
		rounds,
		scan: {
			source: scanSource(),
			order: 'roundId-ascending',
			consistency: 'fixed-upper-bound-best-effort-live-read',
			deterministicScope: 'fixed-boundary-and-observed-input-only',
			batchLimit: MARKET_LEARNING_REPLAY_BATCH_LIMIT,
			maxRounds,
			boundary: {
				mode: requestedThroughRoundId === null ? 'captured-latest-eligible' : 'explicit-eligible-round',
				requestedRoundId: requestedThroughRoundId?.toString() ?? null,
				firstRoundIdAtStart: boundary.firstRoundId,
				throughRoundId: boundary.throughRoundId,
				inclusive: true,
				eligibleRoundCountAtStart: boundary.eligibleRoundCountAtStart,
				roundIdsAboveBoundaryExcluded: true,
				retentionPruneIsolation: false,
			},
			scannedRounds: rounds.length,
			firstRoundId: rounds[0]?.roundId ?? null,
			lastRoundId: rounds.at(-1)?.roundId ?? null,
			truncated,
			inputFingerprint: {
				algorithm: 'sha256',
				canonicalization: 'recursive-key-sorted-json-lines-v1',
				scope: 'evaluator-source-boundary-and-ordered-scanned-records',
				value: fingerprint,
			},
		},
	};
}

export async function scanMarketLearningRounds(
	repository: ReplayReader,
	options: MarketQualityReplayScanOptions,
): Promise<{ rounds: MarketLearningRoundReplayRecord[]; scan: MarketQualityReplayScan }> {
	return finalizeMarketLearningRoundScan(await collectMarketLearningRounds(repository, options));
}

export function buildMarketQualityReplayCliDocument(
	scan: MarketQualityReplayScan,
	replay: MarketQualityReplayResultV2,
): MarketQualityReplayCliDocument {
	if (scan.scannedRounds !== replay.totals.inputRounds) {
		throw new Error('Replay input count does not match the database scan count.');
	}
	const unavailableRounds = replay.totals.inputRounds - replay.totals.evaluatedRounds;
	const retainedInput = replay.totals.inputRounds === 0
		? 'no-input'
		: scan.truncated ? 'truncated-prefix' : 'complete-boundary';
	const evaluation = replay.totals.inputRounds === 0
		? 'no-input'
		: unavailableRounds > 0 ? 'has-unavailable-rounds' : 'complete';
	return {
		schemaVersion: MARKET_QUALITY_REPLAY_CLI_SCHEMA_VERSION,
		purpose: 'historical-replay-evidence',
		activation: {
			activePolicyVersion: MARKET_QUALITY_POLICY.version,
			activePolicyChanged: false,
			replayOnly: true,
			automaticThresholdSelection: false,
		},
		coverage: { retainedInput, evaluation },
		scan,
		replay,
	};
}

export function serializeMarketQualityReplayCliDocument(document: MarketQualityReplayCliDocument) {
	return `${JSON.stringify(document, null, 2)}\n`;
}

export function marketQualityReplayManifestPath(outputPath: string) {
	return `${resolve(outputPath)}.manifest.json`;
}

async function writePrivateDurableTemporary(path: string, contents: string) {
	const handle = await open(path, 'wx', 0o600);
	try {
		await handle.writeFile(contents, 'utf8');
		await handle.sync();
	} finally {
		await handle.close();
	}
}

async function syncDirectory(path: string) {
	const handle = await open(path, 'r');
	try {
		await handle.sync();
	} finally {
		await handle.close();
	}
}

async function unlinkTemporary(path: string) {
	try {
		await unlink(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
	}
}

export interface ReplayBundleStorageOperations {
	writePrivateDurableTemporary(path: string, contents: string): Promise<void>;
	rename(existingPath: string, newPath: string): Promise<void>;
	syncDirectory(path: string): Promise<void>;
	unlinkTemporary(path: string): Promise<void>;
}

const DEFAULT_REPLAY_BUNDLE_STORAGE_OPERATIONS: ReplayBundleStorageOperations = {
	writePrivateDurableTemporary,
	rename,
	syncDirectory,
	unlinkTemporary,
};

/**
 * Durably installs the artifact first and its detached manifest last. The two
 * renames are not a filesystem transaction: an interruption can leave a
 * missing or mismatched pair, which the offline verifier rejects fail closed.
 */
export async function writeReplayBundleDurably(
	outputPath: string,
	artifactJson: string,
	manifestJson: string,
	storageOperations: Partial<ReplayBundleStorageOperations> = {},
) {
	const operations = { ...DEFAULT_REPLAY_BUNDLE_STORAGE_OPERATIONS, ...storageOperations };
	const artifactTarget = resolve(outputPath);
	const manifestTarget = marketQualityReplayManifestPath(outputPath);
	const directory = dirname(artifactTarget);
	const id = `${process.pid}.${randomUUID()}`;
	const artifactTemporary = join(directory, `.${basename(artifactTarget)}.${id}.tmp`);
	const manifestTemporary = join(directory, `.${basename(manifestTarget)}.${id}.tmp`);
	let persistenceError: unknown;
	try {
		await operations.writePrivateDurableTemporary(artifactTemporary, artifactJson);
		await operations.writePrivateDurableTemporary(manifestTemporary, manifestJson);
		await operations.rename(artifactTemporary, artifactTarget);
		await operations.syncDirectory(directory);
		await operations.rename(manifestTemporary, manifestTarget);
		await operations.syncDirectory(directory);
	} catch (error) {
		persistenceError = error;
	}
	const cleanupErrors: unknown[] = [];
	for (const temporary of [artifactTemporary, manifestTemporary]) {
		try {
			await operations.unlinkTemporary(temporary);
		} catch (error) {
			cleanupErrors.push(error);
		}
	}
	if (persistenceError !== undefined || cleanupErrors.length > 0) {
		const errors = persistenceError === undefined ? cleanupErrors : [persistenceError, ...cleanupErrors];
		if (errors.length === 1) throw errors[0];
		throw new AggregateError(errors, 'Replay artifact bundle persistence failed.');
	}
}

/**
 * Read one immutable PostgreSQL MVCC view, then close the transaction before the
 * CPU-only evaluator runs. The read-only characteristic is deliberately the
 * first statement in the callback and the transaction has a bounded wait/time.
 */
export async function executeMarketQualityReplaySnapshot(
	db: Pick<PrismaService, '$transaction'>,
	options: Pick<MarketQualityReplayCliOptions, 'maxRounds' | 'throughRoundId'>,
) {
	const collection = await db.$transaction(async (transaction) => {
		await transaction.$executeRaw`SET TRANSACTION READ ONLY`;
		return collectMarketLearningRounds(new MarketLearningRoundsRepository(transaction), options);
	}, {
		isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
		maxWait: MARKET_QUALITY_REPLAY_TRANSACTION_MAX_WAIT_MS,
		timeout: MARKET_QUALITY_REPLAY_TRANSACTION_TIMEOUT_MS,
	});
	// Canonical hashing and policy evaluation are CPU-only and intentionally run
	// after COMMIT so they cannot prolong the database snapshot.
	const { rounds, scan } = finalizeMarketLearningRoundScan(collection);
	const snapshotScan: MarketQualityReplayScan = {
		...scan,
		consistency: 'postgres-repeatable-read-read-only-snapshot',
		deterministicScope: 'transaction-snapshot-and-observed-input-only',
		boundary: {
			...scan.boundary,
			retentionPruneIsolation: true,
		},
	};
	const replay = replayMarketQualityV2(rounds.map((round) => ({
		roundId: round.roundId,
		snapshot: round.snapshot,
	})));
	return buildMarketQualityReplayCliDocument(snapshotScan, replay);
}

async function main() {
	const options = parseMarketQualityReplayCliArgs(process.argv.slice(2));
	const db = new PrismaService();
	try {
		await db.$connect();
		const document = await executeMarketQualityReplaySnapshot(db, options);
		const json = serializeMarketQualityReplayCliDocument(document);
		if (options.outputPath !== null) {
			const manifest = buildMarketQualityReplayArtifactManifest(Buffer.from(json, 'utf8'));
			await writeReplayBundleDurably(
				options.outputPath,
				json,
				serializeMarketQualityReplayArtifactManifest(manifest),
			);
		}
		process.stdout.write(json);
	} finally {
		await db.$disconnect();
	}
}

if (require.main === module) {
	void main().catch(() => {
		console.error('Market quality replay failed. Check the arguments, database connectivity and retained learning-round integrity.');
		process.exitCode = 1;
	});
}
