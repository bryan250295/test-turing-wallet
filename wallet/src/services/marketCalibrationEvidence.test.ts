import assert from 'node:assert/strict';
import test from 'node:test';
import {
	MARKET_CALIBRATION_EVIDENCE_MAX_ROUNDS,
	MARKET_CALIBRATION_METRIC_CATALOG,
	parseMarketCalibrationEvidence,
} from './marketCalibrationEvidence';
import { MARKET_SOURCE_SPECS } from '../../../shared/src/config/market';

function currentLimit(metric: string, pair: string) {
	if (metric === 'sourceAgeMs') return { minimumInclusive: '0', maximumInclusive: '90000' };
	if (metric === 'receiptLagMs') return { minimumInclusive: '-10000', maximumInclusive: '30000' };
	if (metric === 'observationSkewMs') return { minimumInclusive: '0', maximumInclusive: '30000' };
	if (metric === 'spreadBps') {
		return {
			minimumInclusive: '0.000000000000',
			maximumInclusive: pair === 'TBC/USDC' || pair === 'TBC/USDT'
				? '100.000000000000'
				: '50.000000000000',
		};
	}
	return { minimumInclusive: '0.000000000000', maximumInclusive: '300.000000000000' };
}

function evidence(): Record<string, unknown> {
	return {
		schemaVersion: 'market-calibration-evidence-v3',
		purpose: 'descriptive-historical-threshold-evidence',
		status: 'not-calibrated',
		thresholdSelection: 'none',
		automaticThresholdSelection: false,
		activePolicyChanged: false,
		activePolicyVersion: 'learning-v1',
		replayPolicyVersion: 'learning-fixed-point-v2',
		window: {
			maxRounds: MARKET_CALIBRATION_EVIDENCE_MAX_ROUNDS,
			firstRoundId: '100',
			throughRoundId: '107',
			firstGeneratedAt: '2026-12-08T00:00:00.000Z',
			lastGeneratedAt: '2026-12-08T00:09:00.000Z',
			inputRounds: 8,
			evaluatedRounds: 6,
			unavailableRounds: 2,
		},
		reliability: {
			basis: 'recomputed-active-v1-decisions',
			evaluatedRounds: 6,
			replayUnavailableRounds: 2,
			capture: {
				recordedRounds: 8,
				expectedRounds: 10,
				missingRounds: 2,
				continuity: {
					basis: 'retained-policy-eligible-minute-buckets',
					causeAttribution: 'unavailable-from-retained-rounds',
					gapRunCount: 2,
					singleBucketGapRuns: 2,
					multiBucketGapRuns: 0,
					longestRecordedRunRounds: 5,
					trailingRecordedRunRounds: 1,
					longestGap: {
						previousRecordedBucketStart: '2026-12-08T00:01:00.000Z',
						nextRecordedBucketStart: '2026-12-08T00:03:00.000Z',
						missingRounds: 1,
					},
					mostRecentGap: {
						previousRecordedBucketStart: '2026-12-08T00:07:00.000Z',
						nextRecordedBucketStart: '2026-12-08T00:09:00.000Z',
						missingRounds: 1,
					},
				},
			},
			strict: { availableRounds: 2, suspendedRounds: 4 },
			coverage: { fullRounds: 3, partialRounds: 2, zeroRounds: 1 },
			sources: MARKET_SOURCE_SPECS.map((source, index) => {
				const availableRounds = [5, 5, 4, 5, 4][index]!;
				const acceptedRounds = [4, 3, 3, 5, 4][index]!;
				return {
					key: source.key,
					venue: source.venue,
					pair: source.pair,
					availableRounds,
					unavailableRounds: 6 - availableRounds,
					acceptedRounds,
					rejectedRounds: 6 - acceptedRounds,
				};
			}),
		},
		metrics: MARKET_CALIBRATION_METRIC_CATALOG.map((contract) => {
			const fixed = contract.scaleDecimals === 12;
			return {
				key: contract.key,
				venue: contract.venue,
				pair: contract.pair,
				metric: contract.metric,
				unit: contract.unit,
				scaleDecimals: contract.scaleDecimals,
				currentLimit: currentLimit(contract.metric, contract.pair),
				sampleCount: 5,
				missingSampleCount: 1,
				belowLimitCount: 0,
				aboveLimitCount: 0,
				p50: fixed ? '10.000000000000' : '10',
				p95: fixed ? '20.000000000000' : '20',
				p99: fixed ? '30.000000000000' : '30',
				max: fixed ? '40.000000000000' : '40',
			};
		}),
		limitations: [
			'Historical values are descriptive only.',
			'Unavailable values are censored.',
		],
	};
}

function windowOf(value: Record<string, unknown>) {
	return value.window as Record<string, unknown>;
}

function metricsOf(value: Record<string, unknown>) {
	return value.metrics as Array<Record<string, unknown>>;
}

function reliabilityOf(value: Record<string, unknown>) {
	return value.reliability as Record<string, unknown>;
}

function reliabilitySourcesOf(value: Record<string, unknown>) {
	return reliabilityOf(value).sources as Array<Record<string, unknown>>;
}

test('parser accepts and sanitizes the complete fixed non-activation contract', () => {
	const parsed = parseMarketCalibrationEvidence(evidence());

	assert.equal(Object.isFrozen(MARKET_CALIBRATION_METRIC_CATALOG), true);
	assert.equal(Object.isFrozen(MARKET_CALIBRATION_METRIC_CATALOG[0]), true);
	assert.equal(Object.isFrozen(MARKET_CALIBRATION_METRIC_CATALOG[0]!.currentLimit), true);
	assert.equal(parsed.status, 'not-calibrated');
	assert.equal(parsed.thresholdSelection, 'none');
	assert.equal(parsed.automaticThresholdSelection, false);
	assert.equal(parsed.activePolicyChanged, false);
	assert.equal(parsed.metrics.length, 23);
	assert.deepEqual(parsed.window, {
		maxRounds: 1_440,
		firstRoundId: '100',
		throughRoundId: '107',
		firstGeneratedAt: '2026-12-08T00:00:00.000Z',
		lastGeneratedAt: '2026-12-08T00:09:00.000Z',
		inputRounds: 8,
		evaluatedRounds: 6,
		unavailableRounds: 2,
	});
	assert.deepEqual(parsed.reliability, reliabilityOf(evidence()));
});

test('parser accepts an empty bounded window with null timestamps and percentiles', () => {
	const candidate = evidence();
	Object.assign(windowOf(candidate), {
		firstRoundId: null,
		throughRoundId: null,
		firstGeneratedAt: null,
		lastGeneratedAt: null,
		inputRounds: 0,
		evaluatedRounds: 0,
		unavailableRounds: 0,
	});
	Object.assign(reliabilityOf(candidate), {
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
	for (const metric of metricsOf(candidate)) {
		Object.assign(metric, {
			sampleCount: 0,
			missingSampleCount: 0,
			belowLimitCount: 0,
			aboveLimitCount: 0,
			p50: null,
			p95: null,
			p99: null,
			max: null,
		});
	}

	const parsed = parseMarketCalibrationEvidence(candidate);
	assert.equal(parsed.window.inputRounds, 0);
	assert.equal(parsed.reliability.capture.expectedRounds, 0);
	assert.equal(parsed.metrics.every((metric) => metric.max === null), true);
});

test('parser rejects unknown top-level and nested fields', () => {
	const root = evidence();
	root.activationCandidate = true;
	assert.throws(() => parseMarketCalibrationEvidence(root), /response fields/);

	const nested = evidence();
	(metricsOf(nested)[0]!.currentLimit as Record<string, unknown>).suggestedMaximum = '120000';
	assert.throws(() => parseMarketCalibrationEvidence(nested), /current limit fields/);

	const reliability = evidence();
	(reliabilityOf(reliability).strict as Record<string, unknown>).uptimeSla = true;
	assert.throws(() => parseMarketCalibrationEvidence(reliability), /strict reliability fields/);
});

test('parser rejects the superseded v2 schema', () => {
	const candidate = evidence();
	candidate.schemaVersion = 'market-calibration-evidence-v2';
	assert.throws(() => parseMarketCalibrationEvidence(candidate), /Unsupported or activating/);
});

test('parser rejects every attempted policy activation signal', () => {
	for (const [field, activatingValue] of [
		['status', 'calibrated'],
		['thresholdSelection', 'p99'],
		['automaticThresholdSelection', true],
		['activePolicyChanged', true],
	] as const) {
		const candidate = evidence();
		candidate[field] = activatingValue;
		assert.throws(
			() => parseMarketCalibrationEvidence(candidate),
			/Unsupported or activating/,
			field,
		);
	}
});

test('parser rejects inconsistent input, evaluated and unavailable counts', () => {
	const candidate = evidence();
	windowOf(candidate).unavailableRounds = 1;
	assert.throws(() => parseMarketCalibrationEvidence(candidate), /window counts/);
});

test('parser rejects an unsupported reliability basis or mismatched replay totals', () => {
	const badBasis = evidence();
	reliabilityOf(badBasis).basis = 'stored-status-labels';
	assert.throws(() => parseMarketCalibrationEvidence(badBasis), /reliability basis/);

	const badEvaluated = evidence();
	reliabilityOf(badEvaluated).evaluatedRounds = 5;
	assert.throws(() => parseMarketCalibrationEvidence(badEvaluated), /reliability window counts/);

	const badUnavailable = evidence();
	reliabilityOf(badUnavailable).replayUnavailableRounds = 1;
	assert.throws(() => parseMarketCalibrationEvidence(badUnavailable), /reliability window counts/);
});

test('parser rejects capture counts that do not reconcile with the retained input', () => {
	const badRecorded = evidence();
	(reliabilityOf(badRecorded).capture as Record<string, unknown>).recordedRounds = 7;
	assert.throws(() => parseMarketCalibrationEvidence(badRecorded), /capture counts/);

	const badMissing = evidence();
	(reliabilityOf(badMissing).capture as Record<string, unknown>).missingRounds = 1;
	assert.throws(() => parseMarketCalibrationEvidence(badMissing), /capture counts/);

	const expectedBelowRecorded = evidence();
	(reliabilityOf(expectedBelowRecorded).capture as Record<string, unknown>).expectedRounds = 7;
	assert.throws(() => parseMarketCalibrationEvidence(expectedBelowRecorded), /capture counts/);
});

test('parser rejects tampered continuity counts, identity and gap geometry', () => {
	const badBasis = evidence();
	((reliabilityOf(badBasis).capture as Record<string, unknown>).continuity as Record<string, unknown>).basis = 'service-uptime';
	assert.throws(() => parseMarketCalibrationEvidence(badBasis), /continuity basis/);

	const badRunTotal = evidence();
	((reliabilityOf(badRunTotal).capture as Record<string, unknown>).continuity as Record<string, unknown>).singleBucketGapRuns = 1;
	assert.throws(() => parseMarketCalibrationEvidence(badRunTotal), /continuity counts/);

	const badGeometry = evidence();
	const continuity = (reliabilityOf(badGeometry).capture as Record<string, unknown>).continuity as Record<string, unknown>;
	(continuity.longestGap as Record<string, unknown>).nextRecordedBucketStart = '2026-12-08T00:04:00.000Z';
	assert.throws(() => parseMarketCalibrationEvidence(badGeometry), /longest gap/);

	const badMinute = evidence();
	const latest = ((reliabilityOf(badMinute).capture as Record<string, unknown>).continuity as Record<string, unknown>).mostRecentGap as Record<string, unknown>;
	latest.previousRecordedBucketStart = '2026-12-08T00:07:01.000Z';
	assert.throws(() => parseMarketCalibrationEvidence(badMinute), /most recent previous bucket/);
});

test('parser rejects gap summaries that contradict missing-bucket continuity', () => {
	const missingSummary = evidence();
	const continuity = (reliabilityOf(missingSummary).capture as Record<string, unknown>).continuity as Record<string, unknown>;
	continuity.gapRunCount = 0;
	continuity.singleBucketGapRuns = 0;
	continuity.longestGap = null;
	continuity.mostRecentGap = null;
	assert.throws(() => parseMarketCalibrationEvidence(missingSummary), /gap-free continuity/);

	const wrongLongest = evidence();
	const wrongContinuity = (reliabilityOf(wrongLongest).capture as Record<string, unknown>).continuity as Record<string, unknown>;
	wrongContinuity.multiBucketGapRuns = 1;
	wrongContinuity.singleBucketGapRuns = 1;
	assert.throws(() => parseMarketCalibrationEvidence(wrongLongest), /gapped continuity/);
});

test('parser rejects strict and coverage counts outside the evaluable denominator', () => {
	const strict = evidence();
	(reliabilityOf(strict).strict as Record<string, unknown>).suspendedRounds = 3;
	assert.throws(() => parseMarketCalibrationEvidence(strict), /strict reliability counts/);

	const coverage = evidence();
	(reliabilityOf(coverage).coverage as Record<string, unknown>).partialRounds = 1;
	assert.throws(() => parseMarketCalibrationEvidence(coverage), /coverage counts/);

	const strictBeyondFull = evidence();
	(reliabilityOf(strictBeyondFull).coverage as Record<string, unknown>).fullRounds = 1;
	(reliabilityOf(strictBeyondFull).coverage as Record<string, unknown>).partialRounds = 4;
	assert.throws(() => parseMarketCalibrationEvidence(strictBeyondFull), /coverage counts/);
});

test('parser rejects a missing, reordered or substituted reliability source', () => {
	const missing = evidence();
	reliabilitySourcesOf(missing).pop();
	assert.throws(() => parseMarketCalibrationEvidence(missing), /source catalog size/);

	const reordered = evidence();
	const sources = reliabilitySourcesOf(reordered);
	[sources[0], sources[1]] = [sources[1]!, sources[0]!];
	assert.throws(() => parseMarketCalibrationEvidence(reordered), /source catalog is not canonical/);

	const substituted = evidence();
	reliabilitySourcesOf(substituted)[0]!.pair = 'TBC/USD';
	assert.throws(() => parseMarketCalibrationEvidence(substituted), /source catalog is not canonical/);
});

test('parser rejects reliability source counts that do not reconcile', () => {
	const availability = evidence();
	reliabilitySourcesOf(availability)[0]!.unavailableRounds = 0;
	assert.throws(() => parseMarketCalibrationEvidence(availability), /source counts/);

	const decisions = evidence();
	reliabilitySourcesOf(decisions)[0]!.rejectedRounds = 1;
	assert.throws(() => parseMarketCalibrationEvidence(decisions), /source counts/);

	const acceptedUnavailable = evidence();
	reliabilitySourcesOf(acceptedUnavailable)[2]!.acceptedRounds = 5;
	reliabilitySourcesOf(acceptedUnavailable)[2]!.rejectedRounds = 1;
	assert.throws(() => parseMarketCalibrationEvidence(acceptedUnavailable), /source counts/);

	const strictImpossible = evidence();
	reliabilitySourcesOf(strictImpossible)[1]!.acceptedRounds = 1;
	reliabilitySourcesOf(strictImpossible)[1]!.rejectedRounds = 5;
	assert.throws(() => parseMarketCalibrationEvidence(strictImpossible), /source counts/);
});

test('parser rejects partial empty-window boundaries', () => {
	const candidate = evidence();
	Object.assign(windowOf(candidate), { inputRounds: 0, evaluatedRounds: 0, unavailableRounds: 0 });
	for (const metric of metricsOf(candidate)) {
		Object.assign(metric, {
			sampleCount: 0,
			missingSampleCount: 0,
			p50: null,
			p95: null,
			p99: null,
			max: null,
		});
	}
	assert.throws(() => parseMarketCalibrationEvidence(candidate), /window boundaries/);
});

test('parser rejects reversed numeric round boundaries', () => {
	const candidate = evidence();
	windowOf(candidate).firstRoundId = '108';
	assert.throws(() => parseMarketCalibrationEvidence(candidate), /round boundaries are reversed/);
});

test('parser rejects reversed historical timestamp boundaries', () => {
	const candidate = evidence();
	windowOf(candidate).firstGeneratedAt = '2026-12-08T00:10:00.000Z';
	assert.throws(() => parseMarketCalibrationEvidence(candidate), /timestamp boundaries are reversed/);
});

test('parser rejects a missing, reordered or substituted metric catalog row', () => {
	const missing = evidence();
	metricsOf(missing).pop();
	assert.throws(() => parseMarketCalibrationEvidence(missing), /catalog size/);

	const reordered = evidence();
	const metrics = metricsOf(reordered);
	[metrics[0], metrics[1]] = [metrics[1]!, metrics[0]!];
	assert.throws(() => parseMarketCalibrationEvidence(reordered), /catalog is not canonical/);
});

test('parser rejects metric counts that do not reconcile with evaluated rounds', () => {
	const candidate = evidence();
	metricsOf(candidate)[0]!.missingSampleCount = 0;
	assert.throws(() => parseMarketCalibrationEvidence(candidate), /metric counts/);
});

test('parser rejects a canonical but altered replay-policy maximum', () => {
	const candidate = evidence();
	const limit = metricsOf(candidate)[0]!.currentLimit as Record<string, unknown>;
	limit.maximumInclusive = '90001';
	assert.throws(() => parseMarketCalibrationEvidence(candidate), /does not match the fixed replay policy/);
});

test('parser rejects a canonical but altered replay-policy minimum', () => {
	const candidate = evidence();
	const limit = metricsOf(candidate)[1]!.currentLimit as Record<string, unknown>;
	limit.minimumInclusive = '-9999';
	assert.throws(() => parseMarketCalibrationEvidence(candidate), /does not match the fixed replay policy/);
});

test('parser rejects below/above counts that exceed the available samples', () => {
	const candidate = evidence();
	Object.assign(metricsOf(candidate)[0]!, { belowLimitCount: 3, aboveLimitCount: 3 });
	assert.throws(() => parseMarketCalibrationEvidence(candidate), /metric counts/);
});

test('parser rejects incomplete or non-monotonic percentile sets', () => {
	const incomplete = evidence();
	metricsOf(incomplete)[0]!.p99 = null;
	assert.throws(() => parseMarketCalibrationEvidence(incomplete), /percentile availability/);

	const nonMonotonic = evidence();
	metricsOf(nonMonotonic)[0]!.p95 = '31';
	assert.throws(() => parseMarketCalibrationEvidence(nonMonotonic), /not monotonic/);
});

test('parser rejects non-canonical fixed-point values and negative non-lag metrics', () => {
	const nonCanonical = evidence();
	metricsOf(nonCanonical)[3]!.p50 = '10.0';
	assert.throws(() => parseMarketCalibrationEvidence(nonCanonical), /p50/);

	const negative = evidence();
	metricsOf(negative)[0]!.p50 = '-10';
	assert.throws(() => parseMarketCalibrationEvidence(negative), /cannot be negative/);
});

test('parser rejects a maximum above the current ceiling when the above count is zero', () => {
	const candidate = evidence();
	metricsOf(candidate)[0]!.max = '90001';
	assert.throws(() => parseMarketCalibrationEvidence(candidate), /above-limit count/);
});

test('parser rejects duplicate or empty limitation evidence', () => {
	const duplicate = evidence();
	duplicate.limitations = ['Same limitation.', 'Same limitation.'];
	assert.throws(() => parseMarketCalibrationEvidence(duplicate), /Duplicate/);

	const empty = evidence();
	empty.limitations = [];
	assert.throws(() => parseMarketCalibrationEvidence(empty), /limitations/);
});

