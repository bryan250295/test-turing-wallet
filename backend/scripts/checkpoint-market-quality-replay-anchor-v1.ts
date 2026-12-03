import { randomUUID } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import {
	chmod,
	link,
	lstat,
	mkdir,
	open,
	readdir,
	realpath,
	unlink,
} from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
	getAddress,
	isAddress,
	isAddressEqual,
	zeroAddress,
	type Address,
	type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
	buildMarketQualityReplayCheckpointV1,
	serializeMarketQualityReplayCheckpointV1,
	signMarketQualityReplayCheckpointV1,
	verifyMarketQualityReplayCheckpointV1,
	type MarketQualityReplayCheckpointV1Envelope,
	type MarketQualityReplayCheckpointV1Signer,
} from '../src/market/market-quality-replay-checkpoint-v1';
import {
	readMarketQualityReplayAnchorLedger,
	type MarketQualityReplayAnchorLedgerState,
} from './anchor-market-quality-replay-v2';
import {
	StableRegularFileChangedError,
	readBoundedStableRegularFile,
} from './verify-market-quality-replay-v2';

export const MARKET_QUALITY_REPLAY_CHECKPOINT_RESULT_SCHEMA_VERSION =
	'market-quality-replay-anchor-checkpoint-result-v1' as const;
export const MAX_MARKET_QUALITY_REPLAY_CHECKPOINT_BYTES = 32 * 1024;
export const MAX_MARKET_QUALITY_REPLAY_CHECKPOINT_STATE_BYTES = 32 * 1024 * 1024;
export const MAX_MARKET_QUALITY_REPLAY_CHECKPOINTS = 10_000;
export const MAX_MARKET_QUALITY_REPLAY_CHECKPOINT_CAS_ATTEMPTS = 32;
const MAX_PRIVATE_KEY_BYTES = 256;
const CHECKPOINT_FILE = /^checkpoint-(\d{12})\.json$/;
const BYTES32 = /^0x[0-9a-f]{64}$/;

export interface MarketQualityReplayCheckpointCliOptions {
	ledgerDirectory: string;
	stateDirectory: string;
	outputPath: string;
	privateKeyPath: string;
	ledgerId: Hex;
	deploymentId: Hex;
	keyId: string;
	expectedSignerAddress: Address;
	/** null is an explicit one-time genesis expectation; otherwise pin the retained state head out of band. */
	expectedStateHead: Hex | null;
}

export interface MarketQualityReplayCheckpointResult {
	schemaVersion: typeof MARKET_QUALITY_REPLAY_CHECKPOINT_RESULT_SCHEMA_VERSION;
	checkpointed: true;
	stateAppended: boolean;
	outputPublished: boolean;
	authenticity: 'single-dedicated-eip712-signer';
	coverage: 'signed-anchor-prefix';
	limitations: 'not-quorum-trusted-time-external-retention-or-latest-selection';
	checkpointIndex: number;
	anchorSequence: number;
	checkpointId: Hex;
	currentHeadSequence: number;
	unsignedTailRecords: number;
}

export interface MarketQualityReplayCheckpointState {
	checkpoints: readonly MarketQualityReplayCheckpointV1Envelope[];
	head: MarketQualityReplayCheckpointV1Envelope | null;
	totalBytes: number;
}

export interface MarketQualityReplayCheckpointExecutionOptions {
	nowSeconds?: () => bigint;
	publishOperations?: Partial<MarketQualityReplayCheckpointPublishOperations>;
	/** Optional operational ceilings may only narrow, never raise, the hard limits. */
	capacityLimits?: {
		maximumCheckpoints?: number;
		maximumStateBytes?: number;
	};
}

export interface MarketQualityReplayCheckpointPublishOperations {
	hardLink(existingPath: string, newPath: string): Promise<void>;
	syncDirectory(path: string): Promise<void>;
}

export class MarketQualityReplayCheckpointStateChangedError extends Error {
	constructor() {
		super('The replay checkpoint state changed while it was being verified.');
		this.name = 'MarketQualityReplayCheckpointStateChangedError';
	}
}

function hasCode(error: unknown, ...codes: string[]): error is NodeJS.ErrnoException {
	return error instanceof Error && 'code' in error
		&& typeof error.code === 'string' && codes.includes(error.code);
}

function strictText(value: string, name: string) {
	if (value.length === 0 || value.trim() !== value
		|| /[\u0000-\u001f\u007f-\u009f]/.test(value)) {
		throw new Error(`${name} must be non-empty and contain no surrounding whitespace or control characters.`);
	}
	return value;
}

function strictPath(value: string, name: string) {
	return strictText(value, name);
}

function strictBytes32(value: string, name: string) {
	if (!BYTES32.test(value)) throw new Error(`${name} must be a lowercase 0x-prefixed bytes32 value.`);
	return value as Hex;
}

function strictKeyId(value: string) {
	const keyId = strictText(value, '--key-id');
	if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/.test(keyId)) {
		throw new Error('--key-id is invalid.');
	}
	return keyId;
}

function strictAddress(value: string) {
	if (!isAddress(value, { strict: true }) || isAddressEqual(value, zeroAddress)) {
		throw new Error('--expected-signer-address is invalid.');
	}
	return getAddress(value);
}

const VALUE_FLAGS = [
	'--ledger', '--state', '--output', '--private-key', '--ledger-id',
	'--deployment-id', '--key-id', '--expected-signer-address', '--expected-state-head',
] as const;
type ValueFlag = typeof VALUE_FLAGS[number];

function inlineValue(argument: string, name: ValueFlag) {
	const prefix = `${name}=`;
	return argument.startsWith(prefix) ? argument.slice(prefix.length) : null;
}

/** Parse only the documented, explicit signer/checkpoint boundaries. */
export function parseMarketQualityReplayCheckpointCliArgs(
	argv: readonly string[],
): MarketQualityReplayCheckpointCliOptions {
	const values = new Map<ValueFlag, string>();
	for (let index = 0; index < argv.length; index += 1) {
		const argument = argv[index]!;
		const name = VALUE_FLAGS.find(
			(candidate) => argument === candidate || inlineValue(argument, candidate) !== null,
		);
		if (!name) throw new Error(`Unknown argument: ${argument}`);
		if (values.has(name)) throw new Error(`${name} may be provided only once.`);
		const value = inlineValue(argument, name) ?? argv[++index];
		if (value === undefined || value.startsWith('--')) throw new Error(`${name} requires a value.`);
		values.set(name, value);
	}
	for (const name of VALUE_FLAGS) {
		if (!values.has(name)) throw new Error(`${name} is required.`);
	}
	return {
		ledgerDirectory: strictPath(values.get('--ledger')!, '--ledger'),
		stateDirectory: strictPath(values.get('--state')!, '--state'),
		outputPath: strictPath(values.get('--output')!, '--output'),
		privateKeyPath: strictPath(values.get('--private-key')!, '--private-key'),
		ledgerId: strictBytes32(values.get('--ledger-id')!, '--ledger-id'),
		deploymentId: strictBytes32(values.get('--deployment-id')!, '--deployment-id'),
		keyId: strictKeyId(values.get('--key-id')!),
		expectedSignerAddress: strictAddress(values.get('--expected-signer-address')!),
		expectedStateHead: values.get('--expected-state-head') === 'none'
			? null
			: strictBytes32(values.get('--expected-state-head')!, '--expected-state-head'),
	};
}

function currentUid() {
	return typeof process.getuid === 'function' ? BigInt(process.getuid()) : null;
}

function sameMetadata(left: BigIntStats, right: BigIntStats) {
	return left.dev === right.dev
		&& left.ino === right.ino
		&& left.mode === right.mode
		&& left.uid === right.uid
		&& left.nlink === right.nlink
		&& left.size === right.size
		&& left.mtimeNs === right.mtimeNs
		&& left.ctimeNs === right.ctimeNs;
}

function sameDirectoryIdentity(left: BigIntStats, right: BigIntStats) {
	return left.dev === right.dev
		&& left.ino === right.ino
		&& left.mode === right.mode
		&& left.uid === right.uid
		&& left.gid === right.gid;
}

async function syncDirectory(path: string) {
	const handle = await open(path, 'r');
	try {
		await handle.sync();
	} finally {
		await handle.close();
	}
}

const DEFAULT_PUBLISH_OPERATIONS: MarketQualityReplayCheckpointPublishOperations = {
	hardLink: link,
	syncDirectory,
};

async function assertPrivateDirectory(path: string, label: string) {
	const metadata = await lstat(path, { bigint: true });
	if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
		throw new Error(`${label} must be a real directory, not a symbolic link.`);
	}
	if ((metadata.mode & 0o077n) !== 0n) {
		throw new Error(`${label} must not be accessible by group or other users.`);
	}
	const uid = currentUid();
	if (uid !== null && metadata.uid !== uid) {
		throw new Error(`${label} must be owned by the current user.`);
	}
	return metadata;
}

async function ensurePrivateDirectory(path: string, label: string) {
	let created = false;
	try {
		await mkdir(path, { mode: 0o700 });
		created = true;
	} catch (error) {
		if (!hasCode(error, 'EEXIST')) throw error;
	}
	await assertPrivateDirectory(path, label);
	if (created) await syncDirectory(dirname(path));
}

async function readPrivateStableFile(path: string, maximumBytes: number, label: string) {
	const before = await lstat(path, { bigint: true });
	if (before.isSymbolicLink() || !before.isFile()) throw new Error(`${label} must be a real regular file.`);
	if ((before.mode & 0o077n) !== 0n) {
		throw new Error(`${label} must not be accessible by group or other users.`);
	}
	const uid = currentUid();
	if (uid !== null && before.uid !== uid) throw new Error(`${label} must be owned by the current user.`);
	if (before.nlink !== 1n) throw new Error(`${label} must not have additional hard-link aliases.`);
	let bytes: Buffer;
	try {
		bytes = await readBoundedStableRegularFile(path, maximumBytes, label);
	} catch (error) {
		if (error instanceof StableRegularFileChangedError) {
			throw new MarketQualityReplayCheckpointStateChangedError();
		}
		throw error;
	}
	const after = await lstat(path, { bigint: true });
	if (!sameMetadata(before, after)) throw new MarketQualityReplayCheckpointStateChangedError();
	return bytes;
}

/** Load exactly one dedicated checkpoint signer key after strict file checks. */
export async function loadMarketQualityReplayCheckpointSigner(
	options: Pick<MarketQualityReplayCheckpointCliOptions, 'privateKeyPath' | 'keyId' | 'expectedSignerAddress'>,
) {
	const bytes = await readPrivateStableFile(
		resolve(options.privateKeyPath),
		MAX_PRIVATE_KEY_BYTES,
		'Replay checkpoint private key',
	);
	const raw = bytes.toString('utf8').trim();
	if (!/^(?:0x)?[0-9a-fA-F]{64}$/.test(raw)) {
		throw new Error('Replay checkpoint private key must contain exactly one 32-byte hex key.');
	}
	const account = privateKeyToAccount(`0x${raw.replace(/^0x/i, '')}` as Hex);
	if (!isAddressEqual(account.address, options.expectedSignerAddress)) {
		throw new Error('Replay checkpoint private key does not match the expected dedicated signer.');
	}
	return { keyId: options.keyId, address: account.address, account };
}

function checkpointFileName(index: number) {
	if (!Number.isSafeInteger(index) || index < 1 || index > 999_999_999_999) {
		throw new Error('Replay checkpoint index is outside the supported filename range.');
	}
	return `checkpoint-${index.toString(10).padStart(12, '0')}.json`;
}

function checkpointIndex(checkpoint: MarketQualityReplayCheckpointV1Envelope) {
	const index = Number(checkpoint.message.checkpointIndex);
	if (!Number.isSafeInteger(index) || index < 1) throw new Error('Replay checkpoint index is invalid.');
	return index;
}

function anchorSequence(checkpoint: MarketQualityReplayCheckpointV1Envelope) {
	const sequence = Number(checkpoint.message.anchorSequence);
	if (!Number.isSafeInteger(sequence) || sequence < 1) throw new Error('Replay checkpoint anchor sequence is invalid.');
	return sequence;
}

async function strictCheckpointNames(directory: string) {
	const entries = await readdir(directory, { withFileTypes: true });
	if (entries.length > MAX_MARKET_QUALITY_REPLAY_CHECKPOINTS) {
		throw new Error('Replay checkpoint state exceeds its maximum record count.');
	}
	for (const entry of entries) {
		if (!entry.isFile() || !CHECKPOINT_FILE.test(entry.name)) {
			throw new Error('Replay checkpoint state contains an unexpected entry.');
		}
	}
	return entries.map((entry) => entry.name).sort();
}

function sameNames(left: readonly string[], right: readonly string[]) {
	return left.length === right.length && left.every((value, index) => value === right[index]);
}

/** Verify the complete retained checkpoint chain against one pinned signer identity. */
export async function readMarketQualityReplayCheckpointState(
	stateDirectory: string,
	expected: {
		ledgerId: Hex;
		deploymentId: Hex;
		signer: MarketQualityReplayCheckpointV1Signer;
	},
): Promise<MarketQualityReplayCheckpointState> {
	const directory = resolve(stateDirectory);
	const directoryBefore = await assertPrivateDirectory(directory, 'Replay checkpoint state directory');
	const names = await strictCheckpointNames(directory);
	const checkpoints: MarketQualityReplayCheckpointV1Envelope[] = [];
	let previous: MarketQualityReplayCheckpointV1Envelope | null = null;
	let totalBytes = 0;

	for (let position = 0; position < names.length; position += 1) {
		const name = names[position]!;
		const index = position + 1;
		const match = CHECKPOINT_FILE.exec(name);
		if (!match || Number(match[1]) !== index || name !== checkpointFileName(index)) {
			throw new Error('Replay checkpoint state contains a gap, duplicate or non-canonical index.');
		}
		const bytes = await readPrivateStableFile(
			join(directory, name),
			MAX_MARKET_QUALITY_REPLAY_CHECKPOINT_BYTES,
			'Replay checkpoint state record',
		);
		totalBytes += bytes.byteLength;
		if (totalBytes > MAX_MARKET_QUALITY_REPLAY_CHECKPOINT_STATE_BYTES) {
			throw new Error('Replay checkpoint state exceeds its maximum total size.');
		}
		const checkpoint = await verifyMarketQualityReplayCheckpointV1(bytes, {
			keyId: expected.signer.keyId,
			address: expected.signer.address,
			ledgerId: expected.ledgerId,
			deploymentId: expected.deploymentId,
			previousCheckpoint: previous,
		});
		if (checkpointIndex(checkpoint) !== index) {
			throw new Error('Replay checkpoint state index does not match its filename.');
		}
		checkpoints.push(checkpoint);
		previous = checkpoint;
	}

	const namesAfter = await strictCheckpointNames(directory);
	const directoryAfter = await assertPrivateDirectory(directory, 'Replay checkpoint state directory');
	if (!sameNames(names, namesAfter) || !sameMetadata(directoryBefore, directoryAfter)) {
		throw new MarketQualityReplayCheckpointStateChangedError();
	}
	return { checkpoints, head: checkpoints.at(-1) ?? null, totalBytes };
}

function assertCheckpointIncluded(
	ledger: MarketQualityReplayAnchorLedgerState,
	checkpoint: MarketQualityReplayCheckpointV1Envelope,
) {
	const sequence = anchorSequence(checkpoint);
	const record = ledger.records[sequence - 1];
	if (!record || record.sequence !== sequence
		|| `0x${record.recordDigest.value}` !== checkpoint.message.headRecordDigest) {
		throw new Error('The retained replay anchor ledger does not contain the signed checkpoint head.');
	}
	return record;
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

async function publishStateCheckpoint(
	directory: string,
	checkpoint: MarketQualityReplayCheckpointV1Envelope,
	operations: MarketQualityReplayCheckpointPublishOperations,
) {
	const directoryBefore = await assertPrivateDirectory(directory, 'Replay checkpoint state directory');
	const temporary = join(
		dirname(directory),
		`.${basename(directory)}.checkpoint-${process.pid}-${randomUUID()}.tmp`,
	);
	const target = join(directory, checkpointFileName(checkpointIndex(checkpoint)));
	let linked = false;
	let linkError: unknown;
	let cleanupError: unknown;
	try {
		await writePrivateDurableTemporary(
			temporary,
			serializeMarketQualityReplayCheckpointV1(checkpoint),
		);
		try {
			await operations.hardLink(temporary, target);
			linked = true;
		} catch (error) {
			linkError = error;
		}
	} finally {
		try {
			await unlinkTemporary(temporary);
		} catch (error) {
			cleanupError = error;
		}
	}
	if (linked) {
		await operations.syncDirectory(directory);
		const directoryAfter = await assertPrivateDirectory(directory, 'Replay checkpoint state directory');
		if (!sameDirectoryIdentity(directoryBefore, directoryAfter)) {
			throw new MarketQualityReplayCheckpointStateChangedError();
		}
		if (cleanupError) throw cleanupError;
		return true;
	}
	if (linkError && hasCode(linkError, 'EEXIST') && cleanupError === undefined) return false;
	const errors = [linkError, cleanupError].filter((error) => error !== undefined);
	if (errors.length === 1) throw errors[0];
	throw new AggregateError(errors, 'Replay checkpoint state publication failed.');
}

function pathIsWithin(path: string, directory: string) {
	const rel = relative(resolve(directory), resolve(path));
	return rel === ''
		|| (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

async function preflightCheckpointStateDirectory(
	requestedPath: string,
	ledgerDirectory: string,
) {
	const absolute = resolve(requestedPath);
	// Resolve the existing parent before creating the leaf. This both exposes a
	// symlinked ancestor that points into the ledger and avoids leaving a new
	// directory behind when the requested state location is forbidden.
	const parent = await realpath(dirname(absolute));
	const path = join(parent, basename(absolute));
	if (pathIsWithin(path, ledgerDirectory) || pathIsWithin(ledgerDirectory, path)) {
		throw new Error('Replay anchor ledger and checkpoint signer state must be separate directories.');
	}
	const parentMetadata = await lstat(parent, { bigint: true });
	if (parentMetadata.isSymbolicLink() || !parentMetadata.isDirectory()
		|| (parentMetadata.mode & 0o022n) !== 0n) {
		throw new Error('Replay checkpoint state parent must be a real directory not writable by group or other users.');
	}
	const uid = currentUid();
	if (uid !== null && parentMetadata.uid !== uid) {
		throw new Error('Replay checkpoint state parent must be owned by the current user.');
	}
	return { path, parent, parentMetadata };
}

function narrowedCapacityLimit(
	value: number | undefined,
	hardMaximum: number,
	label: string,
) {
	if (value === undefined) return hardMaximum;
	if (!Number.isSafeInteger(value) || value < 0 || value > hardMaximum) {
		throw new Error(`${label} must be a non-negative safe integer no greater than its hard limit.`);
	}
	return value;
}

function assertCheckpointCapacityBeforeCommit(
	state: MarketQualityReplayCheckpointState,
	candidate: MarketQualityReplayCheckpointV1Envelope,
	limits: MarketQualityReplayCheckpointExecutionOptions['capacityLimits'],
) {
	const maximumCheckpoints = narrowedCapacityLimit(
		limits?.maximumCheckpoints,
		MAX_MARKET_QUALITY_REPLAY_CHECKPOINTS,
		'Replay checkpoint maximum record count',
	);
	const maximumStateBytes = narrowedCapacityLimit(
		limits?.maximumStateBytes,
		MAX_MARKET_QUALITY_REPLAY_CHECKPOINT_STATE_BYTES,
		'Replay checkpoint maximum state bytes',
	);
	const candidateBytes = Buffer.byteLength(
		serializeMarketQualityReplayCheckpointV1(candidate),
		'utf8',
	);
	if (candidateBytes > MAX_MARKET_QUALITY_REPLAY_CHECKPOINT_BYTES) {
		throw new Error('Replay checkpoint candidate exceeds its maximum record size.');
	}
	if (state.checkpoints.length >= maximumCheckpoints) {
		throw new Error('Replay checkpoint state would exceed its maximum record count.');
	}
	if (state.totalBytes + candidateBytes > maximumStateBytes) {
		throw new Error('Replay checkpoint state would exceed its maximum total size.');
	}
}

async function assertPublicOutputFile(path: string, expected: Buffer) {
	const before = await lstat(path, { bigint: true });
	if (before.isSymbolicLink() || !before.isFile()) throw new Error('Replay checkpoint output must be a real regular file.');
	if ((before.mode & 0o022n) !== 0n) throw new Error('Replay checkpoint output must not be writable by group or other users.');
	const uid = currentUid();
	if (uid !== null && before.uid !== uid) throw new Error('Replay checkpoint output must be owned by the current user.');
	if (before.nlink !== 1n) throw new Error('Replay checkpoint output must not have additional hard-link aliases.');
	const bytes = await readBoundedStableRegularFile(
		path,
		MAX_MARKET_QUALITY_REPLAY_CHECKPOINT_BYTES,
		'Replay checkpoint output',
	);
	const after = await lstat(path, { bigint: true });
	if (!sameMetadata(before, after)) throw new MarketQualityReplayCheckpointStateChangedError();
	if (!bytes.equals(expected)) throw new Error('Replay checkpoint output already exists with different contents.');
}

async function checkpointOutputTarget(
	outputPath: string,
	checkpoint: MarketQualityReplayCheckpointV1Envelope,
	forbiddenDirectories: readonly string[],
) {
	const requestedPath = resolve(outputPath);
	const parent = await realpath(dirname(requestedPath));
	const path = join(parent, basename(requestedPath));
	if (forbiddenDirectories.some((directory) => pathIsWithin(path, directory))) {
		throw new Error('Replay checkpoint output must be outside the anchor ledger and signer state directories.');
	}
	const parentMetadata = await lstat(parent, { bigint: true });
	if (parentMetadata.isSymbolicLink() || !parentMetadata.isDirectory()) {
		throw new Error('Replay checkpoint output parent must be a real directory.');
	}
	if ((parentMetadata.mode & 0o022n) !== 0n) {
		throw new Error('Replay checkpoint output parent must not be writable by group or other users.');
	}
	const uid = currentUid();
	if (uid !== null && parentMetadata.uid !== uid) {
		throw new Error('Replay checkpoint output parent must be owned by the current user.');
	}
	return {
		path,
		parent,
		parentMetadata,
		bytes: Buffer.from(serializeMarketQualityReplayCheckpointV1(checkpoint), 'utf8'),
	};
}

async function preflightCheckpointOutput(
	outputPath: string,
	checkpoint: MarketQualityReplayCheckpointV1Envelope,
	forbiddenDirectories: readonly string[],
) {
	const target = await checkpointOutputTarget(outputPath, checkpoint, forbiddenDirectories);
	try {
		await assertPublicOutputFile(target.path, target.bytes);
	} catch (error) {
		if (!hasCode(error, 'ENOENT')) throw error;
	}
}

async function publishCheckpointOutput(
	outputPath: string,
	checkpoint: MarketQualityReplayCheckpointV1Envelope,
	forbiddenDirectories: readonly string[],
	operations: MarketQualityReplayCheckpointPublishOperations,
) {
	const target = await checkpointOutputTarget(outputPath, checkpoint, forbiddenDirectories);
	const { path, parent, bytes } = target;
	try {
		await assertPublicOutputFile(path, bytes);
		return false;
	} catch (error) {
		if (!hasCode(error, 'ENOENT')) throw error;
	}

	const temporary = join(parent, `.${basename(path)}.${process.pid}-${randomUUID()}.tmp`);
	let linked = false;
	let linkError: unknown;
	try {
		await writePrivateDurableTemporary(temporary, bytes.toString('utf8'));
		await chmod(temporary, 0o644);
		const handle = await open(temporary, 'r');
		try {
			await handle.sync();
		} finally {
			await handle.close();
		}
		try {
			await operations.hardLink(temporary, path);
			linked = true;
		} catch (error) {
			linkError = error;
		}
	} finally {
		await unlinkTemporary(temporary);
	}
	await operations.syncDirectory(parent);
	const parentAfter = await lstat(parent, { bigint: true });
	if (!sameDirectoryIdentity(target.parentMetadata, parentAfter)) {
		throw new MarketQualityReplayCheckpointStateChangedError();
	}
	if (!linked) {
		if (!linkError || !hasCode(linkError, 'EEXIST')) throw linkError;
		await assertPublicOutputFile(path, bytes);
		return false;
	}
	await assertPublicOutputFile(path, bytes);
	return true;
}

function unixSecondsNow() {
	return BigInt(Math.floor(Date.now() / 1000));
}

function resultFor(
	checkpoint: MarketQualityReplayCheckpointV1Envelope,
	ledger: MarketQualityReplayAnchorLedgerState,
	stateAppended: boolean,
	outputPublished: boolean,
): MarketQualityReplayCheckpointResult {
	const sequence = anchorSequence(checkpoint);
	const currentHeadSequence = ledger.head?.sequence ?? 0;
	return {
		schemaVersion: MARKET_QUALITY_REPLAY_CHECKPOINT_RESULT_SCHEMA_VERSION,
		checkpointed: true,
		stateAppended,
		outputPublished,
		authenticity: 'single-dedicated-eip712-signer',
		coverage: 'signed-anchor-prefix',
		limitations: 'not-quorum-trusted-time-external-retention-or-latest-selection',
		checkpointIndex: checkpointIndex(checkpoint),
		anchorSequence: sequence,
		checkpointId: checkpoint.checkpointId,
		currentHeadSequence,
		unsignedTailRecords: currentHeadSequence - sequence,
	};
}

/**
 * Sign one monotonic anchor prefix after verifying both the complete anchor
 * ledger and the dedicated signer's retained checkpoint state.
 */
export async function executeMarketQualityReplayCheckpoint(
	options: MarketQualityReplayCheckpointCliOptions,
	execution: MarketQualityReplayCheckpointExecutionOptions = {},
): Promise<MarketQualityReplayCheckpointResult> {
	const ledgerDirectory = await realpath(resolve(options.ledgerDirectory));
	const stateTarget = await preflightCheckpointStateDirectory(
		options.stateDirectory,
		ledgerDirectory,
	);
	if (options.expectedStateHead === null) {
		await ensurePrivateDirectory(stateTarget.path, 'Replay checkpoint state directory');
	} else {
		await assertPrivateDirectory(stateTarget.path, 'Replay checkpoint state directory');
	}
	const stateDirectory = await realpath(stateTarget.path);
	if (pathIsWithin(stateDirectory, ledgerDirectory) || pathIsWithin(ledgerDirectory, stateDirectory)) {
		throw new Error('Replay anchor ledger and checkpoint signer state must be separate directories.');
	}
	const stateParentAfter = await lstat(stateTarget.parent, { bigint: true });
	if (!sameDirectoryIdentity(stateTarget.parentMetadata, stateParentAfter)) {
		throw new MarketQualityReplayCheckpointStateChangedError();
	}
	const loaded = await loadMarketQualityReplayCheckpointSigner(options);
	const signer: MarketQualityReplayCheckpointV1Signer = {
		keyId: loaded.keyId,
		address: loaded.address,
	};
	const operations = { ...DEFAULT_PUBLISH_OPERATIONS, ...execution.publishOperations };
	const nowSeconds = execution.nowSeconds ?? unixSecondsNow;
	let selected: MarketQualityReplayCheckpointV1Envelope | null = null;
	let stateAppended = false;

	for (let attempt = 0; attempt < MAX_MARKET_QUALITY_REPLAY_CHECKPOINT_CAS_ATTEMPTS; attempt += 1) {
		const ledger = await readMarketQualityReplayAnchorLedger(ledgerDirectory);
		if (!ledger.head) throw new Error('Replay anchor ledger has no record to checkpoint.');
		const state = await readMarketQualityReplayCheckpointState(stateDirectory, {
			ledgerId: options.ledgerId,
			deploymentId: options.deploymentId,
			signer,
		});
		const retainedStateHead = state.head?.checkpointId ?? null;
		if (retainedStateHead !== options.expectedStateHead) {
			throw new Error('Replay checkpoint state head does not match the independently expected state head.');
		}
		if (state.head) {
			assertCheckpointIncluded(ledger, state.head);
			if (anchorSequence(state.head) === ledger.head.sequence) {
				if (`0x${ledger.head.recordDigest.value}` !== state.head.message.headRecordDigest) {
					throw new Error('Replay checkpoint signer state conflicts with the current anchor head.');
				}
				selected = state.head;
				stateAppended = false;
				break;
			}
		}

		const message = buildMarketQualityReplayCheckpointV1({
			ledgerId: options.ledgerId,
			deploymentId: options.deploymentId,
			anchorSequence: BigInt(ledger.head.sequence),
			headRecordDigest: `0x${ledger.head.recordDigest.value}`,
			signedAt: nowSeconds(),
			signer,
			previousCheckpoint: state.head,
		});
		const candidate = await signMarketQualityReplayCheckpointV1(message, {
			keyId: signer.keyId,
			account: loaded.account,
		});
		assertCheckpointCapacityBeforeCommit(state, candidate, execution.capacityLimits);
		await preflightCheckpointOutput(
			options.outputPath,
			candidate,
			[ledgerDirectory, stateDirectory],
		);

		// A concurrent append is acceptable: the checkpoint then authenticates a
		// prefix. Replacement or truncation of that prefix fails before publish.
		const ledgerBeforePublish = await readMarketQualityReplayAnchorLedger(ledgerDirectory);
		assertCheckpointIncluded(ledgerBeforePublish, candidate);
		if (!await publishStateCheckpoint(stateDirectory, candidate, operations)) continue;

		const verifiedState = await readMarketQualityReplayCheckpointState(stateDirectory, {
			ledgerId: options.ledgerId,
			deploymentId: options.deploymentId,
			signer,
		});
		if (verifiedState.head?.checkpointId !== candidate.checkpointId) {
			throw new Error('Replay checkpoint was not the durable signer-state head after publication.');
		}
		selected = candidate;
		stateAppended = true;
		break;
	}

	if (!selected) throw new Error('Replay checkpoint exceeded its bounded concurrent-writer attempts.');
	const finalLedger = await readMarketQualityReplayAnchorLedger(ledgerDirectory);
	assertCheckpointIncluded(finalLedger, selected);
	const outputPublished = await publishCheckpointOutput(
		options.outputPath,
		selected,
		[ledgerDirectory, stateDirectory],
		operations,
	);
	return resultFor(selected, finalLedger, stateAppended, outputPublished);
}

function sanitizedFailureMessage() {
	return 'Market quality replay checkpoint failed: invalid arguments, unsafe key/state storage, or changed/tampered evidence.';
}

export async function main(argv = process.argv.slice(2)) {
	const options = parseMarketQualityReplayCheckpointCliArgs(argv);
	const result = await executeMarketQualityReplayCheckpoint(options);
	process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (require.main === module) {
	void main().catch(() => {
		console.error(sanitizedFailureMessage());
		process.exitCode = 1;
	});
}
