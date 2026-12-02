import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { MARKET_SOURCE_SPECS, type MarketSourceKey } from '../../../shared/src/config/market';
import {
	MARKET_QUALITY_POLICY_V2,
	assessMarketQualityV2,
	canonicalFixed12FromNumberV2,
	deriveMidpointV2,
	measureBasisPointsV2,
	parseCanonicalFixed12V2,
	type MarketQualityCandidateV2,
} from './market-quality-v2';

const NOW = BigInt(Date.parse('2026-12-02T08:00:00.000Z'));

interface GoldenQuoteVector {
	id: string;
	bid: string;
	ask: string;
	limitBps: string;
	expectedMidpoint: string;
	expectedBps: string;
	expectedExceeds: boolean;
}

interface GoldenRatioVector {
	id: string;
	distanceUnits: string;
	referenceUnits: string;
	limitBps: string;
	expectedBps: string;
	expectedExceeds: boolean;
}

interface GoldenFile {
	schemaVersion: string;
	policyVersion: string;
	priceDecimals: number;
	thresholdRule: string;
	quoteVectors: GoldenQuoteVector[];
	ratioVectors: GoldenRatioVector[];
	assessmentBase: {
		nowMs: string;
		candidates: GoldenCandidate[];
	};
	assessmentVectors: GoldenAssessmentVector[];
}

interface GoldenCandidate {
	key: MarketSourceKey;
	status: 'available' | 'unavailable';
	bid: string | null;
	ask: string | null;
	observedAtMs: string | null;
	receivedAtMs: string | null;
}

interface GoldenAssessmentVector {
	id: string;
	overridesByKey: Partial<Record<MarketSourceKey, Partial<GoldenCandidate>>>;
	expectedAcceptedKeys: MarketSourceKey[];
	expectedRejectionCodesByKey: Partial<Record<MarketSourceKey, string[]>>;
	expectedMetricsByKey: Partial<Record<MarketSourceKey, Record<string, string | null>>>;
}

function candidateSet(overrides: Partial<Record<MarketSourceKey, Partial<MarketQualityCandidateV2>>> = {}) {
	return MARKET_SOURCE_SPECS.map((spec): MarketQualityCandidateV2 => ({
		key: spec.key,
		status: 'available',
		bid: spec.role === 'conversion' ? '0.999900000000' : '9.995000000000',
		ask: spec.role === 'conversion' ? '1.000100000000' : '10.005000000000',
		observedAtMs: NOW - 1_000n,
		receivedAtMs: NOW - 1_000n,
		...overrides[spec.key],
	}));
}

function source(result: ReturnType<typeof assessMarketQualityV2>, key: MarketSourceKey) {
	return result.sources.find((candidate) => candidate.key === key)!;
}

test('matches the language-neutral fixed-point golden vectors', () => {
	const vectors = JSON.parse(readFileSync(join(__dirname, 'market-quality-v2.golden.json'), 'utf8')) as GoldenFile;
	assert.equal(vectors.schemaVersion, 'market-quality-v2-golden-v1');
	assert.equal(vectors.policyVersion, MARKET_QUALITY_POLICY_V2.version);
	assert.equal(vectors.priceDecimals, MARKET_QUALITY_POLICY_V2.priceDecimals);
	assert.equal(vectors.thresholdRule, 'distance*10000 > limitBps*reference');

	for (const vector of vectors.quoteVectors) {
		const bid = parseCanonicalFixed12V2(vector.bid, `${vector.id} bid`);
		const ask = parseCanonicalFixed12V2(vector.ask, `${vector.id} ask`);
		const midpoint = deriveMidpointV2(bid, ask);
		assert.equal(midpoint, parseCanonicalFixed12V2(vector.expectedMidpoint), `${vector.id} midpoint`);
		assert.deepEqual(
			measureBasisPointsV2(ask - bid, midpoint, BigInt(vector.limitBps)),
			{ value: vector.expectedBps, exceedsLimit: vector.expectedExceeds },
			vector.id,
		);
	}
	for (const vector of vectors.ratioVectors) {
		assert.deepEqual(
			measureBasisPointsV2(BigInt(vector.distanceUnits), BigInt(vector.referenceUnits), BigInt(vector.limitBps)),
			{ value: vector.expectedBps, exceedsLimit: vector.expectedExceeds },
			vector.id,
		);
	}
	for (const vector of vectors.assessmentVectors) {
		const candidates = vectors.assessmentBase.candidates.map((base): MarketQualityCandidateV2 => {
			const candidate = { ...base, ...vector.overridesByKey[base.key] };
			return {
				key: candidate.key,
				status: candidate.status,
				bid: candidate.bid,
				ask: candidate.ask,
				observedAtMs: candidate.observedAtMs === null ? null : BigInt(candidate.observedAtMs),
				receivedAtMs: candidate.receivedAtMs === null ? null : BigInt(candidate.receivedAtMs),
			};
		});
		const assessment = assessMarketQualityV2(candidates, BigInt(vectors.assessmentBase.nowMs));
		assert.deepEqual(
			assessment.sources.filter((item) => item.accepted).map((item) => item.key),
			vector.expectedAcceptedKeys,
			`${vector.id} accepted keys`,
		);
		for (const item of assessment.sources) {
			assert.deepEqual(
				item.rejectionCodes,
				vector.expectedRejectionCodesByKey[item.key] ?? [],
				`${vector.id} ${item.key} rejection codes`,
			);
		}
		for (const [key, expected] of Object.entries(vector.expectedMetricsByKey)) {
			const actual = source(assessment, key as MarketSourceKey) as unknown as Record<string, unknown>;
			for (const [metric, value] of Object.entries(expected ?? {})) {
				assert.equal(actual[metric], value, `${vector.id} ${key} ${metric}`);
			}
		}
	}
});

test('accepts aligned sources and emits canonical input-order-neutral results', () => {
	const forward = assessMarketQualityV2(candidateSet(), NOW);
	const reversed = assessMarketQualityV2(candidateSet().reverse(), NOW);
	assert.deepEqual(reversed, forward);
	assert.equal(forward.policyVersion, 'learning-fixed-point-v2');
	assert.ok(forward.sources.every((quality) => quality.accepted));
	assert.ok(forward.sources.every((quality) => quality.sourceAgeMs === '1000'));
	assert.ok(forward.sources.every((quality) => quality.receiptLagMs === '0'));
	assert.equal(source(forward, 'hyperliquid-tbc-usdc').spreadBps, '10.000000000000');
	assert.equal(source(forward, 'hyperliquid-tbc-usdc').deviationFromMedianBps, '0.000000000000');
	assert.equal(source(forward, 'kraken-usdc-usdt').stablecoinPegDeviationBps, '0.000000000000');
	assert.equal(source(forward, 'kraken-usdc-usdt').observationSkewMs, null);
});

test('passes an exact spread boundary and rejects one atomic price unit beyond it', () => {
	const boundary = assessMarketQualityV2(candidateSet({
		'lbank-tbc-usdt': { bid: '9.950000000000', ask: '10.050000000000' },
	}), NOW);
	assert.equal(source(boundary, 'lbank-tbc-usdt').spreadBps, '100.000000000000');
	assert.equal(source(boundary, 'lbank-tbc-usdt').accepted, true);

	const beyond = assessMarketQualityV2(candidateSet({
		'lbank-tbc-usdt': { bid: '9.949999999999', ask: '10.050000000000' },
	}), NOW);
	assert.equal(source(beyond, 'lbank-tbc-usdt').spreadBps, '100.000000001000');
	assert.deepEqual(source(beyond, 'lbank-tbc-usdt').rejectionCodes, ['wide-spread']);
});

test('uses exact stablecoin parity comparisons at and beyond 300 bps', () => {
	const boundary = assessMarketQualityV2(candidateSet({
		'kraken-usdt-usd': { bid: '0.970000000000', ask: '0.970000000000' },
	}), NOW);
	assert.equal(source(boundary, 'kraken-usdt-usd').stablecoinPegDeviationBps, '300.000000000000');
	assert.equal(source(boundary, 'kraken-usdt-usd').accepted, true);

	const beyond = assessMarketQualityV2(candidateSet({
		'kraken-usdt-usd': { bid: '0.969999999999', ask: '0.969999999999' },
	}), NOW);
	assert.equal(source(beyond, 'kraken-usdt-usd').stablecoinPegDeviationBps, '300.000000010000');
	assert.deepEqual(source(beyond, 'kraken-usdt-usd').rejectionCodes, ['stablecoin-depeg']);
});

test('normalizes Hyperliquid exactly and applies the median-deviation boundary without floats', () => {
	const normalized = assessMarketQualityV2(candidateSet({
		'hyperliquid-tbc-usdc': { bid: '10.000000000000', ask: '10.000000000000' },
		'lbank-tbc-usdt': { bid: '10.100000000000', ask: '10.100000000000' },
		'mexc-tbc-usdt': { bid: '10.100000000000', ask: '10.100000000000' },
		'kraken-usdc-usdt': { bid: '1.010000000000', ask: '1.010000000000' },
	}), NOW);
	assert.ok(normalized.sources.every((quality) => quality.accepted));
	assert.equal(source(normalized, 'hyperliquid-tbc-usdc').deviationFromMedianBps, '0.000000000000');

	const atBoundary = assessMarketQualityV2(candidateSet({
		'hyperliquid-tbc-usdc': { bid: '10.000000000000', ask: '10.000000000000' },
		'lbank-tbc-usdt': { bid: '10.000000000000', ask: '10.000000000000' },
		'mexc-tbc-usdt': { bid: '10.300000000000', ask: '10.300000000000' },
	}), NOW);
	assert.equal(source(atBoundary, 'mexc-tbc-usdt').deviationFromMedianBps, '300.000000000000');
	assert.equal(source(atBoundary, 'mexc-tbc-usdt').accepted, true);

	const beyond = assessMarketQualityV2(candidateSet({
		'hyperliquid-tbc-usdc': { bid: '10.000000000000', ask: '10.000000000000' },
		'lbank-tbc-usdt': { bid: '10.000000000000', ask: '10.000000000000' },
		'mexc-tbc-usdt': { bid: '10.300000000001', ask: '10.300000000001' },
	}), NOW);
	assert.equal(source(beyond, 'mexc-tbc-usdt').deviationFromMedianBps, '300.000000001000');
	assert.deepEqual(source(beyond, 'mexc-tbc-usdt').rejectionCodes, ['tbc-deviation']);
});

test('compares epoch milliseconds exactly at freshness, lag, future and skew limits', () => {
	const exact = assessMarketQualityV2(candidateSet({
		'hyperliquid-tbc-usdc': {
			observedAtMs: NOW - MARKET_QUALITY_POLICY_V2.maxSourceAgeMs,
			receivedAtMs: NOW - MARKET_QUALITY_POLICY_V2.maxSourceAgeMs + MARKET_QUALITY_POLICY_V2.maxReceiptLagMs,
		},
		'lbank-tbc-usdt': {
			observedAtMs: NOW - MARKET_QUALITY_POLICY_V2.maxSourceAgeMs,
			receivedAtMs: NOW - MARKET_QUALITY_POLICY_V2.maxSourceAgeMs,
		},
		'mexc-tbc-usdt': {
			observedAtMs: NOW - MARKET_QUALITY_POLICY_V2.maxSourceAgeMs + MARKET_QUALITY_POLICY_V2.maxObservationSkewMs,
			receivedAtMs: NOW - MARKET_QUALITY_POLICY_V2.maxSourceAgeMs + MARKET_QUALITY_POLICY_V2.maxObservationSkewMs,
		},
	}), NOW);
	assert.equal(source(exact, 'hyperliquid-tbc-usdc').accepted, true);
	assert.equal(source(exact, 'hyperliquid-tbc-usdc').receiptLagMs, '30000');
	assert.equal(source(exact, 'hyperliquid-tbc-usdc').observationSkewMs, '30000');

	const staleAndDelayed = assessMarketQualityV2(candidateSet({
		'hyperliquid-tbc-usdc': { observedAtMs: NOW - 90_001n, receivedAtMs: NOW - 60_000n },
	}), NOW);
	assert.deepEqual(source(staleAndDelayed, 'hyperliquid-tbc-usdc').rejectionCodes, ['stale-source', 'receipt-lag']);

	const future = assessMarketQualityV2(candidateSet({
		'lbank-tbc-usdt': { observedAtMs: NOW + 10_001n, receivedAtMs: NOW + 10_001n },
	}), NOW);
	assert.deepEqual(source(future, 'lbank-tbc-usdt').rejectionCodes, ['future-timestamp']);

	const skewed = assessMarketQualityV2(candidateSet({
		'mexc-tbc-usdt': { observedAtMs: NOW - 31_001n, receivedAtMs: NOW - 31_001n },
	}), NOW);
	assert.deepEqual(source(skewed, 'mexc-tbc-usdt').rejectionCodes, ['observation-skew']);
});

test('fails closed on ambiguous decimals, incomplete catalogs and unavailable sources carrying data', () => {
	assert.throws(() => parseCanonicalFixed12V2('1.0'), /canonical unsigned 12-decimal/);
	assert.throws(() => parseCanonicalFixed12V2('-0.000000000001'), /canonical unsigned 12-decimal/);
	assert.throws(() => assessMarketQualityV2(candidateSet().slice(1), NOW), /complete market source catalog/);
	assert.throws(() => assessMarketQualityV2(candidateSet({
		'mexc-tbc-usdt': { status: 'unavailable' },
	}), NOW), /must not carry quote or timestamp/);

	const unavailable = assessMarketQualityV2(candidateSet({
		'mexc-tbc-usdt': {
			status: 'unavailable',
			bid: null,
			ask: null,
			observedAtMs: null,
			receivedAtMs: null,
		},
	}), NOW);
	assert.deepEqual(source(unavailable, 'mexc-tbc-usdt').rejectionCodes, ['unavailable']);
	assert.equal(source(unavailable, 'mexc-tbc-usdt').accepted, false);
});

test('adapts legacy numbers only when they have an exact non-exponential fixed12 representation', () => {
	assert.equal(canonicalFixed12FromNumberV2(2.754875), '2.754875000000');
	assert.equal(canonicalFixed12FromNumberV2(1e-12), '0.000000000001');
	assert.equal(canonicalFixed12FromNumberV2(-0, { allowZero: true }), '0.000000000000');
	assert.throws(() => canonicalFixed12FromNumberV2(0), /must be positive/);
	assert.throws(() => canonicalFixed12FromNumberV2(-1), /must be positive/);
	assert.throws(() => canonicalFixed12FromNumberV2(1e-13), /cannot be represented exactly/);
	assert.throws(() => canonicalFixed12FromNumberV2(1 / 3), /cannot be represented exactly/);
	assert.throws(() => canonicalFixed12FromNumberV2(Infinity), /must be finite/);
	assert.throws(() => canonicalFixed12FromNumberV2(1e21), /non-exponential/);
});
