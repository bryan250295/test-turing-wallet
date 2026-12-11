import {
	MARKET_QUALITY_POLICY,
	MARKET_SOURCE_SPECS,
	type MarketSourceKey,
	type MarketVenue,
} from '../../../shared/src/config/market';
import { backendData } from './backendClient';

export const MARKET_CALIBRATION_EVIDENCE_SCHEMA_VERSION = 'market-calibration-evidence-v3' as const;
export const MARKET_CALIBRATION_EVIDENCE_MAX_ROUNDS = 1_440 as const;
export const MARKET_CALIBRATION_REPLAY_POLICY_VERSION = 'learning-fixed-point-v2' as const;

export const MARKET_CALIBRATION_METRICS = [
	'sourceAgeMs',
	'receiptLagMs',
	'observationSkewMs',
	'spreadBps',
	'deviationFromMedianBps',
	'stablecoinPegDeviationBps',
] as const;

export type MarketCalibrationMetricName = typeof MARKET_CALIBRATION_METRICS[number];
export type MarketCalibrationMetricUnit = 'milliseconds' | 'basis-points';

export interface MarketCalibrationEvidenceMetric {
	key: MarketSourceKey;
	venue: MarketVenue;
	pair: string;
	metric: MarketCalibrationMetricName;
	unit: MarketCalibrationMetricUnit;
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

export interface MarketCalibrationEvidenceReliabilitySource {
	key: MarketSourceKey;
	venue: MarketVenue;
	pair: string;
	availableRounds: number;
	unavailableRounds: number;
	acceptedRounds: number;
	rejectedRounds: number;
}

export interface MarketCalibrationEvidenceGapRun {
	previousRecordedBucketStart: string;
	nextRecordedBucketStart: string;
	missingRounds: number;
}

export interface MarketCalibrationEvidenceContinuity {
	basis: 'retained-policy-eligible-minute-buckets';
	causeAttribution: 'unavailable-from-retained-rounds';
	gapRunCount: number;
	singleBucketGapRuns: number;
	multiBucketGapRuns: number;
	longestRecordedRunRounds: number;
	trailingRecordedRunRounds: number;
	longestGap: MarketCalibrationEvidenceGapRun | null;
	mostRecentGap: MarketCalibrationEvidenceGapRun | null;
}

export interface MarketCalibrationEvidenceReliability {
	basis: 'recomputed-active-v1-decisions';
	evaluatedRounds: number;
	replayUnavailableRounds: number;
	capture: {
		recordedRounds: number;
		expectedRounds: number;
		missingRounds: number;
		continuity: MarketCalibrationEvidenceContinuity;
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
	sources: MarketCalibrationEvidenceReliabilitySource[];
}

export interface MarketCalibrationEvidence {
	schemaVersion: typeof MARKET_CALIBRATION_EVIDENCE_SCHEMA_VERSION;
	purpose: 'descriptive-historical-threshold-evidence';
	status: 'not-calibrated';
	thresholdSelection: 'none';
	automaticThresholdSelection: false;
	activePolicyChanged: false;
	activePolicyVersion: typeof MARKET_QUALITY_POLICY.version;
	replayPolicyVersion: typeof MARKET_CALIBRATION_REPLAY_POLICY_VERSION;
	window: {
		maxRounds: typeof MARKET_CALIBRATION_EVIDENCE_MAX_ROUNDS;
		firstRoundId: string | null;
		throughRoundId: string | null;
		firstGeneratedAt: string | null;
		lastGeneratedAt: string | null;
		inputRounds: number;
		evaluatedRounds: number;
		unavailableRounds: number;
	};
	reliability: MarketCalibrationEvidenceReliability;
	metrics: MarketCalibrationEvidenceMetric[];
	limitations: string[];
}

interface FetchMarketCalibrationEvidenceOptions {
	signal?: AbortSignal;
}

interface MetricContract {
	readonly key: MarketSourceKey;
	readonly venue: MarketVenue;
	readonly pair: string;
	readonly metric: MarketCalibrationMetricName;
	readonly unit: MarketCalibrationMetricUnit;
	readonly scaleDecimals: 0 | 12;
	readonly currentLimit: {
		readonly minimumInclusive: string;
		readonly maximumInclusive: string;
	};
}

const REQUEST_TIMEOUT_MS = 12_000;
const ROUND_ID_PATTERN = /^[1-9]\d*$/;
const INTEGER_PATTERN = /^-?(?:0|[1-9]\d*)$/;
const FIXED_12_PATTERN = /^-?(?:0|[1-9]\d*)\.\d{12}$/;

function metricsForSource(source: typeof MARKET_SOURCE_SPECS[number]): MetricContract[] {
	const identity = { key: source.key, venue: source.venue, pair: source.pair };
	const common: MetricContract[] = [
		{
			...identity,
			metric: 'sourceAgeMs',
			unit: 'milliseconds',
			scaleDecimals: 0,
			currentLimit: { minimumInclusive: '0', maximumInclusive: '90000' },
		},
		{
			...identity,
			metric: 'receiptLagMs',
			unit: 'milliseconds',
			scaleDecimals: 0,
			currentLimit: { minimumInclusive: '-10000', maximumInclusive: '30000' },
		},
	];
	if (source.role === 'tbc-market') {
		return [
			...common,
			{
				...identity,
				metric: 'observationSkewMs',
				unit: 'milliseconds',
				scaleDecimals: 0,
				currentLimit: { minimumInclusive: '0', maximumInclusive: '30000' },
			},
			{
				...identity,
				metric: 'spreadBps',
				unit: 'basis-points',
				scaleDecimals: 12,
				currentLimit: { minimumInclusive: '0.000000000000', maximumInclusive: '100.000000000000' },
			},
			{
				...identity,
				metric: 'deviationFromMedianBps',
				unit: 'basis-points',
				scaleDecimals: 12,
				currentLimit: { minimumInclusive: '0.000000000000', maximumInclusive: '300.000000000000' },
			},
		];
	}
	return [
		...common,
		{
			...identity,
			metric: 'spreadBps',
			unit: 'basis-points',
			scaleDecimals: 12,
			currentLimit: { minimumInclusive: '0.000000000000', maximumInclusive: '50.000000000000' },
		},
		{
			...identity,
			metric: 'stablecoinPegDeviationBps',
			unit: 'basis-points',
			scaleDecimals: 12,
			currentLimit: { minimumInclusive: '0.000000000000', maximumInclusive: '300.000000000000' },
		},
	];
}

export const MARKET_CALIBRATION_METRIC_CATALOG: readonly MetricContract[] = Object.freeze(
	MARKET_SOURCE_SPECS.flatMap(metricsForSource).map((contract) => Object.freeze({
		...contract,
		currentLimit: Object.freeze({ ...contract.currentLimit }),
	})),
);

function object(value: unknown, message: string) {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(message);
	return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[], message: string) {
	const actual = Object.keys(value).sort();
	const expected = [...keys].sort();
	if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) throw new Error(message);
}

function text(value: unknown, message: string, maxLength = 512) {
	if (typeof value !== 'string' || !value.trim() || value.length > maxLength) throw new Error(message);
	return value;
}

function count(value: unknown, message: string, maximum: number = MARKET_CALIBRATION_EVIDENCE_MAX_ROUNDS) {
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > maximum) throw new Error(message);
	return value;
}

function optionalRoundId(value: unknown, message: string) {
	if (value === null) return null;
	const parsed = text(value, message, 64);
	if (!ROUND_ID_PATTERN.test(parsed)) throw new Error(message);
	return parsed;
}

function optionalDateTime(value: unknown, message: string) {
	if (value === null) return null;
	const parsed = text(value, message, 64);
	const milliseconds = Date.parse(parsed);
	if (!Number.isFinite(milliseconds) || new Date(milliseconds).toISOString() !== parsed) throw new Error(message);
	return parsed;
}

function minuteBucket(value: unknown, message: string) {
	const parsed = text(value, message, 64);
	const milliseconds = Date.parse(parsed);
	if (!Number.isSafeInteger(milliseconds)
		|| new Date(milliseconds).toISOString() !== parsed
		|| milliseconds % 60_000 !== 0) {
		throw new Error(message);
	}
	return parsed;
}

function fixedPoint(value: unknown, scaleDecimals: 0 | 12, message: string) {
	const parsed = text(value, message, 80);
	const pattern = scaleDecimals === 0 ? INTEGER_PATTERN : FIXED_12_PATTERN;
	if (!pattern.test(parsed) || parsed === '-0' || parsed === '-0.000000000000') throw new Error(message);
	return parsed;
}

function optionalFixedPoint(value: unknown, scaleDecimals: 0 | 12, message: string) {
	return value === null ? null : fixedPoint(value, scaleDecimals, message);
}

function units(value: string, scaleDecimals: 0 | 12) {
	if (scaleDecimals === 0) return BigInt(value);
	const negative = value.startsWith('-');
	const unsigned = negative ? value.slice(1) : value;
	const [whole, fraction] = unsigned.split('.') as [string, string];
	const result = BigInt(whole) * 1_000_000_000_000n + BigInt(fraction);
	return negative ? -result : result;
}

function parseMetric(
	value: unknown,
	contract: MetricContract,
	evaluatedRounds: number,
): MarketCalibrationEvidenceMetric {
	const candidate = object(value, 'Invalid calibration evidence metric.');
	exactKeys(candidate, [
		'key', 'venue', 'pair', 'metric', 'unit', 'scaleDecimals', 'currentLimit',
		'sampleCount', 'missingSampleCount', 'belowLimitCount', 'aboveLimitCount', 'p50', 'p95', 'p99', 'max',
	], 'Invalid calibration evidence metric fields.');
	if (candidate.key !== contract.key || candidate.venue !== contract.venue || candidate.pair !== contract.pair
		|| candidate.metric !== contract.metric || candidate.unit !== contract.unit
		|| candidate.scaleDecimals !== contract.scaleDecimals) {
		throw new Error('Calibration evidence metric catalog is not canonical.');
	}

	const currentLimit = object(candidate.currentLimit, 'Invalid calibration evidence current limit.');
	exactKeys(currentLimit, ['minimumInclusive', 'maximumInclusive'], 'Invalid calibration evidence current limit fields.');
	const minimumInclusive = optionalFixedPoint(
		currentLimit.minimumInclusive,
		contract.scaleDecimals,
		'Invalid calibration evidence minimum limit.',
	);
	const maximumInclusive = fixedPoint(
		currentLimit.maximumInclusive,
		contract.scaleDecimals,
		'Invalid calibration evidence maximum limit.',
	);
	if (minimumInclusive !== contract.currentLimit.minimumInclusive
		|| maximumInclusive !== contract.currentLimit.maximumInclusive) {
		throw new Error('Calibration evidence current limit does not match the fixed replay policy.');
	}
	const maximumUnits = units(maximumInclusive, contract.scaleDecimals);
	const minimumUnits = minimumInclusive === null ? null : units(minimumInclusive, contract.scaleDecimals);
	if (maximumUnits < 0n || (minimumUnits !== null && minimumUnits > maximumUnits)
		|| (contract.metric !== 'receiptLagMs' && minimumUnits !== null && minimumUnits < 0n)) {
		throw new Error('Inconsistent calibration evidence current limit.');
	}

	const sampleCount = count(candidate.sampleCount, 'Invalid calibration evidence sample count.');
	const missingSampleCount = count(candidate.missingSampleCount, 'Invalid calibration evidence missing count.');
	const belowLimitCount = count(candidate.belowLimitCount, 'Invalid calibration evidence below-limit count.');
	const aboveLimitCount = count(candidate.aboveLimitCount, 'Invalid calibration evidence above-limit count.');
	if (sampleCount + missingSampleCount !== evaluatedRounds
		|| belowLimitCount > sampleCount || aboveLimitCount > sampleCount
		|| belowLimitCount + aboveLimitCount > sampleCount
		|| (minimumInclusive === null && belowLimitCount !== 0)) {
		throw new Error('Inconsistent calibration evidence metric counts.');
	}

	const p50 = optionalFixedPoint(candidate.p50, contract.scaleDecimals, 'Invalid calibration evidence p50.');
	const p95 = optionalFixedPoint(candidate.p95, contract.scaleDecimals, 'Invalid calibration evidence p95.');
	const p99 = optionalFixedPoint(candidate.p99, contract.scaleDecimals, 'Invalid calibration evidence p99.');
	const max = optionalFixedPoint(candidate.max, contract.scaleDecimals, 'Invalid calibration evidence maximum observation.');
	const percentiles = [p50, p95, p99, max];
	if (sampleCount === 0 ? percentiles.some((entry) => entry !== null) : percentiles.some((entry) => entry === null)) {
		throw new Error('Inconsistent calibration evidence percentile availability.');
	}
	if (sampleCount > 0) {
		const percentileUnits = (percentiles as string[]).map((entry) => units(entry, contract.scaleDecimals));
		if (percentileUnits.some((entry, index) => index > 0 && percentileUnits[index - 1]! > entry)) {
			throw new Error('Calibration evidence percentiles are not monotonic.');
		}
		if (contract.metric !== 'receiptLagMs' && percentileUnits.some((entry) => entry < 0n)) {
			throw new Error('Calibration evidence metric cannot be negative.');
		}
		if (aboveLimitCount === 0 && percentileUnits.at(-1)! > maximumUnits) {
			throw new Error('Inconsistent calibration evidence above-limit count.');
		}
	}

	return {
		key: contract.key,
		venue: contract.venue,
		pair: contract.pair,
		metric: contract.metric,
		unit: contract.unit,
		scaleDecimals: contract.scaleDecimals,
		currentLimit: { minimumInclusive, maximumInclusive },
		sampleCount,
		missingSampleCount,
		belowLimitCount,
		aboveLimitCount,
		p50,
		p95,
		p99,
		max,
	};
}

function parseReliability(
	value: unknown,
	inputRounds: number,
	evaluatedRounds: number,
	unavailableRounds: number,
): MarketCalibrationEvidenceReliability {
	const candidate = object(value, 'Invalid calibration evidence reliability summary.');
	exactKeys(candidate, [
		'basis', 'evaluatedRounds', 'replayUnavailableRounds', 'capture', 'strict', 'coverage', 'sources',
	], 'Invalid calibration evidence reliability fields.');
	if (candidate.basis !== 'recomputed-active-v1-decisions') {
		throw new Error('Unsupported calibration evidence reliability basis.');
	}
	const reliabilityEvaluatedRounds = count(
		candidate.evaluatedRounds,
		'Invalid calibration evidence reliability evaluated count.',
	);
	const replayUnavailableRounds = count(
		candidate.replayUnavailableRounds,
		'Invalid calibration evidence replay-unavailable count.',
	);
	if (reliabilityEvaluatedRounds !== evaluatedRounds || replayUnavailableRounds !== unavailableRounds) {
		throw new Error('Inconsistent calibration evidence reliability window counts.');
	}

	const capture = object(candidate.capture, 'Invalid calibration evidence capture summary.');
	exactKeys(capture, ['recordedRounds', 'expectedRounds', 'missingRounds', 'continuity'], 'Invalid calibration evidence capture fields.');
	const recordedRounds = count(capture.recordedRounds, 'Invalid calibration evidence recorded count.');
	const expectedRounds = count(
		capture.expectedRounds,
		'Invalid calibration evidence expected count.',
		Number.MAX_SAFE_INTEGER,
	);
	const missingRounds = count(
		capture.missingRounds,
		'Invalid calibration evidence missing capture count.',
		Number.MAX_SAFE_INTEGER,
	);
	if (recordedRounds !== inputRounds || expectedRounds < recordedRounds
		|| expectedRounds - recordedRounds !== missingRounds) {
		throw new Error('Inconsistent calibration evidence capture counts.');
	}

	const continuity = object(capture.continuity, 'Invalid calibration evidence continuity summary.');
	exactKeys(continuity, [
		'basis', 'causeAttribution', 'gapRunCount', 'singleBucketGapRuns', 'multiBucketGapRuns',
		'longestRecordedRunRounds', 'trailingRecordedRunRounds', 'longestGap', 'mostRecentGap',
	], 'Invalid calibration evidence continuity fields.');
	if (continuity.basis !== 'retained-policy-eligible-minute-buckets'
		|| continuity.causeAttribution !== 'unavailable-from-retained-rounds') {
		throw new Error('Unsupported calibration evidence continuity basis.');
	}
	const maximumGapRuns = Math.max(0, recordedRounds - 1);
	const gapRunCount = count(continuity.gapRunCount, 'Invalid calibration evidence gap-run count.', maximumGapRuns);
	const singleBucketGapRuns = count(
		continuity.singleBucketGapRuns,
		'Invalid calibration evidence single-bucket gap count.',
		gapRunCount,
	);
	const multiBucketGapRuns = count(
		continuity.multiBucketGapRuns,
		'Invalid calibration evidence multi-bucket gap count.',
		gapRunCount,
	);
	const longestRecordedRunRounds = count(
		continuity.longestRecordedRunRounds,
		'Invalid calibration evidence longest recorded run.',
		recordedRounds,
	);
	const trailingRecordedRunRounds = count(
		continuity.trailingRecordedRunRounds,
		'Invalid calibration evidence trailing recorded run.',
		recordedRounds,
	);
	if (singleBucketGapRuns + multiBucketGapRuns !== gapRunCount
		|| (recordedRounds === 0
			? longestRecordedRunRounds !== 0 || trailingRecordedRunRounds !== 0
			: longestRecordedRunRounds < 1 || trailingRecordedRunRounds < 1)) {
		throw new Error('Inconsistent calibration evidence continuity counts.');
	}
	const parseGap = (value: unknown, label: string): MarketCalibrationEvidenceGapRun | null => {
		if (value === null) return null;
		const gap = object(value, `Invalid calibration evidence ${label} gap.`);
		exactKeys(
			gap,
			['previousRecordedBucketStart', 'nextRecordedBucketStart', 'missingRounds'],
			`Invalid calibration evidence ${label} gap fields.`,
		);
		const previousRecordedBucketStart = minuteBucket(
			gap.previousRecordedBucketStart,
			`Invalid calibration evidence ${label} previous bucket.`,
		);
		const nextRecordedBucketStart = minuteBucket(
			gap.nextRecordedBucketStart,
			`Invalid calibration evidence ${label} next bucket.`,
		);
		const gapMissingRounds = count(
			gap.missingRounds,
			`Invalid calibration evidence ${label} missing count.`,
			missingRounds,
		);
		const elapsed = Date.parse(nextRecordedBucketStart) - Date.parse(previousRecordedBucketStart);
		if (gapMissingRounds < 1 || elapsed !== (gapMissingRounds + 1) * 60_000) {
			throw new Error(`Inconsistent calibration evidence ${label} gap.`);
		}
		return { previousRecordedBucketStart, nextRecordedBucketStart, missingRounds: gapMissingRounds };
	};
	const longestGap = parseGap(continuity.longestGap, 'longest');
	const mostRecentGap = parseGap(continuity.mostRecentGap, 'most recent');
	if (gapRunCount === 0) {
		if (missingRounds !== 0 || longestGap !== null || mostRecentGap !== null
			|| singleBucketGapRuns !== 0 || multiBucketGapRuns !== 0
			|| longestRecordedRunRounds !== recordedRounds || trailingRecordedRunRounds !== recordedRounds) {
			throw new Error('Inconsistent calibration evidence gap-free continuity.');
		}
	} else if (missingRounds === 0 || longestGap === null || mostRecentGap === null
		|| longestGap.missingRounds < mostRecentGap.missingRounds
		|| (multiBucketGapRuns === 0 && longestGap.missingRounds !== 1)
		|| (multiBucketGapRuns > 0 && longestGap.missingRounds < 2)) {
		throw new Error('Inconsistent calibration evidence gapped continuity.');
	}

	const strict = object(candidate.strict, 'Invalid calibration evidence strict reliability summary.');
	exactKeys(strict, ['availableRounds', 'suspendedRounds'], 'Invalid calibration evidence strict reliability fields.');
	const availableRounds = count(
		strict.availableRounds,
		'Invalid calibration evidence strict available count.',
		evaluatedRounds,
	);
	const suspendedRounds = count(
		strict.suspendedRounds,
		'Invalid calibration evidence strict suspended count.',
		evaluatedRounds,
	);
	if (availableRounds + suspendedRounds !== evaluatedRounds) {
		throw new Error('Inconsistent calibration evidence strict reliability counts.');
	}

	const coverage = object(candidate.coverage, 'Invalid calibration evidence coverage summary.');
	exactKeys(coverage, ['fullRounds', 'partialRounds', 'zeroRounds'], 'Invalid calibration evidence coverage fields.');
	const fullRounds = count(coverage.fullRounds, 'Invalid calibration evidence full-coverage count.', evaluatedRounds);
	const partialRounds = count(coverage.partialRounds, 'Invalid calibration evidence partial-coverage count.', evaluatedRounds);
	const zeroRounds = count(coverage.zeroRounds, 'Invalid calibration evidence zero-coverage count.', evaluatedRounds);
	if (fullRounds + partialRounds + zeroRounds !== evaluatedRounds || availableRounds > fullRounds) {
		throw new Error('Inconsistent calibration evidence coverage counts.');
	}

	if (!Array.isArray(candidate.sources) || candidate.sources.length !== MARKET_SOURCE_SPECS.length) {
		throw new Error('Invalid calibration evidence reliability source catalog size.');
	}
	const sources = candidate.sources.map((value, index): MarketCalibrationEvidenceReliabilitySource => {
		const source = object(value, 'Invalid calibration evidence reliability source.');
		exactKeys(source, [
			'key', 'venue', 'pair', 'availableRounds', 'unavailableRounds', 'acceptedRounds', 'rejectedRounds',
		], 'Invalid calibration evidence reliability source fields.');
		const contract = MARKET_SOURCE_SPECS[index]!;
		if (source.key !== contract.key || source.venue !== contract.venue || source.pair !== contract.pair) {
			throw new Error('Calibration evidence reliability source catalog is not canonical.');
		}
		const sourceAvailableRounds = count(
			source.availableRounds,
			'Invalid calibration evidence source available count.',
			evaluatedRounds,
		);
		const sourceUnavailableRounds = count(
			source.unavailableRounds,
			'Invalid calibration evidence source unavailable count.',
			evaluatedRounds,
		);
		const acceptedRounds = count(
			source.acceptedRounds,
			'Invalid calibration evidence source accepted count.',
			evaluatedRounds,
		);
		const rejectedRounds = count(
			source.rejectedRounds,
			'Invalid calibration evidence source rejected count.',
			evaluatedRounds,
		);
		if (sourceAvailableRounds + sourceUnavailableRounds !== evaluatedRounds
			|| acceptedRounds + rejectedRounds !== evaluatedRounds
			|| acceptedRounds > sourceAvailableRounds
			|| sourceUnavailableRounds > rejectedRounds
			|| availableRounds > acceptedRounds) {
			throw new Error('Inconsistent calibration evidence reliability source counts.');
		}
		return {
			key: contract.key,
			venue: contract.venue,
			pair: contract.pair,
			availableRounds: sourceAvailableRounds,
			unavailableRounds: sourceUnavailableRounds,
			acceptedRounds,
			rejectedRounds,
		};
	});
	return {
		basis: 'recomputed-active-v1-decisions',
		evaluatedRounds: reliabilityEvaluatedRounds,
		replayUnavailableRounds,
		capture: {
			recordedRounds,
			expectedRounds,
			missingRounds,
			continuity: {
				basis: 'retained-policy-eligible-minute-buckets',
				causeAttribution: 'unavailable-from-retained-rounds',
				gapRunCount,
				singleBucketGapRuns,
				multiBucketGapRuns,
				longestRecordedRunRounds,
				trailingRecordedRunRounds,
				longestGap,
				mostRecentGap,
			},
		},
		strict: { availableRounds, suspendedRounds },
		coverage: { fullRounds, partialRounds, zeroRounds },
		sources,
	};
}

export function parseMarketCalibrationEvidence(value: unknown): MarketCalibrationEvidence {
	const candidate = object(value, 'Invalid historical threshold evidence response.');
	exactKeys(candidate, [
		'schemaVersion', 'purpose', 'status', 'thresholdSelection', 'automaticThresholdSelection',
		'activePolicyChanged', 'activePolicyVersion', 'replayPolicyVersion', 'window', 'reliability', 'metrics', 'limitations',
	], 'Invalid historical threshold evidence response fields.');
	if (candidate.schemaVersion !== MARKET_CALIBRATION_EVIDENCE_SCHEMA_VERSION
		|| candidate.purpose !== 'descriptive-historical-threshold-evidence'
		|| candidate.status !== 'not-calibrated'
		|| candidate.thresholdSelection !== 'none'
		|| candidate.automaticThresholdSelection !== false
		|| candidate.activePolicyChanged !== false
		|| candidate.activePolicyVersion !== MARKET_QUALITY_POLICY.version
		|| candidate.replayPolicyVersion !== MARKET_CALIBRATION_REPLAY_POLICY_VERSION) {
		throw new Error('Unsupported or activating historical threshold evidence contract.');
	}

	const window = object(candidate.window, 'Invalid calibration evidence window.');
	exactKeys(window, [
		'maxRounds', 'firstRoundId', 'throughRoundId', 'firstGeneratedAt', 'lastGeneratedAt',
		'inputRounds', 'evaluatedRounds', 'unavailableRounds',
	], 'Invalid calibration evidence window fields.');
	if (window.maxRounds !== MARKET_CALIBRATION_EVIDENCE_MAX_ROUNDS) throw new Error('Unsupported calibration evidence window size.');
	const firstRoundId = optionalRoundId(window.firstRoundId, 'Invalid calibration evidence first round ID.');
	const throughRoundId = optionalRoundId(window.throughRoundId, 'Invalid calibration evidence through round ID.');
	const firstGeneratedAt = optionalDateTime(window.firstGeneratedAt, 'Invalid calibration evidence first timestamp.');
	const lastGeneratedAt = optionalDateTime(window.lastGeneratedAt, 'Invalid calibration evidence last timestamp.');
	const inputRounds = count(window.inputRounds, 'Invalid calibration evidence input count.');
	const evaluatedRounds = count(window.evaluatedRounds, 'Invalid calibration evidence evaluated count.');
	const unavailableRounds = count(window.unavailableRounds, 'Invalid calibration evidence unavailable count.');
	if (evaluatedRounds + unavailableRounds !== inputRounds) throw new Error('Inconsistent calibration evidence window counts.');
	const identifiers = [firstRoundId, throughRoundId, firstGeneratedAt, lastGeneratedAt];
	if (inputRounds === 0 ? identifiers.some((entry) => entry !== null) : identifiers.some((entry) => entry === null)) {
		throw new Error('Inconsistent calibration evidence window boundaries.');
	}
	if (inputRounds > 0) {
		if (BigInt(firstRoundId!) > BigInt(throughRoundId!)) throw new Error('Calibration evidence round boundaries are reversed.');
		if (Date.parse(firstGeneratedAt!) > Date.parse(lastGeneratedAt!)) {
			throw new Error('Calibration evidence timestamp boundaries are reversed.');
		}
	}
	const reliability = parseReliability(
		candidate.reliability,
		inputRounds,
		evaluatedRounds,
		unavailableRounds,
	);

	if (!Array.isArray(candidate.metrics) || candidate.metrics.length !== MARKET_CALIBRATION_METRIC_CATALOG.length) {
		throw new Error('Invalid calibration evidence metric catalog size.');
	}
	const metrics = candidate.metrics.map((metric, index) => parseMetric(
		metric,
		MARKET_CALIBRATION_METRIC_CATALOG[index]!,
		evaluatedRounds,
	));

	if (!Array.isArray(candidate.limitations) || candidate.limitations.length < 1 || candidate.limitations.length > 12) {
		throw new Error('Invalid calibration evidence limitations.');
	}
	const limitations = candidate.limitations.map((limitation) => text(
		limitation,
		'Invalid calibration evidence limitation.',
		512,
	));
	if (new Set(limitations).size !== limitations.length) throw new Error('Duplicate calibration evidence limitation.');

	return {
		schemaVersion: MARKET_CALIBRATION_EVIDENCE_SCHEMA_VERSION,
		purpose: 'descriptive-historical-threshold-evidence',
		status: 'not-calibrated',
		thresholdSelection: 'none',
		automaticThresholdSelection: false,
		activePolicyChanged: false,
		activePolicyVersion: MARKET_QUALITY_POLICY.version,
		replayPolicyVersion: MARKET_CALIBRATION_REPLAY_POLICY_VERSION,
		window: {
			maxRounds: MARKET_CALIBRATION_EVIDENCE_MAX_ROUNDS,
			firstRoundId,
			throughRoundId,
			firstGeneratedAt,
			lastGeneratedAt,
			inputRounds,
			evaluatedRounds,
			unavailableRounds,
		},
		reliability,
		metrics,
		limitations,
	};
}

export async function fetchMarketCalibrationEvidence(
	options: FetchMarketCalibrationEvidenceOptions = {},
): Promise<MarketCalibrationEvidence> {
	const controller = new AbortController();
	let timedOut = false;
	const forwardAbort = () => controller.abort(options.signal?.reason);
	if (options.signal?.aborted) forwardAbort();
	else options.signal?.addEventListener('abort', forwardAbort, { once: true });
	const timeout = window.setTimeout(() => {
		timedOut = true;
		controller.abort(new DOMException('Historical threshold evidence request timed out.', 'TimeoutError'));
	}, REQUEST_TIMEOUT_MS);
	try {
		const value = await backendData('/api/market/tbc-usd/calibration-evidence', undefined, false, controller.signal);
		return parseMarketCalibrationEvidence(value);
	} catch (error) {
		if (timedOut) throw new Error('Historical threshold evidence request timed out. Try again.');
		throw error;
	} finally {
		window.clearTimeout(timeout);
		options.signal?.removeEventListener('abort', forwardAbort);
	}
}
