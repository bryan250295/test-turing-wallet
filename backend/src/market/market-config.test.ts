import assert from 'node:assert/strict';
import test from 'node:test';
import {
	MARKET_ASSET_IDENTITY_SCHEMA_VERSION,
	MARKET_ASSET_IDENTITY_STATUSES,
	MARKET_ENDPOINT_DISCLOSURES,
	MARKET_ENDPOINT_PROTOCOLS,
	MARKET_FEED_IDS,
	MARKET_LEARNING_ROUND_POLICY,
	MARKET_REQUEST_TRANSPORTS,
	MARKET_SOURCE_PROVENANCE_SCHEMA_VERSION,
	MARKET_SOURCE_SPECS,
	MARKET_SOURCE_TIMESTAMP_BASES,
	MARKET_STREAM_VERSION,
	marketRequestSymbol,
} from '../../../shared/src/config/market';

test('market source catalog has unique source and display identities', () => {
	const keys = MARKET_SOURCE_SPECS.map((source) => source.key);
	const displayIdentities = MARKET_SOURCE_SPECS.map((source) => `${source.venue}:${source.pair}`);
	assert.equal(new Set(keys).size, keys.length);
	assert.equal(new Set(displayIdentities).size, displayIdentities.length);
	assert.deepEqual(new Set(MARKET_SOURCE_SPECS.map((source) => source.feedId)), new Set(MARKET_FEED_IDS));
	assert.equal(new Set(MARKET_SOURCE_SPECS.map((source) => source.upstreamSymbol)).size, MARKET_SOURCE_SPECS.length);
	for (const transport of MARKET_REQUEST_TRANSPORTS) {
		assert.equal(
			new Set(MARKET_SOURCE_SPECS.map((source) => source.requestSymbols[transport])).size,
			MARKET_SOURCE_SPECS.length,
		);
	}
	for (const source of MARKET_SOURCE_SPECS) {
		assert.equal(source.requestSymbols.websocket, source.upstreamSymbol);
		for (const transport of MARKET_REQUEST_TRANSPORTS) {
			const requestSymbol = source.requestSymbols[transport];
			assert.ok(requestSymbol.length > 0);
			assert.equal(requestSymbol, requestSymbol.trim());
			assert.equal(marketRequestSymbol(source.key, transport), requestSymbol);
		}
		for (const host of [...source.officialEndpointHosts.websocket, ...source.officialEndpointHosts.rest]) {
			assert.match(host, /^(?![.-])[a-z0-9.-]+(?<![.-])$/);
			assert.equal(host, host.toLowerCase());
		}
		assert.ok(source.officialEndpointHosts.websocket.length > 0);
		assert.ok(source.officialEndpointHosts.rest.length > 0);
	}
});

test('market request symbols preserve exchange-specific WebSocket and REST formats', () => {
	assert.deepEqual(MARKET_REQUEST_TRANSPORTS, ['websocket', 'rest']);
	assert.deepEqual(
		MARKET_SOURCE_SPECS.map((source) => ({
			key: source.key,
			websocket: marketRequestSymbol(source.key, 'websocket'),
			rest: marketRequestSymbol(source.key, 'rest'),
		})),
		[
			{ key: 'hyperliquid-tbc-usdc', websocket: '@1059', rest: '@1059' },
			{ key: 'lbank-tbc-usdt', websocket: 'tbc_usdt', rest: 'tbc_usdt' },
			{ key: 'mexc-tbc-usdt', websocket: 'TBCUSDT', rest: 'TBCUSDT' },
			{ key: 'kraken-usdc-usdt', websocket: 'USDC/USDT', rest: 'USDCUSDT' },
			{ key: 'kraken-usdt-usd', websocket: 'USDT/USD', rest: 'USDTUSD' },
		],
	);
});

test('live source provenance uses a bounded public contract', () => {
	assert.equal(MARKET_SOURCE_PROVENANCE_SCHEMA_VERSION, 'market-source-provenance-v1');
	assert.deepEqual(MARKET_ENDPOINT_PROTOCOLS, ['wss', 'https']);
	assert.deepEqual(MARKET_ENDPOINT_DISCLOSURES, ['official', 'custom-redacted']);
	assert.deepEqual(MARKET_SOURCE_TIMESTAMP_BASES, ['exchange-event', 'backend-receipt-fallback']);
});

test('asset identity evidence is static, bounded and honest about its strength', () => {
	assert.equal(MARKET_ASSET_IDENTITY_SCHEMA_VERSION, 'market-asset-identity-v1');
	assert.deepEqual(MARKET_ASSET_IDENTITY_STATUSES, ['official-route-linked', 'official-listing-match', 'not-applicable']);
	const allowedReferenceHosts = new Set(['docs.turingbitchain.io', 'hyperliquid.gitbook.io', 'www.lbank.com', 'www.mexc.com']);
	for (const source of MARKET_SOURCE_SPECS) {
		const [base, quote] = source.pair.toLowerCase().split('/');
		const identity = source.assetIdentity;
		assert.equal(identity.schemaVersion, MARKET_ASSET_IDENTITY_SCHEMA_VERSION);
		assert.ok(identity.baseAssetId.endsWith(`:${base}`));
		assert.ok(identity.quoteAssetId.endsWith(`:${quote}`));
		assert.equal(identity.reviewedAt, '2026-12-09');
		assert.ok(identity.detail.length > 20);
		if (source.role === 'tbc-market') {
			assert.equal(identity.baseAssetId, 'turingbitchain:tbc');
			assert.notEqual(identity.status, 'not-applicable');
			assert.ok(identity.references.length > 0);
			for (const reference of identity.references) {
				assert.equal(new URL(reference.url).protocol, 'https:');
				assert.ok(allowedReferenceHosts.has(new URL(reference.url).hostname));
			}
		} else {
			assert.equal(identity.status, 'not-applicable');
			assert.deepEqual(identity.references, []);
		}
	}
	const hyperliquid = MARKET_SOURCE_SPECS.find((source) => source.key === 'hyperliquid-tbc-usdc')!;
	assert.equal(hyperliquid.assetIdentity.status, 'official-route-linked');
	assert.match(hyperliquid.assetIdentity.detail, /isCanonical=false/);
	assert.match(hyperliquid.assetIdentity.detail, /0x43091E1dE65b7347dC0a0c248008836e17814830/);
	assert.deepEqual(
		MARKET_SOURCE_SPECS.filter((source) => source.role === 'tbc-market').map((source) => source.assetIdentity.status),
		['official-route-linked', 'official-listing-match', 'official-listing-match'],
	);
});

test('learning rounds have an explicit bounded cadence and retention policy', () => {
	assert.equal(MARKET_LEARNING_ROUND_POLICY.schemaVersion, 'learning-round-v1');
	assert.equal(MARKET_LEARNING_ROUND_POLICY.pair, 'TBC/USD');
	assert.equal(MARKET_LEARNING_ROUND_POLICY.cadenceMs, 60_000);
	assert.equal(MARKET_LEARNING_ROUND_POLICY.retentionDays, 30);
	assert.equal(MARKET_LEARNING_ROUND_POLICY.defaultPageLimit, 10);
	assert.equal(MARKET_LEARNING_ROUND_POLICY.maxPageLimit, 100);
});

test('market source catalog preserves the documented 50/40/10 composite', () => {
	const marketWeights = MARKET_SOURCE_SPECS
		.filter((source) => source.role === 'tbc-market')
		.map((source) => source.weight);
	assert.deepEqual(marketWeights, [0.5, 0.4, 0.1]);
	assert.equal(marketWeights.reduce<number>((total, weight) => total + weight, 0), 1);
	assert.ok(MARKET_SOURCE_SPECS.filter((source) => source.role === 'conversion').every((source) => source.weight === null));
	assert.equal(MARKET_STREAM_VERSION, 3);
});
