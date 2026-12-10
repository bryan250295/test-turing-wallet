import assert from 'node:assert/strict';
import test from 'node:test';
import { MARKET_SOURCE_SPECS } from '../../../shared/src/config/market';
import {
	MARKET_METADATA_ENDPOINTS,
	MARKET_METADATA_REVIEWED_SOURCE_KEYS,
	reviewMarketMetadata,
	type MarketMetadataFetch,
} from './market-metadata-drift';

const HYPERLIQUID_MATCH = {
	tokens: [
		{
			name: 'TBC',
			index: 1213,
			tokenId: '0xbd000fe4fd5cc113a1d50fb130b659cc',
			evmContract: {
				address: '0x43091E1dE65b7347dC0a0c248008836e17814830',
				evm_extra_wei_decimals: 0,
			},
			weiDecimals: 6,
		},
		{ name: 'USDC', index: 0, tokenId: '0x01', evmContract: null, weiDecimals: 6 },
	],
	universe: [{ name: '@1059', tokens: [1213, 0], index: 1059, isCanonical: false }],
};

const LBANK_MATCH = {
	code: 200,
	message: 'Success',
	data: {
		list: [{
			symbol: 'tbc_usdt',
			category: 'spot',
			baseCoin: 'tbc',
			quoteCoin: 'usdt',
			status: 'online',
			state: 1,
		}],
	},
};
const MEXC_MATCH = {
	symbols: [{
		symbol: 'TBCUSDT',
		baseAsset: 'TBC',
		quoteAsset: 'USDT',
		status: '1',
		isSpotTradingAllowed: true,
	}],
};
const KRAKEN_MATCH = {
	error: [],
	result: {
		USDCUSDT: {
			altname: 'USDCUSDT', wsname: 'USDC/USDT', base: 'USDC', quote: 'USDT', status: 'online',
		},
		USDTZUSD: {
			altname: 'USDTUSD', wsname: 'USDT/USD', base: 'USDT', quote: 'USD', status: 'online',
		},
	},
};

function response(payload: unknown, init: ResponseInit = {}) {
	return new Response(JSON.stringify(payload), {
		status: 200,
		headers: { 'content-type': 'application/json' },
		...init,
	});
}

function fixtureFetch(overrides: Partial<Record<keyof typeof MARKET_METADATA_ENDPOINTS, unknown>> = {}) {
	const requests: { url: string; init?: RequestInit }[] = [];
	const payloads = {
		hyperliquid: HYPERLIQUID_MATCH,
		lbank: LBANK_MATCH,
		mexc: MEXC_MATCH,
		kraken: KRAKEN_MATCH,
		...overrides,
	};
	const fetchImpl: MarketMetadataFetch = async (url, init) => {
		requests.push({ url, init });
		const entry = Object.entries(MARKET_METADATA_ENDPOINTS).find(([, endpoint]) => endpoint === url);
		assert.ok(entry, `Unexpected endpoint ${url}`);
		return response(payloads[entry[0] as keyof typeof payloads]);
	};
	return { fetchImpl, requests };
}

test('manual review matches all five catalog sources with four bounded official requests', async () => {
	const { fetchImpl, requests } = fixtureFetch();
	const result = await reviewMarketMetadata({
		fetchImpl,
		now: () => new Date('2026-12-10T04:00:00.000Z'),
		lbankTimestampNs: () => '1796875200000000000',
	});

	assert.equal(result.schemaVersion, 'market-metadata-review-v1');
	assert.equal(result.checkedAt, '2026-12-10T04:00:00.000Z');
	assert.deepEqual(result.executionBoundary, {
		trigger: 'manual',
		persistentOutput: false,
		databaseRead: false,
		databaseWrite: false,
		runtimePolicyChanged: false,
	});
	assert.deepEqual(result.summary, { total: 5, match: 5, drift: 0, unavailable: 0, allMatch: true });
	assert.deepEqual(result.sources.map((source) => source.key), MARKET_SOURCE_SPECS.map((source) => source.key));
	assert.ok(result.sources.every((source) => source.status === 'match'));
	assert.equal(requests.length, 4);
	assert.equal(requests[0]!.url, MARKET_METADATA_ENDPOINTS.hyperliquid);
	assert.equal(requests[0]!.init?.method, 'POST');
	assert.equal(requests[0]!.init?.body, JSON.stringify({ type: 'spotMeta' }));
	assert.equal(requests[1]!.url, MARKET_METADATA_ENDPOINTS.lbank);
	assert.equal(requests[1]!.init?.method, 'POST');
	const lbankHeaders = new Headers(requests[1]!.init?.headers);
	assert.equal(lbankHeaders.get('accept'), 'application/json');
	assert.equal(lbankHeaders.get('content-type'), 'application/json');
	assert.equal(lbankHeaders.get('ex-timestamp'), '1796875200000000000');
	assert.equal(lbankHeaders.get('ex-api-key'), null);
	assert.equal(lbankHeaders.get('ex-signature'), null);
	assert.equal(
		requests[1]!.init?.body,
		JSON.stringify({ category: 'spot', symbol: 'tbc_usdt' }),
	);
	assert.equal(result.sources[1]!.endpointHost, 'openapi.lbank.com');
	assert.ok(requests.every((request) => request.init?.signal instanceof AbortSignal));
	assert.ok(requests.every((request) => request.init?.redirect === 'error'));
	assert.ok(requests.every((request) => request.init?.credentials === 'omit'));
	assert.ok(Object.values(MARKET_METADATA_ENDPOINTS).every((endpoint) => new URL(endpoint).protocol === 'https:'));
});

test('metadata verifier coverage remains explicit for every configured source', () => {
	assert.deepEqual(
		MARKET_METADATA_REVIEWED_SOURCE_KEYS,
		MARKET_SOURCE_SPECS.map((source) => source.key),
	);
});

test('valid exchange metadata disagreements are reported as drift', async () => {
	const { fetchImpl } = fixtureFetch({
		hyperliquid: {
			...HYPERLIQUID_MATCH,
			tokens: HYPERLIQUID_MATCH.tokens.map((token) => token.name === 'TBC' ? { ...token, weiDecimals: 8 } : token),
		},
		lbank: { ...LBANK_MATCH, data: { list: [] } },
		mexc: { symbols: [{ ...MEXC_MATCH.symbols[0], isSpotTradingAllowed: false }] },
		kraken: {
			error: [],
			result: {
				USDCUSDT: { ...KRAKEN_MATCH.result.USDCUSDT, wsname: 'USDC/USD' },
			},
		},
	});
	const result = await reviewMarketMetadata({ fetchImpl });

	assert.deepEqual(result.summary, { total: 5, match: 0, drift: 5, unavailable: 0, allMatch: false });
	assert.ok(result.sources.every((source) => source.status === 'drift'));
	assert.match(result.sources[0]!.detail, /weiDecimals=8/);
	assert.match(result.sources[1]!.detail, /was not listed/);
	assert.match(result.sources[2]!.detail, /isSpotTradingAllowed=false/);
	assert.match(result.sources[3]!.detail, /wsname=USDC\/USD/);
	assert.match(result.sources[4]!.detail, /was not listed/);
});

test('Kraken asset or market-status drift is rejected per route', async () => {
	const { fetchImpl } = fixtureFetch({
		kraken: {
			...KRAKEN_MATCH,
			result: {
				...KRAKEN_MATCH.result,
				USDCUSDT: { ...KRAKEN_MATCH.result.USDCUSDT, status: 'cancel_only' },
			},
		},
	});
	const result = await reviewMarketMetadata({ fetchImpl });

	assert.deepEqual(result.summary, { total: 5, match: 4, drift: 1, unavailable: 0, allMatch: false });
	assert.equal(result.sources[3]!.status, 'drift');
	assert.match(result.sources[3]!.detail, /status=cancel_only/);
	assert.equal(result.sources[4]!.status, 'match');
});

test('LBank V3 asset, category and trading-status drift is rejected', async () => {
	const { fetchImpl } = fixtureFetch({
		lbank: {
			...LBANK_MATCH,
			data: {
				list: [{
					...LBANK_MATCH.data.list[0],
					category: 'linear',
					baseCoin: 'OTHER',
					quoteCoin: 'OTHER',
					status: 'offline',
					state: 0,
				}],
			},
		},
	});
	const result = await reviewMarketMetadata({ fetchImpl });

	assert.deepEqual(result.summary, { total: 5, match: 4, drift: 1, unavailable: 0, allMatch: false });
	assert.equal(result.sources[1]!.status, 'drift');
	assert.match(result.sources[1]!.detail, /category=linear/);
	assert.match(result.sources[1]!.detail, /baseCoin=OTHER/);
	assert.match(result.sources[1]!.detail, /quoteCoin=OTHER/);
	assert.match(result.sources[1]!.detail, /status=offline/);
	assert.match(result.sources[1]!.detail, /state=0/);
});

test('LBank V3 success rows with missing typed fields fail closed as unavailable', async () => {
	const { fetchImpl } = fixtureFetch({
		lbank: {
			...LBANK_MATCH,
			data: { list: [{ symbol: 'tbc_usdt', category: 'spot' }] },
		},
	});
	const result = await reviewMarketMetadata({ fetchImpl });

	assert.deepEqual(result.summary, { total: 5, match: 4, drift: 0, unavailable: 1, allMatch: false });
	assert.equal(result.sources[1]!.status, 'unavailable');
	assert.match(result.sources[1]!.detail, /^malformed-payload:/);
});

test('LBank V3 success rows with invalid symbols fail closed as unavailable', async () => {
	const { fetchImpl } = fixtureFetch({
		lbank: {
			...LBANK_MATCH,
			data: { list: [{ ...LBANK_MATCH.data.list[0], symbol: null }] },
		},
	});
	const result = await reviewMarketMetadata({ fetchImpl });

	assert.deepEqual(result.summary, { total: 5, match: 4, drift: 0, unavailable: 1, allMatch: false });
	assert.equal(result.sources[1]!.status, 'unavailable');
	assert.match(result.sources[1]!.detail, /^malformed-payload:/);
});

test('MEXC asset and market-status drift is rejected', async () => {
	const { fetchImpl } = fixtureFetch({
		mexc: {
			symbols: [{
				...MEXC_MATCH.symbols[0],
				baseAsset: 'OTHER',
				quoteAsset: 'OTHER',
				status: '0',
				isSpotTradingAllowed: false,
			}],
		},
	});
	const result = await reviewMarketMetadata({ fetchImpl });

	assert.deepEqual(result.summary, { total: 5, match: 4, drift: 1, unavailable: 0, allMatch: false });
	assert.equal(result.sources[2]!.status, 'drift');
	assert.match(result.sources[2]!.detail, /baseAsset=OTHER/);
	assert.match(result.sources[2]!.detail, /quoteAsset=OTHER/);
	assert.match(result.sources[2]!.detail, /status=0/);
	assert.match(result.sources[2]!.detail, /isSpotTradingAllowed=false/);
});

test('MEXC success rows with missing typed fields fail closed as unavailable', async () => {
	const { fetchImpl } = fixtureFetch({
		mexc: { symbols: [{ symbol: 'TBCUSDT', baseAsset: 'TBC' }] },
	});
	const result = await reviewMarketMetadata({ fetchImpl });

	assert.deepEqual(result.summary, { total: 5, match: 4, drift: 0, unavailable: 1, allMatch: false });
	assert.equal(result.sources[2]!.status, 'unavailable');
	assert.match(result.sources[2]!.detail, /^malformed-payload:/);
});

test('malformed payloads fail closed as unavailable without affecting other sources', async () => {
	const { fetchImpl } = fixtureFetch({ mexc: { symbols: 'not-an-array' } });
	const result = await reviewMarketMetadata({ fetchImpl });

	assert.deepEqual(result.summary, { total: 5, match: 4, drift: 0, unavailable: 1, allMatch: false });
	const mexc = result.sources.find((source) => source.key === 'mexc-tbc-usdt')!;
	assert.equal(mexc.status, 'unavailable');
	assert.match(mexc.detail, /^malformed-payload:/);
});

test('one failed Kraken request marks both conversion sources unavailable', async () => {
	const { fetchImpl: fixture } = fixtureFetch();
	const fetchImpl: MarketMetadataFetch = async (url, init) => {
		if (url === MARKET_METADATA_ENDPOINTS.kraken) return new Response('', { status: 503 });
		return fixture(url, init);
	};
	const result = await reviewMarketMetadata({ fetchImpl });

	assert.deepEqual(result.summary, { total: 5, match: 3, drift: 0, unavailable: 2, allMatch: false });
	assert.ok(result.sources.slice(3).every((source) => source.status === 'unavailable'));
	assert.ok(result.sources.slice(3).every((source) => source.detail.startsWith('http-status:')));
});

test('timeout and response-size failures are unavailable rather than drift', async () => {
	const { fetchImpl: fixture } = fixtureFetch();
	const fetchImpl: MarketMetadataFetch = async (url, init) => {
		if (url === MARKET_METADATA_ENDPOINTS.hyperliquid) {
			const error = new Error('aborted');
			error.name = 'AbortError';
			throw error;
		}
		if (url === MARKET_METADATA_ENDPOINTS.lbank) {
			return new Response('{}', { status: 200, headers: { 'content-length': '1000' } });
		}
		return fixture(url, init);
	};
	const result = await reviewMarketMetadata({ fetchImpl, maxResponseBytes: 999 });

	assert.deepEqual(result.summary, { total: 5, match: 3, drift: 0, unavailable: 2, allMatch: false });
	assert.match(result.sources[0]!.detail, /^timeout:/);
	assert.match(result.sources[1]!.detail, /^response-too-large:/);
});

test('the configured timeout actively aborts a pending official request', async () => {
	const { fetchImpl: fixture } = fixtureFetch();
	const fetchImpl: MarketMetadataFetch = async (url, init) => {
		if (url !== MARKET_METADATA_ENDPOINTS.hyperliquid) return fixture(url, init);
		return new Promise<Response>((_resolve, reject) => {
			init?.signal?.addEventListener('abort', () => {
				const error = new Error('aborted');
				error.name = 'AbortError';
				reject(error);
			}, { once: true });
		});
	};
	const result = await reviewMarketMetadata({ fetchImpl, timeoutMs: 5 });

	assert.equal(result.sources[0]!.status, 'unavailable');
	assert.match(result.sources[0]!.detail, /^timeout:/);
});

test('streamed oversize and invalid JSON responses fail closed', async () => {
	const { fetchImpl: fixture } = fixtureFetch();
	const fetchImpl: MarketMetadataFetch = async (url, init) => {
		if (url === MARKET_METADATA_ENDPOINTS.hyperliquid) {
			const body = new ReadableStream<Uint8Array>({
				start(controller) {
					controller.enqueue(new TextEncoder().encode('x'.repeat(2_048)));
					controller.close();
				},
			});
			return new Response(body, { status: 200 });
		}
		if (url === MARKET_METADATA_ENDPOINTS.lbank) return new Response('{not-json', { status: 200 });
		return fixture(url, init);
	};
	const result = await reviewMarketMetadata({ fetchImpl, maxResponseBytes: 1_024 });

	assert.deepEqual(result.summary, { total: 5, match: 3, drift: 0, unavailable: 2, allMatch: false });
	assert.match(result.sources[0]!.detail, /^response-too-large:/);
	assert.match(result.sources[1]!.detail, /^malformed-json:/);
});

test('provider-declared API errors are distinguished from malformed payloads', async () => {
	const { fetchImpl } = fixtureFetch({
		lbank: { code: 10_001, message: 'request rejected', data: null },
		mexc: { code: 70_000_2, msg: 'symbol not found' },
		kraken: { error: ['EGeneral:Invalid arguments'], result: {} },
	});
	const result = await reviewMarketMetadata({ fetchImpl });

	assert.deepEqual(result.summary, { total: 5, match: 1, drift: 0, unavailable: 4, allMatch: false });
	assert.ok(result.sources.slice(1).every((source) => source.detail.startsWith('upstream-error:')));
});

test('invalid local safety limits are rejected before any network request', async () => {
	const { fetchImpl, requests } = fixtureFetch();
	await assert.rejects(() => reviewMarketMetadata({ fetchImpl, timeoutMs: 0 }), /positive safe integer/);
	await assert.rejects(() => reviewMarketMetadata({ fetchImpl, maxResponseBytes: Number.NaN }), /positive safe integer/);
	await assert.rejects(() => reviewMarketMetadata({ fetchImpl, lbankTimestampNs: () => '123' }), /19-digit/);
	assert.equal(requests.length, 0);
});

test('ambiguous duplicate metadata fails closed as unavailable', async () => {
	const { fetchImpl } = fixtureFetch({
		hyperliquid: {
			...HYPERLIQUID_MATCH,
			universe: [HYPERLIQUID_MATCH.universe[0], HYPERLIQUID_MATCH.universe[0]],
		},
		mexc: { symbols: [MEXC_MATCH.symbols[0], MEXC_MATCH.symbols[0]] },
		lbank: {
			...LBANK_MATCH,
			data: { list: [LBANK_MATCH.data.list[0], LBANK_MATCH.data.list[0]] },
		},
		kraken: {
			error: [],
			result: {
				USDCUSDT: KRAKEN_MATCH.result.USDCUSDT,
				DUPLICATE: KRAKEN_MATCH.result.USDCUSDT,
				USDTZUSD: KRAKEN_MATCH.result.USDTZUSD,
			},
		},
	});
	const result = await reviewMarketMetadata({ fetchImpl });

	assert.deepEqual(result.summary, { total: 5, match: 1, drift: 0, unavailable: 4, allMatch: false });
	assert.equal(result.sources[0]!.status, 'unavailable');
	assert.equal(result.sources[1]!.status, 'unavailable');
	assert.equal(result.sources[2]!.status, 'unavailable');
	assert.equal(result.sources[3]!.status, 'unavailable');
	assert.equal(result.sources[4]!.status, 'match');
});
