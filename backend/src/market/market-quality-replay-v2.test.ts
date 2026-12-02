import assert from 'node:assert/strict';
import test from 'node:test';
import {
	MARKET_QUALITY_POLICY,
	MARKET_SOURCE_SPECS,
	type MarketQualityRejectionCode,
	type MarketSourceKey,
} from '../../../shared/src/config/market';
import { assessMarketQuality, type MarketQualityCandidate } from './market-quality';
import {
	replayMarketQualityV2,
	type MarketQualityReplayInputRoundV2,
} from './market-quality-replay-v2';
import type { TbcMarketSnapshot } from './market.service';

const GENERATED_AT = '2026-12-02T08:00:00.000Z';

function snapshot(
	ageMs = 1_000,
	overrides: Partial<Record<MarketSourceKey, Partial<MarketQualityCandidate>>> = {},
	generatedAt = GENERATED_AT,
): TbcMarketSnapshot {
	const now = Date.parse(generatedAt);
	const observedAt = new Date(now - ageMs).toISOString();
	const candidates = MARKET_SOURCE_SPECS.map((spec): MarketQualityCandidate => {
		const bid = spec.role === 'conversion' ? 0.9999 : 9.995;
		const ask = spec.role === 'conversion' ? 1.0001 : 10.005;
		return {
			key: spec.key,
			status: 'available',
			bid,
			ask,
			midpoint: (bid + ask) / 2,
			observedAt,
			receivedAt: observedAt,
			...overrides[spec.key],
		};
	});
	const quality = assessMarketQuality(candidates, now);
	return {
		mode: 'websocket-aggregator',
		generatedAt,
		cacheSeconds: 20,
		fallbackPollSeconds: 20,
		sourceStaleSeconds: 90,
		qualityPolicy: MARKET_QUALITY_POLICY,
		strictEstimate: { status: 'available', tbcUsdt: 10, tbcUsd: 10, reason: 'Complete.' },
		indicativeEstimate: { tbcUsdt: 10, tbcUsd: 10, coverageWeight: 1, reason: 'Complete.' },
		sources: MARKET_SOURCE_SPECS.map((spec) => {
			const value = candidates.find((item) => item.key === spec.key)!;
			return {
				key: spec.key,
				venue: spec.venue,
				pair: spec.pair,
				role: spec.role,
				weight: spec.weight,
				status: value.status,
				bid: value.bid,
				ask: value.ask,
				midpoint: value.midpoint,
				observedAt: value.observedAt,
				receivedAt: value.receivedAt,
				transport: value.status === 'available' ? 'websocket' : 'none',
				streamState: value.status === 'available' ? 'live' : 'retrying',
				error: value.status === 'available' ? null : 'Unavailable in frozen evidence.',
				quality: quality.get(spec.key)!,
			};
		}),
		disclaimer: 'Learning only.',
	};
}

function round(roundId: string, value = snapshot()): MarketQualityReplayInputRoundV2 {
	return { roundId, snapshot: value };
}

function metric(
	result: ReturnType<typeof replayMarketQualityV2>,
	key: MarketSourceKey,
	name: string,
) {
	return result.metrics.find((item) => item.key === key && item.metric === name)!;
}

function timestamp(offsetMs: number) {
	return new Date(Date.parse(GENERATED_AT) + offsetMs).toISOString();
}

interface SyntheticPolicyStressScenario {
	id: string;
	provenance: 'synthetic-test-only';
	claimBoundary: 'expected-policy-decision-not-observed-market-outcome';
	targetKey: MarketSourceKey;
	value: () => TbcMarketSnapshot;
	expected: {
		v1Accepted: boolean;
		v1RejectionCodes: readonly MarketQualityRejectionCode[];
		v2Accepted: boolean;
		v2RejectionCodes: readonly MarketQualityRejectionCode[];
	};
}

const SYNTHETIC_POLICY_STRESS_SCENARIOS = [
	{
		id: 'healthy-baseline',
		provenance: 'synthetic-test-only',
		claimBoundary: 'expected-policy-decision-not-observed-market-outcome',
		targetKey: 'hyperliquid-tbc-usdc',
		value: () => snapshot(),
		expected: { v1Accepted: true, v1RejectionCodes: [], v2Accepted: true, v2RejectionCodes: [] },
	},
	{
		id: 'freshness-at-inclusive-limit',
		provenance: 'synthetic-test-only',
		claimBoundary: 'expected-policy-decision-not-observed-market-outcome',
		targetKey: 'hyperliquid-tbc-usdc',
		value: () => snapshot(90_000),
		expected: { v1Accepted: true, v1RejectionCodes: [], v2Accepted: true, v2RejectionCodes: [] },
	},
	{
		id: 'stale-and-delayed',
		provenance: 'synthetic-test-only',
		claimBoundary: 'expected-policy-decision-not-observed-market-outcome',
		targetKey: 'hyperliquid-tbc-usdc',
		value: () => snapshot(1_000, {
			'hyperliquid-tbc-usdc': {
				observedAt: timestamp(-90_001),
				receivedAt: timestamp(-60_000),
			},
		}),
		expected: {
			v1Accepted: false,
			v1RejectionCodes: ['stale-source', 'receipt-lag'],
			v2Accepted: false,
			v2RejectionCodes: ['stale-source', 'receipt-lag'],
		},
	},
	{
		id: 'future-timestamp',
		provenance: 'synthetic-test-only',
		claimBoundary: 'expected-policy-decision-not-observed-market-outcome',
		targetKey: 'lbank-tbc-usdt',
		value: () => snapshot(1_000, {
			'lbank-tbc-usdt': {
				observedAt: timestamp(10_001),
				receivedAt: timestamp(10_001),
			},
		}),
		expected: {
			v1Accepted: false,
			v1RejectionCodes: ['future-timestamp'],
			v2Accepted: false,
			v2RejectionCodes: ['future-timestamp'],
		},
	},
	{
		id: 'negative-receipt-lag',
		provenance: 'synthetic-test-only',
		claimBoundary: 'expected-policy-decision-not-observed-market-outcome',
		targetKey: 'lbank-tbc-usdt',
		value: () => snapshot(1_000, {
			'lbank-tbc-usdt': {
				observedAt: timestamp(0),
				receivedAt: timestamp(-10_001),
			},
		}),
		expected: {
			v1Accepted: false,
			v1RejectionCodes: ['receipt-lag'],
			v2Accepted: false,
			v2RejectionCodes: ['receipt-lag'],
		},
	},
	{
		id: 'observation-skew',
		provenance: 'synthetic-test-only',
		claimBoundary: 'expected-policy-decision-not-observed-market-outcome',
		targetKey: 'mexc-tbc-usdt',
		value: () => snapshot(1_000, {
			'mexc-tbc-usdt': {
				observedAt: timestamp(-31_001),
				receivedAt: timestamp(-31_001),
			},
		}),
		expected: {
			v1Accepted: false,
			v1RejectionCodes: ['observation-skew'],
			v2Accepted: false,
			v2RejectionCodes: ['observation-skew'],
		},
	},
	{
		id: 'one-atomic-unit-wide-spread',
		provenance: 'synthetic-test-only',
		claimBoundary: 'expected-policy-decision-not-observed-market-outcome',
		targetKey: 'lbank-tbc-usdt',
		value: () => snapshot(1_000, {
			'lbank-tbc-usdt': {
				bid: 9.95,
				ask: 10.050000000001,
				midpoint: (9.95 + 10.050000000001) / 2,
			},
		}),
		expected: {
			v1Accepted: true,
			v1RejectionCodes: [],
			v2Accepted: false,
			v2RejectionCodes: ['wide-spread'],
		},
	},
	{
		id: 'conversion-wide-spread',
		provenance: 'synthetic-test-only',
		claimBoundary: 'expected-policy-decision-not-observed-market-outcome',
		targetKey: 'kraken-usdc-usdt',
		value: () => snapshot(1_000, {
			'kraken-usdc-usdt': { bid: 0.997, ask: 1.003, midpoint: 1 },
		}),
		expected: {
			v1Accepted: false,
			v1RejectionCodes: ['wide-spread'],
			v2Accepted: false,
			v2RejectionCodes: ['wide-spread'],
		},
	},
	{
		id: 'tbc-market-deviation',
		provenance: 'synthetic-test-only',
		claimBoundary: 'expected-policy-decision-not-observed-market-outcome',
		targetKey: 'mexc-tbc-usdt',
		value: () => snapshot(1_000, {
			'mexc-tbc-usdt': { bid: 10.4, ask: 10.4, midpoint: 10.4 },
		}),
		expected: {
			v1Accepted: false,
			v1RejectionCodes: ['tbc-deviation'],
			v2Accepted: false,
			v2RejectionCodes: ['tbc-deviation'],
		},
	},
	{
		id: 'stablecoin-depeg',
		provenance: 'synthetic-test-only',
		claimBoundary: 'expected-policy-decision-not-observed-market-outcome',
		targetKey: 'kraken-usdt-usd',
		value: () => snapshot(1_000, {
			'kraken-usdt-usd': { bid: 0.96, ask: 0.96, midpoint: 0.96 },
		}),
		expected: {
			v1Accepted: false,
			v1RejectionCodes: ['stablecoin-depeg'],
			v2Accepted: false,
			v2RejectionCodes: ['stablecoin-depeg'],
		},
	},
	{
		id: 'unavailable-source',
		provenance: 'synthetic-test-only',
		claimBoundary: 'expected-policy-decision-not-observed-market-outcome',
		targetKey: 'mexc-tbc-usdt',
		value: () => snapshot(1_000, {
			'mexc-tbc-usdt': {
				status: 'unavailable',
				bid: null,
				ask: null,
				midpoint: null,
				observedAt: null,
				receivedAt: null,
			},
		}),
		expected: {
			v1Accepted: false,
			v1RejectionCodes: ['unavailable'],
			v2Accepted: false,
			v2RejectionCodes: ['unavailable'],
		},
	},
	{
		id: 'unavailable-source-with-legacy-stale-evidence',
		provenance: 'synthetic-test-only',
		claimBoundary: 'expected-policy-decision-not-observed-market-outcome',
		targetKey: 'mexc-tbc-usdt',
		value: () => snapshot(100_000, {
			'mexc-tbc-usdt': { status: 'unavailable', bid: null, ask: null, midpoint: null },
		}),
		expected: {
			v1Accepted: false,
			v1RejectionCodes: ['unavailable', 'stale-source'],
			v2Accepted: false,
			v2RejectionCodes: ['unavailable'],
		},
	},
] satisfies readonly SyntheticPolicyStressScenario[];

test('replays at frozen generatedAt without consulting wall-clock time or activating v2', () => {
	const result = replayMarketQualityV2([round('1')], { includeRoundDetails: true });

	assert.equal(result.schemaVersion, 'market-quality-replay-v2');
	assert.equal(result.mode, 'read-only-shadow');
	assert.equal(result.activePolicyVersion, 'learning-v1');
	assert.equal(result.replayPolicyVersion, 'learning-fixed-point-v2');
	assert.equal(result.evaluationTimeBasis, 'snapshot.generatedAt');
	assert.equal(result.comparisonBasis, 'recomputed-v1-vs-recomputed-v2-after-stored-v1-integrity-check');
	assert.equal(result.thresholdSelection, 'none');
	assert.equal(result.metricEvidence.interpretation, 'descriptive-replay-evidence');
	assert.deepEqual(result.totals, {
		inputRounds: 1,
		evaluatedRounds: 1,
		matchedRounds: 1,
		mismatchedRounds: 0,
		acceptanceMismatchRounds: 0,
		rejectionCodeOnlyMismatchRounds: 0,
		adapterUnavailableRounds: 0,
		storedV1IntegrityUnavailableRounds: 0,
		otherUnavailableRounds: 0,
	});
	assert.equal(result.rounds[0]?.status, 'evaluated');
	assert.equal(result.transitions.length, MARKET_SOURCE_SPECS.length);
	assert.doesNotThrow(() => JSON.stringify(result), 'replay evidence must contain no BigInt values');
});

test('emits catalog-ordered source and canonical rejection transitions', () => {
	const value = snapshot(1_000, {
		'lbank-tbc-usdt': {
			bid: 9.95,
			ask: 10.050000000001,
			midpoint: (9.95 + 10.050000000001) / 2,
		},
	});
	value.sources.reverse();
	const result = replayMarketQualityV2([round('7', value)], { includeRoundDetails: true });

	assert.equal(result.totals.mismatchedRounds, 1);
	assert.equal(result.totals.acceptanceMismatchRounds, 1);
	assert.equal(result.totals.rejectionCodeOnlyMismatchRounds, 0);
	assert.deepEqual(result.transitions.map((item) => item.key), MARKET_SOURCE_SPECS.map((item) => item.key));
	const lbankTransition = result.transitions.find((item) => item.key === 'lbank-tbc-usdt')!;
	assert.equal(lbankTransition.v1Accepted, true);
	assert.equal(lbankTransition.v2Accepted, false);
	assert.deepEqual(lbankTransition.v2RejectionCodes, ['wide-spread']);
	assert.equal(result.rounds[0]?.status, 'evaluated');
});

test('keeps fixed12 adapter failures separate from policy mismatches and metrics', () => {
	const value = snapshot(1_000, {
		'mexc-tbc-usdt': { bid: 1 / 3, ask: 10.005, midpoint: (1 / 3 + 10.005) / 2 },
	});
	const result = replayMarketQualityV2([round('8', value)], { includeRoundDetails: true });

	assert.deepEqual(result.totals, {
		inputRounds: 1,
		evaluatedRounds: 0,
		matchedRounds: 0,
		mismatchedRounds: 0,
		acceptanceMismatchRounds: 0,
		rejectionCodeOnlyMismatchRounds: 0,
		adapterUnavailableRounds: 1,
		storedV1IntegrityUnavailableRounds: 0,
		otherUnavailableRounds: 0,
	});
	assert.deepEqual(result.unavailableRounds, [{
		roundId: '8',
		generatedAt: GENERATED_AT,
		reason: 'candidate-adaptation-failed',
		sourceKey: 'mexc-tbc-usdt',
	}]);
	assert.equal(result.transitions.length, 0);
	const spread = metric(result, 'mexc-tbc-usdt', 'spreadBps');
	assert.equal(spread.inputRoundCount, 1);
	assert.equal(spread.evaluatedRoundCount, 0);
	assert.equal(spread.replayUnavailableRoundCount, 1);
	assert.equal(spread.sampleCount, 0);
	assert.equal(spread.missingSampleCount, 0, 'source missing values are counted only inside evaluated rounds');
	assert.equal(result.rounds[0]?.status, 'unavailable');
});

test('computes exact nearest-rank distributions and current-threshold counts', () => {
	const ages = [10, 20, 30, 100_000];
	const result = replayMarketQualityV2(ages.map((age, index) => round(String(index + 1), snapshot(age))));
	const age = metric(result, 'hyperliquid-tbc-usdc', 'sourceAgeMs');

	assert.deepEqual(age.replayPolicyThreshold, { minimumInclusive: '0', maximumInclusive: '90000' });
	assert.equal(age.sampleCount, 4);
	assert.equal(age.missingSampleCount, 0);
	assert.equal(age.belowMinimumCount, 0);
	assert.equal(age.aboveMaximumCount, 1);
	assert.deepEqual(age.nearestRank, {
		p50: '20',
		p95: '100000',
		p99: '100000',
		max: '100000',
	});
	const spread = metric(result, 'hyperliquid-tbc-usdc', 'spreadBps');
	assert.deepEqual(spread.replayPolicyThreshold, {
		minimumInclusive: '0.000000000000',
		maximumInclusive: '100.000000000000',
	});
	assert.equal(result.rounds.length, 0, 'large replays omit round detail by default');
});

test('uses the exact v2 decision when a fixed-point ratio crosses a threshold', () => {
	const value = snapshot(1_000, {
		'lbank-tbc-usdt': {
			bid: 9.95,
			ask: 10.050000000001,
			midpoint: (9.95 + 10.050000000001) / 2,
		},
	});
	const result = replayMarketQualityV2([round('11', value)]);
	const lbank = result.transitions.find((item) => item.key === 'lbank-tbc-usdt')!;

	assert.equal(lbank.v1Accepted, true);
	assert.equal(lbank.v2Accepted, false);
	assert.deepEqual(lbank.v2RejectionCodes, ['wide-spread']);
	assert.equal(result.totals.acceptanceMismatchRounds, 1);
	assert.equal(metric(result, 'lbank-tbc-usdt', 'spreadBps').aboveMaximumCount, 1);
});

test('separates code-only stale/unavailable drift from acceptance changes and exposes metric censoring', () => {
	const value = snapshot(100_000, {
		'mexc-tbc-usdt': { status: 'unavailable', bid: null, ask: null, midpoint: null },
	});
	const result = replayMarketQualityV2([round('12', value)]);
	const mexc = result.transitions.find((item) => item.key === 'mexc-tbc-usdt')!;

	assert.equal(mexc.v1Accepted, false);
	assert.equal(mexc.v2Accepted, false);
	assert.deepEqual(mexc.v1RejectionCodes, ['unavailable', 'stale-source']);
	assert.deepEqual(mexc.v2RejectionCodes, ['unavailable']);
	assert.equal(result.totals.acceptanceMismatchRounds, 0);
	assert.equal(result.totals.rejectionCodeOnlyMismatchRounds, 1);
	assert.equal(metric(result, 'mexc-tbc-usdt', 'sourceAgeMs').missingSampleCount, 1);
	assert.ok(result.metricEvidence.limitations.includes('unavailable-source-values-are-censored'));
});

test('fails closed on stored-v1 drift and source or policy identity drift', () => {
	const storedDrift = snapshot();
	storedDrift.sources[0]!.quality = {
		...storedDrift.sources[0]!.quality,
		accepted: false,
		rejectionReasons: [{ code: 'wide-spread', message: 'Corrupted stored decision.' }],
	};
	const wrongIdentity = snapshot();
	wrongIdentity.sources[0]!.pair = 'TBC/USDT';
	const wrongPolicy = snapshot();
	wrongPolicy.qualityPolicy = { ...MARKET_QUALITY_POLICY, maxSourceAgeMs: 1 } as unknown as typeof MARKET_QUALITY_POLICY;
	const metricDrift = snapshot();
	metricDrift.sources[0]!.quality.sourceAgeMs = 999;
	const duplicateReason = snapshot(100_000);
	duplicateReason.sources[0]!.quality.rejectionReasons.push({
		...duplicateReason.sources[0]!.quality.rejectionReasons[0]!,
	});
	const result = replayMarketQualityV2([
		round('1', storedDrift),
		round('2', wrongIdentity),
		round('3', wrongPolicy),
		round('4', metricDrift),
		round('5', duplicateReason),
	]);

	assert.equal(result.totals.evaluatedRounds, 0);
	assert.equal(result.totals.storedV1IntegrityUnavailableRounds, 3);
	assert.equal(result.totals.otherUnavailableRounds, 2);
	assert.deepEqual(result.unavailableRounds.map((item) => item.reason), [
		'stored-v1-integrity-mismatch',
		'invalid-source-catalog',
		'invalid-source-catalog',
		'stored-v1-integrity-mismatch',
		'stored-v1-integrity-mismatch',
	]);
});

test('reports non-adapter input failures separately and rejects duplicate round IDs', () => {
	const invalidTime = snapshot();
	invalidTime.generatedAt = 'not-a-time';
	const incomplete = snapshot();
	incomplete.sources.pop();
	const result = replayMarketQualityV2([round('2', incomplete), round('1', invalidTime)], { includeRoundDetails: true });

	assert.equal(result.totals.adapterUnavailableRounds, 0);
	assert.equal(result.totals.otherUnavailableRounds, 2);
	assert.deepEqual(result.unavailableRounds.map((item) => item.reason), [
		'invalid-evaluation-time',
		'invalid-source-catalog',
	]);
	assert.throws(() => replayMarketQualityV2([round('3'), round('3')]), /non-empty and unique/);
});

test('rejects noncanonical IDs and classifies noncanonical ISO timestamps deterministically', () => {
	for (const id of ['', '0', '01', '+1', ' 1']) {
		assert.throws(() => replayMarketQualityV2([round(id)]), /canonical positive decimal/);
	}
	const noncanonicalGeneratedAt = snapshot();
	noncanonicalGeneratedAt.generatedAt = '2026-12-02T08:00:00Z';
	const noncanonicalSourceTime = snapshot();
	noncanonicalSourceTime.sources[0]!.observedAt = 'Tue, 02 Dec 2026 07:59:59 GMT';
	const result = replayMarketQualityV2([
		round('1', noncanonicalGeneratedAt),
		round('2', noncanonicalSourceTime),
	]);
	assert.deepEqual(result.unavailableRounds, [
		{
			roundId: '1',
			generatedAt: '2026-12-02T08:00:00Z',
			reason: 'invalid-evaluation-time',
			sourceKey: null,
		},
		{
			roundId: '2',
			generatedAt: GENERATED_AT,
			reason: 'candidate-adaptation-failed',
			sourceKey: 'hyperliquid-tbc-usdc',
		},
	]);
});

test('accepts bounded UTC source timestamps with sub-millisecond exchange precision', () => {
	const value = snapshot();
	value.sources[0]!.observedAt = '2026-12-02T07:59:59.184949Z';
	value.sources[0]!.receivedAt = '2026-12-02T07:59:59.310001Z';
	const recomputed = assessMarketQuality(
		value.sources.map((source) => ({
			key: source.key,
			status: source.status,
			bid: source.bid,
			ask: source.ask,
			midpoint: source.midpoint,
			observedAt: source.observedAt,
			receivedAt: source.receivedAt,
		})),
		Date.parse(value.generatedAt),
	);
	for (const source of value.sources) source.quality = recomputed.get(source.key)!;
	const result = replayMarketQualityV2([round('1', value)]);
	assert.equal(result.totals.evaluatedRounds, 1);
	assert.equal(result.totals.otherUnavailableRounds, 0);
});

for (const [index, scenario] of SYNTHETIC_POLICY_STRESS_SCENARIOS.entries()) {
	test(`synthetic policy stress: ${scenario.id}`, () => {
		assert.equal(scenario.provenance, 'synthetic-test-only');
		assert.equal(scenario.claimBoundary, 'expected-policy-decision-not-observed-market-outcome');
		const result = replayMarketQualityV2(
			[round(String(1_001 + index), scenario.value())],
			{ includeRoundDetails: true },
		);

		assert.equal(result.totals.inputRounds, 1);
		assert.equal(result.totals.evaluatedRounds, 1);
		assert.equal(result.unavailableRounds.length, 0);
		const detail = result.rounds[0];
		assert.ok(detail && detail.status === 'evaluated');
		const decision = detail.sources.find((item) => item.key === scenario.targetKey);
		assert.ok(decision);
		assert.deepEqual(decision, {
			key: scenario.targetKey,
			v1Accepted: scenario.expected.v1Accepted,
			v1RejectionCodes: scenario.expected.v1RejectionCodes,
			v2Accepted: scenario.expected.v2Accepted,
			v2RejectionCodes: scenario.expected.v2RejectionCodes,
		});
	});
}

test('synthetic policy stress matrix is deterministic as one combined replay in either input order', () => {
	assert.equal(SYNTHETIC_POLICY_STRESS_SCENARIOS.length, 12);
	assert.ok(SYNTHETIC_POLICY_STRESS_SCENARIOS.every((scenario) =>
		scenario.provenance === 'synthetic-test-only'
		&& scenario.claimBoundary === 'expected-policy-decision-not-observed-market-outcome'));
	const inputs = SYNTHETIC_POLICY_STRESS_SCENARIOS.map((scenario, index) =>
		round(String(2_001 + index), scenario.value()));
	const forward = replayMarketQualityV2(inputs, { includeRoundDetails: true });
	const reversed = replayMarketQualityV2([...inputs].reverse(), { includeRoundDetails: true });

	assert.deepEqual(reversed, forward);
	assert.equal(JSON.stringify(reversed), JSON.stringify(forward));
	assert.deepEqual(forward.totals, {
		inputRounds: 12,
		evaluatedRounds: 12,
		matchedRounds: 10,
		mismatchedRounds: 2,
		acceptanceMismatchRounds: 1,
		rejectionCodeOnlyMismatchRounds: 1,
		adapterUnavailableRounds: 0,
		storedV1IntegrityUnavailableRounds: 0,
		otherUnavailableRounds: 0,
	});
	assert.ok(forward.metrics.every((item) => item.inputRoundCount === 12
		&& item.evaluatedRoundCount === 12
		&& item.replayUnavailableRoundCount === 0));
	assert.deepEqual(forward.rounds.map((item) => item.roundId),
		inputs.map((item) => item.roundId));
});
