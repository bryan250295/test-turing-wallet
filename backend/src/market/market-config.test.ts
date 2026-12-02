import assert from 'node:assert/strict';
import test from 'node:test';
import {
	MARKET_FEED_IDS,
	MARKET_LEARNING_ROUND_POLICY,
	MARKET_SOURCE_SPECS,
	MARKET_STREAM_VERSION,
} from '../../../shared/src/config/market';

test('market source catalog has unique source and display identities', () => {
	const keys = MARKET_SOURCE_SPECS.map((source) => source.key);
	const displayIdentities = MARKET_SOURCE_SPECS.map((source) => `${source.venue}:${source.pair}`);
	assert.equal(new Set(keys).size, keys.length);
	assert.equal(new Set(displayIdentities).size, displayIdentities.length);
	assert.deepEqual(new Set(MARKET_SOURCE_SPECS.map((source) => source.feedId)), new Set(MARKET_FEED_IDS));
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
	assert.equal(MARKET_STREAM_VERSION, 2);
});
