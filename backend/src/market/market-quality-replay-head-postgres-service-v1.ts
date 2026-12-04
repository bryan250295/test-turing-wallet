import { isAddress, isAddressEqual } from 'viem';
import {
	buildMarketQualityReplayHeadScopeHeadersV1,
	parseMarketQualityReplayHeadCasRequestV1,
	serializeMarketQualityReplayHeadCasRequestV1,
	validateMarketQualityReplayHeadCasRequestForServiceV1,
	type MarketQualityReplayHeadScopeHeaderSourceV1,
	type MarketQualityReplayHeadScopeV1,
} from '../../scripts/publish-market-quality-replay-head-v1';
import {
	canonicalizeMarketQualityReplayHeadScopeConfigurationV1,
	canonicalizeMarketQualityReplayHeadScopeV1,
	executeMarketQualityReplayHeadCasV1,
	marketQualityReplayHeadScopesEqualV1,
	MARKET_QUALITY_REPLAY_HEAD_MAX_CHAIN_ENTRIES_V1,
	parseMarketQualityReplayHeadCasInvocationV1,
	type CanonicalMarketQualityReplayHeadScopeConfigurationV1,
	type MarketQualityReplayHeadStoredEntryV1,
} from './market-quality-replay-head-engine-v1';
import {
	serializeMarketQualityReplayHeadReceiptV1,
	verifyMarketQualityReplayHeadReceiptAuthenticityV1,
	verifyMarketQualityReplayHeadReceiptV1,
	type MarketQualityReplayHeadReceiptV1Envelope,
} from './market-quality-replay-head-receipt-v1';
import {
	MarketQualityReplayHeadServiceV1Error,
	type MarketQualityReplayHeadServiceV1,
	type MarketQualityReplayHeadServiceV1CasResult,
	type MarketQualityReplayHeadServiceV1ScopeConfiguration,
} from './market-quality-replay-head-service-contract-v1';

export const MARKET_QUALITY_REPLAY_HEAD_POSTGRES_SERVICE_V1_SCHEMA_VERSION =
	'market-quality-replay-head-postgres-service-v1' as const;

const DEFAULT_MAX_TRANSACTION_ATTEMPTS = 3;
const MAX_TRANSACTION_DURATION_MILLISECONDS = 2_147_483_647;
const SIMPLE_POSTGRES_ROLE_PATTERN = /^[a-z_][a-z0-9_]{0,62}$/;

/** PrismaClient-compatible seam for interactive PostgreSQL transactions. */
export interface MarketQualityReplayHeadPostgresTransactionV1 {
	$queryRaw<T>(query: TemplateStringsArray, ...values: unknown[]): Promise<T>;
}

export interface MarketQualityReplayHeadPostgresClientV1 {
	$transaction<T>(
		operation: (transaction: MarketQualityReplayHeadPostgresTransactionV1) => Promise<T>,
		options: { isolationLevel: 'Serializable'; maxWait: number; timeout: number },
	): Promise<T>;
}

export interface MarketQualityReplayHeadPostgresServiceV1Options {
	client: MarketQualityReplayHeadPostgresClientV1;
	scopes: readonly MarketQualityReplayHeadServiceV1ScopeConfiguration[];
	/** Immutable PostgreSQL login role shared by this witness process and its configured scopes. */
	runtimeRole: string;
	/** Unix seconds. Production callers should use a trusted service clock where required. */
	clock?: () => bigint;
	maxTransactionAttempts?: number;
	transactionMaxWaitMilliseconds?: number;
	transactionTimeoutMilliseconds?: number;
}

export interface MarketQualityReplayHeadPostgresServiceV1CasResult
	extends MarketQualityReplayHeadServiceV1CasResult {
	schemaVersion: typeof MARKET_QUALITY_REPLAY_HEAD_POSTGRES_SERVICE_V1_SCHEMA_VERSION;
}

interface ScopeRow {
	id: string;
	runtimeRole: string;
	sessionUser: string;
	storeId: string;
	environmentId: string;
	namespaceId: string;
	ledgerId: string;
	deploymentId: string;
	checkpointSignerKeyId: string;
	checkpointSignerAddress: string;
	witnessKeyId: string;
	witnessAddress: string;
}

interface ReceiptRow {
	receiptId: string;
	scopeId: string;
	revision: unknown;
	checkpointId: string;
	previousReceiptId: string;
	previousCheckpointId: string;
	committedAt: unknown;
	canonicalRequest: string;
	canonicalReceipt: string;
}

interface AppendedReceiptRow {
	insertedReceiptId: string;
	insertedRevision: unknown;
}

class LocalOperationFailure extends Error {
	readonly original: unknown;

	constructor(original: unknown) {
		super('Replay head local operation failed.', { cause: original });
		this.name = 'LocalOperationFailure';
		this.original = original;
	}
}

class DatabaseOperationFailure extends Error {
	readonly original: unknown;

	constructor(original: unknown) {
		super('Replay head database operation failed.', { cause: original });
		this.name = 'DatabaseOperationFailure';
		this.original = original;
	}
}

function storageCorruption(message: string, cause?: unknown) {
	return new MarketQualityReplayHeadServiceV1Error(
		'storage-corruption',
		message,
		cause === undefined ? undefined : { cause },
	);
}

function storageUnavailable(message: string, cause?: unknown) {
	return new MarketQualityReplayHeadServiceV1Error(
		'storage-unavailable',
		message,
		cause === undefined ? undefined : { cause },
	);
}

function databaseFailure(error: unknown) {
	const codes = nestedErrorCodes(error);
	if (codes.has('P0001')) {
		return new MarketQualityReplayHeadServiceV1Error(
			'cas-rejected',
			'Replay head PostgreSQL compare-and-set expectation was rejected.',
			{ cause: error },
		);
	}
	if (codes.has('P0002')) {
		return new MarketQualityReplayHeadServiceV1Error(
			'unknown-scope',
			'Replay head PostgreSQL scope is not configured.',
			{ cause: error },
		);
	}
	if (codes.has('23514') || codes.has('22023')) {
		return storageCorruption(
			'Replay head PostgreSQL rejected inconsistent canonical evidence.',
			error,
		);
	}
	if (codes.has('23505')) {
		return storageCorruption(
			'Replay head PostgreSQL rejected a duplicate immutable identity.',
			error,
		);
	}
	return storageUnavailable(
		'Replay head PostgreSQL transaction is unavailable.',
		error,
	);
}

function assertTransactionDuration(value: number, label: string) {
	if (!Number.isSafeInteger(value)
		|| value < 1
		|| value > MAX_TRANSACTION_DURATION_MILLISECONDS) {
		throw new Error(
			`Replay head PostgreSQL ${label} must be an integer between 1 and ${MAX_TRANSACTION_DURATION_MILLISECONDS} milliseconds.`,
		);
	}
}

function scopeKey(scope: MarketQualityReplayHeadScopeV1) {
	return JSON.stringify([
		scope.storeId,
		scope.environmentId,
		scope.namespaceId,
		scope.ledgerId,
		scope.deploymentId,
	]);
}

function databaseDecimal(value: unknown, label: string) {
	let text: string;
	if (typeof value === 'string') text = value;
	else if (typeof value === 'bigint') text = value.toString();
	else if (typeof value === 'number' && Number.isSafeInteger(value)) text = String(value);
	else if (value !== null && typeof value === 'object' && 'toString' in value) text = String(value);
	else throw storageCorruption(`${label} is not a canonical database integer.`);
	if (!/^(0|[1-9][0-9]*)$/.test(text)) {
		throw storageCorruption(`${label} is not a canonical database integer.`);
	}
	return text;
}

function nestedErrorCodes(error: unknown) {
	const codes = new Set<string>();
	const pending: unknown[] = [error];
	const visited = new Set<object>();
	while (pending.length > 0 && visited.size < 12) {
		const current = pending.shift();
		if (current === null || typeof current !== 'object' || visited.has(current)) continue;
		visited.add(current);
		const nested = current as Record<string, unknown>;
		for (const key of ['code', 'originalCode', 'sqlState'] as const) {
			if (typeof nested[key] === 'string') codes.add(nested[key]);
		}
		for (const key of ['cause', 'meta', 'error', 'original', 'driverAdapterError'] as const) {
			if (key in nested) pending.push(nested[key]);
		}
	}
	return codes;
}

function isRetryableTransactionError(error: unknown) {
	const codes = nestedErrorCodes(error);
	return codes.has('P2034') || codes.has('40001') || codes.has('40P01') || codes.has('23505');
}

function assertDatabaseScopeIdentity(
	row: ScopeRow,
	configuration: CanonicalMarketQualityReplayHeadScopeConfigurationV1,
	runtimeRole: string,
) {
	const rowScope = canonicalizeMarketQualityReplayHeadScopeV1(row as MarketQualityReplayHeadScopeV1);
	if (!marketQualityReplayHeadScopesEqualV1(rowScope, configuration.scope)
		|| row.runtimeRole !== runtimeRole
		|| row.sessionUser !== runtimeRole
		|| row.checkpointSignerKeyId !== configuration.checkpointSigner.keyId
		|| !isAddress(row.checkpointSignerAddress, { strict: true })
		|| !isAddressEqual(row.checkpointSignerAddress, configuration.checkpointSigner.address)
		|| row.witnessKeyId !== configuration.witness.keyId
		|| !isAddress(row.witnessAddress, { strict: true })
		|| !isAddressEqual(row.witnessAddress, configuration.witness.address)) {
		throw storageCorruption(
			'Replay head database scope identities do not match the configured trust identities.',
		);
	}
}

async function authenticateStoredChain(
	rows: readonly ReceiptRow[],
	configuration: CanonicalMarketQualityReplayHeadScopeConfigurationV1,
) {
	if (rows.length > MARKET_QUALITY_REPLAY_HEAD_MAX_CHAIN_ENTRIES_V1) {
		throw storageCorruption('Replay head retained chain exceeds its authenticated recovery bound.');
	}
	const authenticated: MarketQualityReplayHeadStoredEntryV1[] = [];
	let previousReceipt: MarketQualityReplayHeadReceiptV1Envelope | null = null;
	for (const [index, row] of rows.entries()) {
		try {
			const request = parseMarketQualityReplayHeadCasRequestV1(row.canonicalRequest);
			const canonicalRequest = serializeMarketQualityReplayHeadCasRequestV1(request);
			if (canonicalRequest !== row.canonicalRequest
				|| !marketQualityReplayHeadScopesEqualV1(
					canonicalizeMarketQualityReplayHeadScopeV1(request),
					configuration.scope,
				)
				|| request.candidate.checkpointId !== row.checkpointId) {
				throw new Error('Stored replay head request identity is inconsistent.');
			}
			const receipt = await verifyMarketQualityReplayHeadReceiptAuthenticityV1(
				row.canonicalReceipt,
				{
					...configuration.scope,
					checkpointSigner: configuration.checkpointSigner,
					witness: configuration.witness,
				},
			);
			if (serializeMarketQualityReplayHeadReceiptV1(receipt) !== row.canonicalReceipt
				|| receipt.receiptId !== row.receiptId
				|| receipt.message.revision !== databaseDecimal(row.revision, 'Stored receipt revision')
				|| receipt.message.checkpointId !== row.checkpointId
				|| receipt.message.previousReceiptId !== row.previousReceiptId
				|| receipt.message.previousCheckpointId !== row.previousCheckpointId
				|| receipt.message.committedAt !== databaseDecimal(row.committedAt, 'Stored receipt committedAt')
				|| BigInt(receipt.message.revision) !== BigInt(index + 1)) {
				throw new Error('Stored replay head receipt columns are inconsistent.');
			}
			const validated = await validateMarketQualityReplayHeadCasRequestForServiceV1(
				canonicalRequest,
				{
					...configuration.scope,
					scopeHeaders: buildMarketQualityReplayHeadScopeHeadersV1(configuration.scope),
					checkpointSigner: configuration.checkpointSigner,
					witness: configuration.witness,
					currentReceipt: previousReceipt,
					committedAt: BigInt(receipt.message.committedAt),
				},
			);
			await verifyMarketQualityReplayHeadReceiptV1(row.canonicalReceipt, {
				...configuration.scope,
				checkpointSigner: configuration.checkpointSigner,
				witness: configuration.witness,
				checkpoint: validated.checkpoint,
				previousReceipt,
			});
			authenticated.push({
				canonicalRequest,
				receiptText: row.canonicalReceipt,
				receipt,
			});
			previousReceipt = receipt;
		} catch (error) {
			if (error instanceof MarketQualityReplayHeadServiceV1Error) throw error;
			throw storageCorruption('Replay head database chain failed authenticated recovery validation.', error);
		}
	}
	return authenticated;
}

/**
 * PostgreSQL replay-head service. The restricted append function owns the row
 * lock and insert inside the same SERIALIZABLE transaction, so independent
 * processes share one CAS boundary without direct table-mutation privileges.
 */
export class MarketQualityReplayHeadPostgresServiceV1 implements MarketQualityReplayHeadServiceV1 {
	private readonly client: MarketQualityReplayHeadPostgresClientV1;
	private readonly runtimeRole: string;
	private readonly clock: () => bigint;
	private readonly maxTransactionAttempts: number;
	private readonly transactionMaxWaitMilliseconds: number;
	private readonly transactionTimeoutMilliseconds: number;
	private readonly states = new Map<string, CanonicalMarketQualityReplayHeadScopeConfigurationV1>();

	private constructor(options: MarketQualityReplayHeadPostgresServiceV1Options) {
		this.client = options.client;
		this.runtimeRole = options.runtimeRole;
		this.clock = options.clock ?? (() => BigInt(Math.floor(Date.now() / 1_000)));
		this.maxTransactionAttempts = options.maxTransactionAttempts ?? DEFAULT_MAX_TRANSACTION_ATTEMPTS;
		this.transactionMaxWaitMilliseconds = options.transactionMaxWaitMilliseconds ?? 5_000;
		this.transactionTimeoutMilliseconds = options.transactionTimeoutMilliseconds ?? 30_000;
		if (!Number.isSafeInteger(this.maxTransactionAttempts)
			|| this.maxTransactionAttempts < 1
			|| this.maxTransactionAttempts > 10) {
			throw new Error('Replay head PostgreSQL transaction attempts must be between 1 and 10.');
		}
		if (!SIMPLE_POSTGRES_ROLE_PATTERN.test(this.runtimeRole)) {
			throw new Error('Replay head PostgreSQL runtime role must be a simple lowercase identifier.');
		}
		assertTransactionDuration(
			this.transactionMaxWaitMilliseconds,
			'transaction max wait',
		);
		assertTransactionDuration(
			this.transactionTimeoutMilliseconds,
			'transaction timeout',
		);
	}

	static async open(options: MarketQualityReplayHeadPostgresServiceV1Options) {
		if (options.scopes.length === 0) throw new Error('Replay head service requires at least one scope.');
		const service = new MarketQualityReplayHeadPostgresServiceV1(options);
		for (const supplied of options.scopes) {
			const configuration = canonicalizeMarketQualityReplayHeadScopeConfigurationV1(supplied);
			const key = scopeKey(configuration.scope);
			if (service.states.has(key)) throw new Error('Replay head service scope is configured more than once.');
			service.states.set(key, configuration);
		}
		for (const configuration of service.states.values()) {
			await service.runTransaction(async (transaction) => {
				const scopeRow = await service.loadScopeRow(transaction, configuration);
				await authenticateStoredChain(
					await service.loadReceiptRows(transaction, scopeRow.id),
					configuration,
				);
			});
		}
		return service;
	}

	async getCurrentHead(scope: MarketQualityReplayHeadScopeV1) {
		const configuration = this.stateForScope(canonicalizeMarketQualityReplayHeadScopeV1(scope));
		return this.runTransaction(async (transaction) => {
			const scopeRow = await this.loadScopeRow(transaction, configuration);
			const chain = await authenticateStoredChain(
				await this.loadReceiptRows(transaction, scopeRow.id),
				configuration,
			);
			return chain.at(-1)?.receipt ?? null;
		});
	}

	async compareAndSet(
		input: string | Uint8Array,
		scopeHeaders: MarketQualityReplayHeadScopeHeaderSourceV1,
	): Promise<MarketQualityReplayHeadPostgresServiceV1CasResult> {
		const invocation = parseMarketQualityReplayHeadCasInvocationV1(input, scopeHeaders);
		const configuration = this.stateForScope(invocation.scope);
		return this.runTransaction(async (transaction) => {
			const scopeRow = await this.loadScopeRow(transaction, configuration);
			const chain = await authenticateStoredChain(
				await this.loadReceiptRows(transaction, scopeRow.id),
				configuration,
			);
			const current = chain.at(-1) ?? null;
			const retainedByCheckpointId = new Map<string, MarketQualityReplayHeadStoredEntryV1>(
				chain.map((entry) => [entry.receipt.message.checkpointId, entry]),
			);
			let result;
			try {
				result = await executeMarketQualityReplayHeadCasV1({
					invocation,
					configuration,
					current,
					readRetainedEntry: async (checkpointId) =>
						retainedByCheckpointId.get(checkpointId) ?? null,
					clock: this.clock,
					commit: async (entry) => {
						try {
							await this.appendReceipt(
								transaction,
								scopeRow.id,
								invocation.request.expected,
								entry,
							);
						} catch (error) {
							if (error instanceof MarketQualityReplayHeadServiceV1Error) throw error;
							throw new DatabaseOperationFailure(error);
						}
					},
				});
			} catch (error) {
				if (error instanceof MarketQualityReplayHeadServiceV1Error
					|| error instanceof DatabaseOperationFailure) throw error;
				throw new LocalOperationFailure(error);
			}
			return this.result(result.entry.receipt, result.idempotent);
		});
	}

	private result(
		receipt: MarketQualityReplayHeadReceiptV1Envelope,
		idempotent: boolean,
	): MarketQualityReplayHeadPostgresServiceV1CasResult {
		return {
			schemaVersion: MARKET_QUALITY_REPLAY_HEAD_POSTGRES_SERVICE_V1_SCHEMA_VERSION,
			idempotent,
			receipt,
		};
	}

	private stateForScope(scope: MarketQualityReplayHeadScopeV1) {
		const configuration = this.states.get(scopeKey(scope));
		if (configuration === undefined
			|| !marketQualityReplayHeadScopesEqualV1(configuration.scope, scope)) {
			throw new MarketQualityReplayHeadServiceV1Error(
				'unknown-scope',
				'Replay head service scope is not configured.',
			);
		}
		return configuration;
	}

	private async loadScopeRow(
		transaction: MarketQualityReplayHeadPostgresTransactionV1,
		configuration: CanonicalMarketQualityReplayHeadScopeConfigurationV1,
	) {
		const scope = configuration.scope;
		const rows = await transaction.$queryRaw<ScopeRow[]>`
			SELECT "id", "runtimeRole", SESSION_USER::text AS "sessionUser",
				"storeId", "environmentId", "namespaceId", "ledgerId", "deploymentId",
				"checkpointSignerKeyId", "checkpointSignerAddress", "witnessKeyId", "witnessAddress"
			FROM "public"."market_quality_replay_head_scopes"
			WHERE "storeId" = ${scope.storeId}
				AND "environmentId" = ${scope.environmentId}
				AND "namespaceId" = ${scope.namespaceId}
				AND "ledgerId" = ${scope.ledgerId}
				AND "deploymentId" = ${scope.deploymentId}
		`;
		if (rows.length === 0) {
			throw new MarketQualityReplayHeadServiceV1Error(
				'unknown-scope',
				'Replay head service scope is not provisioned in PostgreSQL.',
			);
		}
		if (rows.length !== 1) throw storageCorruption('Replay head database scope identity is ambiguous.');
		const row = rows[0]!;
		assertDatabaseScopeIdentity(row, configuration, this.runtimeRole);
		return row;
	}

	private async loadReceiptRows(
		transaction: MarketQualityReplayHeadPostgresTransactionV1,
		scopeId: string,
	) {
		return transaction.$queryRaw<ReceiptRow[]>`
			SELECT "receiptId", "scopeId", "revision", "checkpointId",
				"previousReceiptId", "previousCheckpointId", "committedAt",
				"canonicalRequest", "canonicalReceipt"
			FROM "public"."market_quality_replay_head_receipts"
			WHERE "scopeId" = ${scopeId}::uuid
			ORDER BY "revision" ASC
			LIMIT 100001
		`;
	}

	private async appendReceipt(
		transaction: MarketQualityReplayHeadPostgresTransactionV1,
		scopeId: string,
		expected: { revision: string; receiptId: string; checkpointId: string },
		entry: MarketQualityReplayHeadStoredEntryV1,
	) {
		const receipt = entry.receipt;
		const rows = await transaction.$queryRaw<AppendedReceiptRow[]>`
			SELECT "insertedReceiptId", "insertedRevision"
			FROM public.append_market_quality_replay_head_receipt(
				${scopeId}::uuid,
				${expected.revision}::numeric,
				${expected.receiptId},
				${expected.checkpointId},
				${receipt.receiptId},
				${receipt.message.revision}::numeric,
				${receipt.message.checkpointId},
				${receipt.message.previousReceiptId},
				${receipt.message.previousCheckpointId},
				${receipt.message.committedAt}::numeric,
				${entry.canonicalRequest},
				${entry.receiptText}
			)
		`;
		if (rows.length !== 1
			|| rows[0]!.insertedReceiptId !== receipt.receiptId
			|| databaseDecimal(rows[0]!.insertedRevision, 'Inserted receipt revision')
				!== receipt.message.revision) {
			throw storageCorruption('Replay head database append returned an inconsistent receipt.');
		}
	}

	private async runTransaction<T>(
		operation: (transaction: MarketQualityReplayHeadPostgresTransactionV1) => Promise<T>,
	) {
		for (let attempt = 1; attempt <= this.maxTransactionAttempts; attempt += 1) {
			try {
				return await this.client.$transaction(operation, {
					isolationLevel: 'Serializable',
					maxWait: this.transactionMaxWaitMilliseconds,
					timeout: this.transactionTimeoutMilliseconds,
				});
			} catch (error) {
				if (error instanceof MarketQualityReplayHeadServiceV1Error) throw error;
				if (error instanceof LocalOperationFailure) throw error.original;
				const databaseError = error instanceof DatabaseOperationFailure
					? error.original
					: error;
				if (isRetryableTransactionError(databaseError)
					&& attempt < this.maxTransactionAttempts) continue;
				throw databaseFailure(databaseError);
			}
		}
		throw new Error('Unreachable replay head transaction retry state.');
	}
}
