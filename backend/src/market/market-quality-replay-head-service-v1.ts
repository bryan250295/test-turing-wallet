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
import {
	buildMarketQualityReplayHeadScopeHeadersV1,
	parseMarketQualityReplayHeadCasRequestV1,
	validateMarketQualityReplayHeadCasRequestForServiceV1,
	type MarketQualityReplayHeadScopeHeaderSourceV1,
	type MarketQualityReplayHeadScopeV1,
} from '../../scripts/publish-market-quality-replay-head-v1';
import { readBoundedStableRegularFile } from '../../scripts/verify-market-quality-replay-v2';
import {
	MARKET_QUALITY_REPLAY_HEAD_MAX_CHAIN_ENTRIES_V1,
	canonicalizeMarketQualityReplayHeadScopeConfigurationV1,
	canonicalizeMarketQualityReplayHeadScopeV1,
	executeMarketQualityReplayHeadCasV1,
	marketQualityReplayHeadScopesEqualV1,
	parseMarketQualityReplayHeadCasInvocationV1,
	type CanonicalMarketQualityReplayHeadScopeConfigurationV1,
	type MarketQualityReplayHeadStoredEntryV1,
} from './market-quality-replay-head-engine-v1';
import {
	parseMarketQualityReplayHeadReceiptV1,
	serializeMarketQualityReplayHeadReceiptV1,
	verifyMarketQualityReplayHeadReceiptAuthenticityV1,
	verifyMarketQualityReplayHeadReceiptV1,
	type MarketQualityReplayHeadReceiptV1Envelope,
} from './market-quality-replay-head-receipt-v1';
import {
	MarketQualityReplayHeadServiceV1Error,
	type MarketQualityReplayHeadServiceV1,
	type MarketQualityReplayHeadServiceV1CasResult,
	type MarketQualityReplayHeadServiceV1ErrorCode,
	type MarketQualityReplayHeadServiceV1ScopeConfiguration,
} from './market-quality-replay-head-service-contract-v1';

export {
	MarketQualityReplayHeadServiceV1Error as MarketQualityReplayHeadFileServiceV1Error,
} from './market-quality-replay-head-service-contract-v1';
export type MarketQualityReplayHeadFileServiceV1ErrorCode =
	MarketQualityReplayHeadServiceV1ErrorCode;
export type MarketQualityReplayHeadFileServiceV1ScopeConfiguration =
	MarketQualityReplayHeadServiceV1ScopeConfiguration;

export const MARKET_QUALITY_REPLAY_HEAD_FILE_SERVICE_V1_SCHEMA_VERSION =
	'market-quality-replay-head-file-service-v1' as const;

const HEAD_DOCUMENT_SCHEMA_VERSION = 'market-quality-replay-head-file-service-head-v1' as const;
const SCOPE_DOCUMENT_SCHEMA_VERSION = 'market-quality-replay-head-file-service-scope-v1' as const;
const MAX_HEAD_DOCUMENT_BYTES = 256 * 1024;
const PENDING_IMMUTABLE_FILE_PATTERN = /^\.pending-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type JsonObject = Record<string, unknown>;

export interface MarketQualityReplayHeadFileServiceV1Options {
	rootDirectory: string;
	scopes: readonly MarketQualityReplayHeadServiceV1ScopeConfiguration[];
	/** Unix seconds. Production callers should use a trusted service clock where required. */
	clock?: () => bigint;
}

export interface MarketQualityReplayHeadFileServiceV1CasResult
	extends MarketQualityReplayHeadServiceV1CasResult {
	schemaVersion: typeof MARKET_QUALITY_REPLAY_HEAD_FILE_SERVICE_V1_SCHEMA_VERSION;
}

interface ScopeState {
	configuration: CanonicalMarketQualityReplayHeadScopeConfigurationV1;
	key: string;
	requestsDirectory: string;
	receiptsDirectory: string;
	headPath: string;
	head: MarketQualityReplayHeadStoredEntryV1 | null;
	failStopError: MarketQualityReplayHeadServiceV1Error | null;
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
	return new MarketQualityReplayHeadServiceV1Error(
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

function scopeKey(scope: MarketQualityReplayHeadScopeV1) {
	return createHash('sha256').update(JSON.stringify([
		scope.storeId,
		scope.environmentId,
		scope.namespaceId,
		scope.ledgerId,
		scope.deploymentId,
	]), 'utf8').digest('hex');
}

function scopeDocument(configuration: CanonicalMarketQualityReplayHeadScopeConfigurationV1) {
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
			throw new MarketQualityReplayHeadServiceV1Error(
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
			throw new MarketQualityReplayHeadServiceV1Error(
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

function receiptCheckpointId(receipt: MarketQualityReplayHeadReceiptV1Envelope) {
	return receipt.message.checkpointId;
}

function receiptPreviousCheckpointId(receipt: MarketQualityReplayHeadReceiptV1Envelope) {
	return receipt.message.previousCheckpointId;
}

function zeroBytes32(value: string) {
	return value === `0x${'00'.repeat(32)}`;
}

/**
 * A local reference implementation of the external replay-head service.
 *
 * CAS operations are linearizable only among callers sharing this instance.
 * Cross-process deployments must add an OS/database lock or use one process.
 */
export class MarketQualityReplayHeadFileServiceV1 implements MarketQualityReplayHeadServiceV1 {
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
			const configuration = canonicalizeMarketQualityReplayHeadScopeConfigurationV1(supplied);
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
		const state = this.stateForScope(canonicalizeMarketQualityReplayHeadScopeV1(scope));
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
		const invocation = parseMarketQualityReplayHeadCasInvocationV1(input, scopeHeaders);
		const state = this.stateForScope(invocation.scope);
		return this.withScopeLock(state, async () => {
			this.assertAvailable(state);
			const current = state.head;
			// A failed post-commit retention write must be repaired before any
			// successor can replace the self-contained atomic head document.
			if (current !== null) await this.retainCommittedEntry(state, current);
			const transition = await executeMarketQualityReplayHeadCasV1({
				invocation,
				configuration: state.configuration,
				current,
				readRetainedEntry: (checkpointId) => this.readRetainedEntry(state, checkpointId),
				clock: this.clock,
				commit: async (committedHead) => {
					const headDocument: HeadDocument = {
						schemaVersion: HEAD_DOCUMENT_SCHEMA_VERSION,
						scope: state.configuration.scope,
						canonicalRequest: committedHead.canonicalRequest,
						receipt: committedHead.receipt,
					};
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
				},
			});
			if (transition.idempotent) {
				return this.result(transition.entry.receiptText, true);
			}
			state.head = transition.entry;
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
			return this.result(transition.entry.receiptText, false);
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
		if (state === undefined
			|| !marketQualityReplayHeadScopesEqualV1(state.configuration.scope, scope)) {
			throw new MarketQualityReplayHeadServiceV1Error(
				'unknown-scope',
				'Replay head service scope is not configured.',
			);
		}
		return state;
	}

	private requestPath(state: ScopeState, checkpointId: string) {
		return join(state.requestsDirectory, `${checkpointId}.json`);
	}

	private receiptPath(state: ScopeState, checkpointId: string) {
		return join(state.receiptsDirectory, `${checkpointId}.json`);
	}

	private async retainCommittedEntry(
		state: ScopeState,
		head: MarketQualityReplayHeadStoredEntryV1,
	) {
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

	private async readRetainedEntry(
		state: ScopeState,
		checkpointId: string,
	): Promise<MarketQualityReplayHeadStoredEntryV1 | null> {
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

	private async recoverHead(
		state: ScopeState,
	): Promise<MarketQualityReplayHeadStoredEntryV1 | null> {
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
			documentScope = canonicalizeMarketQualityReplayHeadScopeV1(
				object(root.scope, 'Replay head document scope') as unknown as MarketQualityReplayHeadScopeV1,
			);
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
		if (canonicalDocument !== text
			|| !marketQualityReplayHeadScopesEqualV1(documentScope, state.configuration.scope)
			|| !marketQualityReplayHeadScopesEqualV1(
				canonicalizeMarketQualityReplayHeadScopeV1(request),
				state.configuration.scope,
			)
			|| request.candidate.checkpointId !== receiptCheckpointId(receipt)) {
			throw storageCorruption('Replay head document is not canonical or does not match its configured scope.');
		}

		const head: MarketQualityReplayHeadStoredEntryV1 = {
			canonicalRequest: root.canonicalRequest,
			receiptText: serializeMarketQualityReplayHeadReceiptV1(receipt),
			receipt,
		};
		const reverseChain = [head];
		const seenCheckpointIds = new Set([receiptCheckpointId(receipt)]);
		let previousCheckpointId = receiptPreviousCheckpointId(receipt);
		while (!zeroBytes32(previousCheckpointId)) {
			if (reverseChain.length >= MARKET_QUALITY_REPLAY_HEAD_MAX_CHAIN_ENTRIES_V1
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
