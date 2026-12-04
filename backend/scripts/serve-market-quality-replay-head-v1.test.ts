import assert from 'node:assert/strict';
import { chmod, link, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { keccak256, stringToHex, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { deriveMarketQualityReplayHeadNamespaceIdV1 } from '../src/market/market-quality-replay-head-receipt-v1';
import type { MarketQualityReplayHeadServiceV1 } from '../src/market/market-quality-replay-head-service-contract-v1';
import { buildMarketQualityReplayHeadScopeHeadersV1 } from './publish-market-quality-replay-head-v1';
import {
	MARKET_QUALITY_REPLAY_HEAD_SERVER_V1_HEADERS_TIMEOUT_MS,
	MARKET_QUALITY_REPLAY_HEAD_SERVER_V1_KEEP_ALIVE_TIMEOUT_MS,
	MARKET_QUALITY_REPLAY_HEAD_SERVER_V1_REQUEST_TIMEOUT_MS,
	createMarketQualityReplayHeadServerV1,
	loadMarketQualityReplayHeadServerV1,
	parseServeMarketQualityReplayHeadV1CliArgs,
} from './serve-market-quality-replay-head-v1';

// Public deterministic fixtures only. Never use them for a deployment.
const CHECKPOINT_KEY = `0x${'81'.repeat(32)}` as Hex;
const WITNESS_KEY = `0x${'82'.repeat(32)}` as Hex;
const CHECKPOINT_ACCOUNT = privateKeyToAccount(CHECKPOINT_KEY);
const WITNESS_ACCOUNT = privateKeyToAccount(WITNESS_KEY);
const CHECKPOINT_SIGNER = { keyId: 'server-checkpoint-test-v1', address: CHECKPOINT_ACCOUNT.address };
const STORE_ID = keccak256(stringToHex('server-store'));
const ENVIRONMENT_ID = keccak256(stringToHex('server-environment'));
const LEDGER_ID = keccak256(stringToHex('server-ledger'));
const DEPLOYMENT_ID = keccak256(stringToHex('server-deployment'));
const NAMESPACE_ID = deriveMarketQualityReplayHeadNamespaceIdV1({
	environmentId: ENVIRONMENT_ID,
	ledgerId: LEDGER_ID,
	deploymentId: DEPLOYMENT_ID,
	checkpointSigner: CHECKPOINT_SIGNER,
});

function argumentsFor(
	stateDirectory: string,
	witnessPrivateKeyPath: string,
	authTokenPath: string | null,
) {
	return [
		'--storage-backend', 'file',
		'--state-dir', stateDirectory,
		'--witness-private-key', witnessPrivateKeyPath,
		'--store-id', STORE_ID,
		'--environment-id', ENVIRONMENT_ID,
		'--namespace-id', NAMESPACE_ID,
		'--ledger-id', LEDGER_ID,
		'--deployment-id', DEPLOYMENT_ID,
		'--expected-checkpoint-key-id', CHECKPOINT_SIGNER.keyId,
		'--expected-checkpoint-signer-address', CHECKPOINT_SIGNER.address,
		'--witness-key-id', 'server-witness-test-v1',
		'--expected-witness-address', WITNESS_ACCOUNT.address,
		...(authTokenPath === null
			? ['--allow-unauthenticated-loopback']
			: ['--auth-token-file', authTokenPath]),
	];
}

function postgresArgumentsFor(
	databaseUrlPath: string,
	witnessPrivateKeyPath: string,
	authTokenPath: string | null,
	runtimeRole = 'replay_head_runtime',
) {
	const arguments_ = argumentsFor('/unused/file-state', witnessPrivateKeyPath, authTokenPath);
	const backendIndex = arguments_.indexOf('--storage-backend');
	arguments_.splice(backendIndex, 2, '--storage-backend', 'postgres');
	const stateIndex = arguments_.indexOf('--state-dir');
	arguments_.splice(stateIndex, 2);
	arguments_.push(
		'--postgres-database-url-file', databaseUrlPath,
		'--postgres-runtime-role', runtimeRole,
	);
	return arguments_;
}

function withoutValueArgument(arguments_: readonly string[], name: string) {
	const copy = [...arguments_];
	const index = copy.indexOf(name);
	if (index >= 0) copy.splice(index, 2);
	return copy;
}

test('parses one exact loopback scope and requires an explicit authentication mode', () => {
	const parsed = parseServeMarketQualityReplayHeadV1CliArgs(
		argumentsFor('/private/state', '/private/witness.key', null),
	);
	assert.equal(parsed.host, '127.0.0.1');
	assert.equal(parsed.port, 3102);
	assert.equal(parsed.storageBackend, 'file');
	assert.equal(parsed.scope.namespaceId, NAMESPACE_ID);
	assert.equal(parsed.checkpointSigner.address, CHECKPOINT_ACCOUNT.address);
	assert.equal(parsed.witness.address, WITNESS_ACCOUNT.address);
	assert.equal(parsed.allowUnauthenticatedLoopback, true);
	assert.throws(
		() => parseServeMarketQualityReplayHeadV1CliArgs(
			withoutValueArgument(
				argumentsFor('/private/state', '/private/witness.key', null),
				'--storage-backend',
			),
		),
		/storage-backend is required/,
	);

	assert.throws(
		() => parseServeMarketQualityReplayHeadV1CliArgs(
			argumentsFor('/private/state', '/private/witness.key', null)
				.filter((value) => value !== '--allow-unauthenticated-loopback'),
		),
		/auth-token-file is required/,
	);
});

test('parses explicit PostgreSQL storage and rejects incomplete or mixed backend flags', () => {
	const parsed = parseServeMarketQualityReplayHeadV1CliArgs(
		postgresArgumentsFor('/private/database.url', '/private/witness.key', null),
	);
	assert.equal(parsed.storageBackend, 'postgres');
	assert.equal(parsed.stateDirectory, null);
	assert.equal(parsed.postgresDatabaseUrlPath, '/private/database.url');
	assert.equal(parsed.postgresRuntimeRole, 'replay_head_runtime');

	assert.throws(
		() => parseServeMarketQualityReplayHeadV1CliArgs([
			...argumentsFor('/private/state', '/private/witness.key', null),
			'--postgres-database-url-file', '/private/database.url',
		]),
		/PostgreSQL storage flags are not allowed/,
	);
	assert.throws(
		() => parseServeMarketQualityReplayHeadV1CliArgs([
			...postgresArgumentsFor('/private/database.url', '/private/witness.key', null),
			'--state-dir', '/private/state',
		]),
		/state-dir is not allowed/,
	);
	assert.throws(
		() => parseServeMarketQualityReplayHeadV1CliArgs(
			withoutValueArgument(
				postgresArgumentsFor('/private/database.url', '/private/witness.key', null),
				'--postgres-database-url-file',
			),
		),
		/postgres-database-url-file.*required/,
	);
	assert.throws(
		() => parseServeMarketQualityReplayHeadV1CliArgs(
			postgresArgumentsFor('/private/database.url', '/private/witness.key', null, 'INVALID-ROLE'),
		),
		/simple lowercase PostgreSQL role name/,
	);
});

test('rejects non-loopback listeners, duplicate flags and signer/witness identity reuse', () => {
	assert.throws(
		() => parseServeMarketQualityReplayHeadV1CliArgs([
			...argumentsFor('/private/state', '/private/witness.key', null),
			'--host', '0.0.0.0',
		]),
		/only listens on an explicit loopback host/,
	);
	assert.throws(
		() => parseServeMarketQualityReplayHeadV1CliArgs([
			...argumentsFor('/private/state', '/private/witness.key', null),
			'--host', 'localhost',
		]),
		/only listens on an explicit loopback host/,
	);
	assert.throws(
		() => parseServeMarketQualityReplayHeadV1CliArgs([
			...argumentsFor('/private/state', '/private/witness.key', null),
			'--port', '3102', '--port', '3103',
		]),
		/must occur only once/,
	);
	const sameIdentity = argumentsFor('/private/state', '/private/witness.key', null);
	const witnessAddressIndex = sameIdentity.indexOf('--expected-witness-address') + 1;
	sameIdentity[witnessAddressIndex] = CHECKPOINT_ACCOUNT.address;
	assert.throws(
		() => parseServeMarketQualityReplayHeadV1CliArgs(sameIdentity),
		/must be separate identities/,
	);
	assert.throws(
		() => parseServeMarketQualityReplayHeadV1CliArgs(
			argumentsFor('/private/state', '/private/secret', '/private/./secret'),
		),
		/must use separate files/,
	);
});

test('rejects witness and bearer-token paths that alias the same inode', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'replay-head-server-v1-alias-'));
	try {
		const keyPath = join(directory, 'witness.key');
		const tokenPath = join(directory, 'auth.token');
		await writeFile(keyPath, WITNESS_KEY, { mode: 0o600 });
		await link(keyPath, tokenPath);
		const options = parseServeMarketQualityReplayHeadV1CliArgs(
			argumentsFor(join(directory, 'state'), keyPath, tokenPath),
		);
		await assert.rejects(
			loadMarketQualityReplayHeadServerV1(options),
			/must use separate files/,
		);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test('loads private inputs and binds a hardened loopback server that shuts down cleanly', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'replay-head-server-v1-'));
	let server: ReturnType<typeof createMarketQualityReplayHeadServerV1> | null = null;
	try {
		const keyPath = join(directory, 'witness.key');
		const tokenPath = join(directory, 'auth.token');
		const stateDirectory = join(directory, 'state');
		await writeFile(keyPath, WITNESS_KEY, { mode: 0o600 });
		await writeFile(tokenPath, 'server-test-token', { mode: 0o600 });
		const options = parseServeMarketQualityReplayHeadV1CliArgs(
			argumentsFor(stateDirectory, keyPath, tokenPath),
		);
		const loaded = await loadMarketQualityReplayHeadServerV1(options);
		assert.equal(loaded.bearerToken, 'server-test-token');
		assert.equal(loaded.storageBackend, 'file');
		assert.equal(await loaded.service.getCurrentHead(options.scope), null);
		assert.equal((await stat(stateDirectory)).mode & 0o777, 0o700);

		server = createMarketQualityReplayHeadServerV1(loaded);
		assert.equal(server.headersTimeout, MARKET_QUALITY_REPLAY_HEAD_SERVER_V1_HEADERS_TIMEOUT_MS);
		assert.equal(server.requestTimeout, MARKET_QUALITY_REPLAY_HEAD_SERVER_V1_REQUEST_TIMEOUT_MS);
		assert.equal(server.keepAliveTimeout, MARKET_QUALITY_REPLAY_HEAD_SERVER_V1_KEEP_ALIVE_TIMEOUT_MS);
		await new Promise<void>((resolve, reject) => {
			server!.once('error', reject);
			server!.listen(0, '127.0.0.1', () => {
				server!.off('error', reject);
				resolve();
			});
		});
		const address = server.address();
		if (address === null || typeof address === 'string') throw new Error('Expected an IP test listener.');
		const status = await new Promise<number>((resolve, reject) => {
			const request = httpRequest({
				host: '127.0.0.1',
				port: address.port,
				path: '/v1/replay-head',
				headers: {
					...buildMarketQualityReplayHeadScopeHeadersV1(options.scope),
					authorization: 'Bearer server-test-token',
				},
			}, (response) => {
				response.resume();
				response.once('end', () => resolve(response.statusCode ?? 0));
			});
			request.once('error', reject);
			request.end();
		});
		assert.equal(status, 404);
		await new Promise<void>((resolve, reject) => {
			server!.close((error) => error === undefined ? resolve() : reject(error));
		});
		server = null;
		await loaded.dispose();
	} finally {
		if (server !== null) {
			await new Promise<void>((resolve) => server!.close(() => resolve()));
		}
		await rm(directory, { recursive: true, force: true });
	}
});

test('loads the PostgreSQL backend explicitly and disconnects its client exactly once', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'replay-head-server-v1-postgres-'));
	try {
		const keyPath = join(directory, 'witness.key');
		const databaseUrlPath = join(directory, 'database.url');
		const connectionString = 'postgresql://replay_head_runtime:private-test-password@127.0.0.1:5432/replay_head_test';
		await writeFile(keyPath, WITNESS_KEY, { mode: 0o600 });
		await writeFile(databaseUrlPath, `${connectionString}\n`, { mode: 0o600 });
		const options = parseServeMarketQualityReplayHeadV1CliArgs(
			postgresArgumentsFor(databaseUrlPath, keyPath, null),
		);
		let receivedConnectionString = '';
		let connected = 0;
		let disconnected = 0;
		let opened = 0;
		const fakeService: MarketQualityReplayHeadServiceV1 = {
			getCurrentHead: async () => null,
			compareAndSet: async () => { throw new Error('Not used by this loader test.'); },
		};
		const loaded = await loadMarketQualityReplayHeadServerV1(options, {
			createPostgresRuntime: (value) => {
				receivedConnectionString = value;
				return {
					client: {
						$transaction: async () => { throw new Error('Not used by this loader test.'); },
					},
					connect: async () => { connected += 1; },
					disconnect: async () => { disconnected += 1; },
				};
			},
			openPostgresService: async (serviceOptions) => {
				opened += 1;
				assert.equal(serviceOptions.runtimeRole, 'replay_head_runtime');
				assert.equal(serviceOptions.scopes.length, 1);
				return fakeService;
			},
		});
		assert.equal(receivedConnectionString, connectionString);
		assert.equal(loaded.storageBackend, 'postgres');
		assert.equal(loaded.service, fakeService);
		assert.equal(connected, 1);
		assert.equal(opened, 1);
		assert.equal(disconnected, 0);
		await loaded.dispose();
		await loaded.dispose();
		assert.equal(disconnected, 1);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test('fails closed on PostgreSQL startup errors and disconnects without opening the file backend', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'replay-head-server-v1-postgres-fail-'));
	try {
		const keyPath = join(directory, 'witness.key');
		const databaseUrlPath = join(directory, 'database.url');
		await writeFile(keyPath, WITNESS_KEY, { mode: 0o600 });
		await writeFile(
			databaseUrlPath,
			'postgresql://replay_head_runtime:private-test-password@127.0.0.1:5432/replay_head_test',
			{ mode: 0o600 },
		);
		const options = parseServeMarketQualityReplayHeadV1CliArgs(
			postgresArgumentsFor(databaseUrlPath, keyPath, null),
		);
		let disconnected = 0;
		await assert.rejects(
			loadMarketQualityReplayHeadServerV1(options, {
				createPostgresRuntime: () => ({
					client: {
						$transaction: async () => { throw new Error('Not used by this loader test.'); },
					},
					connect: async () => undefined,
					disconnect: async () => { disconnected += 1; },
				}),
				openPostgresService: async () => { throw new Error('postgres-open-failed'); },
			}),
			/postgres-open-failed/,
		);
		assert.equal(disconnected, 1);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test('rejects unsafe or role-mismatched PostgreSQL database URL files before client creation', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'replay-head-server-v1-postgres-url-'));
	try {
		const keyPath = join(directory, 'witness.key');
		const databaseUrlPath = join(directory, 'database.url');
		await writeFile(keyPath, WITNESS_KEY, { mode: 0o600 });
		await writeFile(
			databaseUrlPath,
			'postgresql://different_role:private-test-password@127.0.0.1:5432/replay_head_test',
			{ mode: 0o600 },
		);
		const options = parseServeMarketQualityReplayHeadV1CliArgs(
			postgresArgumentsFor(databaseUrlPath, keyPath, null),
		);
		let clientsCreated = 0;
		const dependencies = {
			createPostgresRuntime: () => {
				clientsCreated += 1;
				throw new Error('must not create a client');
			},
			openPostgresService: async () => { throw new Error('must not open a service'); },
		};
		await assert.rejects(
			loadMarketQualityReplayHeadServerV1(options, dependencies),
			/username must match --postgres-runtime-role/,
		);
		assert.equal(clientsCreated, 0);

		await writeFile(
			databaseUrlPath,
			'postgresql://replay_head_runtime:private-test-password@127.0.0.1:5432/replay_head_test',
			{ mode: 0o600 },
		);
		await chmod(databaseUrlPath, 0o644);
		await assert.rejects(
			loadMarketQualityReplayHeadServerV1(options, dependencies),
			/must have mode 0600/,
		);
		assert.equal(clientsCreated, 0);

		await chmod(databaseUrlPath, 0o700);
		await assert.rejects(
			loadMarketQualityReplayHeadServerV1(options, dependencies),
			/must have mode 0600/,
		);
		assert.equal(clientsCreated, 0);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test('refuses an unsafe witness-key file before opening the state service', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'replay-head-server-v1-unsafe-'));
	try {
		const keyPath = join(directory, 'witness.key');
		const stateDirectory = join(directory, 'state');
		await writeFile(keyPath, WITNESS_KEY, { mode: 0o600 });
		await chmod(keyPath, 0o644);
		const options = parseServeMarketQualityReplayHeadV1CliArgs(
			argumentsFor(stateDirectory, keyPath, null),
		);
		await assert.rejects(
			loadMarketQualityReplayHeadServerV1(options),
			/Replay head witness private key must not be accessible by group or other users/,
		);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
