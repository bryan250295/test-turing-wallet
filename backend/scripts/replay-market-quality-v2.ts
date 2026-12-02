import 'reflect-metadata';
import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { rename, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import {
	MARKET_LEARNING_ROUND_POLICY,
	MARKET_QUALITY_POLICY,
} from '../../shared/src/config/market';
import { PrismaService } from '../src/database/prisma.service';
import {
	MARKET_LEARNING_REPLAY_BATCH_LIMIT,
	MarketLearningRoundsRepository,
	type MarketLearningRoundReplayRecord,
} from '../src/market/market-rounds.repository';
import {
	replayMarketQualityV2,
	type MarketQualityReplayResultV2,
} from '../src/market/market-quality-replay-v2';

export const MARKET_QUALITY_REPLAY_CLI_SCHEMA_VERSION = 'market-quality-replay-cli-v1' as const;
export const DEFAULT_MARKET_QUALITY_REPLAY_MAX_ROUNDS = 43_200;
export const MAX_MARKET_QUALITY_REPLAY_ROUNDS = 43_200;

export interface MarketQualityReplayCliOptions {
	maxRounds: number;
	outputPath: string | null;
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
	consistency: 'best-effort-live-read';
	deterministicScope: 'fixed-input-only';
	batchLimit: typeof MARKET_LEARNING_REPLAY_BATCH_LIMIT;
	maxRounds: number;
	scannedRounds: number;
	firstRoundId: string | null;
	lastRoundId: string | null;
	truncated: boolean;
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
	scan: MarketQualityReplayScan;
	replay: MarketQualityReplayResultV2;
}

type ReplayReader = Pick<MarketLearningRoundsRepository, 'listReplayBatch'>;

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

function optionValue(argument: string, name: '--max-rounds' | '--output') {
	const prefix = `${name}=`;
	return argument.startsWith(prefix) ? argument.slice(prefix.length) : null;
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

/** Parse only the two documented flags; positional and duplicate arguments fail closed. */
export function parseMarketQualityReplayCliArgs(argv: readonly string[]): MarketQualityReplayCliOptions {
	let maxRounds = DEFAULT_MARKET_QUALITY_REPLAY_MAX_ROUNDS;
	let outputPath: string | null = null;
	let sawMaxRounds = false;
	let sawOutput = false;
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
		throw new Error(`Unknown argument: ${argument}`);
	}
	return { maxRounds, outputPath };
}

export async function scanMarketLearningRounds(
	repository: ReplayReader,
	maxRounds: number,
): Promise<{ rounds: MarketLearningRoundReplayRecord[]; scan: MarketQualityReplayScan }> {
	if (!Number.isSafeInteger(maxRounds) || maxRounds < 1 || maxRounds > MAX_MARKET_QUALITY_REPLAY_ROUNDS) {
		throw new RangeError(`Replay maximum must be between 1 and ${MAX_MARKET_QUALITY_REPLAY_ROUNDS}.`);
	}
	const rounds: MarketLearningRoundReplayRecord[] = [];
	let afterRoundId: bigint | undefined;
	let lastRoundId: bigint | undefined;
	let truncated = false;
	while (rounds.length < maxRounds) {
		const limit = Math.min(MARKET_LEARNING_REPLAY_BATCH_LIMIT, maxRounds - rounds.length);
		const page = await repository.listReplayBatch(limit, afterRoundId);
		if (page.rounds.length > limit) throw new Error('Replay repository exceeded the requested batch limit.');
		for (const round of page.rounds) {
			validateReplayRecordTime(round);
			if (!/^[1-9]\d*$/.test(round.roundId)) throw new Error('Replay repository returned an invalid round ID.');
			const roundId = BigInt(round.roundId);
			if (lastRoundId !== undefined && roundId <= lastRoundId) {
				throw new Error('Replay repository rounds are not strictly ascending.');
			}
			lastRoundId = roundId;
		}
		rounds.push(...page.rounds);
		if (page.nextCursor === null) break;
		if (!/^[1-9]\d*$/.test(page.nextCursor)) throw new Error('Replay repository returned an invalid cursor.');
		const nextCursor = BigInt(page.nextCursor);
		if (page.rounds.length === 0 || nextCursor !== lastRoundId) {
			throw new Error('Replay repository cursor does not identify the final returned round.');
		}
		if (afterRoundId !== undefined && nextCursor <= afterRoundId) {
			throw new Error('Replay repository cursor did not advance.');
		}
		afterRoundId = nextCursor;
		if (rounds.length === maxRounds) {
			truncated = true;
			break;
		}
	}
	return {
		rounds,
		scan: {
			source: {
				storage: 'market_learning_rounds',
				pair: MARKET_LEARNING_ROUND_POLICY.pair,
				snapshotSchemaVersion: MARKET_LEARNING_ROUND_POLICY.schemaVersion,
				formulaVersion: MARKET_LEARNING_ROUND_POLICY.formulaVersion,
				qualityPolicyVersion: MARKET_QUALITY_POLICY.version,
			},
			order: 'roundId-ascending',
			consistency: 'best-effort-live-read',
			deterministicScope: 'fixed-input-only',
			batchLimit: MARKET_LEARNING_REPLAY_BATCH_LIMIT,
			maxRounds,
			scannedRounds: rounds.length,
			firstRoundId: rounds[0]?.roundId ?? null,
			lastRoundId: rounds.at(-1)?.roundId ?? null,
			truncated,
		},
	};
}

export function buildMarketQualityReplayCliDocument(
	scan: MarketQualityReplayScan,
	replay: MarketQualityReplayResultV2,
): MarketQualityReplayCliDocument {
	if (scan.scannedRounds !== replay.totals.inputRounds) {
		throw new Error('Replay input count does not match the database scan count.');
	}
	return {
		schemaVersion: MARKET_QUALITY_REPLAY_CLI_SCHEMA_VERSION,
		purpose: 'historical-replay-evidence',
		activation: {
			activePolicyVersion: MARKET_QUALITY_POLICY.version,
			activePolicyChanged: false,
			replayOnly: true,
			automaticThresholdSelection: false,
		},
		scan,
		replay,
	};
}

export function serializeMarketQualityReplayCliDocument(document: MarketQualityReplayCliDocument) {
	return `${JSON.stringify(document, null, 2)}\n`;
}

/** Write on the target filesystem and rename only after the complete JSON exists. */
export async function writeReplayOutputAtomically(outputPath: string, json: string) {
	const target = resolve(outputPath);
	const temporary = join(dirname(target), `.${basename(target)}.${process.pid}.${randomUUID()}.tmp`);
	try {
		await writeFile(temporary, json, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
		await rename(temporary, target);
	} finally {
		await unlink(temporary).catch((error: unknown) => {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
		});
	}
}

export async function executeMarketQualityReplay(
	repository: ReplayReader,
	options: Pick<MarketQualityReplayCliOptions, 'maxRounds'>,
) {
	const { rounds, scan } = await scanMarketLearningRounds(repository, options.maxRounds);
	const replay = replayMarketQualityV2(rounds.map((round) => ({ roundId: round.roundId, snapshot: round.snapshot })));
	return buildMarketQualityReplayCliDocument(scan, replay);
}

async function main() {
	const options = parseMarketQualityReplayCliArgs(process.argv.slice(2));
	const db = new PrismaService();
	try {
		await db.$connect();
		const document = await executeMarketQualityReplay(new MarketLearningRoundsRepository(db), options);
		const json = serializeMarketQualityReplayCliDocument(document);
		if (options.outputPath !== null) await writeReplayOutputAtomically(options.outputPath, json);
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
