import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { keccak256, stringToHex, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
	buildMarketQualityReplayHeadScopeHeadersV1,
	serializeMarketQualityReplayHeadCasRequestV1,
	type MarketQualityReplayHeadCasRequestV1,
	type MarketQualityReplayHeadScopeV1,
} from '../../scripts/publish-market-quality-replay-head-v1';
import { databaseAdapterForConnectionString } from '../database/adapter';
import { PrismaClient } from '../../generated/prisma/client';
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

// Opt-in only. Point this at a disposable, already-migrated PostgreSQL database.
// The append-only schema deliberately retains the uniquely named evidence rows.
const TEST_DATABASE_URL = process.env.REPLAY_HEAD_POSTGRES_TEST_DATABASE_URL;

// Public deterministic test keys only; never deploy them.
const CHECKPOINT_ACCOUNT = privateKeyToAccount(`0x${'91'.repeat(32)}`);
const WITNESS_ACCOUNT = privateKeyToAccount(`0x${'92'.repeat(32)}`);
const CHECKPOINT_SIGNER: MarketQualityReplayCheckpointV1Signer = {
	keyId: 'postgres-integration-checkpoint-test',
	address: CHECKPOINT_ACCOUNT.address,
};
const WITNESS_KEY_ID = 'postgres-integration-witness-test';
const ZERO_BYTES32 = `0x${'00'.repeat(32)}` as Hex;

interface TestScope {
	id: string;
	scope: MarketQualityReplayHeadScopeV1;
}

function createScope(): TestScope {
	const runId = randomUUID();
	const environmentId = keccak256(stringToHex(`postgres-integration-environment:${runId}`));
	const ledgerId = keccak256(stringToHex(`postgres-integration-ledger:${runId}`));
	const deploymentId = keccak256(stringToHex(`postgres-integration-deployment:${runId}`));
	return {
		id: runId,
		scope: {
			storeId: keccak256(stringToHex(`postgres-integration-store:${runId}`)),
			environmentId,
			namespaceId: deriveMarketQualityReplayHeadNamespaceIdV1({
				environmentId,
				ledgerId,
				deploymentId,
				checkpointSigner: CHECKPOINT_SIGNER,
			}),
			ledgerId,
			deploymentId,
		},
	};
}

function configuration(scope: MarketQualityReplayHeadScopeV1) {
	return {
		...scope,
		checkpointSigner: CHECKPOINT_SIGNER,
		witnessKeyId: WITNESS_KEY_ID,
		witnessAccount: WITNESS_ACCOUNT,
	};
}

async function checkpoint(
	scope: MarketQualityReplayHeadScopeV1,
	previous: MarketQualityReplayCheckpointV1Envelope | null,
	label: string,
) {
	const message = buildMarketQualityReplayCheckpointV1({
		ledgerId: scope.ledgerId,
		deploymentId: scope.deploymentId,
		anchorSequence: previous === null ? 1n : BigInt(previous.message.anchorSequence) + 1n,
		headRecordDigest: keccak256(stringToHex(`postgres-integration-head:${label}`)),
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
	scope: MarketQualityReplayHeadScopeV1,
	candidate: MarketQualityReplayCheckpointV1Envelope,
	current: MarketQualityReplayHeadReceiptV1Envelope | null,
): MarketQualityReplayHeadCasRequestV1 {
	return {
		schemaVersion: 'market-quality-replay-latest-head-cas-request-v1',
		operation: 'compare-and-set-latest-replay-head',
		...scope,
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

function serviceClient(client: PrismaClient): MarketQualityReplayHeadPostgresClientV1 {
	return {
		$transaction: async <T>(operation: (
			transaction: MarketQualityReplayHeadPostgresTransactionV1,
		) => Promise<T>, options: {
			isolationLevel: 'Serializable';
			maxWait: number;
			timeout: number;
		}) => client.$transaction(
			(transaction) => operation({
				$queryRaw: (query, ...values) => transaction.$queryRaw(query, ...values),
			}),
			options,
		),
	};
}

function nestedDatabaseCode(error: unknown, expected: string) {
	const pending: unknown[] = [error];
	const visited = new Set<object>();
	while (pending.length > 0 && visited.size < 12) {
		const current = pending.shift();
		if (current === null || typeof current !== 'object' || visited.has(current)) continue;
		visited.add(current);
		const record = current as Record<string, unknown>;
		if (record.code === expected
			|| record.originalCode === expected
			|| record.sqlState === expected) return true;
		for (const key of ['cause', 'meta', 'error', 'original', 'driverAdapterError'] as const) {
			if (key in record) pending.push(record[key]);
		}
	}
	return false;
}

function quotePostgresIdentifier(value: string) {
	return `"${value.replaceAll('"', '""')}"`;
}

function runtimeConnectionString(administratorConnectionString: string, role: string, password: string) {
	const url = new URL(administratorConnectionString);
	url.username = role;
	url.password = password;
	return url.toString();
}

function validJsonWithExactByteLength(length: number) {
	const prefix = '{"padding":"';
	const suffix = '"}\n';
	const paddingLength = length - Buffer.byteLength(prefix) - Buffer.byteLength(suffix);
	assert.ok(paddingLength >= 0);
	const value = `${prefix}${'x'.repeat(paddingLength)}${suffix}`;
	assert.equal(Buffer.byteLength(value), length);
	return value;
}

test('real PostgreSQL keeps replay-head CAS linearizable, restartable and append-only', {
	skip: TEST_DATABASE_URL === undefined
		? 'set REPLAY_HEAD_POSTGRES_TEST_DATABASE_URL to an already-migrated disposable database'
		: false,
}, async () => {
	if (TEST_DATABASE_URL === undefined) throw new Error('Unreachable skipped PostgreSQL integration test.');
	const connectionString = TEST_DATABASE_URL;
	assert.ok(connectionString.startsWith('postgresql://'),
		'REPLAY_HEAD_POSTGRES_TEST_DATABASE_URL must be a PostgreSQL URL.');
	const administrator = new PrismaClient({
		adapter: databaseAdapterForConnectionString(connectionString),
	});
	const runtimeRole = `replay_it_${randomUUID().replaceAll('-', '')}`;
	const runtimePassword = randomBytes(32).toString('hex');
	assert.match(runtimeRole, /^[a-z_][a-z0-9_]{0,62}$/);
	assert.match(runtimePassword, /^[0-9a-f]{64}$/);
	const quotedRuntimeRole = quotePostgresIdentifier(runtimeRole);
	let runtimeClients: PrismaClient[] = [];
	let runtimeRoleCreated = false;
	const provisioned = createScope();
	const { scope } = provisioned;
	try {
		const [schema] = await administrator.$queryRaw<Array<{
			scopeTable: string | null;
			receiptTable: string | null;
			appendFunction: string | null;
			databaseName: string;
			truncateTriggerCount: number;
		}>>`
			SELECT
				to_regclass('public.market_quality_replay_head_scopes')::text AS "scopeTable",
				to_regclass('public.market_quality_replay_head_receipts')::text AS "receiptTable",
				to_regprocedure(
					'public.append_market_quality_replay_head_receipt(uuid,numeric,text,text,text,numeric,text,text,text,numeric,text,text)'
				)::text AS "appendFunction",
				current_database() AS "databaseName",
				(
					SELECT count(*)::integer
					FROM pg_catalog.pg_trigger
					WHERE NOT "tgisinternal"
						AND "tgname" IN (
							'mq_replay_head_scopes_reject_truncate',
							'mq_replay_head_receipts_reject_truncate'
						)
				) AS "truncateTriggerCount"
		`;
		assert.ok(schema?.scopeTable && schema.receiptTable && schema.appendFunction,
			'replay-head migration must already be applied before this opt-in test runs.');
		assert.ok(schema.databaseName.length > 0);
		assert.equal(schema.truncateTriggerCount, 2,
			'replay-head TRUNCATE guards must be installed before this opt-in test runs.');

		await administrator.$executeRawUnsafe(
			`CREATE ROLE ${quotedRuntimeRole} LOGIN PASSWORD '${runtimePassword}' `
			+ 'NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS',
		);
		runtimeRoleCreated = true;
		await administrator.$executeRawUnsafe(
			`GRANT CONNECT ON DATABASE ${quotePostgresIdentifier(schema.databaseName)} TO ${quotedRuntimeRole}`,
		);
		await administrator.$executeRawUnsafe(
			`GRANT USAGE ON SCHEMA public TO ${quotedRuntimeRole}`,
		);
		await administrator.$executeRawUnsafe(
			'GRANT SELECT ON TABLE public.market_quality_replay_head_scopes, '
			+ `public.market_quality_replay_head_receipts TO ${quotedRuntimeRole}`,
		);
		await administrator.$executeRawUnsafe(
			'GRANT EXECUTE ON FUNCTION public.append_market_quality_replay_head_receipt('
			+ 'UUID, NUMERIC, TEXT, TEXT, TEXT, NUMERIC, TEXT, TEXT, TEXT, NUMERIC, TEXT, TEXT) '
			+ `TO ${quotedRuntimeRole}`,
		);

		await administrator.$executeRaw`
			INSERT INTO "public"."market_quality_replay_head_scopes" (
				"id", "runtimeRole", "storeId", "environmentId", "namespaceId", "ledgerId", "deploymentId",
				"checkpointSignerKeyId", "checkpointSignerAddress", "witnessKeyId", "witnessAddress"
			) VALUES (
				${provisioned.id}::uuid,
				${runtimeRole},
				${scope.storeId}, ${scope.environmentId}, ${scope.namespaceId},
				${scope.ledgerId}, ${scope.deploymentId},
				${CHECKPOINT_SIGNER.keyId}, ${CHECKPOINT_SIGNER.address},
				${WITNESS_KEY_ID}, ${WITNESS_ACCOUNT.address}
			)
		`;
		await assert.rejects(
			administrator.$queryRaw`
				SELECT *
				FROM public.append_market_quality_replay_head_receipt(
					${provisioned.id}::uuid,
					0::numeric,
					${ZERO_BYTES32},
					${ZERO_BYTES32},
					${ZERO_BYTES32},
					1::numeric,
					${ZERO_BYTES32},
					${ZERO_BYTES32},
					${ZERO_BYTES32},
					1::numeric,
					${'{}\n'},
					${'{}\n'}
				)
			`,
			(error: unknown) => nestedDatabaseCode(error, '42501'),
			'a database session not bound to the scope must not call the append function.',
		);

		const restrictedConnectionString = runtimeConnectionString(
			connectionString,
			runtimeRole,
			runtimePassword,
		);
		runtimeClients = Array.from({ length: 3 }, () => new PrismaClient({
			adapter: databaseAdapterForConnectionString(restrictedConnectionString),
		}));
		const [clientA, clientB, restartClient] = runtimeClients as [
			PrismaClient,
			PrismaClient,
			PrismaClient,
		];
		const [permissions] = await clientA.$queryRaw<Array<{
			sessionUser: string;
			canSelectScopes: boolean;
			canSelectReceipts: boolean;
			canExecuteAppend: boolean;
			canInsertReceipts: boolean;
			canUpdateReceipts: boolean;
			canDeleteReceipts: boolean;
			canTruncateReceipts: boolean;
		}>>`
			SELECT
				SESSION_USER::text AS "sessionUser",
				has_table_privilege(SESSION_USER, 'public.market_quality_replay_head_scopes', 'SELECT') AS "canSelectScopes",
				has_table_privilege(SESSION_USER, 'public.market_quality_replay_head_receipts', 'SELECT') AS "canSelectReceipts",
				has_function_privilege(
					SESSION_USER,
					'public.append_market_quality_replay_head_receipt(uuid,numeric,text,text,text,numeric,text,text,text,numeric,text,text)',
					'EXECUTE'
				) AS "canExecuteAppend",
				has_table_privilege(SESSION_USER, 'public.market_quality_replay_head_receipts', 'INSERT') AS "canInsertReceipts",
				has_table_privilege(SESSION_USER, 'public.market_quality_replay_head_receipts', 'UPDATE') AS "canUpdateReceipts",
				has_table_privilege(SESSION_USER, 'public.market_quality_replay_head_receipts', 'DELETE') AS "canDeleteReceipts",
				has_table_privilege(SESSION_USER, 'public.market_quality_replay_head_receipts', 'TRUNCATE') AS "canTruncateReceipts"
		`;
		assert.deepEqual(permissions, {
			sessionUser: runtimeRole,
			canSelectScopes: true,
			canSelectReceipts: true,
			canExecuteAppend: true,
			canInsertReceipts: false,
			canUpdateReceipts: false,
			canDeleteReceipts: false,
			canTruncateReceipts: false,
		});
		const oversizedCanonicalRequest = validJsonWithExactByteLength(65_537);
		const oversizedCanonicalReceipt = validJsonWithExactByteLength(32_769);
		await assert.rejects(
			clientA.$queryRaw`
				SELECT *
				FROM public.append_market_quality_replay_head_receipt(
					${provisioned.id}::uuid,
					0::numeric,
					${ZERO_BYTES32},
					${ZERO_BYTES32},
					${ZERO_BYTES32},
					1::numeric,
					${ZERO_BYTES32},
					${ZERO_BYTES32},
					${ZERO_BYTES32},
					1::numeric,
					${oversizedCanonicalRequest},
					${'{}\n'}
				)
			`,
			(error: unknown) => nestedDatabaseCode(error, '22023'),
			'a 65,537-byte canonical request must fail before JSONB parsing or insertion.',
		);
		await assert.rejects(
			clientA.$queryRaw`
				SELECT *
				FROM public.append_market_quality_replay_head_receipt(
					${provisioned.id}::uuid,
					0::numeric,
					${ZERO_BYTES32},
					${ZERO_BYTES32},
					${ZERO_BYTES32},
					1::numeric,
					${ZERO_BYTES32},
					${ZERO_BYTES32},
					${ZERO_BYTES32},
					1::numeric,
					${'{}\n'},
					${oversizedCanonicalReceipt}
				)
			`,
			(error: unknown) => nestedDatabaseCode(error, '22023'),
			'a 32,769-byte canonical receipt must fail before JSONB parsing or insertion.',
		);
		const [emptyAfterOversizedCalls] = await clientA.$queryRaw<Array<{ count: bigint }>>`
			SELECT count(*)::bigint AS "count"
			FROM public.market_quality_replay_head_receipts
			WHERE "scopeId" = ${provisioned.id}::uuid
		`;
		assert.equal(emptyAfterOversizedCalls?.count, 0n,
			'oversized direct function calls must not retain a receipt row.');
		await assert.rejects(
			clientA.$executeRaw`
				UPDATE "public"."market_quality_replay_head_scopes"
				SET "runtimeRole" = ${runtimeRole}
				WHERE "id" = ${provisioned.id}::uuid
			`,
			(error: unknown) => nestedDatabaseCode(error, '42501'),
			'the runtime role must not update provisioned scope rows directly.',
		);

		const serviceA = await MarketQualityReplayHeadPostgresServiceV1.open({
			client: serviceClient(clientA),
			scopes: [configuration(scope)],
			runtimeRole,
			clock: () => 1_796_300_500n,
		});
		const serviceB = await MarketQualityReplayHeadPostgresServiceV1.open({
			client: serviceClient(clientB),
			scopes: [configuration(scope)],
			runtimeRole,
			clock: () => 1_796_300_501n,
		});
		const genesis = await checkpoint(scope, null, `${provisioned.id}:genesis`);
		const genesisRequest = serializeMarketQualityReplayHeadCasRequestV1(
			request(scope, genesis, null),
		);
		const first = await serviceA.compareAndSet(
			genesisRequest,
			buildMarketQualityReplayHeadScopeHeadersV1(scope),
		);
		assert.equal(first.idempotent, false);
		assert.equal(first.receipt.message.revision, '1');
		const idempotent = await serviceB.compareAndSet(
			genesisRequest,
			buildMarketQualityReplayHeadScopeHeadersV1(scope),
		);
		assert.equal(idempotent.idempotent, true);
		assert.deepEqual(idempotent.receipt, first.receipt);

		const candidates = await Promise.all([
			checkpoint(scope, genesis, `${provisioned.id}:successor-a`),
			checkpoint(scope, genesis, `${provisioned.id}:successor-b`),
		]);
		const settled = await Promise.allSettled([
			serviceA.compareAndSet(
				serializeMarketQualityReplayHeadCasRequestV1(
					request(scope, candidates[0], first.receipt),
				),
				buildMarketQualityReplayHeadScopeHeadersV1(scope),
			),
			serviceB.compareAndSet(
				serializeMarketQualityReplayHeadCasRequestV1(
					request(scope, candidates[1], first.receipt),
				),
				buildMarketQualityReplayHeadScopeHeadersV1(scope),
			),
		]);
		const winners = settled.flatMap((result, index) => result.status === 'fulfilled'
			? [{ result: result.value, checkpoint: candidates[index] }]
			: []);
		const losers = settled.filter((result): result is PromiseRejectedResult =>
			result.status === 'rejected');
		assert.equal(winners.length, 1, 'exactly one competing successor must commit.');
		assert.equal(losers.length, 1, 'exactly one competing successor must be rejected.');
		assert.ok(losers[0]?.reason instanceof MarketQualityReplayHeadServiceV1Error);
		assert.equal(losers[0].reason.code, 'cas-rejected');
		assert.equal(winners[0]?.result.receipt.message.revision, '2');

		const rollbackService = await MarketQualityReplayHeadPostgresServiceV1.open({
			client: serviceClient(clientA),
			scopes: [configuration(scope)],
			runtimeRole,
			clock: () => 1_796_300_499n,
		});
		const rollbackCandidate = await checkpoint(
			scope,
			winners[0]!.checkpoint,
			`${provisioned.id}:clock-rollback`,
		);
		await assert.rejects(
			rollbackService.compareAndSet(
				serializeMarketQualityReplayHeadCasRequestV1(
					request(scope, rollbackCandidate, winners[0]!.result.receipt),
				),
				buildMarketQualityReplayHeadScopeHeadersV1(scope),
			),
			(error: unknown) => error instanceof MarketQualityReplayHeadServiceV1Error
				&& error.code === 'invalid-request',
			'a regressing service clock must not append a successor.',
		);

		const restarted = await MarketQualityReplayHeadPostgresServiceV1.open({
			client: serviceClient(restartClient),
			scopes: [configuration(scope)],
			runtimeRole,
			clock: () => 1_796_300_502n,
		});
		assert.deepEqual(
			await restarted.getCurrentHead(scope),
			winners[0]?.result.receipt,
			'a fresh client must authenticate and recover the committed head.',
		);

		const rows = await administrator.$queryRaw<Array<{
			revision: string;
			canonicalRequest: string;
			canonicalReceipt: string;
		}>>`
			SELECT "revision"::text AS "revision", "canonicalRequest", "canonicalReceipt"
			FROM "public"."market_quality_replay_head_receipts"
			WHERE "scopeId" = ${provisioned.id}::uuid
			ORDER BY "revision" ASC
		`;
		assert.deepEqual(rows.map((row) => row.revision), ['1', '2']);
		assert.equal(rows[0]?.canonicalRequest, genesisRequest);
		assert.ok(rows.every((row) => row.canonicalRequest.endsWith('\n')
			&& row.canonicalReceipt.endsWith('\n')));

		await assert.rejects(
			administrator.$executeRaw`
				UPDATE "public"."market_quality_replay_head_receipts"
				SET "committedAt" = "committedAt" + 1
				WHERE "scopeId" = ${provisioned.id}::uuid
			`,
			(error: unknown) => nestedDatabaseCode(error, '55000'),
			'the immutable receipt trigger must reject UPDATE.',
		);
		await assert.rejects(
			administrator.$executeRaw`
				DELETE FROM "public"."market_quality_replay_head_scopes"
				WHERE "id" = ${provisioned.id}::uuid
			`,
			(error: unknown) => nestedDatabaseCode(error, '55000'),
			'the immutable scope trigger must reject DELETE.',
		);
		await assert.rejects(
			administrator.$executeRaw`
				TRUNCATE TABLE
					"public"."market_quality_replay_head_receipts",
					"public"."market_quality_replay_head_scopes"
			`,
			(error: unknown) => nestedDatabaseCode(error, '55000'),
			'the immutable statement triggers must reject TRUNCATE.',
		);
	} finally {
		await Promise.allSettled(runtimeClients.map((client) => client.$disconnect()));
		if (runtimeRoleCreated) {
			await administrator.$executeRawUnsafe(`DROP OWNED BY ${quotedRuntimeRole}`);
			await administrator.$executeRawUnsafe(`DROP ROLE ${quotedRuntimeRole}`);
		}
		await administrator.$disconnect();
	}
});
