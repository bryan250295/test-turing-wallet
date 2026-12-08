import { Inject, Injectable, Optional } from '@nestjs/common';
import {
	MARKET_QUALITY_POLICY,
	marketSourceSpec,
	type MarketSourceKey,
} from '../../../shared/src/config/market';
import {
	MARKET_QUALITY_REPLAY_V2_SCHEMA_VERSION,
	replayMarketQualityV2,
	type MarketQualityReplayMetricNameV2,
} from './market-quality-replay-v2';
import { MARKET_QUALITY_POLICY_V2 } from './market-quality-v2';
import {
	MARKET_CALIBRATION_EVIDENCE_ROUND_LIMIT,
	MarketLearningRoundsRepository,
	type MarketLearningRoundReplayRecord,
} from './market-rounds.repository';

export const MARKET_CALIBRATION_EVIDENCE_SCHEMA_VERSION = 'market-calibration-evidence-v1' as const;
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
	'This evidence is unsigned and is not a production price proof for trading, borrowing or liquidation.',
] as const;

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
	metrics: MarketCalibrationEvidenceMetric[];
	limitations: string[];
}

interface ValidatedStoredRecordOrder {
	roundId: bigint;
	generatedAtMs: number;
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
	return { roundId, generatedAtMs: generatedAt };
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
		})));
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
