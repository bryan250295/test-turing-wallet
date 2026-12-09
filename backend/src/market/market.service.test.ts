import assert from 'node:assert/strict';
import test from 'node:test';
import {
	MARKET_FEED_IDS,
	MARKET_SOURCE_SPECS,
	marketQuoteIdentity,
	marketRequestSymbol,
	type MarketFeedId,
	type MarketSourceKey,
} from '../../../shared/src/config/market';
import { quoteProvenance, type MarketFeed, type MarketFeedQuote, type MarketFeedStatus, type MarketTransport } from './feeds/market-feed.types';
import { MarketService } from './market.service';

type StoredTestQuote = MarketFeedQuote & { transport: Exclude<MarketTransport, 'none'> };

interface MarketServiceHarness {
	getTbcUsd(): ReturnType<MarketService['getTbcUsd']>;
	onModuleDestroy(): void;
	started: boolean;
	logger: { warn(message: string): void };
	latest: Map<MarketSourceKey, StoredTestQuote>;
	feeds: readonly MarketFeed[];
	feedStatuses: Map<MarketFeedId, MarketFeedStatus>;
	lastRestAttempt: Map<MarketSourceKey, number>;
	mexcApiBaseUrl: string;
	json(url: string, init?: RequestInit): Promise<unknown>;
	hyperliquidRest(): Promise<MarketFeedQuote>;
	lbankRest(): Promise<MarketFeedQuote>;
	mexcRest(): Promise<MarketFeedQuote>;
	krakenRest(key: 'kraken-usdc-usdt' | 'kraken-usdt-usd'): Promise<MarketFeedQuote>;
	loadRestQuote(key: MarketSourceKey): Promise<MarketFeedQuote>;
	storeQuote(quote: StoredTestQuote): void;
}

const PRICES: Record<MarketSourceKey, number> = {
	'hyperliquid-tbc-usdc': 10,
	'lbank-tbc-usdt': 10,
	'mexc-tbc-usdt': 10,
	'kraken-usdc-usdt': 1,
	'kraken-usdt-usd': 1,
};

function serviceHarness() {
	process.env.DATABASE_URL ??= 'postgresql://market-test:market-test@127.0.0.1:5432/market-test';
	const service = new MarketService() as unknown as MarketServiceHarness;
	service.logger = { warn: () => undefined };
	// Keep these unit tests deterministic: quotes are injected below and no real
	// exchange sockets should be opened by the public read method.
	service.started = true;
	for (const feedId of MARKET_FEED_IDS) {
		service.feedStatuses.set(feedId, { feedId, state: 'live', error: null });
	}
	return service;
}

function quote(
	key: MarketSourceKey,
	options: {
		price?: number;
		bid?: number;
		ask?: number;
		transport?: StoredTestQuote['transport'];
		ageMs?: number;
		observedAgeMs?: number;
		receivedAgeMs?: number;
	} = {},
): StoredTestQuote {
	const observedAt = new Date(Date.now() - (options.observedAgeMs ?? options.ageMs ?? 0)).toISOString();
	const receivedAt = new Date(Date.now() - (options.receivedAgeMs ?? options.ageMs ?? 0)).toISOString();
	const price = options.price ?? PRICES[key];
	const transport = options.transport ?? 'websocket';
	const spec = MARKET_SOURCE_SPECS.find((source) => source.key === key)!;
	const protocol = transport === 'websocket' ? 'wss' : 'https';
	const host = transport === 'websocket' ? spec.officialEndpointHosts.websocket[0] : spec.officialEndpointHosts.rest[0];
	return {
		...marketQuoteIdentity(key),
		bid: options.bid ?? price,
		ask: options.ask ?? price,
		observedAt,
		receivedAt,
		transport,
		provenance: quoteProvenance(key, `${protocol}://${host}`, transport === 'websocket' ? 'exchange-event' : 'backend-receipt-fallback'),
	};
}

function seedAllSources(service: MarketServiceHarness, overrides: Partial<Record<MarketSourceKey, StoredTestQuote>> = {}) {
	const now = Date.now();
	for (const spec of MARKET_SOURCE_SPECS) {
		service.latest.set(spec.key, overrides[spec.key] ?? quote(spec.key));
		// Suppress an intentional REST refresh when a test injects a stale or
		// fallback quote; the behavior under test is the generated snapshot.
		service.lastRestAttempt.set(spec.key, now);
	}
}

test('wires every catalog source into exactly one runtime feed', (context) => {
	const service = serviceHarness();
	context.after(() => service.onModuleDestroy());
	const runtimeKeys = service.feeds.flatMap((feed) => [...feed.sourceKeys]);
	assert.equal(new Set(runtimeKeys).size, runtimeKeys.length);
	assert.deepEqual(
		[...runtimeKeys].sort(),
		MARKET_SOURCE_SPECS.map((source) => source.key).sort(),
	);
});

test('publishes the complete weighted estimate and reports its active transports', async (context) => {
	const service = serviceHarness();
	context.after(() => service.onModuleDestroy());
	seedAllSources(service, {
		'mexc-tbc-usdt': quote('mexc-tbc-usdt', { transport: 'rest-fallback' }),
	});

	const snapshot = await service.getTbcUsd();

	// Hyperliquid is first converted from USDC to USDT. All test markets are
	// aligned at 10, so the documented 50/40/10 composite remains 10.
	assert.deepEqual(snapshot.strictEstimate, {
		status: 'available',
		tbcUsdt: 10,
		tbcUsd: 10,
		reason: 'All required sources passed the learning quality gate (4 WebSocket, 1 REST fallback).',
	});
	assert.equal(snapshot.indicativeEstimate.tbcUsdt, 10);
	assert.equal(snapshot.indicativeEstimate.tbcUsd, 10);
	assert.equal(snapshot.indicativeEstimate.coverageWeight, 1);
	const mexc = snapshot.sources.find(({ key }) => key === 'mexc-tbc-usdt');
	assert.equal(mexc?.transport, 'rest-fallback');
	assert.deepEqual(mexc?.provenance?.endpoint, { protocol: 'https', host: 'api.mexc.com', disclosure: 'official' });
	assert.equal(mexc?.provenance?.timestampBasis, 'backend-receipt-fallback');
	assert.ok(snapshot.sources.every((source) => source.quality.accepted));
});

test('REST adapters use catalog request symbols, disclose origins and label synthesized timestamps', async (context) => {
	const service = serviceHarness();
	context.after(() => service.onModuleDestroy());
	service.mexcApiBaseUrl = 'https://market-proxy.internal.example';
	const exchangeTime = Date.now();
	const requests: Array<{ url: URL; init?: RequestInit }> = [];
	service.json = async (url, init) => {
		const endpoint = new URL(url);
		requests.push({ url: endpoint, init });
		if (endpoint.hostname === 'api.hyperliquid.xyz') {
			return { time: exchangeTime, levels: [[{ px: '3.1' }], [{ px: '3.2' }]] };
		}
		if (endpoint.hostname === 'api.lbank.info') {
			return { data: { bids: [['3.1', '1']], asks: [['3.2', '1']] } };
		}
		if (endpoint.hostname === 'market-proxy.internal.example') {
			return { bidPrice: '3.1', askPrice: '3.2' };
		}
		if (endpoint.hostname === 'api.kraken.com') {
			return { error: [], result: { pair: { b: ['0.999'], a: ['1.001'] } } };
		}
		throw new Error(`Unexpected test endpoint ${endpoint.origin}.`);
	};

	const hyperliquid = await service.hyperliquidRest();
	const lbank = await service.lbankRest();
	const mexc = await service.mexcRest();
	const krakenUsdcUsdt = await service.krakenRest('kraken-usdc-usdt');
	const krakenUsdtUsd = await service.krakenRest('kraken-usdt-usd');

	const hyperliquidRequest = requests.find(({ url }) => url.hostname === 'api.hyperliquid.xyz')!;
	const hyperliquidBody = JSON.parse(String(hyperliquidRequest.init?.body)) as Record<string, unknown>;
	assert.equal(
		hyperliquidBody.coin,
		marketRequestSymbol('hyperliquid-tbc-usdc', 'rest'),
	);
	const lbankRequest = requests.find(({ url }) => url.hostname === 'api.lbank.info')!;
	assert.equal(lbankRequest.url.searchParams.get('symbol'), marketRequestSymbol('lbank-tbc-usdt', 'rest'));
	const mexcRequest = requests.find(({ url }) => url.hostname === 'market-proxy.internal.example')!;
	assert.equal(mexcRequest.url.searchParams.get('symbol'), marketRequestSymbol('mexc-tbc-usdt', 'rest'));
	const krakenRequests = requests.filter(({ url }) => url.hostname === 'api.kraken.com');
	assert.deepEqual(
		krakenRequests.map(({ url }) => url.searchParams.get('pair')),
		[
			marketRequestSymbol('kraken-usdc-usdt', 'rest'),
			marketRequestSymbol('kraken-usdt-usd', 'rest'),
		],
	);

	assert.deepEqual(hyperliquid.provenance.endpoint, { protocol: 'https', host: 'api.hyperliquid.xyz', disclosure: 'official' });
	assert.equal(hyperliquid.provenance.timestampBasis, 'exchange-event');
	assert.deepEqual(lbank.provenance.endpoint, { protocol: 'https', host: 'api.lbank.info', disclosure: 'official' });
	assert.equal(lbank.provenance.timestampBasis, 'backend-receipt-fallback');
	assert.deepEqual(mexc.provenance.endpoint, { protocol: 'https', host: null, disclosure: 'custom-redacted' });
	assert.equal(mexc.provenance.timestampBasis, 'backend-receipt-fallback');
	assert.deepEqual(krakenUsdcUsdt.provenance.endpoint, { protocol: 'https', host: 'api.kraken.com', disclosure: 'official' });
	assert.equal(krakenUsdcUsdt.provenance.timestampBasis, 'backend-receipt-fallback');
	assert.deepEqual(krakenUsdtUsd.provenance.endpoint, { protocol: 'https', host: 'api.kraken.com', disclosure: 'official' });
	assert.equal(krakenUsdtUsd.provenance.timestampBasis, 'backend-receipt-fallback');
});

test('suspends strict aggregation but renormalizes the indicative estimate when a market source is stale', async (context) => {
	const service = serviceHarness();
	context.after(() => service.onModuleDestroy());
	seedAllSources(service, {
		'mexc-tbc-usdt': quote('mexc-tbc-usdt', { ageMs: 91_000 }),
	});

	const snapshot = await service.getTbcUsd();
	const mexc = snapshot.sources.find(({ key }) => key === 'mexc-tbc-usdt');

	assert.equal(snapshot.strictEstimate.status, 'suspended');
	assert.equal(snapshot.strictEstimate.tbcUsdt, null);
	assert.equal(snapshot.strictEstimate.tbcUsd, null);
	assert.match(snapshot.strictEstimate.reason, /MEXC TBC\/USDT/);
	assert.equal(snapshot.indicativeEstimate.coverageWeight, 0.9);
	assert.equal(snapshot.indicativeEstimate.tbcUsdt, 10);
	assert.equal(snapshot.indicativeEstimate.tbcUsd, 10);
	assert.equal(mexc?.status, 'unavailable');
	assert.equal(mexc?.midpoint, null);
	assert.match(mexc?.error ?? '', /older than 90 seconds/);
});

test('does not let an in-flight REST fallback overwrite a fresh live WebSocket quote', async (context) => {
	const service = serviceHarness();
	context.after(() => service.onModuleDestroy());

	const now = Date.now();
	for (const spec of MARKET_SOURCE_SPECS) {
		if (spec.key === 'mexc-tbc-usdt') continue;
		service.latest.set(spec.key, quote(spec.key));
		service.lastRestAttempt.set(spec.key, now);
	}
	service.feedStatuses.set('mexc', { feedId: 'mexc', state: 'fallback', error: 'test fallback' });

	let releaseRest!: (value: MarketFeedQuote) => void;
	let markRestStarted!: () => void;
	const restStarted = new Promise<void>((resolve) => { markRestStarted = resolve; });
	const restResult = new Promise<MarketFeedQuote>((resolve) => { releaseRest = resolve; });
	service.loadRestQuote = async (key) => {
		assert.equal(key, 'mexc-tbc-usdt');
		markRestStarted();
		return restResult;
	};

	const pendingSnapshot = service.getTbcUsd();
	await restStarted;

	// A WebSocket update wins the race while the earlier REST request remains
	// in flight. Its price must survive when that REST response eventually lands.
	service.latest.set('mexc-tbc-usdt', quote('mexc-tbc-usdt', { price: 10.2 }));
	service.feedStatuses.set('mexc', { feedId: 'mexc', state: 'live', error: null });
	const restQuote = quote('mexc-tbc-usdt', { price: 5, transport: 'rest-fallback' });
	const { transport: _transport, ...feedQuote } = restQuote;
	releaseRest(feedQuote);

	const snapshot = await pendingSnapshot;
	const mexc = snapshot.sources.find(({ key }) => key === 'mexc-tbc-usdt');
	assert.equal(mexc?.transport, 'websocket');
	assert.equal(mexc?.midpoint, 10.2);
	assert.equal(snapshot.strictEstimate.tbcUsdt, 10.02);
});

test('keeps a wide-spread source visible but excludes it from strict and indicative aggregation', async (context) => {
	const service = serviceHarness();
	context.after(() => service.onModuleDestroy());
	seedAllSources(service, {
		'lbank-tbc-usdt': quote('lbank-tbc-usdt', { bid: 9, ask: 11 }),
	});

	const snapshot = await service.getTbcUsd();
	const lbank = snapshot.sources.find(({ key }) => key === 'lbank-tbc-usdt')!;

	assert.equal(lbank.status, 'available');
	assert.equal(lbank.midpoint, 10);
	assert.equal(lbank.quality.accepted, false);
	assert.ok(lbank.quality.rejectionReasons.some(({ code }) => code === 'wide-spread'));
	assert.equal(snapshot.strictEstimate.status, 'suspended');
	assert.equal(snapshot.indicativeEstimate.coverageWeight, 0.6);
	assert.equal(snapshot.indicativeEstimate.tbcUsdt, 10);
});

test('rejects a normalized TBC outlier relative to the three-source median', async (context) => {
	const service = serviceHarness();
	context.after(() => service.onModuleDestroy());
	seedAllSources(service, {
		'mexc-tbc-usdt': quote('mexc-tbc-usdt', { price: 20 }),
	});

	const snapshot = await service.getTbcUsd();
	const mexc = snapshot.sources.find(({ key }) => key === 'mexc-tbc-usdt')!;

	assert.equal(mexc.quality.accepted, false);
	assert.ok(mexc.quality.rejectionReasons.some(({ code }) => code === 'tbc-deviation'));
	assert.equal(snapshot.strictEstimate.status, 'suspended');
	assert.equal(snapshot.indicativeEstimate.coverageWeight, 0.9);
	assert.equal(snapshot.indicativeEstimate.tbcUsdt, 10);
});

test('blocks a strict USD estimate when the stablecoin conversion risk gate fails', async (context) => {
	const service = serviceHarness();
	context.after(() => service.onModuleDestroy());
	seedAllSources(service, {
		'kraken-usdt-usd': quote('kraken-usdt-usd', { price: 0.96 }),
	});

	const snapshot = await service.getTbcUsd();
	const conversion = snapshot.sources.find(({ key }) => key === 'kraken-usdt-usd')!;

	assert.equal(conversion.quality.accepted, false);
	assert.ok(conversion.quality.rejectionReasons.some(({ code }) => code === 'stablecoin-depeg'));
	assert.equal(snapshot.strictEstimate.status, 'suspended');
	assert.equal(snapshot.indicativeEstimate.coverageWeight, 1);
	assert.equal(snapshot.indicativeEstimate.tbcUsdt, 10);
	assert.equal(snapshot.indicativeEstimate.tbcUsd, null);
});

test('keeps v2 shadow diagnostics private and rate-limits mismatch warnings', async (context) => {
	const service = serviceHarness();
	context.after(() => service.onModuleDestroy());
	const warnings: string[] = [];
	service.logger = { warn: (message) => warnings.push(message) };
	seedAllSources(service, {
		'lbank-tbc-usdt': quote('lbank-tbc-usdt', {
			bid: 9.95,
			ask: 10.050000000001,
		}),
	});

	const first = await service.getTbcUsd();
	const second = await service.getTbcUsd();

	assert.equal(first.sources.find(({ key }) => key === 'lbank-tbc-usdt')?.quality.accepted, true);
	assert.equal(second.sources.find(({ key }) => key === 'lbank-tbc-usdt')?.quality.accepted, true);
	assert.equal('qualityShadow' in first, false);
	assert.equal(warnings.length, 1);
	assert.match(warnings[0] ?? '', /Quality Gate v2 shadow differs for lbank-tbc-usdt/);
	assert.match(warnings[0] ?? '', /learning-v1 remains authoritative/);
});

test('does not let a later receipt overwrite a newer market observation', () => {
	const service = serviceHarness();
	const current = quote('mexc-tbc-usdt', { price: 10, observedAgeMs: 0, receivedAgeMs: 0 });
	const delayedOldObservation = quote('mexc-tbc-usdt', { price: 11, observedAgeMs: 10_000, receivedAgeMs: 0 });

	service.storeQuote(current);
	service.storeQuote(delayedOldObservation);

	assert.equal(service.latest.get('mexc-tbc-usdt')?.bid, 10);
	service.onModuleDestroy();
});
