import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { Agent, createServer, request as httpRequest, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { keccak256, stringToHex, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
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
} from './market-quality-replay-checkpoint-v1';
import { deriveMarketQualityReplayHeadNamespaceIdV1 } from './market-quality-replay-head-receipt-v1';
import {
	MARKET_QUALITY_REPLAY_HEAD_HTTP_V1_MAX_BODY_BYTES,
	MARKET_QUALITY_REPLAY_HEAD_HTTP_V1_PATH,
	createMarketQualityReplayHeadHttpHandlerV1,
} from './market-quality-replay-head-http-v1';
import {
	MarketQualityReplayHeadServiceV1Error,
	type MarketQualityReplayHeadServiceV1,
} from './market-quality-replay-head-service-contract-v1';
import { MarketQualityReplayHeadFileServiceV1 } from './market-quality-replay-head-service-v1';

// Public deterministic test keys only. Never use them for a deployment.
const CHECKPOINT_ACCOUNT = privateKeyToAccount(`0x${'71'.repeat(32)}`);
const WITNESS_ACCOUNT = privateKeyToAccount(`0x${'72'.repeat(32)}`);
const CHECKPOINT_SIGNER = { keyId: 'http-checkpoint-test-v1', address: CHECKPOINT_ACCOUNT.address };
const STORE_ID = keccak256(stringToHex('http-head-store'));
const ENVIRONMENT_ID = keccak256(stringToHex('http-head-environment'));
const LEDGER_ID = keccak256(stringToHex('http-head-ledger'));
const DEPLOYMENT_ID = keccak256(stringToHex('http-head-deployment'));
const HEAD_A = keccak256(stringToHex('http-head-a'));
const HEAD_B = keccak256(stringToHex('http-head-b'));
const ZERO_BYTES32 = `0x${'00'.repeat(32)}` as Hex;
const SCOPE: MarketQualityReplayHeadScopeV1 = {
	storeId: STORE_ID,
	environmentId: ENVIRONMENT_ID,
	namespaceId: deriveMarketQualityReplayHeadNamespaceIdV1({
		environmentId: ENVIRONMENT_ID,
		ledgerId: LEDGER_ID,
		deploymentId: DEPLOYMENT_ID,
		checkpointSigner: CHECKPOINT_SIGNER,
	}),
	ledgerId: LEDGER_ID,
	deploymentId: DEPLOYMENT_ID,
};

interface HttpResult {
	status: number;
	headers: Record<string, string | string[] | undefined>;
	body: string;
}

interface RunningFixture {
	directory: string;
	server: Server;
	port: number;
}

async function checkpoint(
	headRecordDigest: Hex,
	signedAt: bigint,
	previous: MarketQualityReplayCheckpointV1Envelope | null = null,
): Promise<MarketQualityReplayCheckpointV1Envelope> {
	const message = buildMarketQualityReplayCheckpointV1({
		ledgerId: LEDGER_ID,
		deploymentId: DEPLOYMENT_ID,
		anchorSequence: previous === null ? 1n : BigInt(previous.message.anchorSequence) + 1n,
		headRecordDigest,
		signedAt,
		signer: CHECKPOINT_SIGNER,
		previousCheckpoint: previous,
	});
	return signMarketQualityReplayCheckpointV1(message, {
		keyId: CHECKPOINT_SIGNER.keyId,
		account: CHECKPOINT_ACCOUNT,
	});
}

function bootstrapRequest(candidate: MarketQualityReplayCheckpointV1Envelope): MarketQualityReplayHeadCasRequestV1 {
	return {
		schemaVersion: 'market-quality-replay-latest-head-cas-request-v1',
		operation: 'compare-and-set-latest-replay-head',
		...SCOPE,
		expected: { revision: '0', receiptId: ZERO_BYTES32, checkpointId: ZERO_BYTES32 },
		candidate: { checkpointId: candidate.checkpointId, checkpoint: candidate },
	};
}

async function startFixture(
	bearerToken: string | null = null,
	serviceOverride?: MarketQualityReplayHeadServiceV1,
): Promise<RunningFixture> {
	const directory = await mkdtemp(join(tmpdir(), 'replay-head-http-'));
	const service = serviceOverride ?? await MarketQualityReplayHeadFileServiceV1.open({
		rootDirectory: directory,
		clock: () => 1_796_400_000n,
		scopes: [{
			...SCOPE,
			checkpointSigner: CHECKPOINT_SIGNER,
			witnessKeyId: 'http-witness-test-v1',
			witnessAccount: WITNESS_ACCOUNT,
		}],
	});
	const server = createServer(createMarketQualityReplayHeadHttpHandlerV1({ service, bearerToken }));
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => {
			server.off('error', reject);
			resolve();
		});
	});
	const address = server.address();
	if (address === null || typeof address === 'string') throw new Error('Expected an IP test listener.');
	return { directory, server, port: address.port };
}

async function stopFixture(fixture: RunningFixture) {
	await new Promise<void>((resolve, reject) => {
		fixture.server.close((error) => error === undefined ? resolve() : reject(error));
	});
	await rm(fixture.directory, { recursive: true, force: true });
}

async function call(
	port: number,
	options: {
		method?: string;
		path?: string;
		headers?: Record<string, string | string[]>;
		body?: string;
		agent?: Agent;
	} = {},
) {
	return new Promise<HttpResult>((resolve, reject) => {
		const request = httpRequest({
			host: '127.0.0.1',
			port,
			method: options.method ?? 'GET',
			path: options.path ?? MARKET_QUALITY_REPLAY_HEAD_HTTP_V1_PATH,
			headers: options.headers,
			agent: options.agent,
		}, (response) => {
			const chunks: Buffer[] = [];
			response.on('data', (chunk: Buffer) => chunks.push(chunk));
			response.on('end', () => resolve({
				status: response.statusCode ?? 0,
				headers: response.headers,
				body: Buffer.concat(chunks).toString('utf8'),
			}));
		});
		request.once('error', reject);
		request.end(options.body);
	});
}

test('drains bounded rejected bodies for keep-alive reuse and closes unbounded bodies', async () => {
	const fixture = await startFixture();
	let connections = 0;
	fixture.server.on('connection', () => { connections += 1; });
	const agent = new Agent({ keepAlive: true, maxSockets: 1 });
	try {
		const boundedBody = 'bounded rejected body';
		const bounded = await call(fixture.port, {
			method: 'PUT',
			path: '/v1/other',
			headers: { 'content-length': String(Buffer.byteLength(boundedBody)) },
			body: boundedBody,
			agent,
		});
		assert.equal(bounded.status, 404);

		const reused = await call(fixture.port, {
			headers: buildMarketQualityReplayHeadScopeHeadersV1(SCOPE),
			agent,
		});
		assert.equal(reused.status, 404);
		assert.equal(connections, 1, 'a bounded rejected body should leave the connection reusable');

		const chunked = await call(fixture.port, {
			method: 'PUT',
			path: '/v1/other',
			headers: { 'transfer-encoding': 'chunked' },
			body: 'unbounded framing is not trusted',
			agent,
		});
		assert.equal(chunked.status, 404);
		assert.equal(chunked.headers.connection, 'close');

		const replaced = await call(fixture.port, {
			headers: buildMarketQualityReplayHeadScopeHeadersV1(SCOPE),
			agent,
		});
		assert.equal(replaced.status, 404);
		assert.equal(connections, 2, 'a rejected chunked body should force a new connection');
	} finally {
		agent.destroy();
		await stopFixture(fixture);
	}
});

function putHeaders(candidate: MarketQualityReplayCheckpointV1Envelope) {
	return {
		...buildMarketQualityReplayHeadScopeHeadersV1(SCOPE),
		'content-type': 'application/json',
		'idempotency-key': candidate.checkpointId,
		'if-none-match': '*',
	};
}

test('enforces exact route, method, media type, body bound and required CAS headers', async () => {
	const fixture = await startFixture();
	try {
		const candidate = await checkpoint(HEAD_A, 1_796_399_000n);
		const serialized = serializeMarketQualityReplayHeadCasRequestV1(bootstrapRequest(candidate));
		const scopeHeaders = buildMarketQualityReplayHeadScopeHeadersV1(SCOPE);

		const wrongPath = await call(fixture.port, { path: '/v1/other' });
		assert.equal(wrongPath.status, 404);
		assert.equal(wrongPath.headers['cache-control'], 'no-store');
		assert.equal(wrongPath.headers['x-content-type-options'], 'nosniff');

		const wrongMethod = await call(fixture.port, { method: 'POST' });
		assert.equal(wrongMethod.status, 405);
		assert.equal(wrongMethod.headers.allow, 'GET, PUT');

		const emptyHead = await call(fixture.port, { headers: scopeHeaders });
		assert.equal(emptyHead.status, 404);
		const getWithBody = await call(fixture.port, { headers: scopeHeaders, body: 'unexpected' });
		assert.equal(getWithBody.status, 400);

		const duplicateScope = await call(fixture.port, {
			headers: { ...scopeHeaders, 'x-replay-head-store-id': [STORE_ID, STORE_ID] },
		});
		assert.equal(duplicateScope.status, 400);

		const wrongMedia = await call(fixture.port, {
			method: 'PUT',
			headers: { ...scopeHeaders, 'content-type': 'text/plain' },
			body: serialized,
		});
		assert.equal(wrongMedia.status, 415);
		const encodedBody = await call(fixture.port, {
			method: 'PUT',
			headers: {
				...putHeaders(candidate),
				'content-encoding': 'gzip',
			},
			body: serialized,
		});
		assert.equal(encodedBody.status, 415);

		const tooLarge = await call(fixture.port, {
			method: 'PUT',
			headers: { ...scopeHeaders, 'content-type': 'application/json' },
			body: 'x'.repeat(MARKET_QUALITY_REPLAY_HEAD_HTTP_V1_MAX_BODY_BYTES + 1),
		});
		assert.equal(tooLarge.status, 413);

		const noIdempotency = await call(fixture.port, {
			method: 'PUT',
			headers: { ...scopeHeaders, 'content-type': 'application/json' },
			body: serialized,
		});
		assert.equal(noIdempotency.status, 428);

		const noPrecondition = await call(fixture.port, {
			method: 'PUT',
			headers: {
				...scopeHeaders,
				'content-type': 'application/json',
				'idempotency-key': candidate.checkpointId,
			},
			body: serialized,
		});
		assert.equal(noPrecondition.status, 428);

		const wrongIdentity = await call(fixture.port, {
			method: 'PUT',
			headers: { ...putHeaders(candidate), 'idempotency-key': ZERO_BYTES32 },
			body: serialized,
		});
		assert.equal(wrongIdentity.status, 400);

		const mismatchedScope = await call(fixture.port, {
			method: 'PUT',
			headers: {
				...putHeaders(candidate),
				'x-replay-head-store-id': keccak256(stringToHex('another-http-store')),
			},
			body: serialized,
		});
		assert.equal(mismatchedScope.status, 400);

		const invalidWire = JSON.parse(serialized) as {
			candidate: { checkpoint: { signature: Hex } };
		};
		invalidWire.candidate.checkpoint.signature = `0x${'00'.repeat(65)}`;
		const invalidBody = `${JSON.stringify(invalidWire, null, 2)}\n`;
		const invalidSignature = await call(fixture.port, {
			method: 'PUT',
			headers: putHeaders(candidate),
			body: invalidBody,
		});
		assert.equal(invalidSignature.status, 400);

		const wrongPrecondition = await call(fixture.port, {
			method: 'PUT',
			headers: { ...putHeaders(candidate), 'if-none-match': '"not-empty"' },
			body: serialized,
		});
		assert.equal(wrongPrecondition.status, 412);
	} finally {
		await stopFixture(fixture);
	}
});

test('commits a bootstrap request and serves the same current receipt with no-store ETag', async () => {
	const fixture = await startFixture();
	try {
		const candidate = await checkpoint(HEAD_A, 1_796_399_000n);
		const serialized = serializeMarketQualityReplayHeadCasRequestV1(bootstrapRequest(candidate));
		const committed = await call(fixture.port, {
			method: 'PUT',
			headers: putHeaders(candidate),
			body: serialized,
		});
		assert.equal(committed.status, 200);
		assert.equal(committed.headers['x-replay-head-idempotent'], 'false');
		assert.match(String(committed.headers.etag), /^"0x[0-9a-f]{64}"$/);

		const current = await call(fixture.port, {
			headers: buildMarketQualityReplayHeadScopeHeadersV1(SCOPE),
		});
		assert.equal(current.status, 200);
		assert.equal(current.body, committed.body);
		assert.equal(current.headers.etag, committed.headers.etag);
		assert.equal(current.headers['cache-control'], 'no-store');
		assert.equal(current.headers['x-content-type-options'], 'nosniff');
	} finally {
		await stopFixture(fixture);
	}
});

test('serializes competing bootstrap writers so exactly one wins and one receives 412', async () => {
	const fixture = await startFixture();
	try {
		const first = await checkpoint(HEAD_A, 1_796_399_000n);
		const second = await checkpoint(HEAD_B, 1_796_399_001n);
		const [firstResult, secondResult] = await Promise.all([
			call(fixture.port, {
				method: 'PUT',
				headers: putHeaders(first),
				body: serializeMarketQualityReplayHeadCasRequestV1(bootstrapRequest(first)),
			}),
			call(fixture.port, {
				method: 'PUT',
				headers: putHeaders(second),
				body: serializeMarketQualityReplayHeadCasRequestV1(bootstrapRequest(second)),
			}),
		]);
		assert.deepEqual([firstResult.status, secondResult.status].sort(), [200, 412]);
	} finally {
		await stopFixture(fixture);
	}
});

test('returns an identical receipt for an exact replay and 409 for the same key with changed bytes', async () => {
	const fixture = await startFixture();
	try {
		const genesis = await checkpoint(HEAD_A, 1_796_399_000n);
		const genesisResult = await call(fixture.port, {
			method: 'PUT',
			headers: putHeaders(genesis),
			body: serializeMarketQualityReplayHeadCasRequestV1(bootstrapRequest(genesis)),
		});
		assert.equal(genesisResult.status, 200);
		const genesisReceipt = JSON.parse(genesisResult.body) as {
			receiptId: Hex;
			message: { revision: string; checkpointId: Hex };
		};
		const candidate = await checkpoint(HEAD_B, 1_796_399_001n, genesis);
		const request: MarketQualityReplayHeadCasRequestV1 = {
			schemaVersion: 'market-quality-replay-latest-head-cas-request-v1',
			operation: 'compare-and-set-latest-replay-head',
			...SCOPE,
			expected: {
				revision: genesisReceipt.message.revision,
				receiptId: genesisReceipt.receiptId,
				checkpointId: genesisReceipt.message.checkpointId,
			},
			candidate: { checkpointId: candidate.checkpointId, checkpoint: candidate },
		};
		const serialized = serializeMarketQualityReplayHeadCasRequestV1(request);
		const successorHeaders = {
			...buildMarketQualityReplayHeadScopeHeadersV1(SCOPE),
			'content-type': 'application/json',
			'idempotency-key': candidate.checkpointId,
			'if-match': `"${genesisReceipt.receiptId}"`,
		};
		const first = await call(fixture.port, { method: 'PUT', headers: successorHeaders, body: serialized });
		const replay = await call(fixture.port, { method: 'PUT', headers: successorHeaders, body: serialized });
		assert.equal(first.status, 200);
		assert.equal(replay.status, 200);
		assert.equal(replay.headers['x-replay-head-idempotent'], 'true');
		assert.equal(replay.body, first.body);

		const wrongReceiptId = keccak256(stringToHex('wrong-http-receipt'));
		const collision = serializeMarketQualityReplayHeadCasRequestV1({
			...request,
			expected: {
				...request.expected,
				receiptId: wrongReceiptId,
			},
		});
		const collided = await call(fixture.port, {
			method: 'PUT',
			headers: {
				...buildMarketQualityReplayHeadScopeHeadersV1(SCOPE),
				'content-type': 'application/json',
				'idempotency-key': candidate.checkpointId,
				'if-match': `"${wrongReceiptId}"`,
			},
			body: collision,
		});
		assert.equal(collided.status, 409);
		assert.match(collided.body, /idempotency-conflict/);
	} finally {
		await stopFixture(fixture);
	}
});

test('optionally requires a constant-time compared bearer credential without echoing it', async () => {
	const token = 'local-http-test-token';
	const fixture = await startFixture(token);
	try {
		const scopeHeaders = buildMarketQualityReplayHeadScopeHeadersV1(SCOPE);
		const denied = await call(fixture.port, { headers: { ...scopeHeaders, authorization: 'Bearer wrong' } });
		assert.equal(denied.status, 401);
		assert.equal(denied.headers['www-authenticate'], 'Bearer');
		assert.doesNotMatch(denied.body, /wrong|local-http-test-token/);

		const accepted = await call(fixture.port, {
			headers: { ...scopeHeaders, authorization: `Bearer ${token}` },
		});
		assert.equal(accepted.status, 404);
	} finally {
		await stopFixture(fixture);
	}
});

test('maps unavailable or corrupt storage to a sanitized 503 response', async () => {
	for (const code of ['storage-unavailable', 'storage-corruption'] as const) {
		const sensitiveCause = `sensitive-${code}-database-cause`;
		const service: MarketQualityReplayHeadServiceV1 = {
			async getCurrentHead() {
				throw new MarketQualityReplayHeadServiceV1Error(
					code,
					'Sensitive storage failure detail must stay internal.',
					{ cause: new Error(sensitiveCause) },
				);
			},
			async compareAndSet() {
				throw new Error('Unexpected compare-and-set call.');
			},
		};
		const fixture = await startFixture(null, service);
		try {
			const result = await call(fixture.port, {
				headers: buildMarketQualityReplayHeadScopeHeadersV1(SCOPE),
			});
			assert.equal(result.status, 503);
			assert.equal(result.headers['cache-control'], 'no-store');
			assert.equal(result.headers['x-content-type-options'], 'nosniff');
			assert.deepEqual(JSON.parse(result.body), {
				error: {
					code: 'storage-unavailable',
					message: 'The replay-head store is unavailable.',
				},
			});
			assert.doesNotMatch(result.body, /Sensitive storage failure detail|sensitive-.*-database-cause/);
		} finally {
			await stopFixture(fixture);
		}
	}
});

test('maps an unexpected service exception to a sanitized 500 response', async () => {
	const service: MarketQualityReplayHeadServiceV1 = {
		async getCurrentHead() {
			throw new Error('sensitive-unexpected-service-cause');
		},
		async compareAndSet() {
			throw new Error('Unexpected compare-and-set call.');
		},
	};
	const fixture = await startFixture(null, service);
	try {
		const result = await call(fixture.port, {
			headers: buildMarketQualityReplayHeadScopeHeadersV1(SCOPE),
		});
		assert.equal(result.status, 500);
		assert.equal(result.headers['cache-control'], 'no-store');
		assert.equal(result.headers['x-content-type-options'], 'nosniff');
		assert.deepEqual(JSON.parse(result.body), {
			error: {
				code: 'internal-error',
				message: 'The replay-head service could not complete the request.',
			},
		});
		assert.doesNotMatch(result.body, /sensitive-unexpected-service-cause/);
	} finally {
		await stopFixture(fixture);
	}
});
