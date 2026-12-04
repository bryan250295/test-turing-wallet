import assert from 'node:assert/strict';
import test from 'node:test';
import { keccak256, stringToHex, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import type { PrismaClient } from '../../generated/prisma/client';
import {
	buildMarketQualityReplayHeadScopeHeadersV1,
	serializeMarketQualityReplayHeadCasRequestV1,
	type MarketQualityReplayHeadCasRequestV1,
	type MarketQualityReplayHeadScopeV1,
} from '../../scripts/publish-market-quality-replay-head-v1';
import {
	buildMarketQualityReplayCheckpointV1,
	signMarketQualityReplayCheckpointV1,
	type MarketQualityReplayCheckpointV1Envelope,
	type MarketQualityReplayCheckpointV1Signer,
} from './market-quality-replay-checkpoint-v1';
import {
	deriveMarketQualityReplayHeadNamespaceIdV1,
	type MarketQualityReplayHeadReceiptV1Envelope,
} from './market-quality-replay-head-receipt-v1';
import {
	MarketQualityReplayHeadPostgresServiceV1,
	type MarketQualityReplayHeadPostgresClientV1,
	type MarketQualityReplayHeadPostgresTransactionV1,
} from './market-quality-replay-head-postgres-service-v1';
import { MarketQualityReplayHeadServiceV1Error } from './market-quality-replay-head-service-contract-v1';

// Compile-time guard that the narrow test seam accepts the generated client.
function postgresClientSeam(client: PrismaClient): MarketQualityReplayHeadPostgresClientV1 {
	return client;
}
void postgresClientSeam;

// Public deterministic test keys only; never deploy them.
const CHECKPOINT_ACCOUNT = privateKeyToAccount(`0x${'81'.repeat(32)}`);
const WITNESS_ACCOUNT = privateKeyToAccount(`0x${'82'.repeat(32)}`);
const CHECKPOINT_SIGNER: MarketQualityReplayCheckpointV1Signer = {
	keyId: 'postgres-head-checkpoint-test',
	address: CHECKPOINT_ACCOUNT.address,
};
const WITNESS_KEY_ID = 'postgres-head-witness-test';
const RUNTIME_ROLE = 'replay_head_test_runtime';
const ENVIRONMENT_ID = keccak256(stringToHex('postgres-head-environment'));
const LEDGER_ID = keccak256(stringToHex('postgres-head-ledger'));
const DEPLOYMENT_ID = keccak256(stringToHex('postgres-head-deployment'));
const STORE_ID = keccak256(stringToHex('postgres-head-store'));
const OTHER_STORE_ID = keccak256(stringToHex('postgres-head-other-store'));
const ZERO_BYTES32 = `0x${'00'.repeat(32)}` as Hex;
const NAMESPACE_ID = deriveMarketQualityReplayHeadNamespaceIdV1({
	environmentId: ENVIRONMENT_ID,
	ledgerId: LEDGER_ID,
	deploymentId: DEPLOYMENT_ID,
	checkpointSigner: CHECKPOINT_SIGNER,
});

function scope(storeId: Hex = STORE_ID): MarketQualityReplayHeadScopeV1 {
	return {
		storeId,
		environmentId: ENVIRONMENT_ID,
		namespaceId: NAMESPACE_ID,
		ledgerId: LEDGER_ID,
		deploymentId: DEPLOYMENT_ID,
	};
}

function configuration() {
	return {
		...scope(),
		checkpointSigner: CHECKPOINT_SIGNER,
		witnessKeyId: WITNESS_KEY_ID,
		witnessAccount: WITNESS_ACCOUNT,
	};
}

async function checkpoint(
	previous: MarketQualityReplayCheckpointV1Envelope | null,
	label: string,
) {
	const message = buildMarketQualityReplayCheckpointV1({
		ledgerId: LEDGER_ID,
		deploymentId: DEPLOYMENT_ID,
		anchorSequence: previous === null ? 20n : BigInt(previous.message.anchorSequence) + 1n,
		headRecordDigest: keccak256(stringToHex(`postgres-head-${label}`)),
		signedAt: previous === null ? 1_796_300_100n : BigInt(previous.message.signedAt) + 1n,
		signer: CHECKPOINT_SIGNER,
		previousCheckpoint: previous,
	});
	return signMarketQualityReplayCheckpointV1(message, {
		keyId: CHECKPOINT_SIGNER.keyId,
		account: CHECKPOINT_ACCOUNT,
	});
}

function request(
	candidate: MarketQualityReplayCheckpointV1Envelope,
	current: MarketQualityReplayHeadReceiptV1Envelope | null,
): MarketQualityReplayHeadCasRequestV1 {
	return {
		schemaVersion: 'market-quality-replay-latest-head-cas-request-v1',
		operation: 'compare-and-set-latest-replay-head',
		...scope(),
		expected: current === null ? {
			revision: '0',
			receiptId: ZERO_BYTES32,
			checkpointId: ZERO_BYTES32,
		} : {
			revision: current.message.revision,
			receiptId: current.receiptId,
			checkpointId: current.message.checkpointId,
		},
		candidate: { checkpointId: candidate.checkpointId, checkpoint: candidate },
	};
}

function clock(start = 1_796_300_500n) {
	let value = start;
	return () => value++;
}

interface FakeScopeRow extends MarketQualityReplayHeadScopeV1 {
	id: string;
	runtimeRole: string;
	checkpointSignerKeyId: string;
	checkpointSignerAddress: string;
	witnessKeyId: string;
	witnessAddress: string;
}

interface FakeReceiptRow {
	receiptId: string;
	scopeId: string;
	revision: string;
	checkpointId: string;
	previousReceiptId: string;
	previousCheckpointId: string;
	committedAt: string;
	canonicalRequest: string;
	canonicalReceipt: string;
}

function databaseError(code: string) {
	return Object.assign(new Error(`injected database error ${code}`), { code });
}

function prismaRawDatabaseError(sqlState: string) {
	return Object.assign(databaseError('P2010'), {
		meta: {
			driverAdapterError: {
				cause: { originalCode: sqlState },
			},
		},
	});
}

class FakePostgresClient implements MarketQualityReplayHeadPostgresClientV1 {
	readonly scopeRows: FakeScopeRow[];
	sessionUser = RUNTIME_ROLE;
	receiptRows: FakeReceiptRow[] = [];
	readonly transactionOptions: Array<{ isolationLevel: string; maxWait: number; timeout: number }> = [];
	readonly queries: string[] = [];
	transactionFailures: unknown[] = [];
	appendFailures: unknown[] = [];
	private tail: Promise<void> = Promise.resolve();

	constructor() {
		this.scopeRows = [{
			id: '00000000-0000-4000-8000-000000000001',
			runtimeRole: RUNTIME_ROLE,
			...scope(),
			checkpointSignerKeyId: CHECKPOINT_SIGNER.keyId,
			checkpointSignerAddress: CHECKPOINT_SIGNER.address,
			witnessKeyId: WITNESS_KEY_ID,
			witnessAddress: WITNESS_ACCOUNT.address,
		}];
	}

	async $transaction<T>(
		operation: (transaction: MarketQualityReplayHeadPostgresTransactionV1) => Promise<T>,
		options: { isolationLevel: 'Serializable'; maxWait: number; timeout: number },
	): Promise<T> {
		this.transactionOptions.push(options);
		const injected = this.transactionFailures.shift();
		if (injected !== undefined) throw injected;
		const previous = this.tail;
		let release: () => void = () => {};
		this.tail = new Promise<void>((resolve) => {
			release = resolve;
		});
		await previous;
		const workingReceipts = structuredClone(this.receiptRows);
		const transaction: MarketQualityReplayHeadPostgresTransactionV1 = {
			$queryRaw: async <R>(query: TemplateStringsArray, ...values: unknown[]) => {
				const sql = query.join('?').replace(/\s+/g, ' ').trim();
				this.queries.push(sql);
				if (sql.includes('FROM "public"."market_quality_replay_head_scopes"')) {
					const [storeId, environmentId, namespaceId, ledgerId, deploymentId] = values;
					return this.scopeRows.filter((row) => row.storeId === storeId
						&& row.environmentId === environmentId
						&& row.namespaceId === namespaceId
						&& row.ledgerId === ledgerId
						&& row.deploymentId === deploymentId)
						.map((row) => ({ ...row, sessionUser: this.sessionUser })) as R;
				}
				if (sql.includes('FROM "public"."market_quality_replay_head_receipts"')) {
					const [scopeId] = values;
					return workingReceipts
						.filter((row) => row.scopeId === scopeId)
						.sort((left, right) => Number(BigInt(left.revision) - BigInt(right.revision))) as R;
				}
				if (sql.includes('append_market_quality_replay_head_receipt')) {
					const injectedAppendFailure = this.appendFailures.shift();
					if (injectedAppendFailure !== undefined) throw injectedAppendFailure;
					const [
						scopeId, expectedRevision, expectedReceiptId, expectedCheckpointId,
						receiptId, revision, checkpointId, previousReceiptId,
						previousCheckpointId, committedAt, canonicalRequest, canonicalReceipt,
					] = values.map(String);
					const current = workingReceipts
						.filter((row) => row.scopeId === scopeId)
						.sort((left, right) => Number(BigInt(right.revision) - BigInt(left.revision)))[0];
					const actualExpected = current === undefined
						? ['0', ZERO_BYTES32, ZERO_BYTES32]
						: [current.revision, current.receiptId, current.checkpointId];
					if ([expectedRevision, expectedReceiptId, expectedCheckpointId]
						.some((value, index) => value !== actualExpected[index])) {
						throw databaseError('P0001');
					}
					if (workingReceipts.some((row) => row.receiptId === receiptId
						|| (row.scopeId === scopeId && row.checkpointId === checkpointId)
						|| (row.scopeId === scopeId && row.revision === revision))) {
						throw databaseError('23505');
					}
					workingReceipts.push({
						receiptId,
						scopeId,
						revision,
						checkpointId,
						previousReceiptId,
						previousCheckpointId,
						committedAt,
						canonicalRequest,
						canonicalReceipt,
					});
					return [{ insertedReceiptId: receiptId, insertedRevision: revision }] as R;
				}
				throw new Error(`Unexpected fake SQL: ${sql}`);
			},
		};
		try {
			const result = await operation(transaction);
			this.receiptRows = workingReceipts;
			return result;
		} finally {
			release();
		}
	}
}

async function open(client: FakePostgresClient, serviceClock = clock()) {
	return MarketQualityReplayHeadPostgresServiceV1.open({
		client,
		scopes: [configuration()],
		runtimeRole: RUNTIME_ROLE,
		clock: serviceClock,
	});
}

test('appends through the restricted function and preserves current/historical idempotency across restart', async () => {
	const client = new FakePostgresClient();
	const service = await open(client);
	const genesis = await checkpoint(null, 'genesis');
	const genesisRequest = serializeMarketQualityReplayHeadCasRequestV1(request(genesis, null));
	const first = await service.compareAndSet(
		genesisRequest,
		buildMarketQualityReplayHeadScopeHeadersV1(scope()),
	);
	assert.equal(first.idempotent, false);
	assert.equal(first.receipt.message.revision, '1');
	assert.deepEqual(await service.getCurrentHead(scope()), first.receipt);

	const repeated = await service.compareAndSet(
		genesisRequest,
		buildMarketQualityReplayHeadScopeHeadersV1(scope()),
	);
	assert.equal(repeated.idempotent, true);
	const successor = await checkpoint(genesis, 'successor');
	const second = await service.compareAndSet(
		serializeMarketQualityReplayHeadCasRequestV1(request(successor, first.receipt)),
		buildMarketQualityReplayHeadScopeHeadersV1(scope()),
	);
	assert.equal(second.receipt.message.revision, '2');
	const historical = await service.compareAndSet(
		genesisRequest,
		buildMarketQualityReplayHeadScopeHeadersV1(scope()),
	);
	assert.equal(historical.idempotent, true);
	assert.deepEqual(historical.receipt, first.receipt);

	const restarted = await open(client);
	assert.deepEqual(await restarted.getCurrentHead(scope()), second.receipt);
	assert.equal(client.receiptRows.length, 2);
	assert.ok(client.queries.some((query) => query.includes(
		'public.append_market_quality_replay_head_receipt',
	)));
	assert.ok(client.queries.some((query) => query.includes(
		'SESSION_USER::text AS "sessionUser"',
	) && query.includes('FROM "public"."market_quality_replay_head_scopes"')));
	assert.ok(client.queries.some((query) => query.includes(
		'FROM "public"."market_quality_replay_head_receipts"',
	)));
	assert.ok(client.transactionOptions.every((options) => options.isolationLevel === 'Serializable'));
});

test('fake transaction seam permits exactly one of two competing successors', async () => {
	const client = new FakePostgresClient();
	const firstService = await open(client);
	const secondService = await open(client);
	const genesis = await checkpoint(null, 'concurrent-genesis');
	const genesisResult = await firstService.compareAndSet(
		serializeMarketQualityReplayHeadCasRequestV1(request(genesis, null)),
		buildMarketQualityReplayHeadScopeHeadersV1(scope()),
	);
	const [successorA, successorB] = await Promise.all([
		checkpoint(genesis, 'concurrent-a'),
		checkpoint(genesis, 'concurrent-b'),
	]);
	const settled = await Promise.allSettled([
		firstService.compareAndSet(
			serializeMarketQualityReplayHeadCasRequestV1(request(successorA, genesisResult.receipt)),
			buildMarketQualityReplayHeadScopeHeadersV1(scope()),
		),
		secondService.compareAndSet(
			serializeMarketQualityReplayHeadCasRequestV1(request(successorB, genesisResult.receipt)),
			buildMarketQualityReplayHeadScopeHeadersV1(scope()),
		),
	]);
	assert.equal(settled.filter((result) => result.status === 'fulfilled').length, 1);
	const rejected = settled.find((result): result is PromiseRejectedResult => result.status === 'rejected');
	assert.ok(rejected?.reason instanceof MarketQualityReplayHeadServiceV1Error);
	assert.equal(rejected.reason.code, 'cas-rejected');
	assert.equal(client.receiptRows.length, 2);
});

test('resolves a historical idempotency conflict before evaluating a stale expected tuple', async () => {
	const client = new FakePostgresClient();
	const service = await open(client);
	const genesis = await checkpoint(null, 'conflict-genesis');
	const first = await service.compareAndSet(
		serializeMarketQualityReplayHeadCasRequestV1(request(genesis, null)),
		buildMarketQualityReplayHeadScopeHeadersV1(scope()),
	);
	const successor = await checkpoint(genesis, 'conflict-successor');
	const canonical = request(successor, first.receipt);
	await service.compareAndSet(
		serializeMarketQualityReplayHeadCasRequestV1(canonical),
		buildMarketQualityReplayHeadScopeHeadersV1(scope()),
	);
	const conflicting = {
		...canonical,
		expected: {
			...canonical.expected,
			receiptId: keccak256(stringToHex('different-stale-receipt')),
		},
	};
	await assert.rejects(
		service.compareAndSet(
			serializeMarketQualityReplayHeadCasRequestV1(conflicting),
			buildMarketQualityReplayHeadScopeHeadersV1(scope()),
		),
		(error: unknown) => error instanceof MarketQualityReplayHeadServiceV1Error
			&& error.code === 'idempotency-conflict',
	);
});

test('retries serialization failures and maps exhausted database failures to storage-unavailable', async () => {
	const client = new FakePostgresClient();
	const service = await open(client);
	client.transactionFailures.push(prismaRawDatabaseError('40001'));
	client.transactionFailures.push(prismaRawDatabaseError('23505'));
	const genesis = await checkpoint(null, 'serialization-retry');
	const result = await service.compareAndSet(
		serializeMarketQualityReplayHeadCasRequestV1(request(genesis, null)),
		buildMarketQualityReplayHeadScopeHeadersV1(scope()),
	);
	assert.equal(result.receipt.message.revision, '1');

	client.transactionFailures.push(databaseError('ECONNREFUSED'));
	await assert.rejects(
		service.getCurrentHead(scope()),
		(error: unknown) => error instanceof MarketQualityReplayHeadServiceV1Error
			&& error.code === 'storage-unavailable',
	);
});

test('maps nested append SQLSTATEs to stable service errors', async () => {
	for (const [sqlState, expected] of [
		['P0001', 'cas-rejected'],
		['P0002', 'unknown-scope'],
		['23514', 'storage-corruption'],
		['22023', 'storage-corruption'],
		['23505', 'storage-corruption'],
	] as const) {
		const client = new FakePostgresClient();
		const service = await open(client);
		client.appendFailures.push(...Array.from(
			{ length: sqlState === '23505' ? 3 : 1 },
			() => prismaRawDatabaseError(sqlState),
		));
		const genesis = await checkpoint(null, `mapped-${sqlState}`);
		await assert.rejects(
			service.compareAndSet(
				serializeMarketQualityReplayHeadCasRequestV1(request(genesis, null)),
				buildMarketQualityReplayHeadScopeHeadersV1(scope()),
			),
			(error: unknown) => error instanceof MarketQualityReplayHeadServiceV1Error
				&& error.code === expected,
			`expected ${sqlState} to map to ${expected}`,
		);
		assert.equal(client.receiptRows.length, 0);
	}
});

test('requires the configured simple runtime role to match session_user and the immutable scope', async () => {
	const invalidClient = new FakePostgresClient();
	await assert.rejects(
		MarketQualityReplayHeadPostgresServiceV1.open({
			client: invalidClient,
			scopes: [configuration()],
			runtimeRole: 'Invalid-Role',
		}),
		/simple lowercase identifier/,
	);

	const sessionMismatch = new FakePostgresClient();
	const opened = await open(sessionMismatch);
	sessionMismatch.sessionUser = 'different_runtime';
	await assert.rejects(
		opened.getCurrentHead(scope()),
		(error: unknown) => error instanceof MarketQualityReplayHeadServiceV1Error
			&& error.code === 'storage-corruption',
	);

	const scopeMismatch = new FakePostgresClient();
	scopeMismatch.scopeRows[0]!.runtimeRole = 'different_runtime';
	await assert.rejects(
		open(scopeMismatch),
		(error: unknown) => error instanceof MarketQualityReplayHeadServiceV1Error
			&& error.code === 'storage-corruption',
	);
});

test('rejects invalid PostgreSQL transaction timing options before opening a transaction', async () => {
	for (const options of [
		{ transactionMaxWaitMilliseconds: 0 },
		{ transactionTimeoutMilliseconds: Number.NaN },
		{ transactionTimeoutMilliseconds: 2_147_483_648 },
	]) {
		await assert.rejects(
			MarketQualityReplayHeadPostgresServiceV1.open({
				client: new FakePostgresClient(),
				scopes: [configuration()],
				runtimeRole: RUNTIME_ROLE,
				...options,
			}),
			/transaction (?:max wait|timeout) must be an integer/,
		);
	}

	const client = new FakePostgresClient();
	await MarketQualityReplayHeadPostgresServiceV1.open({
		client,
		scopes: [configuration()],
		runtimeRole: RUNTIME_ROLE,
		transactionMaxWaitMilliseconds: 1_234,
		transactionTimeoutMilliseconds: 5_678,
	});
	assert.deepEqual(client.transactionOptions[0], {
		isolationLevel: 'Serializable',
		maxWait: 1_234,
		timeout: 5_678,
	});
});

test('rolls back a clock-regressing successor and preserves the authenticated head', async () => {
	const client = new FakePostgresClient();
	const times = [1_796_300_500n, 1_796_300_499n];
	const service = await open(client, () => times.shift()!);
	const genesis = await checkpoint(null, 'rollback-genesis');
	const first = await service.compareAndSet(
		serializeMarketQualityReplayHeadCasRequestV1(request(genesis, null)),
		buildMarketQualityReplayHeadScopeHeadersV1(scope()),
	);
	const successor = await checkpoint(genesis, 'rollback-successor');
	await assert.rejects(
		service.compareAndSet(
			serializeMarketQualityReplayHeadCasRequestV1(request(successor, first.receipt)),
			buildMarketQualityReplayHeadScopeHeadersV1(scope()),
		),
		(error: unknown) => error instanceof MarketQualityReplayHeadServiceV1Error
			&& error.code === 'invalid-request',
	);
	assert.equal(client.receiptRows.length, 1);
	assert.deepEqual(await service.getCurrentHead(scope()), first.receipt);
});

test('fails closed on database evidence corruption and rejects an unconfigured five-field scope', async () => {
	const client = new FakePostgresClient();
	const service = await open(client);
	const genesis = await checkpoint(null, 'corruption');
	await service.compareAndSet(
		serializeMarketQualityReplayHeadCasRequestV1(request(genesis, null)),
		buildMarketQualityReplayHeadScopeHeadersV1(scope()),
	);
	client.receiptRows[0]!.revision = '2';
	await assert.rejects(
		service.getCurrentHead(scope()),
		(error: unknown) => error instanceof MarketQualityReplayHeadServiceV1Error
			&& error.code === 'storage-corruption',
	);
	await assert.rejects(
		service.getCurrentHead(scope(OTHER_STORE_ID)),
		(error: unknown) => error instanceof MarketQualityReplayHeadServiceV1Error
			&& error.code === 'unknown-scope',
	);
});
