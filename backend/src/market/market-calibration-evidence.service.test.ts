import assert from 'node:assert/strict';
import test from 'node:test';
import {
	MARKET_QUALITY_POLICY,
	MARKET_SOURCE_SPECS,
	type MarketSourceKey,
} from '../../../shared/src/config/market';
import {
	MARKET_CALIBRATION_EVIDENCE_CACHE_MS,
	MarketCalibrationEvidenceService,
} from './market-calibration-evidence.service';
import { assessMarketQuality, type MarketQualityCandidate } from './market-quality';
import type { TbcMarketSnapshot } from './market.service';
import {
	MARKET_CALIBRATION_EVIDENCE_ROUND_LIMIT,
	type MarketLearningRoundReplayRecord,
} from './market-rounds.repository';

function snapshot(
	generatedAt: string,
	ageMs: number,
	customize?: (candidates: MarketQualityCandidate[]) => void,
): TbcMarketSnapshot {
	const now = Date.parse(generatedAt);
	const sourceTime = new Date(now - ageMs).toISOString();
	const candidates = MARKET_SOURCE_SPECS.map((spec): MarketQualityCandidate => ({
		key: spec.key,
		status: 'available',
		bid: spec.role === 'conversion' ? 1 : 10,
		ask: spec.role === 'conversion' ? 1 : 10,
		midpoint: spec.role === 'conversion' ? 1 : 10,
		observedAt: sourceTime,
		receivedAt: sourceTime,
	}));
	customize?.(candidates);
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
			const value = candidates.find((candidate) => candidate.key === spec.key)!;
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
				transport: 'websocket' as const,
				streamState: 'live' as const,
				error: null,
				quality: quality.get(spec.key)!,
			};
		}),
		disclaimer: 'Learning only.',
	};
}

function record(
	roundId: string,
	generatedAt: string,
	ageMs: number,
	customize?: (candidates: MarketQualityCandidate[]) => void,
): MarketLearningRoundReplayRecord {
	return {
		roundId,
		bucketStart: new Date(Math.floor(Date.parse(generatedAt) / 60_000) * 60_000).toISOString(),
		generatedAt,
		snapshot: snapshot(generatedAt, ageMs, customize),
	};
}

function service(records: MarketLearningRoundReplayRecord[], initialNow = 1_000_000) {
	let requestedLimit: number | undefined;
	let calls = 0;
	let now = initialNow;
	const value = new MarketCalibrationEvidenceService({
		listRecentCalibrationRounds: async (limit?: number) => {
			calls += 1;
			requestedLimit = limit;
			return records;
		},
	}, { now: () => now });
	return {
		value,
		requestedLimit: () => requestedLimit,
		calls: () => calls,
		advance: (milliseconds: number) => { now += milliseconds; },
	};
}

function metric(
	metrics: Awaited<ReturnType<MarketCalibrationEvidenceService['getEvidence']>>['metrics'],
	key: MarketSourceKey,
	name: string,
) {
	return metrics.find((entry) => entry.key === key && entry.metric === name)!;
}

test('publishes a small descriptive-only empty evidence contract without selecting thresholds', async () => {
	const harness = service([]);
	const result = await harness.value.getEvidence();
	assert.equal(harness.requestedLimit(), MARKET_CALIBRATION_EVIDENCE_ROUND_LIMIT);
	assert.deepEqual(Object.keys(result), [
		'schemaVersion', 'purpose', 'status', 'thresholdSelection',
		'automaticThresholdSelection', 'activePolicyChanged', 'activePolicyVersion',
		'replayPolicyVersion', 'window', 'metrics', 'limitations',
	]);
	assert.equal(result.schemaVersion, 'market-calibration-evidence-v1');
	assert.equal(result.purpose, 'descriptive-historical-threshold-evidence');
	assert.equal(result.status, 'not-calibrated');
	assert.equal(result.thresholdSelection, 'none');
	assert.equal(result.automaticThresholdSelection, false);
	assert.equal(result.activePolicyChanged, false);
	assert.equal(result.activePolicyVersion, 'learning-v1');
	assert.equal(result.replayPolicyVersion, 'learning-fixed-point-v2');
	assert.deepEqual(result.window, {
		maxRounds: 1_440,
		firstRoundId: null,
		throughRoundId: null,
		firstGeneratedAt: null,
		lastGeneratedAt: null,
		inputRounds: 0,
		evaluatedRounds: 0,
		unavailableRounds: 0,
	});
	assert.ok(result.metrics.length > 0, 'the empty window still describes every supported metric');
	assert.ok(result.metrics.every((entry) => entry.sampleCount === 0 && entry.p99 === null));
	assert.ok(result.limitations.some((entry) => entry.includes('do not select or activate thresholds')));
	assert.doesNotThrow(() => JSON.stringify(result));
});

test('projects deterministic nearest-rank evidence and preserves the active policy', async () => {
	const records = [
		record('41', '2026-12-08T04:00:15.000Z', 1_000),
		record('42', '2026-12-08T04:01:15.000Z', 2_000),
	];
	const result = await service(records).value.getEvidence();
	assert.deepEqual(result.window, {
		maxRounds: 1_440,
		firstRoundId: '41',
		throughRoundId: '42',
		firstGeneratedAt: '2026-12-08T04:00:15.000Z',
		lastGeneratedAt: '2026-12-08T04:01:15.000Z',
		inputRounds: 2,
		evaluatedRounds: 2,
		unavailableRounds: 0,
	});
	const age = metric(result.metrics, 'hyperliquid-tbc-usdc', 'sourceAgeMs');
	assert.deepEqual(age, {
		key: 'hyperliquid-tbc-usdc',
		venue: 'Hyperliquid',
		pair: 'TBC/USDC',
		metric: 'sourceAgeMs',
		unit: 'milliseconds',
		scaleDecimals: 0,
		currentLimit: { minimumInclusive: '0', maximumInclusive: '90000' },
		sampleCount: 2,
		missingSampleCount: 0,
		belowLimitCount: 0,
		aboveLimitCount: 0,
		p50: '1000',
		p95: '2000',
		p99: '2000',
		max: '2000',
	});
	assert.equal(result.status, 'not-calibrated');
	assert.equal(result.thresholdSelection, 'none');
	assert.equal(result.activePolicyChanged, false);
	assert.ok(!('transitions' in result));
	assert.ok(!('rounds' in result));
	assert.doesNotThrow(() => JSON.stringify(result));
});

test('reports below-limit and above-limit breaches independently', async () => {
	const generatedAt = '2026-12-08T04:02:15.000Z';
	const evidence = record('43', generatedAt, 1_000, (candidates) => {
		const source = candidates.find((candidate) => candidate.key === 'hyperliquid-tbc-usdc')!;
		source.observedAt = generatedAt;
		source.receivedAt = new Date(Date.parse(generatedAt) - 10_001).toISOString();
	});
	const result = await service([evidence]).value.getEvidence();
	const lag = metric(result.metrics, 'hyperliquid-tbc-usdc', 'receiptLagMs');
	assert.deepEqual(lag.currentLimit, {
		minimumInclusive: '-10000',
		maximumInclusive: '30000',
	});
	assert.equal(lag.sampleCount, 1);
	assert.equal(lag.belowLimitCount, 1);
	assert.equal(lag.aboveLimitCount, 0);
	assert.equal(lag.p50, '-10001');
	assert.equal(lag.max, '-10001');
});

test('fails closed on unordered or row/snapshot-mismatched evidence', async () => {
	const first = record('42', '2026-12-08T04:01:15.000Z', 1_000);
	const second = record('41', '2026-12-08T04:02:15.000Z', 1_000);
	await assert.rejects(service([first, second]).value.getEvidence(), /not ordered oldest first/);

	const laterRound = record('44', '2026-12-08T04:04:15.000Z', 1_000);
	const timeRegressedRound = record('45', '2026-12-08T04:03:15.000Z', 1_000);
	await assert.rejects(
		service([laterRound, timeRegressedRound]).value.getEvidence(),
		/generation times are not strictly increasing/,
	);

	const mismatched = record('43', '2026-12-08T04:03:15.000Z', 1_000);
	mismatched.generatedAt = '2026-12-08T04:03:16.000Z';
	await assert.rejects(service([mismatched]).value.getEvidence(), /generation times differ/);
});

test('coalesces concurrent reads and caches one replay for exactly one cadence', async () => {
	const records = [record('51', '2026-12-08T05:00:15.000Z', 1_000)];
	let release: ((value: MarketLearningRoundReplayRecord[]) => void) | undefined;
	let calls = 0;
	let now = 2_000_000;
	const value = new MarketCalibrationEvidenceService({
		listRecentCalibrationRounds: async () => {
			calls += 1;
			return new Promise<MarketLearningRoundReplayRecord[]>((resolve) => { release = resolve; });
		},
	}, { now: () => now });
	const first = value.getEvidence();
	const second = value.getEvidence();
	assert.equal(first, second, 'concurrent callers share one replay promise');
	assert.equal(calls, 1);
	release!(records);
	const firstResult = await first;
	assert.equal((await value.getEvidence()), firstResult);
	assert.equal(calls, 1);
	now += MARKET_CALIBRATION_EVIDENCE_CACHE_MS - 1;
	await value.getEvidence();
	assert.equal(calls, 1);
	now += 1;
	const expired = value.getEvidence();
	assert.equal(calls, 2);
	release!(records);
	await expired;
});

test('does not cache a failed replay read and retries on the next request', async () => {
	let calls = 0;
	const records = [record('61', '2026-12-08T06:00:15.000Z', 1_000)];
	const value = new MarketCalibrationEvidenceService({
		listRecentCalibrationRounds: async () => {
			calls += 1;
			if (calls === 1) throw new Error('temporary database failure');
			return records;
		},
	}, { now: () => 3_000_000 });
	await assert.rejects(value.getEvidence(), /temporary database failure/);
	const recovered = await value.getEvidence();
	assert.equal(calls, 2);
	assert.equal(recovered.window.throughRoundId, '61');
});
