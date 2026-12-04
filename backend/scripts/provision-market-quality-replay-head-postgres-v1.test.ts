import assert from 'node:assert/strict';
import { chmod, link, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { keccak256, stringToHex, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { deriveMarketQualityReplayHeadNamespaceIdV1 } from '../src/market/market-quality-replay-head-receipt-v1';
import {
	loadMarketQualityReplayHeadRuntimePasswordV1,
	parseProvisionMarketQualityReplayHeadPostgresV1CliArgs,
	provisionMarketQualityReplayHeadPostgresV1,
	type MarketQualityReplayHeadProvisioningDatabaseV1,
	type MarketQualityReplayHeadProvisioningTransactionV1,
	type ProvisionMarketQualityReplayHeadPostgresV1Options,
} from './provision-market-quality-replay-head-postgres-v1';

// Public deterministic fixtures only; they are not deployment credentials.
const CHECKPOINT_ACCOUNT = privateKeyToAccount(`0x${'a1'.repeat(32)}` as Hex);
const WITNESS_ACCOUNT = privateKeyToAccount(`0x${'a2'.repeat(32)}` as Hex);
const CHECKPOINT_SIGNER = {
	keyId: 'provisioner-checkpoint-test-v1',
	address: CHECKPOINT_ACCOUNT.address,
};
const WITNESS = {
	keyId: 'provisioner-witness-test-v1',
	address: WITNESS_ACCOUNT.address,
};
const STORE_ID = keccak256(stringToHex('provisioner-store'));
const ENVIRONMENT_ID = keccak256(stringToHex('provisioner-environment'));
const LEDGER_ID = keccak256(stringToHex('provisioner-ledger'));
const DEPLOYMENT_ID = keccak256(stringToHex('provisioner-deployment'));
const NAMESPACE_ID = deriveMarketQualityReplayHeadNamespaceIdV1({
	environmentId: ENVIRONMENT_ID,
	ledgerId: LEDGER_ID,
	deploymentId: DEPLOYMENT_ID,
	checkpointSigner: CHECKPOINT_SIGNER,
});
const SCOPE_ID = '61c3f780-b6f4-4be1-8075-0910a8214ba4';
const PASSWORD = 'b4'.repeat(32);

function validArguments(passwordPath = '/secure/replay-head-db.password') {
	return [
		'--runtime-role', 'replay_head_runtime_v1',
		'--runtime-password-file', passwordPath,
		'--scope-id', SCOPE_ID,
		'--store-id', STORE_ID,
		'--environment-id', ENVIRONMENT_ID,
		'--namespace-id', NAMESPACE_ID,
		'--ledger-id', LEDGER_ID,
		'--deployment-id', DEPLOYMENT_ID,
		'--checkpoint-signer-key-id', CHECKPOINT_SIGNER.keyId,
		'--checkpoint-signer-address', CHECKPOINT_SIGNER.address,
		'--witness-key-id', WITNESS.keyId,
		'--witness-address', WITNESS.address,
	];
}

type RoleRow = {
	rolname: string;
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
};

type ScopeRow = {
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
};

function exactRole(name: string): RoleRow {
	return {
		rolname: name,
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
	};
}

function scopeRow(options: ProvisionMarketQualityReplayHeadPostgresV1Options): ScopeRow {
	return {
		id: options.scopeId,
		runtimeRole: options.runtimeRole,
		...options.scope,
		checkpointSignerKeyId: options.checkpointSigner.keyId,
		checkpointSignerAddress: options.checkpointSigner.address,
		witnessKeyId: options.witness.keyId,
		witnessAddress: options.witness.address,
	};
}

class FakeProvisioningDatabase implements MarketQualityReplayHeadProvisioningDatabaseV1 {
	role: RoleRow | null = null;
	scopes: ScopeRow[] = [];
	schemaInstalled = true;
	forceUnsafePrivileges = false;
	publicHasReplayTablePrivileges = false;
	publicCanExecuteAppend = false;
	readonly executed: Array<{ sql: string; values: readonly unknown[] }> = [];
	transactionCount = 0;

	async transaction<T>(
		operation: (transaction: MarketQualityReplayHeadProvisioningTransactionV1) => Promise<T>,
	) {
		this.transactionCount += 1;
		return operation({
			query: <R extends object>(sql: string, ...values: readonly unknown[]) =>
				this.query<R>(sql, values),
			execute: (sql: string, ...values: readonly unknown[]) =>
				this.execute(sql, values),
		});
	}

	private async query<R extends object>(sql: string, values: readonly unknown[]) {
		if (sql.includes('pg_advisory_xact_lock')) return [] as R[];
		if (sql.includes('has_database_privilege')) {
			return [{
				canConnect: true,
				canUseSchema: true,
				canCreateInSchema: false,
				publicHasReplayTablePrivileges: this.publicHasReplayTablePrivileges,
				publicCanExecuteAppend: this.publicCanExecuteAppend,
				canSelectScopes: true,
				canSelectReceipts: true,
				canExecuteAppend: true,
				canInsertScopes: false,
				canUpdateScopes: false,
				canDeleteScopes: false,
				canTruncateScopes: false,
				canInsertReceipts: this.forceUnsafePrivileges,
				canUpdateReceipts: false,
				canDeleteReceipts: false,
				canTruncateReceipts: false,
			}] as R[];
		}
		if (sql.includes("to_regclass('public.market_quality_replay_head_scopes')")) {
			return [{
				databaseName: 'learning_bridge',
				scopeTable: this.schemaInstalled ? 'market_quality_replay_head_scopes' : null,
				receiptTable: this.schemaInstalled ? 'market_quality_replay_head_receipts' : null,
				appendFunction: this.schemaInstalled
					? 'append_market_quality_replay_head_receipt(uuid,numeric,text,text,text,numeric,text,text,text,numeric,text,text)'
					: null,
			}] as R[];
		}
		if (sql.includes('FROM pg_catalog.pg_roles r')) {
			return (this.role === null ? [] : [{ ...this.role }]) as R[];
		}
		if (sql.includes('FROM public.market_quality_replay_head_scopes')) {
			const [runtimeRole, id, storeId, environmentId, namespaceId, ledgerId, deploymentId] =
				values as readonly string[];
			return this.scopes.filter((row) => row.runtimeRole === runtimeRole
				|| row.id === id
				|| (row.storeId === storeId
					&& row.environmentId === environmentId
					&& row.namespaceId === namespaceId
					&& row.ledgerId === ledgerId
					&& row.deploymentId === deploymentId)) as R[];
		}
		throw new Error(`Unexpected fake query: ${sql.trim()}`);
	}

	private async execute(sql: string, values: readonly unknown[]) {
		this.executed.push({ sql, values });
		if (sql.startsWith('CREATE ROLE ')) {
			const name = sql.match(/^CREATE ROLE "([a-z0-9_]+)"/)?.[1];
			if (name === undefined) throw new Error('Unexpected CREATE ROLE statement.');
			this.role = exactRole(name);
		}
		if (sql.startsWith('ALTER ROLE ')) {
			if (this.role === null) throw new Error('Cannot alter missing fake role.');
			this.role = exactRole(this.role.rolname);
		}
		if (sql.includes(
			'ON TABLE public.market_quality_replay_head_scopes, public.market_quality_replay_head_receipts FROM PUBLIC',
		)) {
			this.publicHasReplayTablePrivileges = false;
		}
		if (sql.includes(`ON FUNCTION public.append_market_quality_replay_head_receipt(`)
			&& sql.endsWith(' FROM PUBLIC')) {
			this.publicCanExecuteAppend = false;
		}
		if (sql.includes('INSERT INTO public.market_quality_replay_head_scopes')) {
			const [id, runtimeRole, storeId, environmentId, namespaceId, ledgerId,
				deploymentId, checkpointSignerKeyId, checkpointSignerAddress,
				witnessKeyId, witnessAddress] = values as readonly string[];
			this.scopes.push({
				id, runtimeRole, storeId, environmentId, namespaceId, ledgerId,
				deploymentId, checkpointSignerKeyId, checkpointSignerAddress,
				witnessKeyId, witnessAddress,
			});
		}
		return 1;
	}
}

test('parses an explicit canonical scope and rejects hidden database configuration', () => {
	const options = parseProvisionMarketQualityReplayHeadPostgresV1CliArgs(validArguments());
	assert.equal(options.runtimeRole, 'replay_head_runtime_v1');
	assert.equal(options.scopeId, SCOPE_ID);
	assert.equal(options.scope.namespaceId, NAMESPACE_ID);
	assert.deepEqual(options.checkpointSigner, CHECKPOINT_SIGNER);
	assert.deepEqual(options.witness, WITNESS);

	assert.throws(
		() => parseProvisionMarketQualityReplayHeadPostgresV1CliArgs([
			...validArguments(), '--database-url', 'postgresql://secret@example.invalid/db',
		]),
		/Unknown argument: --database-url/,
	);
	assert.throws(
		() => parseProvisionMarketQualityReplayHeadPostgresV1CliArgs([
			...validArguments(), '--runtime-role', 'another_role',
		]),
		/must occur only once/,
	);
	const injection = validArguments();
	injection[injection.indexOf('--runtime-role') + 1] = 'role";select 1;--';
	assert.throws(
		() => parseProvisionMarketQualityReplayHeadPostgresV1CliArgs(injection),
		/simple lowercase PostgreSQL role name/,
	);
});

test('rejects a wrong derived namespace, malformed scope ID and reused trust identity', () => {
	const namespaceMismatch = validArguments();
	namespaceMismatch[namespaceMismatch.indexOf('--namespace-id') + 1] =
		keccak256(stringToHex('wrong-namespace'));
	assert.throws(
		() => parseProvisionMarketQualityReplayHeadPostgresV1CliArgs(namespaceMismatch),
		/does not match the pinned scope/,
	);
	const malformedScopeId = validArguments();
	malformedScopeId[malformedScopeId.indexOf('--scope-id') + 1] = 'not-a-uuid';
	assert.throws(
		() => parseProvisionMarketQualityReplayHeadPostgresV1CliArgs(malformedScopeId),
		/lowercase UUIDv4/,
	);
	const reusedIdentity = validArguments();
	reusedIdentity[reusedIdentity.indexOf('--witness-address') + 1] = CHECKPOINT_ACCOUNT.address;
	assert.throws(
		() => parseProvisionMarketQualityReplayHeadPostgresV1CliArgs(reusedIdentity),
		/must be distinct/,
	);
});

test('loads only a current-user-owned 0600 single-link generated password file', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'replay-head-provision-password-'));
	try {
		const passwordPath = join(directory, 'password');
		await writeFile(passwordPath, `${PASSWORD}\n`, { mode: 0o600 });
		assert.equal(await loadMarketQualityReplayHeadRuntimePasswordV1(passwordPath), PASSWORD);

		await chmod(passwordPath, 0o640);
		await assert.rejects(
			loadMarketQualityReplayHeadRuntimePasswordV1(passwordPath),
			/mode 0600/,
		);
		await chmod(passwordPath, 0o600);
		await assert.rejects(
			loadMarketQualityReplayHeadRuntimePasswordV1(
				passwordPath,
				(typeof process.getuid === 'function' ? process.getuid() : 0) + 1,
			),
			/owned by the current user/,
		);

		const hardLinkPath = join(directory, 'password-hard-link');
		await link(passwordPath, hardLinkPath);
		await assert.rejects(
			loadMarketQualityReplayHeadRuntimePasswordV1(passwordPath),
			/exactly one hard link/,
		);
		await rm(hardLinkPath);
		const symbolicPath = join(directory, 'password-symbolic-link');
		await symlink(passwordPath, symbolicPath);
		await assert.rejects(
			loadMarketQualityReplayHeadRuntimePasswordV1(symbolicPath),
			/real regular file/,
		);
		await writeFile(passwordPath, 'not-generated\n', { mode: 0o600 });
		await assert.rejects(
			loadMarketQualityReplayHeadRuntimePasswordV1(passwordPath),
			/generated 64-character lowercase hexadecimal password/,
		);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test('creates one restricted role, applies exact grants and inserts one immutable scope', async () => {
	const options = parseProvisionMarketQualityReplayHeadPostgresV1CliArgs(validArguments());
	const database = new FakeProvisioningDatabase();
	const result = await provisionMarketQualityReplayHeadPostgresV1(database, options, PASSWORD);
	assert.deepEqual(result, {
		schemaVersion: 'market-quality-replay-head-postgres-provisioner-v1',
		provisioned: true,
		roleCreated: true,
		scopeCreated: true,
	});
	assert.equal(database.transactionCount, 1);
	assert.deepEqual(database.role, exactRole(options.runtimeRole));
	assert.deepEqual(database.scopes, [scopeRow(options)]);
	const statements = database.executed.map(({ sql }) => sql.replaceAll(/\s+/g, ' ').trim());
	assert.ok(statements.some((sql) => sql.startsWith('CREATE ROLE "replay_head_runtime_v1"')));
	assert.ok(statements.includes(
		'REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM "replay_head_runtime_v1"',
	));
	assert.ok(statements.includes(
		'REVOKE ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA public FROM "replay_head_runtime_v1"',
	));
	assert.ok(statements.includes(
		'REVOKE ALL PRIVILEGES ON TABLE public.market_quality_replay_head_scopes, public.market_quality_replay_head_receipts FROM PUBLIC',
	));
	assert.ok(statements.some((sql) => sql.startsWith(
		'REVOKE ALL PRIVILEGES ON FUNCTION public.append_market_quality_replay_head_receipt(',
	) && sql.endsWith(' FROM PUBLIC')));
	assert.ok(statements.includes(
		'GRANT SELECT ON TABLE public.market_quality_replay_head_scopes, public.market_quality_replay_head_receipts TO "replay_head_runtime_v1"',
	));
	assert.ok(statements.some((sql) => sql.startsWith(
		'GRANT EXECUTE ON FUNCTION public.append_market_quality_replay_head_receipt(',
	)));
});

test('is idempotent for one exact existing role and immutable scope', async () => {
	const options = parseProvisionMarketQualityReplayHeadPostgresV1CliArgs(validArguments());
	const database = new FakeProvisioningDatabase();
	database.role = exactRole(options.runtimeRole);
	database.scopes = [scopeRow(options)];
	const result = await provisionMarketQualityReplayHeadPostgresV1(database, options, PASSWORD);
	assert.equal(result.roleCreated, false);
	assert.equal(result.scopeCreated, false);
	assert.equal(database.scopes.length, 1);
	assert.ok(database.executed.some(({ sql }) => sql.startsWith('ALTER ROLE ')));
	assert.ok(!database.executed.some(({ sql }) =>
		sql.includes('INSERT INTO public.market_quality_replay_head_scopes')));
});

test('refuses to recreate a role name already retained by an immutable scope', async () => {
	const options = parseProvisionMarketQualityReplayHeadPostgresV1CliArgs(validArguments());
	const database = new FakeProvisioningDatabase();
	database.scopes = [scopeRow(options)];
	await assert.rejects(
		provisionMarketQualityReplayHeadPostgresV1(database, options, PASSWORD),
		/bound runtime role is missing; refusing role-name reauthorization/,
	);
	assert.equal(database.role, null);
	assert.equal(database.executed.length, 0);
});

test('refuses to authorize a pre-existing role without its immutable scope', async () => {
	const options = parseProvisionMarketQualityReplayHeadPostgresV1CliArgs(validArguments());
	const database = new FakeProvisioningDatabase();
	database.role = exactRole(options.runtimeRole);
	await assert.rejects(
		provisionMarketQualityReplayHeadPostgresV1(database, options, PASSWORD),
		/pre-existing role authorization/,
	);
	assert.deepEqual(database.role, exactRole(options.runtimeRole));
	assert.equal(database.scopes.length, 0);
	assert.equal(database.executed.length, 0);
});

test('repairs and verifies target PUBLIC ACL drift without touching unrelated objects', async () => {
	const options = parseProvisionMarketQualityReplayHeadPostgresV1CliArgs(validArguments());
	const database = new FakeProvisioningDatabase();
	database.publicHasReplayTablePrivileges = true;
	database.publicCanExecuteAppend = true;
	await provisionMarketQualityReplayHeadPostgresV1(database, options, PASSWORD);
	assert.equal(database.publicHasReplayTablePrivileges, false);
	assert.equal(database.publicCanExecuteAppend, false);
	const statements = database.executed.map(({ sql }) => sql.replaceAll(/\s+/g, ' ').trim());
	assert.equal(statements.filter((sql) => sql.includes(' FROM PUBLIC')).length, 2);
});

test('rejects role membership, object ownership and unsafe pre-existing attributes', async () => {
	const options = parseProvisionMarketQualityReplayHeadPostgresV1CliArgs(validArguments());
	for (const [field, value, message] of [
		['membershipCount', 1, /must not have role memberships/],
		['ownedObjectCount', 1, /must not own database objects/],
		['rolsuper', true, /unsafe attributes/],
		['rolconnlimit', 1, /unsafe attributes/],
		['rolvaliduntil', new Date('2099-01-01T00:00:00.000Z'), /unsafe attributes/],
		['rolconfig', ['statement_timeout=1'], /unsafe attributes/],
	] as const) {
		const database = new FakeProvisioningDatabase();
		database.role = { ...exactRole(options.runtimeRole), [field]: value };
		database.scopes = [scopeRow(options)];
		await assert.rejects(
			provisionMarketQualityReplayHeadPostgresV1(database, options, PASSWORD),
			message,
		);
		assert.ok(!database.executed.some(({ sql }) => sql.startsWith('ALTER ROLE ')));
	}
});

test('rejects role-name reuse and any immutable scope identity mismatch before DDL', async () => {
	const options = parseProvisionMarketQualityReplayHeadPostgresV1CliArgs(validArguments());
	for (const conflicting of [
		{ ...scopeRow(options), storeId: keccak256(stringToHex('other-store')) },
		{ ...scopeRow(options), witnessKeyId: 'different-witness' },
		{ ...scopeRow(options), id: 'e4356197-b2e2-4512-b8aa-ee014be7bcb9' },
	]) {
		const database = new FakeProvisioningDatabase();
		database.role = exactRole(options.runtimeRole);
		database.scopes = [conflicting];
		await assert.rejects(
			provisionMarketQualityReplayHeadPostgresV1(database, options, PASSWORD),
			/already bound to a different immutable configuration/,
		);
		assert.equal(database.executed.length, 0);
	}
});

test('fails closed for a missing migration, malformed password or excessive privilege', async () => {
	const options = parseProvisionMarketQualityReplayHeadPostgresV1CliArgs(validArguments());
	const missingSchema = new FakeProvisioningDatabase();
	missingSchema.schemaInstalled = false;
	await assert.rejects(
		provisionMarketQualityReplayHeadPostgresV1(missingSchema, options, PASSWORD),
		/migration is not fully installed/,
	);
	await assert.rejects(
		provisionMarketQualityReplayHeadPostgresV1(
			new FakeProvisioningDatabase(),
			options,
			"bad-password'; select 1; --",
		),
		/not in the generated format/,
	);
	const excessive = new FakeProvisioningDatabase();
	excessive.forceUnsafePrivileges = true;
	await assert.rejects(
		provisionMarketQualityReplayHeadPostgresV1(excessive, options, PASSWORD),
		/exact required effective privileges/,
	);
});
