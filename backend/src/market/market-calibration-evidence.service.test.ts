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
		'replayPolicyVersion', 'window', 'reliability', 'metrics', 'limitations',
	]);
	assert.equal(result.schemaVersion, 'market-calibration-evidence-v3');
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
	assert.deepEqual(result.reliability, {
		basis: 'recomputed-active-v1-decisions',
		evaluatedRounds: 0,
		replayUnavailableRounds: 0,
		capture: {
			recordedRounds: 0,
			expectedRounds: 0,
			missingRounds: 0,
			continuity: {
				basis: 'retained-policy-eligible-minute-buckets',
				causeAttribution: 'unavailable-from-retained-rounds',
				gapRunCount: 0,
				singleBucketGapRuns: 0,
				multiBucketGapRuns: 0,
				longestRecordedRunRounds: 0,
				trailingRecordedRunRounds: 0,
				longestGap: null,
				mostRecentGap: null,
			},
		},
		strict: { availableRounds: 0, suspendedRounds: 0 },
		coverage: { fullRounds: 0, partialRounds: 0, zeroRounds: 0 },
		sources: MARKET_SOURCE_SPECS.map((source) => ({
			key: source.key,
			venue: source.venue,
			pair: source.pair,
			availableRounds: 0,
			unavailableRounds: 0,
			acceptedRounds: 0,
			rejectedRounds: 0,
		})),
	});
	assert.ok(result.metrics.length > 0, 'the empty window still describes every supported metric');
	assert.ok(result.metrics.every((entry) => entry.sampleCount === 0 && entry.p99 === null));
	assert.ok(result.limitations.some((entry) => entry.includes('do not select or activate thresholds')));
	assert.ok(result.limitations.some((entry) => entry.includes('cannot attribute the root cause')));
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
	assert.deepEqual(result.reliability.capture, {
		recordedRounds: 2,
		expectedRounds: 2,
		missingRounds: 0,
		continuity: {
			basis: 'retained-policy-eligible-minute-buckets',
			causeAttribution: 'unavailable-from-retained-rounds',
			gapRunCount: 0,
			singleBucketGapRuns: 0,
			multiBucketGapRuns: 0,
			longestRecordedRunRounds: 2,
			trailingRecordedRunRounds: 2,
			longestGap: null,
			mostRecentGap: null,
		},
	});
	assert.deepEqual(result.reliability.strict, { availableRounds: 2, suspendedRounds: 0 });
	assert.deepEqual(result.reliability.coverage, { fullRounds: 2, partialRounds: 0, zeroRounds: 0 });
	assert.ok(result.reliability.sources.every((source) => (
		source.availableRounds === 2
		&& source.unavailableRounds === 0
		&& source.acceptedRounds === 2
		&& source.rejectedRounds === 0
	)));
	assert.doesNotThrow(() => JSON.stringify(result));
});

test('summarizes strict availability, coverage, source acceptance and missing minute buckets', async () => {
	const unavailable = (candidate: MarketQualityCandidate) => {
		candidate.status = 'unavailable';
		candidate.bid = null;
		candidate.ask = null;
		candidate.midpoint = null;
		candidate.observedAt = null;
		candidate.receivedAt = null;
	};
	const records = [
		record('71', '2026-12-08T07:00:15.000Z', 1_000),
		record('72', '2026-12-08T07:02:15.000Z', 1_000, (candidates) => {
			const generatedAt = Date.parse('2026-12-08T07:02:15.000Z');
			const lbank = candidates.find((candidate) => candidate.key === 'lbank-tbc-usdt')!;
			lbank.observedAt = new Date(generatedAt - 91_000).toISOString();
			lbank.receivedAt = new Date(generatedAt - 91_000).toISOString();
			unavailable(candidates.find((candidate) => candidate.key === 'kraken-usdc-usdt')!);
		}),
		record('73', '2026-12-08T07:03:15.000Z', 1_000, (candidates) => {
			for (const key of ['hyperliquid-tbc-usdc', 'lbank-tbc-usdt', 'mexc-tbc-usdt'] as const) {
				unavailable(candidates.find((candidate) => candidate.key === key)!);
			}
		}),
	];
	const result = await service(records).value.getEvidence();
	assert.equal(result.reliability.evaluatedRounds, 3);
	assert.equal(result.reliability.replayUnavailableRounds, 0);
	assert.deepEqual(result.reliability.capture, {
		recordedRounds: 3,
		expectedRounds: 4,
		missingRounds: 1,
		continuity: {
			basis: 'retained-policy-eligible-minute-buckets',
			causeAttribution: 'unavailable-from-retained-rounds',
			gapRunCount: 1,
			singleBucketGapRuns: 1,
			multiBucketGapRuns: 0,
			longestRecordedRunRounds: 2,
			trailingRecordedRunRounds: 2,
			longestGap: {
				previousRecordedBucketStart: '2026-12-08T07:00:00.000Z',
				nextRecordedBucketStart: '2026-12-08T07:02:00.000Z',
				missingRounds: 1,
			},
			mostRecentGap: {
				previousRecordedBucketStart: '2026-12-08T07:00:00.000Z',
				nextRecordedBucketStart: '2026-12-08T07:02:00.000Z',
				missingRounds: 1,
			},
		},
	});
	assert.deepEqual(result.reliability.strict, { availableRounds: 1, suspendedRounds: 2 });
	assert.deepEqual(result.reliability.coverage, { fullRounds: 1, partialRounds: 1, zeroRounds: 1 });

	const lbank = result.reliability.sources.find((source) => source.key === 'lbank-tbc-usdt')!;
	assert.deepEqual(lbank, {
		key: 'lbank-tbc-usdt',
		venue: 'LBank',
		pair: 'TBC/USDT',
		availableRounds: 2,
		unavailableRounds: 1,
		acceptedRounds: 1,
		rejectedRounds: 2,
	});
	const usdcUsdt = result.reliability.sources.find((source) => source.key === 'kraken-usdc-usdt')!;
	assert.equal(usdcUsdt.availableRounds, 2);
	assert.equal(usdcUsdt.unavailableRounds, 1);
	assert.equal(usdcUsdt.acceptedRounds, 2);
	assert.equal(usdcUsdt.rejectedRounds, 1);
});

test('keeps full TBC market coverage distinct from strict TBC/USD availability', async () => {
	const result = await service([
		record('74', '2026-12-08T07:04:15.000Z', 1_000, (candidates) => {
			const usdtUsd = candidates.find((candidate) => candidate.key === 'kraken-usdt-usd')!;
			usdtUsd.status = 'unavailable';
			usdtUsd.bid = null;
			usdtUsd.ask = null;
			usdtUsd.midpoint = null;
			usdtUsd.observedAt = null;
			usdtUsd.receivedAt = null;
		}),
	]).value.getEvidence();

	assert.deepEqual(result.reliability.coverage, { fullRounds: 1, partialRounds: 0, zeroRounds: 0 });
	assert.deepEqual(result.reliability.strict, { availableRounds: 0, suspendedRounds: 1 });
	const usdtUsd = result.reliability.sources.find((source) => source.key === 'kraken-usdt-usd')!;
	assert.equal(usdtUsd.unavailableRounds, 1);
	assert.equal(usdtUsd.rejectedRounds, 1);
});

test('summarizes multiple gap runs with deterministic longest and most-recent boundaries', async () => {
	const result = await service([
		record('101', '2026-12-08T10:00:15.000Z', 1_000),
		record('102', '2026-12-08T10:01:15.000Z', 1_000),
		record('103', '2026-12-08T10:04:15.000Z', 1_000),
		record('104', '2026-12-08T10:05:15.000Z', 1_000),
		record('105', '2026-12-08T10:08:15.000Z', 1_000),
		record('106', '2026-12-08T10:10:15.000Z', 1_000),
	]).value.getEvidence();

	assert.equal(result.reliability.capture.recordedRounds, 6);
	assert.equal(result.reliability.capture.expectedRounds, 11);
	assert.equal(result.reliability.capture.missingRounds, 5);
	assert.deepEqual(result.reliability.capture.continuity, {
		basis: 'retained-policy-eligible-minute-buckets',
		causeAttribution: 'unavailable-from-retained-rounds',
		gapRunCount: 3,
		singleBucketGapRuns: 1,
		multiBucketGapRuns: 2,
		longestRecordedRunRounds: 2,
		trailingRecordedRunRounds: 1,
		longestGap: {
			previousRecordedBucketStart: '2026-12-08T10:01:00.000Z',
			nextRecordedBucketStart: '2026-12-08T10:04:00.000Z',
			missingRounds: 2,
		},
		mostRecentGap: {
			previousRecordedBucketStart: '2026-12-08T10:08:00.000Z',
			nextRecordedBucketStart: '2026-12-08T10:10:00.000Z',
			missingRounds: 1,
		},
	});
});

test('derives continuity from minute buckets rather than round-ID adjacency', async () => {
	const result = await service([
		record('110', '2026-12-08T11:00:15.000Z', 1_000),
		record('999', '2026-12-08T11:01:15.000Z', 1_000),
	]).value.getEvidence();

	assert.equal(result.reliability.capture.missingRounds, 0);
	assert.equal(result.reliability.capture.continuity.gapRunCount, 0);
	assert.equal(result.reliability.capture.continuity.longestRecordedRunRounds, 2);
	assert.equal(result.reliability.capture.continuity.trailingRecordedRunRounds, 2);
});

test('keeps replay-unavailable rounds separate from reliability success and failure counts', async () => {
	const corrupted = record('81', '2026-12-08T08:00:15.000Z', 1_000);
	corrupted.snapshot.sources[0]!.quality.accepted = false;
	const result = await service([corrupted]).value.getEvidence();
	assert.equal(result.window.inputRounds, 1);
	assert.equal(result.window.evaluatedRounds, 0);
	assert.equal(result.window.unavailableRounds, 1);
	assert.equal(result.reliability.evaluatedRounds, 0);
	assert.equal(result.reliability.replayUnavailableRounds, 1);
	assert.deepEqual(result.reliability.capture, {
		recordedRounds: 1,
		expectedRounds: 1,
		missingRounds: 0,
		continuity: {
			basis: 'retained-policy-eligible-minute-buckets',
			causeAttribution: 'unavailable-from-retained-rounds',
			gapRunCount: 0,
			singleBucketGapRuns: 0,
			multiBucketGapRuns: 0,
			longestRecordedRunRounds: 1,
			trailingRecordedRunRounds: 1,
			longestGap: null,
			mostRecentGap: null,
		},
	});
	assert.deepEqual(result.reliability.strict, { availableRounds: 0, suspendedRounds: 0 });
	assert.deepEqual(result.reliability.coverage, { fullRounds: 0, partialRounds: 0, zeroRounds: 0 });
	assert.ok(result.reliability.sources.every((source) => (
		source.availableRounds === 0
		&& source.unavailableRounds === 0
		&& source.acceptedRounds === 0
		&& source.rejectedRounds === 0
	)));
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

	const invalidBucket = record('46', '2026-12-08T04:06:15.000Z', 1_000);
	invalidBucket.bucketStart = '2026-12-08T04:06:01.000Z';
	await assert.rejects(service([invalidBucket]).value.getEvidence(), /invalid minute bucket/);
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
