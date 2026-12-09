import assert from 'node:assert/strict';
import test from 'node:test';
import {
	MARKET_ENDPOINT_DISCLOSURES,
	MARKET_ENDPOINT_PROTOCOLS,
	MARKET_FEED_IDS,
	MARKET_LEARNING_ROUND_POLICY,
	MARKET_SOURCE_PROVENANCE_SCHEMA_VERSION,
	MARKET_SOURCE_SPECS,
	MARKET_SOURCE_TIMESTAMP_BASES,
	MARKET_STREAM_VERSION,
} from '../../../shared/src/config/market';

test('market source catalog has unique source and display identities', () => {
	const keys = MARKET_SOURCE_SPECS.map((source) => source.key);
	const displayIdentities = MARKET_SOURCE_SPECS.map((source) => `${source.venue}:${source.pair}`);
	assert.equal(new Set(keys).size, keys.length);
	assert.equal(new Set(displayIdentities).size, displayIdentities.length);
	assert.deepEqual(new Set(MARKET_SOURCE_SPECS.map((source) => source.feedId)), new Set(MARKET_FEED_IDS));
	assert.equal(new Set(MARKET_SOURCE_SPECS.map((source) => source.upstreamSymbol)).size, MARKET_SOURCE_SPECS.length);
	for (const source of MARKET_SOURCE_SPECS) {
		for (const host of [...source.officialEndpointHosts.websocket, ...source.officialEndpointHosts.rest]) {
			assert.match(host, /^(?![.-])[a-z0-9.-]+(?<![.-])$/);
			assert.equal(host, host.toLowerCase());
		}
		assert.ok(source.officialEndpointHosts.websocket.length > 0);
		assert.ok(source.officialEndpointHosts.rest.length > 0);
	}
});

test('live source provenance uses a bounded public contract', () => {
	assert.equal(MARKET_SOURCE_PROVENANCE_SCHEMA_VERSION, 'market-source-provenance-v1');
	assert.deepEqual(MARKET_ENDPOINT_PROTOCOLS, ['wss', 'https']);
	assert.deepEqual(MARKET_ENDPOINT_DISCLOSURES, ['official', 'custom-redacted']);
	assert.deepEqual(MARKET_SOURCE_TIMESTAMP_BASES, ['exchange-event', 'backend-receipt-fallback']);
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
