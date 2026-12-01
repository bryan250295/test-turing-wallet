import assert from 'node:assert/strict';
import test from 'node:test';
import {
	MARKET_FEED_IDS,
	MARKET_SOURCE_SPECS,
	marketQuoteIdentity,
	type MarketFeedId,
	type MarketSourceKey,
} from '../../../shared/src/config/market';
import type { MarketFeedQuote, MarketFeedStatus, MarketTransport } from './feeds/market-feed.types';
import { MarketService } from './market.service';

type StoredTestQuote = MarketFeedQuote & { transport: Exclude<MarketTransport, 'none'> };

interface MarketServiceHarness {
	getTbcUsd(): ReturnType<MarketService['getTbcUsd']>;
	onModuleDestroy(): void;
	started: boolean;
	latest: Map<MarketSourceKey, StoredTestQuote>;
	feedStatuses: Map<MarketFeedId, MarketFeedStatus>;
	lastRestAttempt: Map<MarketSourceKey, number>;
	loadRestQuote(key: MarketSourceKey): Promise<MarketFeedQuote>;
}

const PRICES: Record<MarketSourceKey, number> = {
	'hyperliquid-tbc-usdc': 10,
	'lbank-tbc-usdt': 20,
	'mexc-tbc-usdt': 30,
	'kraken-usdc-usdt': 2,
	'kraken-usdt-usd': 4,
};

function serviceHarness() {
	process.env.DATABASE_URL ??= 'postgresql://market-test:market-test@127.0.0.1:5432/market-test';
	const service = new MarketService() as unknown as MarketServiceHarness;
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
		transport?: StoredTestQuote['transport'];
		ageMs?: number;
	} = {},
): StoredTestQuote {
	const timestamp = new Date(Date.now() - (options.ageMs ?? 0)).toISOString();
	const price = options.price ?? PRICES[key];
	return {
		...marketQuoteIdentity(key),
		bid: price,
		ask: price,
		observedAt: timestamp,
		receivedAt: timestamp,
		transport: options.transport ?? 'websocket',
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

test('publishes the complete weighted estimate and reports its active transports', async (context) => {
	const service = serviceHarness();
	context.after(() => service.onModuleDestroy());
	seedAllSources(service, {
		'mexc-tbc-usdt': quote('mexc-tbc-usdt', { transport: 'rest-fallback' }),
	});

	const snapshot = await service.getTbcUsd();

	// Hyperliquid is first converted from USDC to USDT:
	// ((10 * 2) * 50%) + (20 * 40%) + (30 * 10%) = 21 USDT,
	// then 21 * 4 = 84 USD.
	assert.deepEqual(snapshot.strictEstimate, {
		status: 'available',
		tbcUsdt: 21,
		tbcUsd: 84,
		reason: 'All required sources are usable (4 WebSocket, 1 REST fallback).',
	});
	assert.equal(snapshot.indicativeEstimate.tbcUsdt, 21);
	assert.equal(snapshot.indicativeEstimate.tbcUsd, 84);
	assert.equal(snapshot.indicativeEstimate.coverageWeight, 1);
	assert.equal(snapshot.sources.find(({ key }) => key === 'mexc-tbc-usdt')?.transport, 'rest-fallback');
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
	assert.equal(snapshot.indicativeEstimate.tbcUsdt, 20);
	assert.equal(snapshot.indicativeEstimate.tbcUsd, 80);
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
	service.latest.set('mexc-tbc-usdt', quote('mexc-tbc-usdt', { price: 35 }));
	service.feedStatuses.set('mexc', { feedId: 'mexc', state: 'live', error: null });
	const restQuote = quote('mexc-tbc-usdt', { price: 5, transport: 'rest-fallback' });
	const { transport: _transport, ...feedQuote } = restQuote;
	releaseRest(feedQuote);

	const snapshot = await pendingSnapshot;
	const mexc = snapshot.sources.find(({ key }) => key === 'mexc-tbc-usdt');
	assert.equal(mexc?.transport, 'websocket');
	assert.equal(mexc?.midpoint, 35);
	assert.equal(snapshot.strictEstimate.tbcUsdt, 21.5);
});
