import { createHash, randomUUID } from 'node:crypto';
import {
	lstat,
	link,
	mkdir,
	open,
	readdir,
	rename,
	unlink,
} from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { getAddress, isAddress, isAddressEqual, zeroAddress } from 'viem';
import type { PrivateKeyAccount } from 'viem/accounts';
import {
	buildMarketQualityReplayHeadScopeHeadersV1,
	parseMarketQualityReplayHeadCasRequestV1,
	parseMarketQualityReplayHeadScopeHeadersV1,
	serializeMarketQualityReplayHeadCasRequestV1,
	validateMarketQualityReplayHeadCasRequestForServiceV1,
	type MarketQualityReplayHeadScopeHeaderSourceV1,
	type MarketQualityReplayHeadScopeV1,
} from '../../scripts/publish-market-quality-replay-head-v1';
import { readBoundedStableRegularFile } from '../../scripts/verify-market-quality-replay-v2';
import type { MarketQualityReplayCheckpointV1Signer } from './market-quality-replay-checkpoint-v1';
import {
	deriveMarketQualityReplayHeadNamespaceIdV1,
	parseMarketQualityReplayHeadReceiptV1,
	serializeMarketQualityReplayHeadReceiptV1,
	signMarketQualityReplayHeadReceiptV1,
	verifyMarketQualityReplayHeadReceiptAuthenticityV1,
	verifyMarketQualityReplayHeadReceiptV1,
	type MarketQualityReplayHeadReceiptV1Envelope,
	type MarketQualityReplayHeadReceiptV1Witness,
} from './market-quality-replay-head-receipt-v1';

export const MARKET_QUALITY_REPLAY_HEAD_FILE_SERVICE_V1_SCHEMA_VERSION =
	'market-quality-replay-head-file-service-v1' as const;

const HEAD_DOCUMENT_SCHEMA_VERSION = 'market-quality-replay-head-file-service-head-v1' as const;
const SCOPE_DOCUMENT_SCHEMA_VERSION = 'market-quality-replay-head-file-service-scope-v1' as const;
const MAX_HEAD_DOCUMENT_BYTES = 256 * 1024;
const MAX_RECOVERY_CHAIN_ENTRIES = 100_000;
const UINT64_MAX = (1n << 64n) - 1n;
const PENDING_IMMUTABLE_FILE_PATTERN = /^\.pending-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type JsonObject = Record<string, unknown>;

export type MarketQualityReplayHeadFileServiceV1ErrorCode =
	| 'unknown-scope'
	| 'idempotency-conflict'
	| 'invalid-request'
	| 'cas-rejected'
	| 'storage-corruption';

export class MarketQualityReplayHeadFileServiceV1Error extends Error {
	readonly code: MarketQualityReplayHeadFileServiceV1ErrorCode;

	constructor(code: MarketQualityReplayHeadFileServiceV1ErrorCode, message: string, options?: ErrorOptions) {
		super(message, options);
		this.name = 'MarketQualityReplayHeadFileServiceV1Error';
		this.code = code;
	}
}

export interface MarketQualityReplayHeadFileServiceV1ScopeConfiguration
	extends MarketQualityReplayHeadScopeV1 {
	checkpointSigner: MarketQualityReplayCheckpointV1Signer;
	witnessKeyId: string;
	witnessAccount: PrivateKeyAccount;
}

export interface MarketQualityReplayHeadFileServiceV1Options {
	rootDirectory: string;
	scopes: readonly MarketQualityReplayHeadFileServiceV1ScopeConfiguration[];
	/** Unix seconds. Production callers should use a trusted service clock where required. */
	clock?: () => bigint;
}

export interface MarketQualityReplayHeadFileServiceV1CasResult {
	schemaVersion: typeof MARKET_QUALITY_REPLAY_HEAD_FILE_SERVICE_V1_SCHEMA_VERSION;
	idempotent: boolean;
	receipt: MarketQualityReplayHeadReceiptV1Envelope;
}

interface CanonicalScopeConfiguration {
	scope: MarketQualityReplayHeadScopeV1;
	checkpointSigner: MarketQualityReplayCheckpointV1Signer;
	witness: MarketQualityReplayHeadReceiptV1Witness;
	witnessAccount: PrivateKeyAccount;
}

interface StoredHead {
	canonicalRequest: string;
	receiptText: string;
	receipt: MarketQualityReplayHeadReceiptV1Envelope;
}

interface ScopeState {
	configuration: CanonicalScopeConfiguration;
	key: string;
	requestsDirectory: string;
	receiptsDirectory: string;
	headPath: string;
	head: StoredHead | null;
	failStopError: MarketQualityReplayHeadFileServiceV1Error | null;
}

interface HeadDocument {
	schemaVersion: typeof HEAD_DOCUMENT_SCHEMA_VERSION;
	scope: MarketQualityReplayHeadScopeV1;
	canonicalRequest: string;
	receipt: MarketQualityReplayHeadReceiptV1Envelope;
}

function object(value: unknown, label: string): JsonObject {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) {
		throw storageCorruption(`${label} must be a JSON object.`);
	}
	return value as JsonObject;
}

function exactKeys(value: JsonObject, expected: readonly string[], label: string) {
	const allowed = new Set(expected);
	if (expected.some((key) => !Object.hasOwn(value, key))
		|| Object.keys(value).some((key) => !allowed.has(key))) {
		throw storageCorruption(`${label} has invalid fields.`);
	}
}

function storageCorruption(message: string, cause?: unknown) {
	return new MarketQualityReplayHeadFileServiceV1Error(
		'storage-corruption',
		message,
		cause === undefined ? undefined : { cause },
	);
}

function errorCode(error: unknown) {
	return error !== null && typeof error === 'object' && 'code' in error
		? String(error.code)
		: null;
}

function currentUid() {
	return typeof process.getuid === 'function' ? BigInt(process.getuid()) : null;
}

async function assertPrivateDirectory(path: string, label: string) {
	const metadata = await lstat(path, { bigint: true });
	if (metadata.isSymbolicLink() || !metadata.isDirectory()) {
		throw storageCorruption(`${label} must be a real directory.`);
	}
	if ((metadata.mode & 0o077n) !== 0n) {
		throw storageCorruption(`${label} must not be accessible by group or other users.`);
	}
	const uid = currentUid();
	if (uid !== null && metadata.uid !== uid) {
		throw storageCorruption(`${label} must be owned by the current user.`);
	}
}

async function ensurePrivateDirectory(path: string, label: string, recursive = false) {
	let created = false;
	try {
		if (recursive) {
			created = (await mkdir(path, { recursive: true, mode: 0o700 })) !== undefined;
		} else {
			await mkdir(path, { mode: 0o700 });
			created = true;
		}
	} catch (error) {
		if (errorCode(error) !== 'EEXIST') throw error;
	}
	await assertPrivateDirectory(path, label);
	if (created) await directorySync(dirname(path));
}

function canonicalScope(scope: MarketQualityReplayHeadScopeV1) {
	return parseMarketQualityReplayHeadScopeHeadersV1(
		buildMarketQualityReplayHeadScopeHeadersV1(scope),
	);
}

function scopeEquals(left: MarketQualityReplayHeadScopeV1, right: MarketQualityReplayHeadScopeV1) {
	return left.storeId === right.storeId
		&& left.environmentId === right.environmentId
		&& left.namespaceId === right.namespaceId
		&& left.ledgerId === right.ledgerId
		&& left.deploymentId === right.deploymentId;
}

function scopeKey(scope: MarketQualityReplayHeadScopeV1) {
	return createHash('sha256').update(JSON.stringify([
		scope.storeId,
		scope.environmentId,
		scope.namespaceId,
		scope.ledgerId,
		scope.deploymentId,
	]), 'utf8').digest('hex');
}

function canonicalIdentityKeyId(value: unknown, label: string) {
	if (typeof value !== 'string') throw new Error(`${label} must be a string.`);
	const keyId = value.trim();
	if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/.test(keyId)) {
		throw new Error(`${label} is invalid.`);
	}
	return keyId;
}

function canonicalIdentityAddress(value: unknown, label: string) {
	if (typeof value !== 'string'
		|| !isAddress(value, { strict: true })
		|| isAddressEqual(value, zeroAddress)) {
		throw new Error(`${label} is invalid.`);
	}
	return getAddress(value);
}

function canonicalScopeConfiguration(
	configuration: MarketQualityReplayHeadFileServiceV1ScopeConfiguration,
): CanonicalScopeConfiguration {
	const scope = canonicalScope(configuration);
	const checkpointSigner: MarketQualityReplayCheckpointV1Signer = {
		keyId: canonicalIdentityKeyId(
			configuration.checkpointSigner.keyId,
			'Replay checkpoint signer key ID',
		),
		address: canonicalIdentityAddress(
			configuration.checkpointSigner.address,
			'Replay checkpoint signer address',
		),
	};
	const witness: MarketQualityReplayHeadReceiptV1Witness = {
		keyId: canonicalIdentityKeyId(configuration.witnessKeyId, 'Replay head witness key ID'),
		address: canonicalIdentityAddress(
			configuration.witnessAccount.address,
			'Replay head witness address',
		),
	};
	if (checkpointSigner.keyId === witness.keyId
		|| isAddressEqual(checkpointSigner.address, witness.address)) {
		throw new Error('Replay checkpoint signer and head witness must be separate identities.');
	}
	const expectedNamespaceId = deriveMarketQualityReplayHeadNamespaceIdV1({
		environmentId: scope.environmentId,
		ledgerId: scope.ledgerId,
		deploymentId: scope.deploymentId,
		checkpointSigner,
	});
	if (scope.namespaceId !== expectedNamespaceId) {
		throw new Error('Replay head service scope namespace does not match its checkpoint signer identity.');
	}
	return {
		scope,
		checkpointSigner,
		witness,
		witnessAccount: configuration.witnessAccount,
	};
}

function scopeDocument(configuration: CanonicalScopeConfiguration) {
	return `${JSON.stringify({
		schemaVersion: SCOPE_DOCUMENT_SCHEMA_VERSION,
		scope: configuration.scope,
		checkpointSigner: configuration.checkpointSigner,
		witness: configuration.witness,
	}, null, 2)}\n`;
}

function headDocumentText(document: HeadDocument) {
	return `${JSON.stringify(document, null, 2)}\n`;
}

async function directorySync(path: string) {
	const handle = await open(path, 'r');
	try {
		await handle.sync();
	} finally {
		await handle.close();
	}
}

type TemporaryFileWriter = (path: string, content: string) => Promise<void>;

async function writeSyncedTemporaryFile(path: string, content: string) {
	const handle = await open(path, 'wx', 0o600);
	try {
		await handle.writeFile(content, 'utf8');
		await handle.sync();
	} finally {
		await handle.close();
	}
}

async function removeTemporaryFileDurably(path: string, directory: string) {
	try {
		await unlink(path);
	} catch (error) {
		if (errorCode(error) === 'ENOENT') return;
		throw error;
	}
	await directorySync(directory);
}

async function rethrowAfterTemporaryCleanup(
	path: string,
	directory: string,
	operationError: unknown,
): Promise<never> {
	try {
		await removeTemporaryFileDurably(path, directory);
	} catch (cleanupError) {
		throw new AggregateError(
			[operationError, cleanupError],
			'Replay head temporary-file operation and durable cleanup both failed.',
		);
	}
	throw operationError;
}

async function readFileOrNull(path: string, maximumBytes: number) {
	let metadata;
	try {
		metadata = await lstat(path, { bigint: true });
	} catch (error) {
		if (errorCode(error) === 'ENOENT') return null;
		throw error;
	}
	if (metadata.isSymbolicLink() || !metadata.isFile()
		|| metadata.size > BigInt(maximumBytes)
		|| (metadata.mode & 0o077n) !== 0n
		|| metadata.nlink !== 1n) {
		throw storageCorruption(`Replay head service file is not a bounded regular file: ${path}`);
	}
	const uid = currentUid();
	if (uid !== null && metadata.uid !== uid) {
		throw storageCorruption(`Replay head service file is not owned by the current user: ${path}`);
	}
	try {
		return (await readBoundedStableRegularFile(
			path,
			maximumBytes,
			'Replay head service state file',
		)).toString('utf8');
	} catch (error) {
		throw storageCorruption(`Replay head service file changed or is unsafe: ${path}`, error);
	}
}

/**
 * Finish the only safe interrupted state of installImmutable: the destination
 * and its private `.pending-<uuid>` staging name still reference one inode.
 * Any other hard-link topology remains a fail-closed storage corruption.
 */
async function recoverInterruptedImmutableInstall(path: string) {
	let target;
	try {
		target = await lstat(path, { bigint: true });
	} catch (error) {
		if (errorCode(error) === 'ENOENT') return;
		throw error;
	}
	if (target.nlink === 1n) return;
	if (target.isSymbolicLink() || !target.isFile()
		|| target.nlink !== 2n
		|| target.size > BigInt(MAX_HEAD_DOCUMENT_BYTES)
		|| (target.mode & 0o077n) !== 0n) {
		throw storageCorruption(`Replay head immutable file has an unsafe interrupted install: ${path}`);
	}
	const uid = currentUid();
	if (uid !== null && target.uid !== uid) {
		throw storageCorruption(`Replay head immutable file is not owned by the current user: ${path}`);
	}

	const directory = resolve(path, '..');
	let matchingPendingPath: string | null = null;
	for (const entry of await readdir(directory)) {
		if (!PENDING_IMMUTABLE_FILE_PATTERN.test(entry)) continue;
		const pendingPath = join(directory, entry);
		let pending;
		try {
			pending = await lstat(pendingPath, { bigint: true });
		} catch (error) {
			if (errorCode(error) === 'ENOENT') continue;
			throw error;
		}
		if (pending.dev !== target.dev || pending.ino !== target.ino) continue;
		if (matchingPendingPath !== null
			|| pending.isSymbolicLink()
			|| !pending.isFile()
			|| pending.nlink !== 2n
			|| pending.size !== target.size
			|| (pending.mode & 0o077n) !== 0n
			|| (uid !== null && pending.uid !== uid)) {
			throw storageCorruption(`Replay head immutable file has an ambiguous interrupted install: ${path}`);
		}
		matchingPendingPath = pendingPath;
	}
	if (matchingPendingPath === null) {
		throw storageCorruption(`Replay head immutable file has an unexplained hard link: ${path}`);
	}
	await unlink(matchingPendingPath);
	await directorySync(directory);
	const recovered = await lstat(path, { bigint: true });
	if (recovered.dev !== target.dev || recovered.ino !== target.ino || recovered.nlink !== 1n) {
		throw storageCorruption(`Replay head immutable file recovery was not stable: ${path}`);
	}
}

async function readImmutableFileOrNull(path: string, maximumBytes: number) {
	await recoverInterruptedImmutableInstall(path);
	return readFileOrNull(path, maximumBytes);
}

/** Install immutable content without ever replacing an existing retained file. */
async function installImmutable(
	path: string,
	content: string,
	writeTemporaryFile: TemporaryFileWriter = writeSyncedTemporaryFile,
) {
	const existing = await readImmutableFileOrNull(path, MAX_HEAD_DOCUMENT_BYTES);
	if (existing !== null) {
		if (existing !== content) {
			throw new MarketQualityReplayHeadFileServiceV1Error(
				'idempotency-conflict',
				'Replay head checkpoint idempotency key is already bound to different canonical bytes.',
			);
		}
		return;
	}
	const directory = resolve(path, '..');
	const temporaryPath = join(directory, `.pending-${randomUUID()}`);
	try {
		await writeTemporaryFile(temporaryPath, content);
		// Persist the staging name before installing the final hard link. This
		// makes an interruption after link() recoverable rather than dependent on
		// a dirty directory entry surviving the crash.
		await directorySync(directory);
	} catch (error) {
		await rethrowAfterTemporaryCleanup(temporaryPath, directory, error);
	}
	try {
		await link(temporaryPath, path);
		await directorySync(directory);
	} catch (installError) {
		if (errorCode(installError) !== 'EEXIST') throw installError;
		const installed = await readImmutableFileOrNull(path, MAX_HEAD_DOCUMENT_BYTES);
		if (installed !== content) {
			throw new MarketQualityReplayHeadFileServiceV1Error(
				'idempotency-conflict',
				'Replay head checkpoint idempotency key is already bound to different canonical bytes.',
			);
		}
	} finally {
		try {
			await unlink(temporaryPath);
		} catch (error) {
			if (errorCode(error) !== 'ENOENT') throw error;
		}
		await directorySync(directory);
	}
}

class HeadCommitDurabilityUncertainError extends Error {
	constructor(cause: unknown) {
		super('Replay head rename succeeded but its directory sync failed.', { cause });
		this.name = 'HeadCommitDurabilityUncertainError';
	}
}

async function replaceHeadAtomically(
	path: string,
	content: string,
	syncDirectory: (path: string) => Promise<void>,
	writeTemporaryFile: TemporaryFileWriter = writeSyncedTemporaryFile,
) {
	const directory = resolve(path, '..');
	const temporaryPath = join(directory, `.head-${randomUUID()}.tmp`);
	try {
		await writeTemporaryFile(temporaryPath, content);
	} catch (error) {
		await rethrowAfterTemporaryCleanup(temporaryPath, directory, error);
	}
	try {
		await rename(temporaryPath, path);
	} catch (error) {
		await rethrowAfterTemporaryCleanup(temporaryPath, directory, error);
	}
	try {
		await syncDirectory(directory);
	} catch (error) {
		throw new HeadCommitDurabilityUncertainError(error);
	}
}

function canonicalCommittedAt(clock: () => bigint) {
	const value = clock();
	if (typeof value !== 'bigint' || value < 1n || value > UINT64_MAX) {
		throw new Error('Replay head service clock must return a positive uint64 Unix timestamp.');
	}
	return value;
}

function receiptCheckpointId(receipt: MarketQualityReplayHeadReceiptV1Envelope) {
	return receipt.message.checkpointId;
}

function receiptPreviousCheckpointId(receipt: MarketQualityReplayHeadReceiptV1Envelope) {
	return receipt.message.previousCheckpointId;
}

function zeroBytes32(value: string) {
	return value === `0x${'00'.repeat(32)}`;
}

function expectedTupleMatchesCurrent(
	request: ReturnType<typeof parseMarketQualityReplayHeadCasRequestV1>,
	current: StoredHead | null,
) {
	if (current === null) {
		return request.expected.revision === '0'
			&& zeroBytes32(request.expected.receiptId)
			&& zeroBytes32(request.expected.checkpointId);
	}
	return request.expected.revision === current.receipt.message.revision
		&& request.expected.receiptId === current.receipt.receiptId
		&& request.expected.checkpointId === current.receipt.message.checkpointId;
}

/**
 * A local reference implementation of the external replay-head service.
 *
 * CAS operations are linearizable only among callers sharing this instance.
 * Cross-process deployments must add an OS/database lock or use one process.
 */
export class MarketQualityReplayHeadFileServiceV1 {
	readonly rootDirectory: string;
	private readonly clock: () => bigint;
	private headDirectorySync: (path: string) => Promise<void> = directorySync;
	private temporaryFileWriter: TemporaryFileWriter = writeSyncedTemporaryFile;
	private readonly states = new Map<string, ScopeState>();
	private readonly locks = new Map<string, Promise<void>>();

	private constructor(rootDirectory: string, clock: () => bigint) {
		this.rootDirectory = rootDirectory;
		this.clock = clock;
	}

	static async open(options: MarketQualityReplayHeadFileServiceV1Options) {
		if (options.scopes.length === 0) throw new Error('Replay head service requires at least one scope.');
		const rootDirectory = resolve(options.rootDirectory);
		const service = new MarketQualityReplayHeadFileServiceV1(
			rootDirectory,
			options.clock ?? (() => BigInt(Math.floor(Date.now() / 1_000))),
		);
		await ensurePrivateDirectory(rootDirectory, 'Replay head service root directory', true);
		const scopesDirectory = join(rootDirectory, 'scopes');
		await ensurePrivateDirectory(scopesDirectory, 'Replay head service scopes directory');
		for (const supplied of options.scopes) {
			const configuration = canonicalScopeConfiguration(supplied);
			const key = scopeKey(configuration.scope);
			if (service.states.has(key)) throw new Error('Replay head service scope is configured more than once.');
			const directory = join(rootDirectory, 'scopes', key);
			const requestsDirectory = join(directory, 'requests');
			const receiptsDirectory = join(directory, 'receipts');
			await ensurePrivateDirectory(directory, 'Replay head service scope directory');
			await ensurePrivateDirectory(requestsDirectory, 'Replay head service request directory');
			await ensurePrivateDirectory(receiptsDirectory, 'Replay head service receipt directory');
			await installImmutable(
				join(directory, 'scope.json'),
				scopeDocument(configuration),
				service.temporaryFileWriter,
			);
			const state: ScopeState = {
				configuration,
				key,
				requestsDirectory,
				receiptsDirectory,
				headPath: join(directory, 'head.json'),
				head: null,
				failStopError: null,
			};
			service.states.set(key, state);
			state.head = await service.recoverHead(state);
			if (state.head !== null) await service.retainCommittedEntry(state, state.head);
		}
		return service;
	}

	/** Read the authenticated current head for one exact five-field scope. */
	async getCurrentHead(scope: MarketQualityReplayHeadScopeV1) {
		const state = this.stateForScope(canonicalScope(scope));
		return this.withScopeLock(state, async () => {
			this.assertAvailable(state);
			return state.head === null
				? null
				: parseMarketQualityReplayHeadReceiptV1(state.head.receiptText);
		});
	}

	/** Validate, witness-sign, durably install and retain one canonical CAS request. */
	async compareAndSet(
		input: string | Uint8Array,
		scopeHeaders: MarketQualityReplayHeadScopeHeaderSourceV1,
	): Promise<MarketQualityReplayHeadFileServiceV1CasResult> {
		const request = parseMarketQualityReplayHeadCasRequestV1(input);
		const canonicalRequest = serializeMarketQualityReplayHeadCasRequestV1(request);
		const requestScope = canonicalScope(request);
		let headerScope: MarketQualityReplayHeadScopeV1;
		try {
			headerScope = parseMarketQualityReplayHeadScopeHeadersV1(scopeHeaders);
		} catch (error) {
			throw new MarketQualityReplayHeadFileServiceV1Error(
				'invalid-request',
				'Replay head scope headers are invalid.',
				{ cause: error },
			);
		}
		if (!scopeEquals(headerScope, requestScope)) {
			throw new MarketQualityReplayHeadFileServiceV1Error(
				'invalid-request',
				'Replay head scope headers do not match the canonical request scope.',
			);
		}
		const canonicalScopeHeaders = buildMarketQualityReplayHeadScopeHeadersV1(headerScope);
		const state = this.stateForScope(requestScope);
		return this.withScopeLock(state, async () => {
			this.assertAvailable(state);
			const current = state.head;
			// A failed post-commit retention write must be repaired before any
			// successor can replace the self-contained atomic head document.
			if (current !== null) await this.retainCommittedEntry(state, current);
			if (current !== null && receiptCheckpointId(current.receipt) === request.candidate.checkpointId) {
				if (current.canonicalRequest !== canonicalRequest) throw this.idempotencyConflict();
				return this.result(current.receiptText, true);
			}

			const retained = await this.readRetainedEntry(state, request.candidate.checkpointId);
			if (retained !== null) {
				if (retained.canonicalRequest !== canonicalRequest) throw this.idempotencyConflict();
				return this.result(retained.receiptText, true);
			}
			if (!expectedTupleMatchesCurrent(request, current)) {
				throw new MarketQualityReplayHeadFileServiceV1Error(
					'cas-rejected',
					'Replay head compare-and-set expectation does not match the current head.',
				);
			}
			if (current !== null
				&& BigInt(current.receipt.message.revision) >= BigInt(MAX_RECOVERY_CHAIN_ENTRIES)) {
				throw new MarketQualityReplayHeadFileServiceV1Error(
					'invalid-request',
					'Replay head recovery-chain capacity is exhausted; refusing an unrecoverable successor.',
				);
			}

			const committedAt = canonicalCommittedAt(this.clock);
			let validated;
			try {
				validated = await validateMarketQualityReplayHeadCasRequestForServiceV1(
					canonicalRequest,
					{
						...state.configuration.scope,
						scopeHeaders: canonicalScopeHeaders,
						checkpointSigner: state.configuration.checkpointSigner,
						witness: state.configuration.witness,
						currentReceipt: current?.receipt ?? null,
						committedAt,
					},
				);
			} catch (error) {
				throw new MarketQualityReplayHeadFileServiceV1Error(
					'invalid-request',
					'Replay head compare-and-set request is invalid.',
					{ cause: error },
				);
			}
			const receipt = await signMarketQualityReplayHeadReceiptV1(validated.receiptMessage, {
				keyId: state.configuration.witness.keyId,
				account: state.configuration.witnessAccount,
				checkpointSigner: state.configuration.checkpointSigner,
			});
			const receiptText = serializeMarketQualityReplayHeadReceiptV1(receipt);
			const headDocument: HeadDocument = {
				schemaVersion: HEAD_DOCUMENT_SCHEMA_VERSION,
				scope: state.configuration.scope,
				canonicalRequest,
				receipt,
			};
			const committedHead = { canonicalRequest, receiptText, receipt };
			try {
				await replaceHeadAtomically(
					state.headPath,
					headDocumentText(headDocument),
					this.headDirectorySync,
					this.temporaryFileWriter,
				);
			} catch (error) {
				if (!(error instanceof HeadCommitDurabilityUncertainError)) throw error;
				// rename() made the new head visible, but durability across a crash is
				// uncertain. Keep the visible head in memory only for diagnosis and
				// fail-stop every read/write until a restart authenticates disk state.
				state.head = committedHead;
				state.failStopError = storageCorruption(
					'Replay head commit durability is uncertain; restart is required before serving this scope.',
					error,
				);
				throw state.failStopError;
			}
			state.head = committedHead;
			// head.json is the atomic commit record. Retention is an append-only
			// recovery index and cannot be made atomic with that rename. Once the
			// head is committed, never report the CAS as failed merely because the
			// index write was interrupted: the next CAS (or restart) repairs it
			// before any successor is allowed to commit.
			try {
				await this.retainCommittedEntry(state, state.head);
			} catch {
				// Deliberately return the authenticated committed receipt. A later
				// operation must repair successfully or fail closed before advancing.
			}
			return this.result(receiptText, false);
		});
	}

	private result(receiptText: string, idempotent: boolean): MarketQualityReplayHeadFileServiceV1CasResult {
		return {
			schemaVersion: MARKET_QUALITY_REPLAY_HEAD_FILE_SERVICE_V1_SCHEMA_VERSION,
			idempotent,
			receipt: parseMarketQualityReplayHeadReceiptV1(receiptText),
		};
	}

	private assertAvailable(state: ScopeState) {
		if (state.failStopError !== null) throw state.failStopError;
	}

	private stateForScope(scope: MarketQualityReplayHeadScopeV1) {
		const state = this.states.get(scopeKey(scope));
		if (state === undefined || !scopeEquals(state.configuration.scope, scope)) {
			throw new MarketQualityReplayHeadFileServiceV1Error(
				'unknown-scope',
				'Replay head service scope is not configured.',
			);
		}
		return state;
	}

	private idempotencyConflict() {
		return new MarketQualityReplayHeadFileServiceV1Error(
			'idempotency-conflict',
			'Replay head checkpoint idempotency key is already bound to different canonical request bytes.',
		);
	}

	private requestPath(state: ScopeState, checkpointId: string) {
		return join(state.requestsDirectory, `${checkpointId}.json`);
	}

	private receiptPath(state: ScopeState, checkpointId: string) {
		return join(state.receiptsDirectory, `${checkpointId}.json`);
	}

	private async retainCommittedEntry(state: ScopeState, head: StoredHead) {
		const checkpointId = receiptCheckpointId(head.receipt);
		await installImmutable(
			this.requestPath(state, checkpointId),
			head.canonicalRequest,
			this.temporaryFileWriter,
		);
		await installImmutable(
			this.receiptPath(state, checkpointId),
			head.receiptText,
			this.temporaryFileWriter,
		);
	}

	private async readRetainedEntry(state: ScopeState, checkpointId: string): Promise<StoredHead | null> {
		const canonicalRequest = await readImmutableFileOrNull(
			this.requestPath(state, checkpointId),
			MAX_HEAD_DOCUMENT_BYTES,
		);
		const receiptText = await readImmutableFileOrNull(
			this.receiptPath(state, checkpointId),
			MAX_HEAD_DOCUMENT_BYTES,
		);
		if (canonicalRequest === null && receiptText === null) return null;
		if (canonicalRequest === null || receiptText === null) {
			throw storageCorruption('Replay head retained request/receipt pair is incomplete.');
		}
		let request;
		let receipt;
		try {
			request = parseMarketQualityReplayHeadCasRequestV1(canonicalRequest);
			receipt = await verifyMarketQualityReplayHeadReceiptAuthenticityV1(receiptText, {
				...state.configuration.scope,
				checkpointSigner: state.configuration.checkpointSigner,
				witness: state.configuration.witness,
			});
		} catch (error) {
			throw storageCorruption('Replay head retained request/receipt pair is invalid.', error);
		}
		if (request.candidate.checkpointId !== checkpointId
			|| receiptCheckpointId(receipt) !== checkpointId) {
			throw storageCorruption('Replay head retained request/receipt checkpoint identity is inconsistent.');
		}
		return {
			canonicalRequest,
			receiptText: serializeMarketQualityReplayHeadReceiptV1(receipt),
			receipt,
		};
	}

	private async recoverHead(state: ScopeState): Promise<StoredHead | null> {
		const text = await readFileOrNull(state.headPath, MAX_HEAD_DOCUMENT_BYTES);
		if (text === null) return null;
		let parsed: unknown;
		try {
			parsed = JSON.parse(text) as unknown;
		} catch (error) {
			throw storageCorruption('Replay head document is not valid JSON.', error);
		}
		const root = object(parsed, 'Replay head document');
		exactKeys(root, ['schemaVersion', 'scope', 'canonicalRequest', 'receipt'], 'Replay head document');
		if (root.schemaVersion !== HEAD_DOCUMENT_SCHEMA_VERSION || typeof root.canonicalRequest !== 'string') {
			throw storageCorruption('Replay head document identity is invalid.');
		}
		let documentScope;
		let request;
		let receipt;
		try {
			documentScope = canonicalScope(object(root.scope, 'Replay head document scope') as unknown as MarketQualityReplayHeadScopeV1);
			request = parseMarketQualityReplayHeadCasRequestV1(root.canonicalRequest);
			receipt = parseMarketQualityReplayHeadReceiptV1(
				`${JSON.stringify(root.receipt, null, 2)}\n`,
			);
		} catch (error) {
			throw storageCorruption('Replay head document has invalid canonical content.', error);
		}
		const canonicalDocument = headDocumentText({
			schemaVersion: HEAD_DOCUMENT_SCHEMA_VERSION,
			scope: documentScope,
			canonicalRequest: root.canonicalRequest,
			receipt,
		});
		if (canonicalDocument !== text || !scopeEquals(documentScope, state.configuration.scope)
			|| !scopeEquals(canonicalScope(request), state.configuration.scope)
			|| request.candidate.checkpointId !== receiptCheckpointId(receipt)) {
			throw storageCorruption('Replay head document is not canonical or does not match its configured scope.');
		}

		const head: StoredHead = {
			canonicalRequest: root.canonicalRequest,
			receiptText: serializeMarketQualityReplayHeadReceiptV1(receipt),
			receipt,
		};
		const reverseChain = [head];
		const seenCheckpointIds = new Set([receiptCheckpointId(receipt)]);
		let previousCheckpointId = receiptPreviousCheckpointId(receipt);
		while (!zeroBytes32(previousCheckpointId)) {
			if (reverseChain.length >= MAX_RECOVERY_CHAIN_ENTRIES
				|| seenCheckpointIds.has(previousCheckpointId)) {
				throw storageCorruption('Replay head retained chain is cyclic or exceeds its recovery bound.');
			}
			const previous = await this.readRetainedEntry(state, previousCheckpointId);
			if (previous === null) {
				throw storageCorruption('Replay head predecessor receipt is missing.');
			}
			reverseChain.push(previous);
			seenCheckpointIds.add(previousCheckpointId);
			previousCheckpointId = receiptPreviousCheckpointId(previous.receipt);
		}
		try {
			let previousReceipt: MarketQualityReplayHeadReceiptV1Envelope | null = null;
			for (const entry of reverseChain.reverse()) {
				const validated = await validateMarketQualityReplayHeadCasRequestForServiceV1(
					entry.canonicalRequest,
					{
						...state.configuration.scope,
						scopeHeaders: buildMarketQualityReplayHeadScopeHeadersV1(state.configuration.scope),
						checkpointSigner: state.configuration.checkpointSigner,
						witness: state.configuration.witness,
						currentReceipt: previousReceipt,
						committedAt: BigInt(entry.receipt.message.committedAt),
					},
				);
				await verifyMarketQualityReplayHeadReceiptV1(
					entry.receiptText,
					{
						...state.configuration.scope,
						checkpointSigner: state.configuration.checkpointSigner,
						witness: state.configuration.witness,
						checkpoint: validated.checkpoint,
						previousReceipt,
					},
				);
				previousReceipt = entry.receipt;
			}
		} catch (error) {
			throw storageCorruption('Replay head document failed authenticated recovery validation.', error);
		}
		return head;
	}

	private async withScopeLock<T>(state: ScopeState, operation: () => Promise<T>): Promise<T> {
		const previous = this.locks.get(state.key) ?? Promise.resolve();
		let release: () => void = () => {};
		const gate = new Promise<void>((resolveGate) => {
			release = resolveGate;
		});
		const tail = previous.then(() => gate);
		this.locks.set(state.key, tail);
		await previous;
		try {
			return await operation();
		} finally {
			release();
			if (this.locks.get(state.key) === tail) this.locks.delete(state.key);
		}
	}
}
