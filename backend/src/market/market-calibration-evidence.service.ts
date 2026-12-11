import { Inject, Injectable, Optional } from '@nestjs/common';
import {
	MARKET_LEARNING_ROUND_POLICY,
	MARKET_QUALITY_POLICY,
	MARKET_SOURCE_SPECS,
	marketCompositeWeight,
	marketSourceSpec,
	type MarketSourceKey,
} from '../../../shared/src/config/market';
import {
	MARKET_QUALITY_REPLAY_V2_SCHEMA_VERSION,
	replayMarketQualityV2,
	type MarketQualityReplayMetricNameV2,
	type MarketQualityReplayResultV2,
} from './market-quality-replay-v2';
import { MARKET_QUALITY_POLICY_V2 } from './market-quality-v2';
import {
	MARKET_CALIBRATION_EVIDENCE_ROUND_LIMIT,
	MarketLearningRoundsRepository,
	type MarketLearningRoundReplayRecord,
} from './market-rounds.repository';

export const MARKET_CALIBRATION_EVIDENCE_SCHEMA_VERSION = 'market-calibration-evidence-v3' as const;
export const MARKET_CALIBRATION_EVIDENCE_CACHE_MS = 60_000;
export const MARKET_CALIBRATION_EVIDENCE_RUNTIME = Symbol('MARKET_CALIBRATION_EVIDENCE_RUNTIME');

export interface MarketCalibrationEvidenceRuntime {
	now(): number;
}

const SYSTEM_RUNTIME: MarketCalibrationEvidenceRuntime = { now: () => Date.now() };

const CALIBRATION_LIMITATIONS = [
	'Historical distributions are descriptive learning evidence only; they do not select or activate thresholds.',
	'Unavailable source values are censored, so percentile samples represent only values that could be evaluated.',
	'Derived metrics are conditionally observed and may have fewer samples than the evaluated-round count.',
	'One-minute learning rounds are temporally correlated and are not independent market-regime observations.',
	'Future timestamp lead is checked by the quality gate but is not summarized as a percentile distribution.',
	'Reliability rates describe only replay-evaluable retained one-minute rounds; replay-unavailable rounds stay separate and are never counted as accepted or rejected.',
	'Capture completeness covers only the bounded interval between the first and last retained round; it is not a service uptime SLA.',
	'Missing cadence buckets prove only an observed gap in the retained policy-eligible sequence; retained rounds cannot attribute the root cause.',
	'Full weighted coverage describes the TBC/USDT market paths only; the separate USDT/USD conversion can still suspend the strict TBC/USD quote.',
	'Source acceptance does not prove price truth, source independence, backend integrity, asset redeemability or execution safety.',
	'This evidence is unsigned and is not a production price proof for trading, borrowing or liquidation.',
] as const;

export interface MarketHistoricalReliabilitySource {
	key: MarketSourceKey;
	venue: ReturnType<typeof marketSourceSpec>['venue'];
	pair: string;
	availableRounds: number;
	unavailableRounds: number;
	acceptedRounds: number;
	rejectedRounds: number;
}

export interface MarketHistoricalGapRun {
	previousRecordedBucketStart: string;
	nextRecordedBucketStart: string;
	missingRounds: number;
}

export interface MarketHistoricalContinuity {
	basis: 'retained-policy-eligible-minute-buckets';
	causeAttribution: 'unavailable-from-retained-rounds';
	gapRunCount: number;
	singleBucketGapRuns: number;
	multiBucketGapRuns: number;
	longestRecordedRunRounds: number;
	trailingRecordedRunRounds: number;
	longestGap: MarketHistoricalGapRun | null;
	mostRecentGap: MarketHistoricalGapRun | null;
}

export interface MarketHistoricalReliability {
	basis: 'recomputed-active-v1-decisions';
	evaluatedRounds: number;
	replayUnavailableRounds: number;
	capture: {
		recordedRounds: number;
		expectedRounds: number;
		missingRounds: number;
		continuity: MarketHistoricalContinuity;
	};
	strict: {
		availableRounds: number;
		suspendedRounds: number;
	};
	coverage: {
		fullRounds: number;
		partialRounds: number;
		zeroRounds: number;
	};
	sources: MarketHistoricalReliabilitySource[];
}

export interface MarketCalibrationEvidenceMetric {
	key: MarketSourceKey;
	venue: ReturnType<typeof marketSourceSpec>['venue'];
	pair: string;
	metric: MarketQualityReplayMetricNameV2;
	unit: 'milliseconds' | 'basis-points';
	scaleDecimals: 0 | 12;
	currentLimit: {
		minimumInclusive: string | null;
		maximumInclusive: string;
	};
	sampleCount: number;
	missingSampleCount: number;
	belowLimitCount: number;
	aboveLimitCount: number;
	p50: string | null;
	p95: string | null;
	p99: string | null;
	max: string | null;
}

export interface MarketCalibrationEvidence {
	schemaVersion: typeof MARKET_CALIBRATION_EVIDENCE_SCHEMA_VERSION;
	purpose: 'descriptive-historical-threshold-evidence';
	status: 'not-calibrated';
	thresholdSelection: 'none';
	automaticThresholdSelection: false;
	activePolicyChanged: false;
	activePolicyVersion: typeof MARKET_QUALITY_POLICY.version;
	replayPolicyVersion: typeof MARKET_QUALITY_POLICY_V2.version;
	window: {
		maxRounds: typeof MARKET_CALIBRATION_EVIDENCE_ROUND_LIMIT;
		firstRoundId: string | null;
		throughRoundId: string | null;
		firstGeneratedAt: string | null;
		lastGeneratedAt: string | null;
		inputRounds: number;
		evaluatedRounds: number;
		unavailableRounds: number;
	};
	reliability: MarketHistoricalReliability;
	metrics: MarketCalibrationEvidenceMetric[];
	limitations: string[];
}

interface ValidatedStoredRecordOrder {
	roundId: bigint;
	generatedAtMs: number;
	bucketStartMs: number;
}

function assertStoredRecord(
	record: MarketLearningRoundReplayRecord,
	previous: ValidatedStoredRecordOrder | null,
): ValidatedStoredRecordOrder {
	if (!/^[1-9]\d*$/.test(record.roundId)) throw new Error('Calibration evidence contains an invalid round ID.');
	const roundId = BigInt(record.roundId);
	if (previous !== null && roundId <= previous.roundId) {
		throw new Error('Calibration evidence rounds are not ordered oldest first.');
	}
	if (record.generatedAt !== record.snapshot.generatedAt) {
		throw new Error('Calibration evidence row and snapshot generation times differ.');
	}
	const generatedAt = Date.parse(record.generatedAt);
	if (!Number.isSafeInteger(generatedAt) || new Date(generatedAt).toISOString() !== record.generatedAt) {
		throw new Error('Calibration evidence contains a non-canonical generation time.');
	}
	// Each stored learning round owns one distinct minute bucket. Therefore an
	// oldest-first round sequence must also have strictly increasing generation
	// times; equality or regression indicates incoherent replay evidence.
	if (previous !== null && generatedAt <= previous.generatedAtMs) {
		throw new Error('Calibration evidence generation times are not strictly increasing.');
	}
	const bucketStart = Date.parse(record.bucketStart);
	if (!Number.isSafeInteger(bucketStart) || new Date(bucketStart).toISOString() !== record.bucketStart
		|| bucketStart % MARKET_LEARNING_ROUND_POLICY.cadenceMs !== 0) {
		throw new Error('Calibration evidence contains an invalid minute bucket.');
	}
	if (generatedAt < bucketStart || generatedAt >= bucketStart + MARKET_LEARNING_ROUND_POLICY.cadenceMs) {
		throw new Error('Calibration evidence generation time is outside its minute bucket.');
	}
	if (previous !== null && bucketStart <= previous.bucketStartMs) {
		throw new Error('Calibration evidence minute buckets are not strictly increasing.');
	}
	return { roundId, generatedAtMs: generatedAt, bucketStartMs: bucketStart };
}

function historicalCapture(
	records: readonly MarketLearningRoundReplayRecord[],
): MarketHistoricalReliability['capture'] {
	const emptyContinuity: MarketHistoricalContinuity = {
		basis: 'retained-policy-eligible-minute-buckets',
		causeAttribution: 'unavailable-from-retained-rounds',
		gapRunCount: 0,
		singleBucketGapRuns: 0,
		multiBucketGapRuns: 0,
		longestRecordedRunRounds: 0,
		trailingRecordedRunRounds: 0,
		longestGap: null,
		mostRecentGap: null,
	};
	if (records.length === 0) {
		return { recordedRounds: 0, expectedRounds: 0, missingRounds: 0, continuity: emptyContinuity };
	}

	const cadenceMs = MARKET_LEARNING_ROUND_POLICY.cadenceMs;
	const firstBucketMs = Date.parse(records[0]!.bucketStart);
	const lastBucketMs = Date.parse(records.at(-1)!.bucketStart);
	const expectedRounds = ((lastBucketMs - firstBucketMs) / cadenceMs) + 1;
	if (!Number.isSafeInteger(expectedRounds) || expectedRounds < records.length) {
		throw new Error('Reliability capture window is inconsistent with retained minute buckets.');
	}

	let gapRunCount = 0;
	let singleBucketGapRuns = 0;
	let multiBucketGapRuns = 0;
	let missingRounds = 0;
	let currentRecordedRunRounds = 1;
	let longestRecordedRunRounds = 1;
	let longestGap: MarketHistoricalGapRun | null = null;
	let mostRecentGap: MarketHistoricalGapRun | null = null;

	for (let index = 1; index < records.length; index += 1) {
		const previous = records[index - 1]!;
		const current = records[index]!;
		const previousBucketMs = Date.parse(previous.bucketStart);
		const currentBucketMs = Date.parse(current.bucketStart);
		const bucketDelta = currentBucketMs - previousBucketMs;
		if (!Number.isSafeInteger(bucketDelta) || bucketDelta < cadenceMs || bucketDelta % cadenceMs !== 0) {
			throw new Error('Reliability continuity contains an invalid minute-bucket interval.');
		}
		const gapMissingRounds = (bucketDelta / cadenceMs) - 1;
		if (gapMissingRounds === 0) {
			currentRecordedRunRounds += 1;
			longestRecordedRunRounds = Math.max(longestRecordedRunRounds, currentRecordedRunRounds);
			continue;
		}

		gapRunCount += 1;
		missingRounds += gapMissingRounds;
		if (gapMissingRounds === 1) singleBucketGapRuns += 1;
		else multiBucketGapRuns += 1;
		const gap: MarketHistoricalGapRun = {
			previousRecordedBucketStart: previous.bucketStart,
			nextRecordedBucketStart: current.bucketStart,
			missingRounds: gapMissingRounds,
		};
		// Keeping the first maximum is the canonical tie-breaker. The separate
		// most-recent value always follows the final observed gap in the window.
		if (longestGap === null || gapMissingRounds > longestGap.missingRounds) longestGap = gap;
		mostRecentGap = gap;
		currentRecordedRunRounds = 1;
	}

	const calculatedMissingRounds = expectedRounds - records.length;
	const continuityConsistent = missingRounds === calculatedMissingRounds
		&& singleBucketGapRuns + multiBucketGapRuns === gapRunCount
		&& gapRunCount <= records.length - 1
		&& longestRecordedRunRounds >= currentRecordedRunRounds
		&& longestRecordedRunRounds <= records.length
		&& ((gapRunCount === 0 && longestGap === null && mostRecentGap === null)
			|| (gapRunCount > 0 && longestGap !== null && mostRecentGap !== null));
	if (!continuityConsistent) {
		throw new Error('Reliability continuity is inconsistent with retained minute buckets.');
	}
	if (gapRunCount === 0
		&& (missingRounds !== 0
			|| currentRecordedRunRounds !== records.length
			|| longestRecordedRunRounds !== records.length)) {
		throw new Error('Reliability continuous window summary is inconsistent.');
	}
	if (longestGap !== null && mostRecentGap !== null
		&& longestGap.missingRounds < mostRecentGap.missingRounds) {
		throw new Error('Reliability longest-gap summary is inconsistent.');
	}

	return {
		recordedRounds: records.length,
		expectedRounds,
		missingRounds,
		continuity: {
			...emptyContinuity,
			gapRunCount,
			singleBucketGapRuns,
			multiBucketGapRuns,
			longestRecordedRunRounds,
			trailingRecordedRunRounds: currentRecordedRunRounds,
			longestGap,
			mostRecentGap,
		},
	};
}

function historicalReliability(
	records: readonly MarketLearningRoundReplayRecord[],
	replay: MarketQualityReplayResultV2,
): MarketHistoricalReliability {
	if (replay.rounds.length !== records.length || replay.totals.inputRounds !== records.length) {
		throw new Error('Reliability replay did not return one result for every retained round.');
	}
	const evaluatedRounds = replay.totals.evaluatedRounds;
	const replayUnavailableRounds = replay.totals.inputRounds - evaluatedRounds;
	const capture = historicalCapture(records);

	const sourceCounts = new Map<MarketSourceKey, MarketHistoricalReliabilitySource>(
		MARKET_SOURCE_SPECS.map((source) => [source.key, {
			key: source.key,
			venue: source.venue,
			pair: source.pair,
			availableRounds: 0,
			unavailableRounds: 0,
			acceptedRounds: 0,
			rejectedRounds: 0,
		}] as [MarketSourceKey, MarketHistoricalReliabilitySource]),
	);
	let strictAvailableRounds = 0;
	let fullCoverageRounds = 0;
	let partialCoverageRounds = 0;
	let zeroCoverageRounds = 0;

	for (const round of replay.rounds) {
		if (round.status === 'unavailable') continue;
		if (round.sources.length !== MARKET_SOURCE_SPECS.length
			|| round.sources.some((decision, index) => decision.key !== MARKET_SOURCE_SPECS[index]!.key)) {
			throw new Error('Reliability replay source catalog is not canonical.');
		}
		const accepted = new Map(round.sources.map((source) => [source.key, source.v1Accepted] as const));
		const hyperliquidAccepted = accepted.get('hyperliquid-tbc-usdc') === true
			&& accepted.get('kraken-usdc-usdt') === true;
		const coverageWeight = (hyperliquidAccepted ? marketCompositeWeight('hyperliquid-tbc-usdc') : 0)
			+ (accepted.get('lbank-tbc-usdt') === true ? marketCompositeWeight('lbank-tbc-usdt') : 0)
			+ (accepted.get('mexc-tbc-usdt') === true ? marketCompositeWeight('mexc-tbc-usdt') : 0);
		if (Math.abs(coverageWeight - 1) < 1e-12) fullCoverageRounds += 1;
		else if (coverageWeight === 0) zeroCoverageRounds += 1;
		else partialCoverageRounds += 1;
		if (round.sources.every((source) => source.v1Accepted)) strictAvailableRounds += 1;

		for (const decision of round.sources) {
			const counts = sourceCounts.get(decision.key)!;
			const unavailable = decision.v1RejectionCodes.includes('unavailable');
			if (unavailable) counts.unavailableRounds += 1;
			else counts.availableRounds += 1;
			if (decision.v1Accepted) counts.acceptedRounds += 1;
			else counts.rejectedRounds += 1;
		}
	}

	return {
		basis: 'recomputed-active-v1-decisions',
		evaluatedRounds,
		replayUnavailableRounds,
		capture,
		strict: {
			availableRounds: strictAvailableRounds,
			suspendedRounds: evaluatedRounds - strictAvailableRounds,
		},
		coverage: {
			fullRounds: fullCoverageRounds,
			partialRounds: partialCoverageRounds,
			zeroRounds: zeroCoverageRounds,
		},
		sources: MARKET_SOURCE_SPECS.map((source) => sourceCounts.get(source.key)!),
	};
}

@Injectable()
export class MarketCalibrationEvidenceService {
	private readonly runtime: MarketCalibrationEvidenceRuntime;
	private cached: { expiresAt: number; value: MarketCalibrationEvidence } | null = null;
	private inFlight: Promise<MarketCalibrationEvidence> | null = null;

	constructor(
		@Inject(MarketLearningRoundsRepository)
		private readonly rounds: Pick<MarketLearningRoundsRepository, 'listRecentCalibrationRounds'>,
		@Optional() @Inject(MARKET_CALIBRATION_EVIDENCE_RUNTIME) runtime?: MarketCalibrationEvidenceRuntime,
	) {
		this.runtime = runtime ?? SYSTEM_RUNTIME;
	}

	getEvidence(): Promise<MarketCalibrationEvidence> {
		const now = this.runtime.now();
		if (this.cached && now < this.cached.expiresAt) return Promise.resolve(this.cached.value);
		if (this.inFlight) return this.inFlight;
		const request = this.buildEvidence().then((value) => {
			this.cached = {
				expiresAt: this.runtime.now() + MARKET_CALIBRATION_EVIDENCE_CACHE_MS,
				value,
			};
			return value;
		});
		this.inFlight = request;
		void request.then(
			() => { if (this.inFlight === request) this.inFlight = null; },
			() => { if (this.inFlight === request) this.inFlight = null; },
		);
		return request;
	}

	private async buildEvidence(): Promise<MarketCalibrationEvidence> {
		const records = await this.rounds.listRecentCalibrationRounds(MARKET_CALIBRATION_EVIDENCE_ROUND_LIMIT);
		let previous: ValidatedStoredRecordOrder | null = null;
		for (const record of records) previous = assertStoredRecord(record, previous);

		const replay = replayMarketQualityV2(records.map((record) => ({
			roundId: record.roundId,
			snapshot: record.snapshot,
		})), { includeRoundDetails: true });
		if (replay.schemaVersion !== MARKET_QUALITY_REPLAY_V2_SCHEMA_VERSION
			|| replay.thresholdSelection !== 'none'
			|| replay.activePolicyVersion !== MARKET_QUALITY_POLICY.version
			|| replay.replayPolicyVersion !== MARKET_QUALITY_POLICY_V2.version) {
			throw new Error('Calibration evidence replay returned an unsupported policy contract.');
		}

		const first = records.at(0) ?? null;
		const last = records.at(-1) ?? null;
		return {
			schemaVersion: MARKET_CALIBRATION_EVIDENCE_SCHEMA_VERSION,
			purpose: 'descriptive-historical-threshold-evidence',
			status: 'not-calibrated',
			thresholdSelection: 'none',
			automaticThresholdSelection: false,
			activePolicyChanged: false,
			activePolicyVersion: replay.activePolicyVersion,
			replayPolicyVersion: replay.replayPolicyVersion,
			window: {
				maxRounds: MARKET_CALIBRATION_EVIDENCE_ROUND_LIMIT,
				firstRoundId: first?.roundId ?? null,
				throughRoundId: last?.roundId ?? null,
				firstGeneratedAt: first?.generatedAt ?? null,
				lastGeneratedAt: last?.generatedAt ?? null,
				inputRounds: replay.totals.inputRounds,
				evaluatedRounds: replay.totals.evaluatedRounds,
				unavailableRounds: replay.totals.inputRounds - replay.totals.evaluatedRounds,
			},
			reliability: historicalReliability(records, replay),
			metrics: replay.metrics.map((metric) => {
				const source = marketSourceSpec(metric.key);
				return {
					key: metric.key,
					venue: source.venue,
					pair: source.pair,
					metric: metric.metric,
					unit: metric.unit,
					scaleDecimals: metric.scaleDecimals,
					currentLimit: { ...metric.replayPolicyThreshold },
					sampleCount: metric.sampleCount,
					missingSampleCount: metric.missingSampleCount,
					belowLimitCount: metric.belowMinimumCount,
					aboveLimitCount: metric.aboveMaximumCount,
					p50: metric.nearestRank.p50,
					p95: metric.nearestRank.p95,
					p99: metric.nearestRank.p99,
					max: metric.nearestRank.max,
				};
			}),
			limitations: [...CALIBRATION_LIMITATIONS],
		};
	}
}
