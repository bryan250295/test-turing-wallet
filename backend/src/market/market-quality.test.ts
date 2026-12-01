import assert from 'node:assert/strict';
import test from 'node:test';
import {
	MARKET_QUALITY_POLICY,
	MARKET_SOURCE_SPECS,
	type MarketSourceKey,
} from '../../../shared/src/config/market';
import { assessMarketQuality, type MarketQualityCandidate } from './market-quality';

const NOW = Date.parse('2026-12-01T08:00:00.000Z');

function candidates(overrides: Partial<Record<MarketSourceKey, Partial<MarketQualityCandidate>>> = {}) {
	return MARKET_SOURCE_SPECS.map((spec): MarketQualityCandidate => {
		const timestamp = new Date(NOW - 1_000).toISOString();
		return {
			key: spec.key,
			status: 'available',
			bid: spec.role === 'conversion' ? 0.9999 : 9.995,
			ask: spec.role === 'conversion' ? 1.0001 : 10.005,
			midpoint: spec.role === 'conversion' ? 1 : 10,
			observedAt: timestamp,
			receivedAt: timestamp,
			...overrides[spec.key],
		};
	});
}

test('accepts aligned sources and reports the quality metrics it actually evaluates', () => {
	const result = assessMarketQuality(candidates(), NOW);

	for (const [key, quality] of result) {
		assert.equal(quality.accepted, true);
		assert.equal(quality.sourceAgeMs, 1_000);
		assert.equal(quality.receiptLagMs, 0);
		assert.equal(quality.observationSkewMs, MARKET_SOURCE_SPECS.find((source) => source.key === key)?.role === 'tbc-market' ? 0 : null);
		assert.deepEqual(quality.rejectionReasons, []);
	}
	assert.ok(Math.abs((result.get('hyperliquid-tbc-usdc')?.spreadBps ?? Infinity) - 10) < 1e-8);
	assert.ok((result.get('kraken-usdc-usdt')?.stablecoinPegDeviationBps ?? Infinity) < 1e-8);
	assert.equal(result.get('kraken-usdc-usdt')?.observationSkewMs, null);
});

test('passes exact learning boundaries and rejects values immediately beyond them', () => {
	const boundaryTime = new Date(NOW - MARKET_QUALITY_POLICY.maxSourceAgeMs).toISOString();
	const atBoundary = assessMarketQuality(candidates({
		'hyperliquid-tbc-usdc': { observedAt: boundaryTime, receivedAt: boundaryTime },
		'lbank-tbc-usdt': {
			bid: 9.95,
			ask: 10.05,
			midpoint: 10,
			observedAt: boundaryTime,
			receivedAt: boundaryTime,
		},
		'mexc-tbc-usdt': { observedAt: boundaryTime, receivedAt: boundaryTime },
	}), NOW);
	assert.equal(atBoundary.get('lbank-tbc-usdt')?.accepted, true);

	const beyondBoundary = assessMarketQuality(candidates({
		'hyperliquid-tbc-usdc': { observedAt: boundaryTime, receivedAt: boundaryTime },
		'lbank-tbc-usdt': {
			bid: 9.949,
			ask: 10.051,
			midpoint: 10,
			observedAt: new Date(NOW - MARKET_QUALITY_POLICY.maxSourceAgeMs - 1).toISOString(),
			receivedAt: new Date(NOW - MARKET_QUALITY_POLICY.maxSourceAgeMs - 1).toISOString(),
		},
		'mexc-tbc-usdt': { observedAt: boundaryTime, receivedAt: boundaryTime },
	}), NOW);
	const reasons = beyondBoundary.get('lbank-tbc-usdt')?.rejectionReasons ?? [];
	assert.ok(reasons.some(({ code }) => code === 'stale-source'));
	assert.ok(reasons.some(({ code }) => code === 'wide-spread'));
});

test('does not compare independent conversion timestamps with TBC observation skew', () => {
	const result = assessMarketQuality(candidates({
		'kraken-usdc-usdt': {
			observedAt: new Date(NOW - MARKET_QUALITY_POLICY.maxObservationSkewMs - 1).toISOString(),
			receivedAt: new Date(NOW - MARKET_QUALITY_POLICY.maxObservationSkewMs - 1).toISOString(),
		},
	}), NOW);

	assert.equal(result.get('kraken-usdc-usdt')?.accepted, true);
	assert.equal(result.get('kraken-usdc-usdt')?.observationSkewMs, null);
});

test('rejects a top-of-book spread above the role-specific learning limit', () => {
	const result = assessMarketQuality(candidates({
		'lbank-tbc-usdt': { bid: 9.9, ask: 10.1, midpoint: 10 },
		'kraken-usdt-usd': { bid: 0.997, ask: 1.003, midpoint: 1 },
	}), NOW);

	assert.equal(result.get('lbank-tbc-usdt')?.accepted, false);
	assert.equal(result.get('lbank-tbc-usdt')?.rejectionReasons[0]?.code, 'wide-spread');
	assert.equal(result.get('kraken-usdt-usd')?.accepted, false);
	assert.equal(result.get('kraken-usdt-usd')?.rejectionReasons[0]?.code, 'wide-spread');
});

test('normalizes the three TBC markets before rejecting a median outlier', () => {
	const result = assessMarketQuality(candidates({
		'hyperliquid-tbc-usdc': { bid: 9.995, ask: 10.005, midpoint: 10 },
		'lbank-tbc-usdt': { bid: 10.095, ask: 10.105, midpoint: 10.1 },
		'mexc-tbc-usdt': { bid: 19.995, ask: 20.005, midpoint: 20 },
	}), NOW);

	assert.equal(result.get('hyperliquid-tbc-usdc')?.accepted, true);
	assert.equal(result.get('lbank-tbc-usdt')?.accepted, true);
	assert.equal(result.get('mexc-tbc-usdt')?.accepted, false);
	assert.equal(result.get('mexc-tbc-usdt')?.rejectionReasons.at(-1)?.code, 'tbc-deviation');
});

test('rejects future, delayed and observation-skewed quotes with explicit reasons', () => {
	const result = assessMarketQuality(candidates({
		'kraken-usdt-usd': {
			observedAt: new Date(NOW + MARKET_QUALITY_POLICY.maxFutureSkewMs + 1).toISOString(),
			receivedAt: new Date(NOW + MARKET_QUALITY_POLICY.maxFutureSkewMs + 1).toISOString(),
		},
		'kraken-usdc-usdt': {
			observedAt: new Date(NOW - MARKET_QUALITY_POLICY.maxReceiptLagMs - 1).toISOString(),
			receivedAt: new Date(NOW).toISOString(),
		},
		'mexc-tbc-usdt': {
			observedAt: new Date(NOW - MARKET_QUALITY_POLICY.maxObservationSkewMs - 1_001).toISOString(),
			receivedAt: new Date(NOW - MARKET_QUALITY_POLICY.maxObservationSkewMs - 1_001).toISOString(),
		},
	}), NOW);

	assert.ok(result.get('kraken-usdt-usd')?.rejectionReasons.some(({ code }) => code === 'future-timestamp'));
	assert.ok(result.get('kraken-usdc-usdt')?.rejectionReasons.some(({ code }) => code === 'receipt-lag'));
	assert.ok(result.get('mexc-tbc-usdt')?.rejectionReasons.some(({ code }) => code === 'observation-skew'));
});

test('treats a large stablecoin parity deviation as an explicit learning risk gate', () => {
	const result = assessMarketQuality(candidates({
		'kraken-usdt-usd': { bid: 0.959, ask: 0.961, midpoint: 0.96 },
	}), NOW);

	assert.equal(result.get('kraken-usdt-usd')?.accepted, false);
	assert.ok(result.get('kraken-usdt-usd')?.rejectionReasons.some(({ code }) => code === 'stablecoin-depeg'));
});
