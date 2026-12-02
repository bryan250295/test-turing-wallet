import {
	MARKET_QUALITY_POLICY,
	MARKET_QUALITY_REJECTION_CODES,
	MARKET_SOURCE_SPECS,
	marketSourceSpec,
	type MarketQualityRejectionCode,
	type MarketSourceKey,
} from '../../../shared/src/config/market';
import type { TbcMarketSnapshot } from './market.service';
import { assessMarketQuality, type MarketQualityCandidate, type MarketSourceQuality } from './market-quality';
import { adaptMarketQualityCandidateV2 } from './market-quality-shadow-v2';
import {
	MARKET_QUALITY_POLICY_V2,
	assessMarketQualityV2,
	parseCanonicalFixed12V2,
	type MarketSourceQualityV2,
} from './market-quality-v2';

export const MARKET_QUALITY_REPLAY_V2_SCHEMA_VERSION = 'market-quality-replay-v2' as const;

export interface MarketQualityReplayInputRoundV2 {
	roundId: string;
	snapshot: TbcMarketSnapshot;
}

export interface MarketQualityReplayOptionsV2 {
	/** Per-round evidence is optional because a 30-day replay can be large. */
	includeRoundDetails?: boolean;
}

export type MarketQualityReplayUnavailableReasonV2 =
	| 'invalid-evaluation-time'
	| 'invalid-source-catalog'
	| 'candidate-adaptation-failed'
	| 'fixed-point-assessment-failed'
	| 'invalid-v1-result'
	| 'stored-v1-integrity-mismatch';

export type MarketQualityReplayMetricNameV2 =
	| 'sourceAgeMs'
	| 'receiptLagMs'
	| 'observationSkewMs'
	| 'spreadBps'
	| 'deviationFromMedianBps'
	| 'stablecoinPegDeviationBps';

export interface MarketQualityReplaySourceDecisionV2 {
	key: MarketSourceKey;
	v1Accepted: boolean;
	v1RejectionCodes: MarketQualityRejectionCode[];
	v2Accepted: boolean;
	v2RejectionCodes: MarketQualityRejectionCode[];
}

export interface MarketQualityReplayTransitionV2 extends MarketQualityReplaySourceDecisionV2 {
	count: number;
}

export interface MarketQualityReplayMetricSummaryV2 {
	key: MarketSourceKey;
	metric: MarketQualityReplayMetricNameV2;
	unit: 'milliseconds' | 'basis-points';
	scaleDecimals: 0 | 12;
	replayPolicyThreshold: {
		minimumInclusive: string | null;
		maximumInclusive: string;
	};
	inputRoundCount: number;
	evaluatedRoundCount: number;
	replayUnavailableRoundCount: number;
	sampleCount: number;
	/** Missing metric values among evaluated rounds only. */
	missingSampleCount: number;
	belowMinimumCount: number;
	aboveMaximumCount: number;
	nearestRank: {
		p50: string | null;
		p95: string | null;
		p99: string | null;
		max: string | null;
	};
}

export interface MarketQualityReplayUnavailableRoundV2 {
	roundId: string;
	generatedAt: string;
	reason: MarketQualityReplayUnavailableReasonV2;
	sourceKey: MarketSourceKey | null;
}

export type MarketQualityReplayRoundDetailV2 =
	| {
		roundId: string;
		generatedAt: string;
		status: 'evaluated';
		matches: boolean;
		sources: MarketQualityReplaySourceDecisionV2[];
	}
	| {
		roundId: string;
		generatedAt: string;
		status: 'unavailable';
		reason: MarketQualityReplayUnavailableReasonV2;
		sourceKey: MarketSourceKey | null;
	};

export interface MarketQualityReplayResultV2 {
	schemaVersion: typeof MARKET_QUALITY_REPLAY_V2_SCHEMA_VERSION;
	mode: 'read-only-shadow';
	activePolicyVersion: typeof MARKET_QUALITY_POLICY.version;
	replayPolicyVersion: typeof MARKET_QUALITY_POLICY_V2.version;
	evaluationTimeBasis: 'snapshot.generatedAt';
	comparisonBasis: 'recomputed-v1-vs-recomputed-v2-after-stored-v1-integrity-check';
	thresholdSelection: 'none';
	metricEvidence: {
		basis: 'recomputed-v2-post-gate';
		interpretation: 'descriptive-replay-evidence';
		limitations: [
			'unavailable-source-values-are-censored',
			'derived-metrics-are-conditionally-observed',
			'future-lead-distribution-is-not-summarized',
			'replay-unavailable-rounds-are-separated-from-source-missing-values',
		];
	};
	totals: {
		inputRounds: number;
		evaluatedRounds: number;
		matchedRounds: number;
		mismatchedRounds: number;
		acceptanceMismatchRounds: number;
		rejectionCodeOnlyMismatchRounds: number;
		adapterUnavailableRounds: number;
		storedV1IntegrityUnavailableRounds: number;
		otherUnavailableRounds: number;
	};
	unavailableRounds: MarketQualityReplayUnavailableRoundV2[];
	transitions: MarketQualityReplayTransitionV2[];
	metrics: MarketQualityReplayMetricSummaryV2[];
	rounds: MarketQualityReplayRoundDetailV2[];
}

interface MetricDefinition {
	metric: MarketQualityReplayMetricNameV2;
	unit: MarketQualityReplayMetricSummaryV2['unit'];
	scaleDecimals: MarketQualityReplayMetricSummaryV2['scaleDecimals'];
	minimumUnits: bigint | null;
	maximumUnits: bigint;
	rejectionCode: MarketQualityRejectionCode;
	value: (quality: MarketSourceQualityV2) => string | null;
}

interface MetricSample {
	value: string;
	units: bigint;
	belowMinimum: boolean;
	aboveMaximum: boolean;
}

interface MetricAccumulator {
	definition: MetricDefinition;
	samples: MetricSample[];
}

const FIXED_SCALE = 10n ** BigInt(MARKET_QUALITY_POLICY_V2.priceDecimals);
const REJECTION_INDEX = new Map(MARKET_QUALITY_REJECTION_CODES.map((code, index) => [code, index] as const));
const SOURCE_INDEX = new Map(MARKET_SOURCE_SPECS.map((source, index) => [source.key, index] as const));

function fixedUnits(value: bigint) {
	return value * FIXED_SCALE;
}

function formatScaledUnits(value: bigint, decimals: 0 | 12) {
	if (decimals === 0) return value.toString(10);
	const negative = value < 0n;
	const absolute = negative ? -value : value;
	const whole = absolute / FIXED_SCALE;
	const fraction = (absolute % FIXED_SCALE).toString(10).padStart(12, '0');
	return `${negative ? '-' : ''}${whole}.${fraction}`;
}

function metricDefinitions(key: MarketSourceKey): MetricDefinition[] {
	const role = marketSourceSpec(key).role;
	const spreadLimit = role === 'conversion'
		? MARKET_QUALITY_POLICY_V2.maxConversionSpreadBps
		: MARKET_QUALITY_POLICY_V2.maxTbcSpreadBps;
	const common: MetricDefinition[] = [
		{
			metric: 'sourceAgeMs', unit: 'milliseconds', scaleDecimals: 0,
			minimumUnits: 0n, maximumUnits: MARKET_QUALITY_POLICY_V2.maxSourceAgeMs,
			rejectionCode: 'stale-source', value: (quality) => quality.sourceAgeMs,
		},
		{
			metric: 'receiptLagMs', unit: 'milliseconds', scaleDecimals: 0,
			minimumUnits: -MARKET_QUALITY_POLICY_V2.maxFutureSkewMs,
			maximumUnits: MARKET_QUALITY_POLICY_V2.maxReceiptLagMs,
			rejectionCode: 'receipt-lag', value: (quality) => quality.receiptLagMs,
		},
		{
			metric: 'spreadBps', unit: 'basis-points', scaleDecimals: 12,
			minimumUnits: 0n, maximumUnits: fixedUnits(spreadLimit),
			rejectionCode: 'wide-spread', value: (quality) => quality.spreadBps,
		},
	];
	if (role === 'tbc-market') {
		return [
			...common.slice(0, 2),
			{
				metric: 'observationSkewMs', unit: 'milliseconds', scaleDecimals: 0,
				minimumUnits: 0n, maximumUnits: MARKET_QUALITY_POLICY_V2.maxObservationSkewMs,
				rejectionCode: 'observation-skew', value: (quality) => quality.observationSkewMs,
			},
			common[2],
			{
				metric: 'deviationFromMedianBps', unit: 'basis-points', scaleDecimals: 12,
				minimumUnits: 0n, maximumUnits: fixedUnits(MARKET_QUALITY_POLICY_V2.maxTbcDeviationBps),
				rejectionCode: 'tbc-deviation', value: (quality) => quality.deviationFromMedianBps,
			},
		];
	}
	return [
		...common,
		{
			metric: 'stablecoinPegDeviationBps', unit: 'basis-points', scaleDecimals: 12,
			minimumUnits: 0n, maximumUnits: fixedUnits(MARKET_QUALITY_POLICY_V2.maxStablecoinPegDeviationBps),
			rejectionCode: 'stablecoin-depeg', value: (quality) => quality.stablecoinPegDeviationBps,
		},
	];
}

function candidate(source: TbcMarketSnapshot['sources'][number]): MarketQualityCandidate {
	return {
		key: source.key,
		status: source.status,
		bid: source.bid,
		ask: source.ask,
		midpoint: source.midpoint,
		observedAt: source.observedAt,
		receivedAt: source.receivedAt,
	};
}

function canonicalRejectionCodes(quality: MarketSourceQuality) {
	if (typeof quality.accepted !== 'boolean' || !Array.isArray(quality.rejectionReasons)) {
		throw new Error('Recorded v1 quality is invalid.');
	}
	const unique = new Set<MarketQualityRejectionCode>();
	for (const reason of quality.rejectionReasons) {
		if (!reason || !REJECTION_INDEX.has(reason.code)) throw new Error('Recorded v1 rejection code is invalid.');
		unique.add(reason.code);
	}
	const codes = [...unique].sort((left, right) => REJECTION_INDEX.get(left)! - REJECTION_INDEX.get(right)!);
	if (quality.accepted !== (codes.length === 0)) throw new Error('Recorded v1 acceptance is inconsistent with its rejection codes.');
	return codes;
}

const V1_QUALITY_METRIC_FIELDS = [
	'spreadBps',
	'sourceAgeMs',
	'receiptLagMs',
	'observationSkewMs',
	'deviationFromMedianBps',
	'stablecoinPegDeviationBps',
] as const satisfies readonly (keyof MarketSourceQuality)[];

function sameStoredV1Quality(stored: MarketSourceQuality, recomputed: MarketSourceQuality) {
	if (!stored || typeof stored !== 'object' || stored.accepted !== recomputed.accepted) return false;
	if (!V1_QUALITY_METRIC_FIELDS.every((field) => Object.is(stored[field], recomputed[field]))) return false;
	if (!Array.isArray(stored.rejectionReasons)
		|| stored.rejectionReasons.length !== recomputed.rejectionReasons.length) return false;
	return stored.rejectionReasons.every((reason, index) => {
		const expected = recomputed.rejectionReasons[index];
		return expected !== undefined && reason !== null && typeof reason === 'object'
			&& reason.code === expected.code
			&& reason.message === expected.message;
	});
}

function canonicalTimestampMs(value: string) {
	const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})\.(\d{3,9})Z$/.exec(value);
	if (!match) return null;
	// Quality policies operate on integer epoch milliseconds. Exchange payloads may
	// preserve micro/nanosecond text, so make the precision loss explicit instead of
	// depending on a runtime's permissive Date.parse handling.
	const normalized = `${match[1]}.${match[2]!.slice(0, 3)}Z`;
	const parsed = Date.parse(normalized);
	return Number.isSafeInteger(parsed) && parsed >= 0 && new Date(parsed).toISOString() === normalized
		? parsed
		: null;
}

function parseMetricUnits(definition: MetricDefinition, value: string) {
	if (definition.scaleDecimals === 0) {
		if (!/^-?(?:0|[1-9]\d*)$/.test(value)) throw new Error('Replay millisecond metric is not canonical.');
		return BigInt(value);
	}
	return parseCanonicalFixed12V2(value, `Replay ${definition.metric}`);
}

function addMetricSample(accumulator: MetricAccumulator, quality: MarketSourceQualityV2) {
	const value = accumulator.definition.value(quality);
	if (value === null) return;
	const units = parseMetricUnits(accumulator.definition, value);
	const minimum = accumulator.definition.minimumUnits;
	const exactRejection = quality.rejectionCodes.includes(accumulator.definition.rejectionCode);
	accumulator.samples.push({
		value,
		units,
		belowMinimum: minimum !== null && units < minimum,
		// For fixed-point ratios the rejection code preserves the exact raw
		// cross-product decision even if its 12-decimal display rounds to a limit.
		aboveMaximum: units > accumulator.definition.maximumUnits
			|| accumulator.definition.scaleDecimals === 12 && exactRejection,
	});
}

function nearestRank(samples: readonly MetricSample[], percentile: 50 | 95 | 99) {
	if (samples.length === 0) return null;
	const rank = Math.floor((percentile * samples.length + 99) / 100);
	return samples[rank - 1]!.value;
}

function metricSummary(
	key: MarketSourceKey,
	accumulator: MetricAccumulator,
	inputRounds: number,
	evaluatedRounds: number,
): MarketQualityReplayMetricSummaryV2 {
	const samples = [...accumulator.samples].sort((left, right) => left.units < right.units ? -1 : left.units > right.units ? 1 : 0);
	const definition = accumulator.definition;
	return {
		key,
		metric: definition.metric,
		unit: definition.unit,
		scaleDecimals: definition.scaleDecimals,
		replayPolicyThreshold: {
			minimumInclusive: definition.minimumUnits === null
				? null
				: formatScaledUnits(definition.minimumUnits, definition.scaleDecimals),
			maximumInclusive: formatScaledUnits(definition.maximumUnits, definition.scaleDecimals),
		},
		inputRoundCount: inputRounds,
		evaluatedRoundCount: evaluatedRounds,
		replayUnavailableRoundCount: inputRounds - evaluatedRounds,
		sampleCount: samples.length,
		missingSampleCount: evaluatedRounds - samples.length,
		belowMinimumCount: samples.filter((sample) => sample.belowMinimum).length,
		aboveMaximumCount: samples.filter((sample) => sample.aboveMaximum).length,
		nearestRank: {
			p50: nearestRank(samples, 50),
			p95: nearestRank(samples, 95),
			p99: nearestRank(samples, 99),
			max: samples.at(-1)?.value ?? null,
		},
	};
}

function compareCodeArrays(left: readonly MarketQualityRejectionCode[], right: readonly MarketQualityRejectionCode[]) {
	for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
		const difference = REJECTION_INDEX.get(left[index]!)! - REJECTION_INDEX.get(right[index]!)!;
		if (difference !== 0) return difference;
	}
	return left.length - right.length;
}

function sameCodes(left: readonly MarketQualityRejectionCode[], right: readonly MarketQualityRejectionCode[]) {
	return left.length === right.length && left.every((code, index) => code === right[index]);
}

function transitionKey(source: MarketQualityReplaySourceDecisionV2) {
	return [
		source.key,
		source.v1Accepted ? '1' : '0', source.v1RejectionCodes.join(','),
		source.v2Accepted ? '1' : '0', source.v2RejectionCodes.join(','),
	].join('|');
}

function compareTransitions(left: MarketQualityReplayTransitionV2, right: MarketQualityReplayTransitionV2) {
	const sourceDifference = SOURCE_INDEX.get(left.key)! - SOURCE_INDEX.get(right.key)!;
	if (sourceDifference !== 0) return sourceDifference;
	if (left.v1Accepted !== right.v1Accepted) return left.v1Accepted ? -1 : 1;
	const v1CodeDifference = compareCodeArrays(left.v1RejectionCodes, right.v1RejectionCodes);
	if (v1CodeDifference !== 0) return v1CodeDifference;
	if (left.v2Accepted !== right.v2Accepted) return left.v2Accepted ? -1 : 1;
	return compareCodeArrays(left.v2RejectionCodes, right.v2RejectionCodes);
}

function compareRoundIds(left: string, right: string) {
	const decimal = /^(?:0|[1-9]\d*)$/;
	if (decimal.test(left) && decimal.test(right)) {
		if (left.length !== right.length) return left.length - right.length;
	}
	return left < right ? -1 : left > right ? 1 : 0;
}

function matchesActiveV1Policy(value: unknown) {
	if (!value || typeof value !== 'object') return false;
	const candidate = value as Record<string, unknown>;
	const expected = MARKET_QUALITY_POLICY as unknown as Record<string, unknown>;
	const keys = Object.keys(expected);
	return Object.keys(candidate).length === keys.length
		&& keys.every((key) => candidate[key] === expected[key]);
}

function hasExactV1Catalog(snapshot: TbcMarketSnapshot) {
	if (!matchesActiveV1Policy(snapshot.qualityPolicy) || snapshot.sources.length !== MARKET_SOURCE_SPECS.length) return false;
	const sourceByKey = new Map(snapshot.sources.map((source) => [source.key, source] as const));
	if (sourceByKey.size !== MARKET_SOURCE_SPECS.length) return false;
	return MARKET_SOURCE_SPECS.every((spec) => {
		const source = sourceByKey.get(spec.key);
		return source !== undefined
			&& source.venue === spec.venue
			&& source.pair === spec.pair
			&& source.role === spec.role
			&& source.weight === spec.weight;
	});
}

/**
 * Replay frozen learning-round snapshots through deterministic v1 and v2
 * Quality Gates without reading a clock, database or network. Stored v1 output
 * is checked first as historical-integrity evidence; only then are recomputed
 * v1 and v2 results compared. The output is descriptive replay evidence, not a
 * threshold selection, policy activation or schema migration.
 */
export function replayMarketQualityV2(
	rounds: readonly MarketQualityReplayInputRoundV2[],
	options: MarketQualityReplayOptionsV2 = {},
): MarketQualityReplayResultV2 {
	for (const round of rounds) {
		if (!/^[1-9]\d*$/.test(round.roundId)) {
			throw new Error('Replay round IDs must be canonical positive decimal integers.');
		}
	}
	const orderedRounds = [...rounds].sort((left, right) => compareRoundIds(left.roundId, right.roundId));
	const seenRoundIds = new Set<string>();
	for (const round of orderedRounds) {
		if (!round.roundId || seenRoundIds.has(round.roundId)) throw new Error('Replay round IDs must be non-empty and unique.');
		seenRoundIds.add(round.roundId);
	}

	const metricAccumulators = new Map<string, MetricAccumulator>();
	for (const spec of MARKET_SOURCE_SPECS) {
		for (const definition of metricDefinitions(spec.key)) {
			metricAccumulators.set(`${spec.key}:${definition.metric}`, { definition, samples: [] });
		}
	}
	const transitionCounts = new Map<string, MarketQualityReplayTransitionV2>();
	const unavailableRounds: MarketQualityReplayUnavailableRoundV2[] = [];
	const roundDetails: MarketQualityReplayRoundDetailV2[] = [];
	let evaluatedRounds = 0;
	let matchedRounds = 0;
	let acceptanceMismatchRounds = 0;
	let rejectionCodeOnlyMismatchRounds = 0;
	let adapterUnavailableRounds = 0;
	let storedV1IntegrityUnavailableRounds = 0;

	const unavailable = (
		round: MarketQualityReplayInputRoundV2,
		reason: MarketQualityReplayUnavailableReasonV2,
		sourceKey: MarketSourceKey | null = null,
	) => {
		const entry = { roundId: round.roundId, generatedAt: round.snapshot.generatedAt, reason, sourceKey };
		unavailableRounds.push(entry);
		if (reason === 'candidate-adaptation-failed') adapterUnavailableRounds += 1;
		if (reason === 'stored-v1-integrity-mismatch') storedV1IntegrityUnavailableRounds += 1;
		if (options.includeRoundDetails) roundDetails.push({ ...entry, status: 'unavailable' });
	};

	for (const round of orderedRounds) {
		const generatedAtMs = canonicalTimestampMs(round.snapshot.generatedAt);
		if (generatedAtMs === null) {
			unavailable(round, 'invalid-evaluation-time');
			continue;
		}
		if (!hasExactV1Catalog(round.snapshot)) {
			unavailable(round, 'invalid-source-catalog');
			continue;
		}
		const sourceByKey = new Map(round.snapshot.sources.map((source) => [source.key, source] as const));
		const v1Candidates = MARKET_SOURCE_SPECS.map((spec) => candidate(sourceByKey.get(spec.key)!));
		const invalidTimestampSource = MARKET_SOURCE_SPECS.find((spec) => {
			const source = sourceByKey.get(spec.key)!;
			return [source.observedAt, source.receivedAt].some((value) => value !== null && canonicalTimestampMs(value) === null);
		});
		if (invalidTimestampSource) {
			unavailable(round, 'candidate-adaptation-failed', invalidTimestampSource.key);
			continue;
		}

		const adapted = [];
		let adaptationFailure: MarketSourceKey | null = null;
		for (const spec of MARKET_SOURCE_SPECS) {
			try {
				adapted.push(adaptMarketQualityCandidateV2(candidate(sourceByKey.get(spec.key)!)));
			} catch {
				adaptationFailure = spec.key;
				break;
			}
		}
		if (adaptationFailure !== null) {
			unavailable(round, 'candidate-adaptation-failed', adaptationFailure);
			continue;
		}

		let v2: ReturnType<typeof assessMarketQualityV2>;
		try {
			v2 = assessMarketQualityV2(adapted, BigInt(generatedAtMs));
		} catch {
			unavailable(round, 'fixed-point-assessment-failed');
			continue;
		}
		const v2ByKey = new Map(v2.sources.map((source) => [source.key, source] as const));
		let v1: ReturnType<typeof assessMarketQuality>;
		try {
			v1 = assessMarketQuality(v1Candidates, generatedAtMs);
		} catch {
			unavailable(round, 'invalid-v1-result');
			continue;
		}
		const decisions: MarketQualityReplaySourceDecisionV2[] = [];
		let invalidV1 = false;
		let integrityFailure: MarketSourceKey | null = null;
		for (const spec of MARKET_SOURCE_SPECS) {
			const source = sourceByKey.get(spec.key)!;
			const sourceV2 = v2ByKey.get(spec.key)!;
			try {
				const recomputedV1 = v1.get(spec.key);
				if (!recomputedV1) throw new Error('Recomputed v1 result is incomplete.');
				if (!sameStoredV1Quality(source.quality, recomputedV1)) {
					integrityFailure = spec.key;
					break;
				}
				const recomputedCodes = canonicalRejectionCodes(recomputedV1);
				decisions.push({
					key: spec.key,
					v1Accepted: recomputedV1.accepted,
					v1RejectionCodes: recomputedCodes,
					v2Accepted: sourceV2.accepted,
					v2RejectionCodes: [...sourceV2.rejectionCodes],
				});
			} catch {
				invalidV1 = true;
				break;
			}
		}
		if (invalidV1) {
			unavailable(round, 'invalid-v1-result');
			continue;
		}
		if (integrityFailure !== null) {
			unavailable(round, 'stored-v1-integrity-mismatch', integrityFailure);
			continue;
		}

		evaluatedRounds += 1;
		const acceptanceMatches = decisions.every((decision) => decision.v1Accepted === decision.v2Accepted);
		const rejectionCodesMatch = decisions.every((decision) => sameCodes(decision.v1RejectionCodes, decision.v2RejectionCodes));
		const matches = acceptanceMatches && rejectionCodesMatch;
		if (matches) matchedRounds += 1;
		else if (!acceptanceMatches) acceptanceMismatchRounds += 1;
		else rejectionCodeOnlyMismatchRounds += 1;
		for (const decision of decisions) {
			const key = transitionKey(decision);
			const existing = transitionCounts.get(key);
			if (existing) existing.count += 1;
			else transitionCounts.set(key, { ...decision, count: 1 });
		}
		for (const sourceV2 of v2.sources) {
			for (const definition of metricDefinitions(sourceV2.key)) {
				addMetricSample(metricAccumulators.get(`${sourceV2.key}:${definition.metric}`)!, sourceV2);
			}
		}
		if (options.includeRoundDetails) {
			roundDetails.push({
				roundId: round.roundId,
				generatedAt: round.snapshot.generatedAt,
				status: 'evaluated',
				matches,
				sources: decisions,
			});
		}
	}

	const metrics: MarketQualityReplayMetricSummaryV2[] = [];
	for (const spec of MARKET_SOURCE_SPECS) {
		for (const definition of metricDefinitions(spec.key)) {
			metrics.push(metricSummary(
				spec.key,
				metricAccumulators.get(`${spec.key}:${definition.metric}`)!,
				rounds.length,
				evaluatedRounds,
			));
		}
	}

	return {
		schemaVersion: MARKET_QUALITY_REPLAY_V2_SCHEMA_VERSION,
		mode: 'read-only-shadow',
		activePolicyVersion: MARKET_QUALITY_POLICY.version,
		replayPolicyVersion: MARKET_QUALITY_POLICY_V2.version,
		evaluationTimeBasis: 'snapshot.generatedAt',
		comparisonBasis: 'recomputed-v1-vs-recomputed-v2-after-stored-v1-integrity-check',
		thresholdSelection: 'none',
		metricEvidence: {
			basis: 'recomputed-v2-post-gate',
			interpretation: 'descriptive-replay-evidence',
			limitations: [
				'unavailable-source-values-are-censored',
				'derived-metrics-are-conditionally-observed',
				'future-lead-distribution-is-not-summarized',
				'replay-unavailable-rounds-are-separated-from-source-missing-values',
			],
		},
		totals: {
			inputRounds: rounds.length,
			evaluatedRounds,
			matchedRounds,
			mismatchedRounds: evaluatedRounds - matchedRounds,
			acceptanceMismatchRounds,
			rejectionCodeOnlyMismatchRounds,
			adapterUnavailableRounds,
			storedV1IntegrityUnavailableRounds,
			otherUnavailableRounds: unavailableRounds.length - adapterUnavailableRounds - storedV1IntegrityUnavailableRounds,
		},
		unavailableRounds,
		transitions: [...transitionCounts.values()].sort(compareTransitions),
		metrics,
		rounds: roundDetails,
	};
}
