import { createServer, type Server } from 'node:http';
import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { getAddress, isAddress, isAddressEqual, zeroAddress, type Address } from 'viem';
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
import { MarketQualityReplayHeadFileServiceV1 } from '../src/market/market-quality-replay-head-service-v1';

export const MARKET_QUALITY_REPLAY_HEAD_SERVER_V1_SCHEMA_VERSION =
	'market-quality-replay-head-local-reference-server-v1' as const;
export const MARKET_QUALITY_REPLAY_HEAD_SERVER_V1_HEADERS_TIMEOUT_MS = 5_000;
export const MARKET_QUALITY_REPLAY_HEAD_SERVER_V1_REQUEST_TIMEOUT_MS = 10_000;
export const MARKET_QUALITY_REPLAY_HEAD_SERVER_V1_KEEP_ALIVE_TIMEOUT_MS = 5_000;

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 3102;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1']);

export interface ServeMarketQualityReplayHeadV1Options {
	host: string;
	port: number;
	stateDirectory: string;
	witnessPrivateKeyPath: string;
	authTokenPath: string | null;
	allowUnauthenticatedLoopback: boolean;
	scope: MarketQualityReplayHeadScopeV1;
	checkpointSigner: MarketQualityReplayCheckpointV1Signer;
	witness: { keyId: string; address: Address };
}

export interface LoadedMarketQualityReplayHeadServerV1 {
	service: MarketQualityReplayHeadFileServiceV1;
	bearerToken: string | null;
}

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

export function parseServeMarketQualityReplayHeadV1CliArgs(
	argv: readonly string[],
): ServeMarketQualityReplayHeadV1Options {
	const valueArguments = new Set([
		'--host',
		'--port',
		'--state-dir',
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

	return {
		host,
		port: canonicalPort(values.get('--port') ?? String(DEFAULT_PORT)),
		stateDirectory: requiredValue(values, '--state-dir'),
		witnessPrivateKeyPath,
		authTokenPath,
		allowUnauthenticatedLoopback,
		scope,
		checkpointSigner,
		witness,
	};
}

export async function loadMarketQualityReplayHeadServerV1(
	options: ServeMarketQualityReplayHeadV1Options,
): Promise<LoadedMarketQualityReplayHeadServerV1> {
	if (options.authTokenPath !== null) {
		if (resolve(options.authTokenPath) === resolve(options.witnessPrivateKeyPath)) {
			throw new Error('Witness private key and HTTP bearer token must use separate files.');
		}
		const [witnessFile, tokenFile] = await Promise.all([
			stat(options.witnessPrivateKeyPath),
			stat(options.authTokenPath),
		]);
		if (witnessFile.dev === tokenFile.dev && witnessFile.ino === tokenFile.ino) {
			throw new Error('Witness private key and HTTP bearer token must use separate files.');
		}
	}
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
	const service = await MarketQualityReplayHeadFileServiceV1.open({
		rootDirectory: options.stateDirectory,
		scopes: [{
			...options.scope,
			checkpointSigner: options.checkpointSigner,
			witnessKeyId: options.witness.keyId,
			witnessAccount: loadedWitness.account,
		}],
	});
	return { service, bearerToken };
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
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(options.port, options.host, () => {
			server.off('error', reject);
			resolve();
		});
	});
	process.stdout.write(`${JSON.stringify({
		schemaVersion: MARKET_QUALITY_REPLAY_HEAD_SERVER_V1_SCHEMA_VERSION,
		ready: true,
		role: 'local-loopback-reference-service',
		host: options.host,
		port: options.port,
		path: MARKET_QUALITY_REPLAY_HEAD_HTTP_V1_PATH,
		authenticated: loaded.bearerToken !== null,
		storeId: options.scope.storeId,
		environmentId: options.scope.environmentId,
		namespaceId: options.scope.namespaceId,
		ledgerId: options.scope.ledgerId,
		deploymentId: options.scope.deploymentId,
	})}\n`);
	const close = () => server.close(() => { process.exitCode = 0; });
	process.once('SIGINT', close);
	process.once('SIGTERM', close);
}

if (require.main === module) {
	void main().catch(() => {
		process.stderr.write('Replay head local reference server startup failed. Check scope, key, token and private state-directory configuration.\n');
		process.exitCode = 1;
	});
}
