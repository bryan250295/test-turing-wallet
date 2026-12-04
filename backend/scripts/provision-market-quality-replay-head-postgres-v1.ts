import 'dotenv/config';
import { lstat } from 'node:fs/promises';
import { getAddress, isAddress, isAddressEqual, zeroAddress, type Address, type Hex } from 'viem';
import {
	buildMarketQualityReplayHeadScopeHeadersV1,
	parseMarketQualityReplayHeadScopeHeadersV1,
	type MarketQualityReplayHeadScopeV1,
} from './publish-market-quality-replay-head-v1';
import { readBoundedStableRegularFile } from './verify-market-quality-replay-v2';
import { deriveMarketQualityReplayHeadNamespaceIdV1 } from '../src/market/market-quality-replay-head-receipt-v1';
import { databaseAdapterForConnectionString } from '../src/database/adapter';
import { PrismaClient } from '../generated/prisma/client';

export const MARKET_QUALITY_REPLAY_HEAD_POSTGRES_PROVISIONER_V1_SCHEMA_VERSION =
	'market-quality-replay-head-postgres-provisioner-v1' as const;

const SIMPLE_POSTGRES_ROLE_PATTERN = /^[a-z_][a-z0-9_]{0,62}$/;
const GENERATED_PASSWORD_PATTERN = /^[0-9a-f]{64}$/;
const KEY_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/;
const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MAXIMUM_PASSWORD_FILE_BYTES = 65;
const APPEND_FUNCTION_SIGNATURE =
	'public.append_market_quality_replay_head_receipt(uuid,numeric,text,text,text,numeric,text,text,text,numeric,text,text)';

const VALUE_FLAGS = [
	'--runtime-role',
	'--runtime-password-file',
	'--scope-id',
	'--store-id',
	'--environment-id',
	'--namespace-id',
	'--ledger-id',
	'--deployment-id',
	'--checkpoint-signer-key-id',
	'--checkpoint-signer-address',
	'--witness-key-id',
	'--witness-address',
] as const;
type ValueFlag = typeof VALUE_FLAGS[number];

export interface ProvisionMarketQualityReplayHeadPostgresV1Options {
	runtimeRole: string;
	runtimePasswordPath: string;
	scopeId: string;
	scope: MarketQualityReplayHeadScopeV1;
	checkpointSigner: { keyId: string; address: Address };
	witness: { keyId: string; address: Address };
}

export interface MarketQualityReplayHeadProvisioningTransactionV1 {
	query<T extends object>(sql: string, ...values: readonly unknown[]): Promise<T[]>;
	execute(sql: string, ...values: readonly unknown[]): Promise<number>;
}

export interface MarketQualityReplayHeadProvisioningDatabaseV1 {
	transaction<T>(
		operation: (transaction: MarketQualityReplayHeadProvisioningTransactionV1) => Promise<T>,
	): Promise<T>;
}

interface RoleRow {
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
}

interface SchemaRow {
	databaseName: string;
	scopeTable: string | null;
	receiptTable: string | null;
	appendFunction: string | null;
}

interface ScopeRow {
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

interface PrivilegeRow {
	canConnect: boolean;
	canUseSchema: boolean;
	canCreateInSchema: boolean;
	publicHasReplayTablePrivileges: boolean;
	publicCanExecuteAppend: boolean;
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

export interface ProvisionMarketQualityReplayHeadPostgresV1Result {
	schemaVersion: typeof MARKET_QUALITY_REPLAY_HEAD_POSTGRES_PROVISIONER_V1_SCHEMA_VERSION;
	provisioned: true;
	roleCreated: boolean;
	scopeCreated: boolean;
}

function requiredValue(values: ReadonlyMap<ValueFlag, string>, flag: ValueFlag) {
	const value = values.get(flag);
	if (value === undefined || value.length === 0) throw new Error(`${flag} is required.`);
	if (value.includes('\0') || value.trim() !== value) {
		throw new Error(`${flag} must not contain surrounding whitespace or a NUL byte.`);
	}
	return value;
}

function canonicalKeyId(value: string, flag: string) {
	if (!KEY_ID_PATTERN.test(value)) throw new Error(`${flag} is invalid.`);
	return value;
}

function canonicalAddress(value: string, flag: string) {
	if (!isAddress(value, { strict: true }) || isAddressEqual(value, zeroAddress)) {
		throw new Error(`${flag} must be a non-zero checksummed address.`);
	}
	const address = getAddress(value);
	if (address !== value) throw new Error(`${flag} must use its checksummed form.`);
	return address;
}

/** Parse a single immutable scope and its two distinct public trust identities. */
export function parseProvisionMarketQualityReplayHeadPostgresV1CliArgs(
	argv: readonly string[],
): ProvisionMarketQualityReplayHeadPostgresV1Options {
	const values = new Map<ValueFlag, string>();
	for (let index = 0; index < argv.length; index += 1) {
		const argument = argv[index]!;
		const flag = VALUE_FLAGS.find((candidate) => candidate === argument);
		if (flag === undefined) throw new Error(`Unknown argument: ${argument}`);
		if (values.has(flag)) throw new Error(`${flag} must occur only once.`);
		const value = argv[index + 1];
		if (value === undefined || value.startsWith('--')) throw new Error(`${flag} requires a value.`);
		values.set(flag, value);
		index += 1;
	}

	const runtimeRole = requiredValue(values, '--runtime-role');
	if (!SIMPLE_POSTGRES_ROLE_PATTERN.test(runtimeRole)) {
		throw new Error('--runtime-role must be a simple lowercase PostgreSQL role name.');
	}
	const scopeId = requiredValue(values, '--scope-id');
	if (!UUID_V4_PATTERN.test(scopeId)) throw new Error('--scope-id must be a lowercase UUIDv4.');
	const checkpointSigner = {
		keyId: canonicalKeyId(
			requiredValue(values, '--checkpoint-signer-key-id'),
			'--checkpoint-signer-key-id',
		),
		address: canonicalAddress(
			requiredValue(values, '--checkpoint-signer-address'),
			'--checkpoint-signer-address',
		),
	};
	const witness = {
		keyId: canonicalKeyId(requiredValue(values, '--witness-key-id'), '--witness-key-id'),
		address: canonicalAddress(requiredValue(values, '--witness-address'), '--witness-address'),
	};
	if (checkpointSigner.keyId === witness.keyId
		|| isAddressEqual(checkpointSigner.address, witness.address)) {
		throw new Error('Checkpoint signer and replay-head witness identities must be distinct.');
	}
	const scope = parseMarketQualityReplayHeadScopeHeadersV1(
		buildMarketQualityReplayHeadScopeHeadersV1({
			storeId: requiredValue(values, '--store-id') as Hex,
			environmentId: requiredValue(values, '--environment-id') as Hex,
			namespaceId: requiredValue(values, '--namespace-id') as Hex,
			ledgerId: requiredValue(values, '--ledger-id') as Hex,
			deploymentId: requiredValue(values, '--deployment-id') as Hex,
		}),
	);
	const expectedNamespaceId = deriveMarketQualityReplayHeadNamespaceIdV1({
		environmentId: scope.environmentId,
		ledgerId: scope.ledgerId,
		deploymentId: scope.deploymentId,
		checkpointSigner,
	});
	if (scope.namespaceId !== expectedNamespaceId) {
		throw new Error('--namespace-id does not match the pinned scope and checkpoint signer.');
	}
	return {
		runtimeRole,
		runtimePasswordPath: requiredValue(values, '--runtime-password-file'),
		scopeId,
		scope,
		checkpointSigner,
		witness,
	};
}

function sameStableFile(
	left: Awaited<ReturnType<typeof lstat>>,
	right: Awaited<ReturnType<typeof lstat>>,
) {
	return left.dev === right.dev
		&& left.ino === right.ino
		&& left.mode === right.mode
		&& left.uid === right.uid
		&& left.nlink === right.nlink
		&& left.size === right.size
		&& left.mtimeMs === right.mtimeMs
		&& left.ctimeMs === right.ctimeMs;
}

/** Read one generated password without accepting links, loose modes or foreign ownership. */
export async function loadMarketQualityReplayHeadRuntimePasswordV1(
	path: string,
	expectedUid = typeof process.getuid === 'function' ? process.getuid() : undefined,
) {
	if (expectedUid === undefined) {
		throw new Error('Runtime password loading requires an operating-system owner check.');
	}
	const before = await lstat(path);
	if (before.isSymbolicLink() || !before.isFile()) {
		throw new Error('Runtime password file must be a real regular file.');
	}
	if ((before.mode & 0o7777) !== 0o600) {
		throw new Error('Runtime password file must have mode 0600.');
	}
	if (before.uid !== expectedUid) {
		throw new Error('Runtime password file must be owned by the current user.');
	}
	if (before.nlink !== 1) {
		throw new Error('Runtime password file must have exactly one hard link.');
	}
	const bytes = await readBoundedStableRegularFile(
		path,
		MAXIMUM_PASSWORD_FILE_BYTES,
		'Runtime password file',
	);
	try {
		const after = await lstat(path);
		if (!sameStableFile(before, after)) {
			throw new Error('Runtime password file changed while it was being read.');
		}
		const text = bytes.toString('ascii');
		if (Buffer.from(text, 'ascii').compare(bytes) !== 0) {
			throw new Error('Runtime password file must contain ASCII only.');
		}
		const password = text.endsWith('\n') ? text.slice(0, -1) : text;
		if (!GENERATED_PASSWORD_PATTERN.test(password)
			|| (text.length !== 64 && text.length !== 65)) {
			throw new Error('Runtime password file must contain one generated 64-character lowercase hexadecimal password.');
		}
		return password;
	} finally {
		bytes.fill(0);
	}
}

function quoteIdentifier(value: string) {
	return `"${value.replaceAll('"', '""')}"`;
}

function roleIsExact(row: RoleRow) {
	return row.rolcanlogin
		&& !row.rolsuper
		&& !row.rolinherit
		&& !row.rolcreaterole
		&& !row.rolcreatedb
		&& !row.rolreplication
		&& !row.rolbypassrls
		&& row.rolconnlimit === -1
		&& row.rolvaliduntil === null
		&& row.rolconfig === null;
}

function scopeRowIsExact(
	row: ScopeRow,
	options: ProvisionMarketQualityReplayHeadPostgresV1Options,
) {
	return row.id === options.scopeId
		&& row.runtimeRole === options.runtimeRole
		&& row.storeId === options.scope.storeId
		&& row.environmentId === options.scope.environmentId
		&& row.namespaceId === options.scope.namespaceId
		&& row.ledgerId === options.scope.ledgerId
		&& row.deploymentId === options.scope.deploymentId
		&& row.checkpointSignerKeyId === options.checkpointSigner.keyId
		&& isAddress(row.checkpointSignerAddress, { strict: true })
		&& isAddressEqual(row.checkpointSignerAddress, options.checkpointSigner.address)
		&& row.witnessKeyId === options.witness.keyId
		&& isAddress(row.witnessAddress, { strict: true })
		&& isAddressEqual(row.witnessAddress, options.witness.address);
}

const ROLE_QUERY = `
	SELECT r.rolname, r.rolsuper, r.rolinherit, r.rolcreaterole, r.rolcreatedb,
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
`;

const SCOPE_QUERY = `
	SELECT "id"::text AS "id", "runtimeRole", "storeId", "environmentId",
		"namespaceId", "ledgerId", "deploymentId", "checkpointSignerKeyId",
		"checkpointSignerAddress", "witnessKeyId", "witnessAddress"
	FROM public.market_quality_replay_head_scopes
	WHERE "runtimeRole" = $1
		OR "id" = $2::uuid
		OR (
			"storeId" = $3 AND "environmentId" = $4 AND "namespaceId" = $5
			AND "ledgerId" = $6 AND "deploymentId" = $7
		)
	ORDER BY "createdAt" ASC
`;

async function loadScopeRows(
	transaction: MarketQualityReplayHeadProvisioningTransactionV1,
	options: ProvisionMarketQualityReplayHeadPostgresV1Options,
) {
	return transaction.query<ScopeRow>(
		SCOPE_QUERY,
		options.runtimeRole,
		options.scopeId,
		options.scope.storeId,
		options.scope.environmentId,
		options.scope.namespaceId,
		options.scope.ledgerId,
		options.scope.deploymentId,
	);
}

function assertScopeRowsAreCompatible(
	rows: readonly ScopeRow[],
	options: ProvisionMarketQualityReplayHeadPostgresV1Options,
) {
	if (rows.length > 1 || (rows.length === 1 && !scopeRowIsExact(rows[0]!, options))) {
		throw new Error(
			'Replay-head role, scope ID or five-field scope is already bound to a different immutable configuration.',
		);
	}
}

async function executeExactPrivileges(
	transaction: MarketQualityReplayHeadProvisioningTransactionV1,
	runtimeRole: string,
	databaseName: string,
) {
	const role = quoteIdentifier(runtimeRole);
	const database = quoteIdentifier(databaseName);
	await transaction.execute(`REVOKE ALL PRIVILEGES ON DATABASE ${database} FROM ${role}`);
	await transaction.execute(`GRANT CONNECT ON DATABASE ${database} TO ${role}`);
	await transaction.execute(`REVOKE ALL PRIVILEGES ON SCHEMA public FROM ${role}`);
	await transaction.execute(`REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM ${role}`);
	await transaction.execute(`REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM ${role}`);
	await transaction.execute(`REVOKE ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA public FROM ${role}`);
	await transaction.execute(
		'REVOKE ALL PRIVILEGES ON TABLE public.market_quality_replay_head_scopes, '
		+ 'public.market_quality_replay_head_receipts FROM PUBLIC',
	);
	await transaction.execute(
		`REVOKE ALL PRIVILEGES ON FUNCTION ${APPEND_FUNCTION_SIGNATURE} FROM PUBLIC`,
	);
	await transaction.execute(`GRANT USAGE ON SCHEMA public TO ${role}`);
	await transaction.execute(
		'GRANT SELECT ON TABLE public.market_quality_replay_head_scopes, '
		+ `public.market_quality_replay_head_receipts TO ${role}`,
	);
	await transaction.execute(
		`GRANT EXECUTE ON FUNCTION ${APPEND_FUNCTION_SIGNATURE} TO ${role}`,
	);
}

async function verifyExactPrivileges(
	transaction: MarketQualityReplayHeadProvisioningTransactionV1,
	runtimeRole: string,
) {
	const rows = await transaction.query<PrivilegeRow>(`
		SELECT
			has_database_privilege($1, current_database(), 'CONNECT') AS "canConnect",
			has_schema_privilege($1, 'public', 'USAGE') AS "canUseSchema",
			has_schema_privilege($1, 'public', 'CREATE') AS "canCreateInSchema",
			EXISTS (
				SELECT 1
				FROM pg_catalog.pg_class c
				CROSS JOIN LATERAL pg_catalog.aclexplode(
					COALESCE(c.relacl, pg_catalog.acldefault('r'::"char", c.relowner))
				) acl
				WHERE c.oid IN (
					to_regclass('public.market_quality_replay_head_scopes'),
					to_regclass('public.market_quality_replay_head_receipts')
				) AND acl.grantee = 0
			) AS "publicHasReplayTablePrivileges",
			EXISTS (
				SELECT 1
				FROM pg_catalog.pg_proc p
				CROSS JOIN LATERAL pg_catalog.aclexplode(
					COALESCE(p.proacl, pg_catalog.acldefault('f'::"char", p.proowner))
				) acl
				WHERE p.oid = to_regprocedure($2) AND acl.grantee = 0
			) AS "publicCanExecuteAppend",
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
	`, runtimeRole, APPEND_FUNCTION_SIGNATURE);
	const row = rows[0];
	if (rows.length !== 1 || row === undefined
		|| !row.canConnect || !row.canUseSchema || row.canCreateInSchema
		|| row.publicHasReplayTablePrivileges || row.publicCanExecuteAppend
		|| !row.canSelectScopes || !row.canSelectReceipts || !row.canExecuteAppend
		|| row.canInsertScopes || row.canUpdateScopes || row.canDeleteScopes || row.canTruncateScopes
		|| row.canInsertReceipts || row.canUpdateReceipts || row.canDeleteReceipts || row.canTruncateReceipts) {
		throw new Error('Replay-head runtime role does not have the exact required effective privileges.');
	}
}

/** Provision one role/scope transaction without exposing the database credential or password. */
export async function provisionMarketQualityReplayHeadPostgresV1(
	database: MarketQualityReplayHeadProvisioningDatabaseV1,
	options: ProvisionMarketQualityReplayHeadPostgresV1Options,
	runtimePassword: string,
): Promise<ProvisionMarketQualityReplayHeadPostgresV1Result> {
	if (!GENERATED_PASSWORD_PATTERN.test(runtimePassword)) {
		throw new Error('Runtime password is not in the generated format.');
	}
	return database.transaction(async (transaction) => {
		await transaction.query(
			'SELECT pg_catalog.pg_advisory_xact_lock(735209184102346731::bigint)::text AS "lockAcquired"',
		);
		const schemaRows = await transaction.query<SchemaRow>(`
			SELECT current_database() AS "databaseName",
				to_regclass('public.market_quality_replay_head_scopes')::text AS "scopeTable",
				to_regclass('public.market_quality_replay_head_receipts')::text AS "receiptTable",
				to_regprocedure($1)::text AS "appendFunction"
		`, APPEND_FUNCTION_SIGNATURE);
		const schema = schemaRows[0];
		if (schemaRows.length !== 1 || schema === undefined
			|| schema.scopeTable === null || schema.receiptTable === null
			|| schema.appendFunction === null || schema.databaseName.length === 0) {
			throw new Error('Replay-head PostgreSQL migration is not fully installed.');
		}

		const initialScopeRows = await loadScopeRows(transaction, options);
		assertScopeRowsAreCompatible(initialScopeRows, options);
		const roleRows = await transaction.query<RoleRow>(ROLE_QUERY, options.runtimeRole);
		if (roleRows.length > 1) throw new Error('Replay-head runtime role lookup is ambiguous.');
		const existingRole = roleRows[0];
		if (existingRole === undefined && initialScopeRows.length !== 0) {
			throw new Error(
				'Replay-head immutable scope exists but its bound runtime role is missing; refusing role-name reauthorization.',
			);
		}
		if (existingRole !== undefined && initialScopeRows.length === 0) {
			throw new Error(
				'Replay-head runtime role already exists without its immutable scope; refusing pre-existing role authorization.',
			);
		}
		if (existingRole !== undefined) {
			if (existingRole.membershipCount !== 0) {
				throw new Error('Replay-head runtime role must not have role memberships.');
			}
			if (existingRole.ownedObjectCount !== 0) {
				throw new Error('Replay-head runtime role must not own database objects.');
			}
			if (!roleIsExact(existingRole)) {
				throw new Error('Existing replay-head runtime role has unsafe attributes.');
			}
		}

		const role = quoteIdentifier(options.runtimeRole);
		await transaction.execute("SET LOCAL password_encryption = 'scram-sha-256'");
		if (existingRole === undefined) {
			await transaction.execute(
				`CREATE ROLE ${role} WITH LOGIN PASSWORD '${runtimePassword}' `
				+ 'NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS',
			);
		} else {
			await transaction.execute(
				`ALTER ROLE ${role} WITH LOGIN PASSWORD '${runtimePassword}' `
				+ 'NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS',
			);
		}
		await executeExactPrivileges(transaction, options.runtimeRole, schema.databaseName);

		let scopeCreated = false;
		if (initialScopeRows.length === 0) {
			await transaction.execute(`
				INSERT INTO public.market_quality_replay_head_scopes (
					"id", "runtimeRole", "storeId", "environmentId", "namespaceId",
					"ledgerId", "deploymentId", "checkpointSignerKeyId",
					"checkpointSignerAddress", "witnessKeyId", "witnessAddress"
				) VALUES (
					$1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11
				)
			`,
			options.scopeId,
			options.runtimeRole,
			options.scope.storeId,
			options.scope.environmentId,
			options.scope.namespaceId,
			options.scope.ledgerId,
			options.scope.deploymentId,
			options.checkpointSigner.keyId,
			options.checkpointSigner.address,
			options.witness.keyId,
			options.witness.address,
			);
			scopeCreated = true;
		}

		const verifiedRoles = await transaction.query<RoleRow>(ROLE_QUERY, options.runtimeRole);
		if (verifiedRoles.length !== 1 || !roleIsExact(verifiedRoles[0]!)
			|| verifiedRoles[0]!.membershipCount !== 0
			|| verifiedRoles[0]!.ownedObjectCount !== 0) {
			throw new Error('Replay-head runtime role verification failed after provisioning.');
		}
		await verifyExactPrivileges(transaction, options.runtimeRole);
		const verifiedScopes = await loadScopeRows(transaction, options);
		if (verifiedScopes.length !== 1 || !scopeRowIsExact(verifiedScopes[0]!, options)) {
			throw new Error('Replay-head immutable scope verification failed after provisioning.');
		}
		return {
			schemaVersion: MARKET_QUALITY_REPLAY_HEAD_POSTGRES_PROVISIONER_V1_SCHEMA_VERSION,
			provisioned: true,
			roleCreated: existingRole === undefined,
			scopeCreated,
		};
	});
}

export function marketQualityReplayHeadProvisioningDatabaseV1(
	client: PrismaClient,
): MarketQualityReplayHeadProvisioningDatabaseV1 {
	return {
		transaction: <T>(operation: (
			transaction: MarketQualityReplayHeadProvisioningTransactionV1,
		) => Promise<T>) => client.$transaction(
			(transaction) => operation({
				query: <R extends object>(sql: string, ...values: readonly unknown[]) =>
					transaction.$queryRawUnsafe<R[]>(sql, ...values),
				execute: (sql: string, ...values: readonly unknown[]) =>
					transaction.$executeRawUnsafe(sql, ...values),
			}),
			{ isolationLevel: 'Serializable', maxWait: 5_000, timeout: 30_000 },
		),
	};
}

export async function main(argv = process.argv.slice(2)) {
	const options = parseProvisionMarketQualityReplayHeadPostgresV1CliArgs(argv);
	const administratorConnectionString = process.env.DATABASE_URL;
	if (!administratorConnectionString?.startsWith('postgresql://')) {
		throw new Error('DATABASE_URL must provide the administrator connection outside command arguments.');
	}
	const runtimePassword = await loadMarketQualityReplayHeadRuntimePasswordV1(
		options.runtimePasswordPath,
	);
	const client = new PrismaClient({
		adapter: databaseAdapterForConnectionString(administratorConnectionString),
	});
	try {
		await provisionMarketQualityReplayHeadPostgresV1(
			marketQualityReplayHeadProvisioningDatabaseV1(client),
			options,
			runtimePassword,
		);
		process.stdout.write('Replay-head PostgreSQL role and immutable scope provisioned.\n');
	} finally {
		await client.$disconnect();
	}
}

if (require.main === module) {
	void main().catch(() => {
		process.stderr.write(
			'Replay-head PostgreSQL provisioning failed. Check administrator access, private password file and immutable public configuration.\n',
		);
		process.exitCode = 1;
	});
}
