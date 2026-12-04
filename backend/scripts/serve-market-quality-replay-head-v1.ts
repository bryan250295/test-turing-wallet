import { createServer, type Server } from 'node:http';
import type { BigIntStats } from 'node:fs';
import { lstat, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { getAddress, isAddress, isAddressEqual, zeroAddress, type Address } from 'viem';
import { PrismaClient } from '../generated/prisma/client';
import {
	buildMarketQualityReplayHeadScopeHeadersV1,
	loadMarketQualityReplayHeadAuthToken,
	parseMarketQualityReplayHeadScopeHeadersV1,
	type MarketQualityReplayHeadScopeV1,
} from './publish-market-quality-replay-head-v1';
import { loadMarketQualityReplayCheckpointSigner } from './checkpoint-market-quality-replay-anchor-v1';
import type { MarketQualityReplayCheckpointV1Signer } from '../src/market/market-quality-replay-checkpoint-v1';
import {
	MARKET_QUALITY_REPLAY_HEAD_HTTP_V1_PATH,
	createMarketQualityReplayHeadHttpHandlerV1,
} from '../src/market/market-quality-replay-head-http-v1';
import { databaseAdapterForConnectionString } from '../src/database/adapter';
import type { MarketQualityReplayHeadServiceV1 } from '../src/market/market-quality-replay-head-service-contract-v1';
import { MarketQualityReplayHeadFileServiceV1 } from '../src/market/market-quality-replay-head-service-v1';
import {
	MarketQualityReplayHeadPostgresServiceV1,
	type MarketQualityReplayHeadPostgresClientV1,
	type MarketQualityReplayHeadPostgresServiceV1Options,
} from '../src/market/market-quality-replay-head-postgres-service-v1';
import {
	readBoundedStableRegularFile,
	StableRegularFileChangedError,
} from './verify-market-quality-replay-v2';

export const MARKET_QUALITY_REPLAY_HEAD_SERVER_V1_SCHEMA_VERSION =
	'market-quality-replay-head-local-reference-server-v1' as const;
export const MARKET_QUALITY_REPLAY_HEAD_SERVER_V1_HEADERS_TIMEOUT_MS = 5_000;
export const MARKET_QUALITY_REPLAY_HEAD_SERVER_V1_REQUEST_TIMEOUT_MS = 10_000;
export const MARKET_QUALITY_REPLAY_HEAD_SERVER_V1_KEEP_ALIVE_TIMEOUT_MS = 5_000;

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 3102;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1']);
const MAX_POSTGRES_DATABASE_URL_BYTES = 4_096;
const SIMPLE_POSTGRES_ROLE_PATTERN = /^[a-z_][a-z0-9_]{0,62}$/;

interface ServeMarketQualityReplayHeadV1CommonOptions {
	host: string;
	port: number;
	witnessPrivateKeyPath: string;
	authTokenPath: string | null;
	allowUnauthenticatedLoopback: boolean;
	scope: MarketQualityReplayHeadScopeV1;
	checkpointSigner: MarketQualityReplayCheckpointV1Signer;
	witness: { keyId: string; address: Address };
}

export type ServeMarketQualityReplayHeadV1Options = ServeMarketQualityReplayHeadV1CommonOptions & (
	| {
		storageBackend: 'file';
		stateDirectory: string;
		postgresDatabaseUrlPath: null;
		postgresRuntimeRole: null;
	}
	| {
		storageBackend: 'postgres';
		stateDirectory: null;
		postgresDatabaseUrlPath: string;
		postgresRuntimeRole: string;
	}
);

export interface LoadedMarketQualityReplayHeadServerV1 {
	service: MarketQualityReplayHeadServiceV1;
	bearerToken: string | null;
	storageBackend: ServeMarketQualityReplayHeadV1Options['storageBackend'];
	dispose(): Promise<void>;
}

export interface MarketQualityReplayHeadPostgresRuntimeHandleV1 {
	client: MarketQualityReplayHeadPostgresClientV1;
	connect(): Promise<void>;
	disconnect(): Promise<void>;
}

export interface LoadMarketQualityReplayHeadServerV1Dependencies {
	createPostgresRuntime(connectionString: string): MarketQualityReplayHeadPostgresRuntimeHandleV1;
	openPostgresService(
		options: MarketQualityReplayHeadPostgresServiceV1Options,
	): Promise<MarketQualityReplayHeadServiceV1>;
}

function prismaPostgresRuntime(connectionString: string): MarketQualityReplayHeadPostgresRuntimeHandleV1 {
	const prisma = new PrismaClient({
		adapter: databaseAdapterForConnectionString(connectionString),
	});
	return {
		client: {
			$transaction: (operation, options) => prisma.$transaction(
				(transaction) => operation(transaction),
				options,
			),
		},
		connect: () => prisma.$connect(),
		disconnect: () => prisma.$disconnect(),
	};
}

const DEFAULT_LOAD_DEPENDENCIES: LoadMarketQualityReplayHeadServerV1Dependencies = {
	createPostgresRuntime: prismaPostgresRuntime,
	openPostgresService: (options) => MarketQualityReplayHeadPostgresServiceV1.open(options),
};

function requiredValue(values: ReadonlyMap<string, string>, name: string) {
	const value = values.get(name);
	if (value === undefined || value.length === 0) throw new Error(`${name} is required.`);
	return value;
}

function canonicalAddress(value: string, label: string) {
	if (!isAddress(value, { strict: true }) || isAddressEqual(value, zeroAddress)) {
		throw new Error(`${label} must be a non-zero checksummed address.`);
	}
	const address = getAddress(value);
	if (address !== value) throw new Error(`${label} must use its checksummed form.`);
	return address;
}

function canonicalPort(value: string) {
	if (!/^[1-9][0-9]*$/.test(value)) throw new Error('--port must be a positive integer.');
	const port = Number(value);
	if (!Number.isSafeInteger(port) || port > 65_535) {
		throw new Error('--port is outside the TCP port range.');
	}
	return port;
}

function sameMetadata(left: BigIntStats, right: BigIntStats) {
	return left.dev === right.dev && left.ino === right.ino && left.mode === right.mode
		&& left.uid === right.uid && left.nlink === right.nlink && left.size === right.size
		&& left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs;
}

function currentUid() {
	return typeof process.getuid === 'function' ? BigInt(process.getuid()) : null;
}

async function loadPrivatePostgresDatabaseUrl(path: string, runtimeRole: string) {
	const resolved = resolve(path);
	const before = await lstat(resolved, { bigint: true });
	if (before.isSymbolicLink() || !before.isFile()) {
		throw new Error('Replay head PostgreSQL database URL must be a real regular file.');
	}
	if ((before.mode & 0o777n) !== 0o600n) {
		throw new Error('Replay head PostgreSQL database URL must have mode 0600.');
	}
	const uid = currentUid();
	if (uid !== null && before.uid !== uid) {
		throw new Error('Replay head PostgreSQL database URL must be owned by the current user.');
	}
	if (before.nlink !== 1n) {
		throw new Error('Replay head PostgreSQL database URL must not have additional hard-link aliases.');
	}
	let bytes: Buffer;
	try {
		bytes = await readBoundedStableRegularFile(
			resolved,
			MAX_POSTGRES_DATABASE_URL_BYTES,
			'Replay head PostgreSQL database URL',
		);
	} catch (error) {
		if (error instanceof StableRegularFileChangedError) {
			throw new Error('Replay head PostgreSQL database URL changed while being read.', { cause: error });
		}
		throw error;
	}
	const after = await lstat(resolved, { bigint: true });
	if (!sameMetadata(before, after)) {
		throw new Error('Replay head PostgreSQL database URL changed while being read.');
	}
	let raw: string;
	try {
		raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
	} catch (error) {
		throw new Error('Replay head PostgreSQL database URL is not valid UTF-8.', { cause: error });
	} finally {
		bytes.fill(0);
	}
	const connectionString = raw.endsWith('\n') ? raw.slice(0, -1) : raw;
	if (connectionString.length === 0 || /[\r\n\t ]/.test(connectionString)) {
		throw new Error('Replay head PostgreSQL database URL must contain exactly one URL.');
	}
	let url: URL;
	try {
		url = new URL(connectionString);
	} catch (error) {
		throw new Error('Replay head PostgreSQL database URL is invalid.', { cause: error });
	}
	let username: string;
	try {
		username = decodeURIComponent(url.username);
	} catch (error) {
		throw new Error('Replay head PostgreSQL database URL username is invalid.', { cause: error });
	}
	if (url.protocol !== 'postgresql:' || url.hostname.length === 0
		|| url.pathname.length <= 1 || url.password.length === 0 || url.hash.length > 0) {
		throw new Error('Replay head PostgreSQL database URL must be a complete postgresql URL.');
	}
	if (username !== runtimeRole) {
		throw new Error('Replay head PostgreSQL database URL username must match --postgres-runtime-role.');
	}
	return connectionString;
}

async function assertDistinctPrivateFiles(paths: readonly string[]) {
	const resolved = paths.map((path) => resolve(path));
	if (new Set(resolved).size !== resolved.length) {
		throw new Error('Replay head private inputs must use separate files.');
	}
	const files = await Promise.all(resolved.map((path) => stat(path)));
	for (let left = 0; left < files.length; left += 1) {
		for (let right = left + 1; right < files.length; right += 1) {
			if (files[left]!.dev === files[right]!.dev && files[left]!.ino === files[right]!.ino) {
				throw new Error('Replay head private inputs must use separate files.');
			}
		}
	}
}

export function parseServeMarketQualityReplayHeadV1CliArgs(
	argv: readonly string[],
): ServeMarketQualityReplayHeadV1Options {
	const valueArguments = new Set([
		'--host',
		'--port',
		'--storage-backend',
		'--state-dir',
		'--postgres-database-url-file',
		'--postgres-runtime-role',
		'--witness-private-key',
		'--auth-token-file',
		'--store-id',
		'--environment-id',
		'--namespace-id',
		'--ledger-id',
		'--deployment-id',
		'--expected-checkpoint-key-id',
		'--expected-checkpoint-signer-address',
		'--witness-key-id',
		'--expected-witness-address',
	]);
	const values = new Map<string, string>();
	let allowUnauthenticatedLoopback = false;
	for (let index = 0; index < argv.length; index += 1) {
		const argument = argv[index]!;
		if (argument === '--allow-unauthenticated-loopback') {
			if (allowUnauthenticatedLoopback) throw new Error(`${argument} must occur only once.`);
			allowUnauthenticatedLoopback = true;
			continue;
		}
		if (!valueArguments.has(argument)) throw new Error(`Unknown argument: ${argument}`);
		if (values.has(argument)) throw new Error(`${argument} must occur only once.`);
		const value = argv[index + 1];
		if (value === undefined || value.startsWith('--')) throw new Error(`${argument} requires a value.`);
		values.set(argument, value);
		index += 1;
	}

	const host = values.get('--host') ?? DEFAULT_HOST;
	if (!LOOPBACK_HOSTS.has(host)) {
		throw new Error('The local reference server only listens on an explicit loopback host.');
	}
	const authTokenPath = values.get('--auth-token-file') ?? null;
	if (authTokenPath === null && !allowUnauthenticatedLoopback) {
		throw new Error('--auth-token-file is required unless --allow-unauthenticated-loopback is explicit.');
	}
	if (authTokenPath !== null && allowUnauthenticatedLoopback) {
		throw new Error('Choose bearer authentication or explicit unauthenticated loopback, not both.');
	}
	const witnessPrivateKeyPath = requiredValue(values, '--witness-private-key');
	if (authTokenPath !== null && resolve(authTokenPath) === resolve(witnessPrivateKeyPath)) {
		throw new Error('Witness private key and HTTP bearer token must use separate files.');
	}
	const storageBackend = requiredValue(values, '--storage-backend');
	if (storageBackend !== 'file' && storageBackend !== 'postgres') {
		throw new Error('--storage-backend must be exactly file or postgres.');
	}
	const stateDirectory = values.get('--state-dir') ?? null;
	const postgresDatabaseUrlPath = values.get('--postgres-database-url-file') ?? null;
	const postgresRuntimeRole = values.get('--postgres-runtime-role') ?? null;
	if (storageBackend === 'file') {
		if (stateDirectory === null) throw new Error('--state-dir is required for the file storage backend.');
		if (postgresDatabaseUrlPath !== null || postgresRuntimeRole !== null) {
			throw new Error('PostgreSQL storage flags are not allowed with the file storage backend.');
		}
	} else {
		if (stateDirectory !== null) {
			throw new Error('--state-dir is not allowed with the postgres storage backend.');
		}
		if (postgresDatabaseUrlPath === null || postgresRuntimeRole === null) {
			throw new Error('--postgres-database-url-file and --postgres-runtime-role are required for the postgres storage backend.');
		}
		if (!SIMPLE_POSTGRES_ROLE_PATTERN.test(postgresRuntimeRole)) {
			throw new Error('--postgres-runtime-role must be a simple lowercase PostgreSQL role name.');
		}
		if (resolve(postgresDatabaseUrlPath) === resolve(witnessPrivateKeyPath)
			|| (authTokenPath !== null && resolve(postgresDatabaseUrlPath) === resolve(authTokenPath))) {
			throw new Error('Replay head private inputs must use separate files.');
		}
	}

	const scope = parseMarketQualityReplayHeadScopeHeadersV1(
		buildMarketQualityReplayHeadScopeHeadersV1({
			storeId: requiredValue(values, '--store-id') as `0x${string}`,
			environmentId: requiredValue(values, '--environment-id') as `0x${string}`,
			namespaceId: requiredValue(values, '--namespace-id') as `0x${string}`,
			ledgerId: requiredValue(values, '--ledger-id') as `0x${string}`,
			deploymentId: requiredValue(values, '--deployment-id') as `0x${string}`,
		}),
	);
	const checkpointSigner = {
		keyId: requiredValue(values, '--expected-checkpoint-key-id'),
		address: canonicalAddress(
			requiredValue(values, '--expected-checkpoint-signer-address'),
			'--expected-checkpoint-signer-address',
		),
	};
	const witness = {
		keyId: requiredValue(values, '--witness-key-id'),
		address: canonicalAddress(
			requiredValue(values, '--expected-witness-address'),
			'--expected-witness-address',
		),
	};
	if (checkpointSigner.keyId === witness.keyId
		|| isAddressEqual(checkpointSigner.address, witness.address)) {
		throw new Error('Replay checkpoint signer and head witness must be separate identities.');
	}

	const common = {
		host,
		port: canonicalPort(values.get('--port') ?? String(DEFAULT_PORT)),
		witnessPrivateKeyPath,
		authTokenPath,
		allowUnauthenticatedLoopback,
		scope,
		checkpointSigner,
		witness,
	};
	return storageBackend === 'file'
		? {
			...common,
			storageBackend,
			stateDirectory: stateDirectory!,
			postgresDatabaseUrlPath: null,
			postgresRuntimeRole: null,
		}
		: {
			...common,
			storageBackend,
			stateDirectory: null,
			postgresDatabaseUrlPath: postgresDatabaseUrlPath!,
			postgresRuntimeRole: postgresRuntimeRole!,
		};
}

export async function loadMarketQualityReplayHeadServerV1(
	options: ServeMarketQualityReplayHeadV1Options,
	dependencies: LoadMarketQualityReplayHeadServerV1Dependencies = DEFAULT_LOAD_DEPENDENCIES,
): Promise<LoadedMarketQualityReplayHeadServerV1> {
	await assertDistinctPrivateFiles([
		options.witnessPrivateKeyPath,
		...(options.authTokenPath === null ? [] : [options.authTokenPath]),
		...(options.storageBackend === 'postgres' ? [options.postgresDatabaseUrlPath] : []),
	]);
	let loadedWitness: Awaited<ReturnType<typeof loadMarketQualityReplayCheckpointSigner>>;
	try {
		loadedWitness = await loadMarketQualityReplayCheckpointSigner({
			privateKeyPath: options.witnessPrivateKeyPath,
			keyId: options.witness.keyId,
			expectedSignerAddress: options.witness.address,
		});
	} catch (error) {
		if (error instanceof Error && error.message.startsWith('Replay checkpoint private key')) {
			throw new Error(
				error.message.replace('Replay checkpoint private key', 'Replay head witness private key'),
				{ cause: error },
			);
		}
		throw error;
	}
	const bearerToken = await loadMarketQualityReplayHeadAuthToken(options.authTokenPath);
	if (bearerToken === null && !options.allowUnauthenticatedLoopback) {
		throw new Error('Replay head server authentication configuration is inconsistent.');
	}
	const scopeConfiguration = {
		...options.scope,
		checkpointSigner: options.checkpointSigner,
		witnessKeyId: options.witness.keyId,
		witnessAccount: loadedWitness.account,
	};
	if (options.storageBackend === 'file') {
		const service = await MarketQualityReplayHeadFileServiceV1.open({
			rootDirectory: options.stateDirectory,
			scopes: [scopeConfiguration],
		});
		return {
			service,
			bearerToken,
			storageBackend: options.storageBackend,
			dispose: async () => undefined,
		};
	}

	const connectionString = await loadPrivatePostgresDatabaseUrl(
		options.postgresDatabaseUrlPath,
		options.postgresRuntimeRole,
	);
	const runtime = dependencies.createPostgresRuntime(connectionString);
	let disconnected = false;
	const disconnect = async () => {
		if (disconnected) return;
		disconnected = true;
		await runtime.disconnect();
	};
	try {
		await runtime.connect();
		const service = await dependencies.openPostgresService({
			client: runtime.client,
			scopes: [scopeConfiguration],
			runtimeRole: options.postgresRuntimeRole,
		});
		return {
			service,
			bearerToken,
			storageBackend: options.storageBackend,
			dispose: disconnect,
		};
	} catch (error) {
		try {
			await disconnect();
		} catch (disconnectError) {
			throw new AggregateError(
				[error, disconnectError],
				'Replay head PostgreSQL startup and cleanup both failed.',
			);
		}
		throw error;
	}
}

export function createMarketQualityReplayHeadServerV1(
	loaded: LoadedMarketQualityReplayHeadServerV1,
): Server {
	return createServer({
		headersTimeout: MARKET_QUALITY_REPLAY_HEAD_SERVER_V1_HEADERS_TIMEOUT_MS,
		requestTimeout: MARKET_QUALITY_REPLAY_HEAD_SERVER_V1_REQUEST_TIMEOUT_MS,
		keepAliveTimeout: MARKET_QUALITY_REPLAY_HEAD_SERVER_V1_KEEP_ALIVE_TIMEOUT_MS,
		connectionsCheckingInterval: 1_000,
	}, createMarketQualityReplayHeadHttpHandlerV1({
		service: loaded.service,
		bearerToken: loaded.bearerToken,
	}));
}

export async function main(argv = process.argv.slice(2)) {
	const options = parseServeMarketQualityReplayHeadV1CliArgs(argv);
	const loaded = await loadMarketQualityReplayHeadServerV1(options);
	const server = createMarketQualityReplayHeadServerV1(loaded);
	try {
		await new Promise<void>((resolve, reject) => {
			server.once('error', reject);
			server.listen(options.port, options.host, () => {
				server.off('error', reject);
				resolve();
			});
		});
	} catch (error) {
		await loaded.dispose();
		throw error;
	}
	process.stdout.write(`${JSON.stringify({
		schemaVersion: MARKET_QUALITY_REPLAY_HEAD_SERVER_V1_SCHEMA_VERSION,
		ready: true,
		role: 'local-loopback-reference-service',
		host: options.host,
		port: options.port,
		path: MARKET_QUALITY_REPLAY_HEAD_HTTP_V1_PATH,
		authenticated: loaded.bearerToken !== null,
		storageBackend: loaded.storageBackend,
		storeId: options.scope.storeId,
		environmentId: options.scope.environmentId,
		namespaceId: options.scope.namespaceId,
		ledgerId: options.scope.ledgerId,
		deploymentId: options.scope.deploymentId,
	})}\n`);
	let closing = false;
	const close = () => {
		if (closing) return;
		closing = true;
		server.close((error) => {
			void loaded.dispose().then(() => {
				process.exitCode = error === undefined ? 0 : 1;
			}).catch(() => {
				process.exitCode = 1;
			});
		});
	};
	process.once('SIGINT', close);
	process.once('SIGTERM', close);
}

if (require.main === module) {
	void main().catch(() => {
		process.stderr.write('Replay head local reference server startup failed. Check storage, scope, key, token and private configuration.\n');
		process.exitCode = 1;
	});
}
