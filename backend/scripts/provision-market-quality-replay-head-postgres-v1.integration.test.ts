import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { keccak256, stringToHex, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { databaseAdapterForConnectionString } from '../src/database/adapter';
import { deriveMarketQualityReplayHeadNamespaceIdV1 } from '../src/market/market-quality-replay-head-receipt-v1';
import { PrismaClient } from '../generated/prisma/client';
import {
	provisionMarketQualityReplayHeadPostgresV1,
	type MarketQualityReplayHeadProvisioningDatabaseV1,
	type MarketQualityReplayHeadProvisioningTransactionV1,
	type ProvisionMarketQualityReplayHeadPostgresV1Options,
} from './provision-market-quality-replay-head-postgres-v1';

// Opt-in only. Point this at a disposable, already-migrated PostgreSQL database.
const TEST_DATABASE_URL = process.env.REPLAY_HEAD_POSTGRES_TEST_DATABASE_URL;

// Public deterministic test identities and credential only; never deploy them.
const CHECKPOINT_ACCOUNT = privateKeyToAccount(`0x${'b1'.repeat(32)}` as Hex);
const WITNESS_ACCOUNT = privateKeyToAccount(`0x${'b2'.repeat(32)}` as Hex);
const TEST_PASSWORD = 'c7'.repeat(32);
const ROLLBACK_SENTINEL = new Error('intentional provisioner integration-test rollback');
const APPEND_FUNCTION_SIGNATURE =
	'public.append_market_quality_replay_head_receipt(uuid,numeric,text,text,text,numeric,text,text,text,numeric,text,text)';

interface RoleStateRow {
	rolsuper: boolean;
	rolinherit: boolean;
	rolcreaterole: boolean;
	rolcreatedb: boolean;
	rolcanlogin: boolean;
	rolreplication: boolean;
	rolbypassrls: boolean;
	rolconnlimit: number;
	rolvaliduntil: Date | null;
	rolconfig: string[] | null;
	membershipCount: number;
	ownedObjectCount: number;
}

interface PrivilegeStateRow {
	canConnect: boolean;
	canUseSchema: boolean;
	canCreateInSchema: boolean;
	canSelectScopes: boolean;
	canSelectReceipts: boolean;
	canExecuteAppend: boolean;
	canInsertScopes: boolean;
	canUpdateScopes: boolean;
	canDeleteScopes: boolean;
	canTruncateScopes: boolean;
	canInsertReceipts: boolean;
	canUpdateReceipts: boolean;
	canDeleteReceipts: boolean;
	canTruncateReceipts: boolean;
}

interface ScopeStateRow {
	id: string;
	runtimeRole: string;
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

function createOptions(): ProvisionMarketQualityReplayHeadPostgresV1Options {
	const runId = randomUUID();
	const environmentId = keccak256(stringToHex(`provisioner-integration-environment:${runId}`));
	const ledgerId = keccak256(stringToHex(`provisioner-integration-ledger:${runId}`));
	const deploymentId = keccak256(stringToHex(`provisioner-integration-deployment:${runId}`));
	const checkpointSigner = {
		keyId: 'provisioner-integration-checkpoint-test-v1',
		address: CHECKPOINT_ACCOUNT.address,
	};
	return {
		runtimeRole: `replay_prov_it_${runId.replaceAll('-', '')}`,
		runtimePasswordPath: '/unused/in-process-integration-test-password',
		scopeId: runId,
		scope: {
			storeId: keccak256(stringToHex(`provisioner-integration-store:${runId}`)),
			environmentId,
			namespaceId: deriveMarketQualityReplayHeadNamespaceIdV1({
				environmentId,
				ledgerId,
				deploymentId,
				checkpointSigner,
			}),
			ledgerId,
			deploymentId,
		},
		checkpointSigner,
		witness: {
			keyId: 'provisioner-integration-witness-test-v1',
			address: WITNESS_ACCOUNT.address,
		},
	};
}

async function roleCount(client: PrismaClient, role: string) {
	const rows = await client.$queryRawUnsafe<Array<{ count: bigint }>>(
		'SELECT count(*)::bigint AS count FROM pg_catalog.pg_roles WHERE rolname = $1',
		role,
	);
	return rows[0]?.count;
}

async function scopeCount(client: PrismaClient, scopeId: string) {
	const rows = await client.$queryRawUnsafe<Array<{ count: bigint }>>(
		'SELECT count(*)::bigint AS count '
		+ 'FROM public.market_quality_replay_head_scopes WHERE "id" = $1::uuid',
		scopeId,
	);
	return rows[0]?.count;
}

test('real PostgreSQL provisioner applies exact role, ACL and scope SQL then rolls everything back', {
	skip: TEST_DATABASE_URL === undefined
		? 'set REPLAY_HEAD_POSTGRES_TEST_DATABASE_URL to an already-migrated disposable database'
		: false,
}, async () => {
	if (TEST_DATABASE_URL === undefined) throw new Error('Unreachable skipped PostgreSQL integration test.');
	assert.ok(TEST_DATABASE_URL.startsWith('postgresql://'),
		'REPLAY_HEAD_POSTGRES_TEST_DATABASE_URL must be a PostgreSQL URL.');
	const administrator = new PrismaClient({
		adapter: databaseAdapterForConnectionString(TEST_DATABASE_URL),
	});
	const options = createOptions();
	assert.match(options.runtimeRole, /^[a-z_][a-z0-9_]{0,62}$/);

	try {
		assert.equal(await roleCount(administrator, options.runtimeRole), 0n);
		assert.equal(await scopeCount(administrator, options.scopeId), 0n);

		const rollbackDatabase: MarketQualityReplayHeadProvisioningDatabaseV1 = {
			transaction: async <T>(operation: (
				transaction: MarketQualityReplayHeadProvisioningTransactionV1,
			) => Promise<T>) => administrator.$transaction(async (transaction) => {
				const result = await operation({
					query: <R extends object>(sql: string, ...values: readonly unknown[]) =>
						transaction.$queryRawUnsafe<R[]>(sql, ...values),
					execute: (sql: string, ...values: readonly unknown[]) =>
						transaction.$executeRawUnsafe(sql, ...values),
				});
				assert.deepEqual(result, {
					schemaVersion: 'market-quality-replay-head-postgres-provisioner-v1',
					provisioned: true,
					roleCreated: true,
					scopeCreated: true,
				});

				const roles = await transaction.$queryRawUnsafe<RoleStateRow[]>(`
					SELECT r.rolsuper, r.rolinherit, r.rolcreaterole, r.rolcreatedb,
						r.rolcanlogin, r.rolreplication, r.rolbypassrls, r.rolconnlimit,
						r.rolvaliduntil, r.rolconfig,
						(
							SELECT count(*)::integer FROM pg_catalog.pg_auth_members m
							WHERE m.member = r.oid OR m.roleid = r.oid
						) AS "membershipCount",
						(
							SELECT count(*)::integer FROM (
								SELECT c.oid FROM pg_catalog.pg_class c WHERE c.relowner = r.oid
								UNION ALL SELECT p.oid FROM pg_catalog.pg_proc p WHERE p.proowner = r.oid
								UNION ALL SELECT n.oid FROM pg_catalog.pg_namespace n WHERE n.nspowner = r.oid
								UNION ALL SELECT t.oid FROM pg_catalog.pg_type t WHERE t.typowner = r.oid
								UNION ALL SELECT d.oid FROM pg_catalog.pg_database d WHERE d.datdba = r.oid
							) owned
						) AS "ownedObjectCount"
					FROM pg_catalog.pg_roles r
					WHERE r.rolname = $1
				`, options.runtimeRole);
				assert.deepEqual(roles, [{
					rolsuper: false,
					rolinherit: false,
					rolcreaterole: false,
					rolcreatedb: false,
					rolcanlogin: true,
					rolreplication: false,
					rolbypassrls: false,
					rolconnlimit: -1,
					rolvaliduntil: null,
					rolconfig: null,
					membershipCount: 0,
					ownedObjectCount: 0,
				}]);

				const privileges = await transaction.$queryRawUnsafe<PrivilegeStateRow[]>(`
					SELECT
						has_database_privilege($1, current_database(), 'CONNECT') AS "canConnect",
						has_schema_privilege($1, 'public', 'USAGE') AS "canUseSchema",
						has_schema_privilege($1, 'public', 'CREATE') AS "canCreateInSchema",
						has_table_privilege($1, 'public.market_quality_replay_head_scopes', 'SELECT') AS "canSelectScopes",
						has_table_privilege($1, 'public.market_quality_replay_head_receipts', 'SELECT') AS "canSelectReceipts",
						has_function_privilege($1, $2, 'EXECUTE') AS "canExecuteAppend",
						has_table_privilege($1, 'public.market_quality_replay_head_scopes', 'INSERT') AS "canInsertScopes",
						has_table_privilege($1, 'public.market_quality_replay_head_scopes', 'UPDATE') AS "canUpdateScopes",
						has_table_privilege($1, 'public.market_quality_replay_head_scopes', 'DELETE') AS "canDeleteScopes",
						has_table_privilege($1, 'public.market_quality_replay_head_scopes', 'TRUNCATE') AS "canTruncateScopes",
						has_table_privilege($1, 'public.market_quality_replay_head_receipts', 'INSERT') AS "canInsertReceipts",
						has_table_privilege($1, 'public.market_quality_replay_head_receipts', 'UPDATE') AS "canUpdateReceipts",
						has_table_privilege($1, 'public.market_quality_replay_head_receipts', 'DELETE') AS "canDeleteReceipts",
						has_table_privilege($1, 'public.market_quality_replay_head_receipts', 'TRUNCATE') AS "canTruncateReceipts"
				`, options.runtimeRole, APPEND_FUNCTION_SIGNATURE);
				assert.deepEqual(privileges, [{
					canConnect: true,
					canUseSchema: true,
					canCreateInSchema: false,
					canSelectScopes: true,
					canSelectReceipts: true,
					canExecuteAppend: true,
					canInsertScopes: false,
					canUpdateScopes: false,
					canDeleteScopes: false,
					canTruncateScopes: false,
					canInsertReceipts: false,
					canUpdateReceipts: false,
					canDeleteReceipts: false,
					canTruncateReceipts: false,
				}]);

				const scopes = await transaction.$queryRawUnsafe<ScopeStateRow[]>(`
					SELECT "id"::text AS "id", "runtimeRole", "storeId", "environmentId",
						"namespaceId", "ledgerId", "deploymentId", "checkpointSignerKeyId",
						"checkpointSignerAddress", "witnessKeyId", "witnessAddress"
					FROM public.market_quality_replay_head_scopes
					WHERE "id" = $1::uuid
				`, options.scopeId);
				assert.deepEqual(scopes, [{
					id: options.scopeId,
					runtimeRole: options.runtimeRole,
					...options.scope,
					checkpointSignerKeyId: options.checkpointSigner.keyId,
					checkpointSignerAddress: options.checkpointSigner.address,
					witnessKeyId: options.witness.keyId,
					witnessAddress: options.witness.address,
				}]);

				void result;
				throw ROLLBACK_SENTINEL;
			}, { isolationLevel: 'Serializable', maxWait: 5_000, timeout: 30_000 }) as Promise<T>,
		};

		await assert.rejects(
			provisionMarketQualityReplayHeadPostgresV1(
				rollbackDatabase,
				options,
				TEST_PASSWORD,
			),
			(error) => error === ROLLBACK_SENTINEL,
		);
		assert.equal(await roleCount(administrator, options.runtimeRole), 0n);
		assert.equal(await scopeCount(administrator, options.scopeId), 0n);
	} finally {
		await administrator.$disconnect();
	}
});

test('real PostgreSQL provisioner refuses a pre-existing unbound runtime role and rolls it back', {
	skip: TEST_DATABASE_URL === undefined
		? 'set REPLAY_HEAD_POSTGRES_TEST_DATABASE_URL to an already-migrated disposable database'
		: false,
}, async () => {
	if (TEST_DATABASE_URL === undefined) throw new Error('Unreachable skipped PostgreSQL integration test.');
	const administrator = new PrismaClient({
		adapter: databaseAdapterForConnectionString(TEST_DATABASE_URL),
	});
	const options = createOptions();
	assert.match(options.runtimeRole, /^[a-z_][a-z0-9_]{0,62}$/);

	try {
		assert.equal(await roleCount(administrator, options.runtimeRole), 0n);
		assert.equal(await scopeCount(administrator, options.scopeId), 0n);

		await assert.rejects(
			administrator.$transaction(async (transaction) => {
				await transaction.$executeRawUnsafe(
					`CREATE ROLE "${options.runtimeRole}" WITH LOGIN NOSUPERUSER NOCREATEDB `
					+ 'NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS',
				);
				const sameTransactionDatabase: MarketQualityReplayHeadProvisioningDatabaseV1 = {
					transaction: <T>(operation: (
						databaseTransaction: MarketQualityReplayHeadProvisioningTransactionV1,
					) => Promise<T>) => operation({
						query: <R extends object>(sql: string, ...values: readonly unknown[]) =>
							transaction.$queryRawUnsafe<R[]>(sql, ...values),
						execute: (sql: string, ...values: readonly unknown[]) =>
							transaction.$executeRawUnsafe(sql, ...values),
					}),
				};
				await assert.rejects(
					provisionMarketQualityReplayHeadPostgresV1(
						sameTransactionDatabase,
						options,
						TEST_PASSWORD,
					),
					/pre-existing role authorization/,
				);
				throw ROLLBACK_SENTINEL;
			}, { isolationLevel: 'Serializable', maxWait: 5_000, timeout: 30_000 }),
			(error) => error === ROLLBACK_SENTINEL,
		);
		assert.equal(await roleCount(administrator, options.runtimeRole), 0n);
		assert.equal(await scopeCount(administrator, options.scopeId), 0n);
	} finally {
		await administrator.$disconnect();
	}
});
