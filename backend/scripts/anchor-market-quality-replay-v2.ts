import { createHash, randomUUID } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { lstat, link, mkdir, open, readdir, unlink } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import {
	buildMarketQualityReplayAnchorRecord,
	serializeMarketQualityReplayAnchorRecord,
	verifyMarketQualityReplayAnchorRecord,
	type MarketQualityReplayAnchorRecord,
} from '../src/market/market-quality-replay-anchor';
import {
	StableRegularFileChangedError,
	readAndVerifyMarketQualityReplayBundle,
	readBoundedStableRegularFile,
	type VerifiedMarketQualityReplayBundle,
} from './verify-market-quality-replay-v2';

export const MARKET_QUALITY_REPLAY_ANCHOR_RESULT_SCHEMA_VERSION =
	'market-quality-replay-anchor-result-v1' as const;
export const MARKET_QUALITY_REPLAY_ANCHOR_VERIFICATION_RESULT_SCHEMA_VERSION =
	'market-quality-replay-anchor-verification-result-v1' as const;
export const MAX_MARKET_QUALITY_REPLAY_ANCHOR_RECORD_BYTES = 16 * 1024;
export const MAX_MARKET_QUALITY_REPLAY_ANCHOR_LEDGER_BYTES = 16 * 1024 * 1024;
export const MAX_MARKET_QUALITY_REPLAY_ANCHOR_RECORDS = 10_000;
export const MAX_MARKET_QUALITY_REPLAY_ANCHOR_CAS_ATTEMPTS = 32;
const MAX_STABLE_LEDGER_SCAN_ATTEMPTS = 4;
const RECORD_FILE = /^record-(\d{12})\.json$/;

export interface MarketQualityReplayAnchorCliOptions {
	inputPath: string;
	manifestPath: string;
	ledgerDirectory: string;
}

export interface MarketQualityReplayAnchorResult {
	schemaVersion: typeof MARKET_QUALITY_REPLAY_ANCHOR_RESULT_SCHEMA_VERSION;
	anchored: true;
	appended: boolean;
	integrity: 'artifact-manifest-and-local-hash-chain-verified';
	authenticity: 'unsigned-same-host-integrity-only';
	limitations: 'not-origin-time-tail-retention-or-external-commitment';
	sequence: number;
	recordDigest: string;
	head: { sequence: number; recordDigest: string };
}

export interface MarketQualityReplayAnchorVerificationResult {
	schemaVersion: typeof MARKET_QUALITY_REPLAY_ANCHOR_VERIFICATION_RESULT_SCHEMA_VERSION;
	verified: true;
	inclusion: 'exact-replay-bundle-found-in-local-hash-chain';
	integrity: 'artifact-manifest-and-local-hash-chain-verified';
	authenticity: 'unsigned-same-host-integrity-only';
	limitations: 'not-origin-time-tail-retention-or-external-commitment';
	sequence: number;
	recordDigest: string;
	head: { sequence: number; recordDigest: string };
}

export interface MarketQualityReplayAnchorLedgerState {
	records: readonly MarketQualityReplayAnchorRecord[];
	head: MarketQualityReplayAnchorRecord | null;
}

export interface MarketQualityReplayAnchorPublishOperations {
	hardLink(existingPath: string, newPath: string): Promise<void>;
	syncDirectory(path: string): Promise<void>;
}

export interface MarketQualityReplayAnchorExecutionOptions {
	now?: () => Date;
	publishOperations?: Partial<MarketQualityReplayAnchorPublishOperations>;
}

export class MarketQualityReplayAnchorLedgerChangedError extends Error {
	constructor() {
		super('The replay anchor ledger changed while it was being verified.');
		this.name = 'MarketQualityReplayAnchorLedgerChangedError';
	}
}

function hasCode(error: unknown, code: string): error is NodeJS.ErrnoException {
	return error instanceof Error && 'code' in error && error.code === code;
}

function optionValue(argument: string, name: '--input' | '--manifest' | '--ledger') {
	const prefix = `${name}=`;
	return argument.startsWith(prefix) ? argument.slice(prefix.length) : null;
}

function strictPath(value: string, name: '--input' | '--manifest' | '--ledger') {
	if (value.length === 0 || value.trim() !== value || /[\u0000-\u001f\u007f-\u009f]/.test(value)) {
		throw new Error(`${name} must be a non-empty path without surrounding whitespace or control characters.`);
	}
	return value;
}

/** Parse only the documented paths; all three storage roles remain explicit. */
export function parseMarketQualityReplayAnchorCliArgs(
	argv: readonly string[],
): MarketQualityReplayAnchorCliOptions {
	let inputPath: string | null = null;
	let manifestPath: string | null = null;
	let ledgerDirectory: string | null = null;
	const seen = new Set<string>();

	for (let index = 0; index < argv.length; index += 1) {
		const argument = argv[index]!;
		const name = (['--input', '--manifest', '--ledger'] as const).find(
			(candidate) => argument === candidate || optionValue(argument, candidate) !== null,
		);
		if (!name) throw new Error(`Unknown argument: ${argument}`);
		if (seen.has(name)) throw new Error(`${name} may be provided only once.`);
		seen.add(name);
		const inline = optionValue(argument, name);
		const value = inline ?? argv[++index];
		if (value === undefined || value.startsWith('--')) throw new Error(`${name} requires a value.`);
		const checked = strictPath(value, name);
		if (name === '--input') inputPath = checked;
		else if (name === '--manifest') manifestPath = checked;
		else ledgerDirectory = checked;
	}

	if (inputPath === null) throw new Error('--input is required.');
	if (ledgerDirectory === null) throw new Error('--ledger is required.');
	return {
		inputPath,
		manifestPath: manifestPath ?? `${inputPath}.manifest.json`,
		ledgerDirectory,
	};
}

async function syncDirectory(path: string) {
	const handle = await open(path, 'r');
	try {
		await handle.sync();
	} finally {
		await handle.close();
	}
}

const DEFAULT_PUBLISH_OPERATIONS: MarketQualityReplayAnchorPublishOperations = {
	hardLink: link,
	syncDirectory,
};

function currentUid() {
	return typeof process.getuid === 'function' ? BigInt(process.getuid()) : null;
}

async function assertPrivateLedgerDirectory(path: string) {
	const metadata = await lstat(path, { bigint: true });
	if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
		throw new Error('Replay anchor ledger must be a real directory, not a symbolic link.');
	}
	if ((metadata.mode & 0o077n) !== 0n) {
		throw new Error('Replay anchor ledger directory must not be accessible by group or other users.');
	}
	const uid = currentUid();
	if (uid !== null && metadata.uid !== uid) {
		throw new Error('Replay anchor ledger directory must be owned by the current user.');
	}
	return metadata;
}

async function ensurePrivateLedgerDirectory(path: string) {
	let created = false;
	try {
		await mkdir(path, { mode: 0o700 });
		created = true;
	} catch (error) {
		if (!hasCode(error, 'EEXIST')) throw error;
	}
	await assertPrivateLedgerDirectory(path);
	if (created) await syncDirectory(dirname(path));
}

function recordFileName(sequence: number) {
	if (!Number.isSafeInteger(sequence) || sequence < 1 || sequence > 999_999_999_999) {
		throw new Error('Replay anchor sequence is outside the supported filename range.');
	}
	return `record-${sequence.toString(10).padStart(12, '0')}.json`;
}

function sameRecordMetadata(
	left: BigIntStats,
	right: BigIntStats,
) {
	return left.dev === right.dev
		&& left.ino === right.ino
		&& left.mode === right.mode
		&& left.uid === right.uid
		&& left.nlink === right.nlink
		&& left.size === right.size
		&& left.mtimeNs === right.mtimeNs
		&& left.ctimeNs === right.ctimeNs;
}

async function readPrivateAnchorRecord(path: string) {
	const before = await lstat(path, { bigint: true });
	if (before.isSymbolicLink() || !before.isFile()) {
		throw new Error('Replay anchor record must be a real regular file.');
	}
	if ((before.mode & 0o077n) !== 0n) {
		throw new Error('Replay anchor record must not be accessible by group or other users.');
	}
	const uid = currentUid();
	if (uid !== null && before.uid !== uid) {
		throw new Error('Replay anchor record must be owned by the current user.');
	}
	if (before.nlink !== 1n) {
		throw new Error('Replay anchor record must not have additional hard-link aliases.');
	}
	let bytes: Buffer;
	try {
		bytes = await readBoundedStableRegularFile(
			path,
			MAX_MARKET_QUALITY_REPLAY_ANCHOR_RECORD_BYTES,
			'Replay anchor record',
		);
	} catch (error) {
		if (error instanceof StableRegularFileChangedError) {
			throw new MarketQualityReplayAnchorLedgerChangedError();
		}
		throw error;
	}
	const after = await lstat(path, { bigint: true });
	if (!sameRecordMetadata(before, after)) throw new MarketQualityReplayAnchorLedgerChangedError();
	return bytes;
}

function sameNames(left: readonly string[], right: readonly string[]) {
	return left.length === right.length && left.every((value, index) => value === right[index]);
}

async function strictRecordNames(directory: string) {
	const entries = await readdir(directory, { withFileTypes: true });
	if (entries.length > MAX_MARKET_QUALITY_REPLAY_ANCHOR_RECORDS) {
		throw new Error('Replay anchor ledger exceeds its maximum record count.');
	}
	for (const entry of entries) {
		if (!entry.isFile() || !RECORD_FILE.test(entry.name)) {
			throw new Error('Replay anchor ledger contains an unexpected entry.');
		}
	}
	return entries.map((entry) => entry.name).sort();
}

/** Read, bound and verify every retained record in one strict local chain. */
export async function readMarketQualityReplayAnchorLedger(
	ledgerDirectory: string,
): Promise<MarketQualityReplayAnchorLedgerState> {
	const directory = resolve(ledgerDirectory);
	const directoryBefore = await assertPrivateLedgerDirectory(directory);
	const names = await strictRecordNames(directory);
	const records: MarketQualityReplayAnchorRecord[] = [];
	let previousRecordDigest: string | null = null;
	let totalBytes = 0;

	for (let index = 0; index < names.length; index += 1) {
		const name = names[index]!;
		const match = RECORD_FILE.exec(name);
		const sequence = index + 1;
		if (!match || Number(match[1]) !== sequence || name !== recordFileName(sequence)) {
			throw new Error('Replay anchor ledger contains a gap, duplicate or non-canonical sequence.');
		}
		const bytes = await readPrivateAnchorRecord(join(directory, name));
		totalBytes += bytes.byteLength;
		if (totalBytes > MAX_MARKET_QUALITY_REPLAY_ANCHOR_LEDGER_BYTES) {
			throw new Error('Replay anchor ledger exceeds its maximum total size.');
		}
		const record = verifyMarketQualityReplayAnchorRecord(bytes);
		if (record.sequence !== sequence || record.previousRecordDigest !== previousRecordDigest) {
			throw new Error('Replay anchor ledger hash chain is discontinuous.');
		}
		records.push(record);
		previousRecordDigest = record.recordDigest.value;
	}

	const namesAfter = await strictRecordNames(directory);
	const directoryAfter = await assertPrivateLedgerDirectory(directory);
	if (!sameNames(names, namesAfter) || !sameRecordMetadata(directoryBefore, directoryAfter)) {
		throw new MarketQualityReplayAnchorLedgerChangedError();
	}
	return { records, head: records.at(-1) ?? null };
}

async function readStableLedgerWithBoundedRetry(directory: string) {
	let lastChange: unknown;
	for (let attempt = 0; attempt < MAX_STABLE_LEDGER_SCAN_ATTEMPTS; attempt += 1) {
		try {
			return await readMarketQualityReplayAnchorLedger(directory);
		} catch (error) {
			if (!(error instanceof MarketQualityReplayAnchorLedgerChangedError)) throw error;
			lastChange = error;
		}
	}
	throw lastChange ?? new MarketQualityReplayAnchorLedgerChangedError();
}

function recordMatchesBundle(
	record: MarketQualityReplayAnchorRecord,
	bundle: VerifiedMarketQualityReplayBundle,
	manifestDigest: string,
) {
	return record.replayBundle.artifact.hash.value === bundle.manifest.artifact.hash.value
		&& record.replayBundle.artifact.byteLength === bundle.manifest.artifact.byteLength
		&& record.replayBundle.manifest.schemaVersion === bundle.manifest.schemaVersion
		&& record.replayBundle.manifest.hash.value === manifestDigest
		&& record.replayBundle.manifest.byteLength === bundle.manifestBytes.byteLength
		&& record.replayBundle.inputFingerprint.value === bundle.manifest.inputFingerprint.value
		&& record.replayBundle.throughRoundId === bundle.manifest.scan.boundary.throughRoundId;
}

function headSummary(head: MarketQualityReplayAnchorRecord | null) {
	if (!head) throw new Error('Replay anchor ledger has no records.');
	return { sequence: head.sequence, recordDigest: head.recordDigest.value };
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

async function unlinkTemporary(path: string) {
	try {
		await unlink(path);
	} catch (error) {
		if (!hasCode(error, 'ENOENT')) throw error;
	}
}

async function publishCandidateRecord(
	directory: string,
	record: MarketQualityReplayAnchorRecord,
	operations: MarketQualityReplayAnchorPublishOperations,
) {
	const temporary = join(
		dirname(directory),
		`.${basename(directory)}.anchor-${process.pid}-${randomUUID()}.tmp`,
	);
	const target = join(directory, recordFileName(record.sequence));
	let linked = false;
	let publishError: unknown;
	let cleanupError: unknown;
	let syncError: unknown;

	try {
		await writePrivateDurableTemporary(temporary, serializeMarketQualityReplayAnchorRecord(record));
		try {
			await operations.hardLink(temporary, target);
			linked = true;
		} catch (error) {
			publishError = error;
		}
	} finally {
		try {
			await unlinkTemporary(temporary);
		} catch (error) {
			cleanupError = error;
		}
	}

	if (linked) {
		try {
			await operations.syncDirectory(directory);
		} catch (error) {
			syncError = error;
		}
		const errors = [cleanupError, syncError].filter((error) => error !== undefined);
		if (errors.length === 1) throw errors[0];
		if (errors.length > 1) throw new AggregateError(errors, 'Replay anchor record persistence failed.');
		return true;
	}

	const errors = [publishError, cleanupError].filter((error) => error !== undefined);
	if (publishError && hasCode(publishError, 'EEXIST') && cleanupError === undefined) return false;
	if (errors.length === 1) throw errors[0];
	throw new AggregateError(errors, 'Replay anchor record persistence failed.');
}

function locateBundle(
	state: MarketQualityReplayAnchorLedgerState,
	bundle: VerifiedMarketQualityReplayBundle,
) {
	const manifestDigest = createHash('sha256').update(bundle.manifestBytes).digest('hex');
	return state.records.find((record) => recordMatchesBundle(record, bundle, manifestDigest)) ?? null;
}

function anchorResult(
	record: MarketQualityReplayAnchorRecord,
	state: MarketQualityReplayAnchorLedgerState,
	appended: boolean,
): MarketQualityReplayAnchorResult {
	return {
		schemaVersion: MARKET_QUALITY_REPLAY_ANCHOR_RESULT_SCHEMA_VERSION,
		anchored: true,
		appended,
		integrity: 'artifact-manifest-and-local-hash-chain-verified',
		authenticity: 'unsigned-same-host-integrity-only',
		limitations: 'not-origin-time-tail-retention-or-external-commitment',
		sequence: record.sequence,
		recordDigest: record.recordDigest.value,
		head: headSummary(state.head),
	};
}

/** Verify the replay pair, then append exactly one private hash-chain record with bounded CAS retries. */
export async function executeMarketQualityReplayAnchor(
	options: MarketQualityReplayAnchorCliOptions,
	execution: MarketQualityReplayAnchorExecutionOptions = {},
): Promise<MarketQualityReplayAnchorResult> {
	const bundle = await readAndVerifyMarketQualityReplayBundle(options);
	const directory = resolve(options.ledgerDirectory);
	await ensurePrivateLedgerDirectory(directory);
	const operations = { ...DEFAULT_PUBLISH_OPERATIONS, ...execution.publishOperations };
	const now = execution.now ?? (() => new Date());

	for (let attempt = 0; attempt < MAX_MARKET_QUALITY_REPLAY_ANCHOR_CAS_ATTEMPTS; attempt += 1) {
		const state = await readStableLedgerWithBoundedRetry(directory);
		const existing = locateBundle(state, bundle);
		if (existing) {
			await operations.syncDirectory(directory);
			return anchorResult(existing, state, false);
		}
		if (state.records.length >= MAX_MARKET_QUALITY_REPLAY_ANCHOR_RECORDS) {
			throw new Error('Replay anchor ledger has reached its maximum record count.');
		}

		const recordedAt = now().toISOString();
		const record = buildMarketQualityReplayAnchorRecord({
			artifactInput: bundle.artifactBytes,
			manifestInput: bundle.manifestBytes,
			sequence: state.records.length + 1,
			previousRecordDigest: state.head?.recordDigest.value ?? null,
			recordedAt,
		});
		if (!await publishCandidateRecord(directory, record, operations)) continue;

		const verifiedState = await readStableLedgerWithBoundedRetry(directory);
		const installed = locateBundle(verifiedState, bundle);
		if (!installed || installed.recordDigest.value !== record.recordDigest.value) {
			throw new Error('Replay anchor record was not present after durable publication.');
		}
		return anchorResult(installed, verifiedState, true);
	}

	throw new Error('Replay anchor append exceeded its bounded concurrent-writer attempts.');
}

/** Verify a replay pair and prove its inclusion in the currently retained local chain. */
export async function executeMarketQualityReplayAnchorVerification(
	options: MarketQualityReplayAnchorCliOptions,
): Promise<MarketQualityReplayAnchorVerificationResult> {
	const bundle = await readAndVerifyMarketQualityReplayBundle(options);
	const state = await readStableLedgerWithBoundedRetry(resolve(options.ledgerDirectory));
	const record = locateBundle(state, bundle);
	if (!record) throw new Error('Replay bundle is not included in the retained local anchor chain.');
	return {
		schemaVersion: MARKET_QUALITY_REPLAY_ANCHOR_VERIFICATION_RESULT_SCHEMA_VERSION,
		verified: true,
		inclusion: 'exact-replay-bundle-found-in-local-hash-chain',
		integrity: 'artifact-manifest-and-local-hash-chain-verified',
		authenticity: 'unsigned-same-host-integrity-only',
		limitations: 'not-origin-time-tail-retention-or-external-commitment',
		sequence: record.sequence,
		recordDigest: record.recordDigest.value,
		head: headSummary(state.head),
	};
}

function sanitizedFailureMessage() {
	return 'Market quality replay anchoring failed: invalid arguments or unreadable, changed or tampered evidence.';
}

export async function main(argv = process.argv.slice(2)) {
	const options = parseMarketQualityReplayAnchorCliArgs(argv);
	const result = await executeMarketQualityReplayAnchor(options);
	process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (require.main === module) {
	void main().catch(() => {
		console.error(sanitizedFailureMessage());
		process.exitCode = 1;
	});
}
