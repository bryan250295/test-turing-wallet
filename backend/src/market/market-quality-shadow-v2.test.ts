import assert from 'node:assert/strict';
import test from 'node:test';
import { MARKET_SOURCE_SPECS, type MarketSourceKey } from '../../../shared/src/config/market';
import { assessMarketQuality, type MarketQualityCandidate } from './market-quality';
import { compareMarketQualityV2Shadow } from './market-quality-shadow-v2';

const NOW = Date.parse('2026-12-02T08:00:00.000Z');

function candidates(overrides: Partial<Record<MarketSourceKey, Partial<MarketQualityCandidate>>> = {}) {
	const timestamp = new Date(NOW - 1_000).toISOString();
	return MARKET_SOURCE_SPECS.map((spec): MarketQualityCandidate => ({
		key: spec.key,
		status: 'available',
		bid: spec.role === 'conversion' ? 0.9999 : 9.995,
		ask: spec.role === 'conversion' ? 1.0001 : 10.005,
		midpoint: spec.role === 'conversion' ? 1 : 10,
		observedAt: timestamp,
		receivedAt: timestamp,
		...overrides[spec.key],
	}));
}

function compare(values: MarketQualityCandidate[]) {
	return compareMarketQualityV2Shadow(values, assessMarketQuality(values, NOW), NOW);
}

test('reports a canonical matched comparison for aligned v1 and fixed-point v2 decisions', () => {
	const result = compare(candidates());

	assert.equal(result.status, 'matched');
	assert.equal(result.matches, true);
	assert.deepEqual(result.mismatches, []);
	assert.deepEqual(result.sources.map((source) => source.key), MARKET_SOURCE_SPECS.map((source) => source.key));
	assert.ok(result.sources.every((source) => source.matches));
});

test('exposes a one-atomic-unit boundary difference without changing the v1 decision', () => {
	const values = candidates({
		'lbank-tbc-usdt': {
			bid: 9.95,
			ask: 10.050000000001,
			midpoint: (9.95 + 10.050000000001) / 2,
		},
	});
	const v1 = assessMarketQuality(values, NOW);
	assert.equal(v1.get('lbank-tbc-usdt')?.accepted, true);

	const result = compareMarketQualityV2Shadow(values, v1, NOW);
	assert.equal(result.status, 'mismatch');
	assert.equal(result.matches, false);
	assert.deepEqual(result.mismatches.map((source) => source.key), ['lbank-tbc-usdt']);
	assert.deepEqual(result.mismatches[0]?.v1RejectionCodes, []);
	assert.deepEqual(result.mismatches[0]?.v2RejectionCodes, ['wide-spread']);
	assert.equal(v1.get('lbank-tbc-usdt')?.accepted, true, 'shadow comparison must not mutate v1');
});

test('returns unavailable instead of throwing when a legacy number cannot be represented at fixed12', () => {
	const values = candidates({
		'mexc-tbc-usdt': { bid: 1 / 3, ask: 10.005, midpoint: 5.169166666666667 },
	});
	const result = compareMarketQualityV2Shadow(values, assessMarketQuality(values, NOW), NOW);

	assert.deepEqual(result, {
		activePolicyVersion: 'learning-v1',
		shadowPolicyVersion: 'learning-fixed-point-v2',
		status: 'unavailable',
		matches: null,
		unavailableReason: 'candidate-adaptation-failed',
		sources: [],
		mismatches: [],
	});
});

test('normalizes comparison output to catalog order regardless of candidate order', () => {
	const values = candidates().reverse();
	const result = compare(values);

	assert.equal(result.status, 'matched');
	assert.deepEqual(result.sources.map((source) => source.key), MARKET_SOURCE_SPECS.map((source) => source.key));
});

test('returns unavailable for an incomplete catalog or missing active-policy result', () => {
	const incomplete = candidates().slice(1);
	assert.equal(compare(incomplete).unavailableReason, 'fixed-point-assessment-failed');

	const complete = candidates();
	const v1 = assessMarketQuality(complete, NOW);
	v1.delete('mexc-tbc-usdt');
	assert.equal(compareMarketQualityV2Shadow(complete, v1, NOW).unavailableReason, 'missing-v1-result');
});
