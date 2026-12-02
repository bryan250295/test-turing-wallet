import {
	MARKET_QUALITY_POLICY,
	MARKET_QUALITY_REJECTION_CODES,
	MARKET_SOURCE_SPECS,
	type MarketQualityRejectionCode,
	type MarketSourceKey,
} from '../../shared/src/config/market';
import { assessMarketQuality, type MarketQualityCandidate } from '../src/market/market-quality';
import {
	compareMarketQualityV2Shadow,
	type MarketQualityShadowUnavailableReasonV2,
} from '../src/market/market-quality-shadow-v2';
import { MARKET_QUALITY_POLICY_V2 } from '../src/market/market-quality-v2';

export const MARKET_QUALITY_SYNTHETIC_SCENARIO_SCHEMA_VERSION =
	'market-quality-v2-synthetic-scenarios-v1' as const;
export const MARKET_QUALITY_SYNTHETIC_EVALUATION_TIME = '2026-12-02T08:00:00.000Z' as const;

type ScenarioCategory =
	| 'baseline'
	| 'book-integrity'
	| 'spread'
	| 'time'
	| 'cross-source'
	| 'conversion'
	| 'availability';

export interface MarketQualitySyntheticEvaluatedDecision {
	status: 'evaluated';
	accepted: boolean;
	rejectionCodes: MarketQualityRejectionCode[];
}

export interface MarketQualitySyntheticUnavailableDecision {
	status: 'unavailable';
	accepted: null;
	rejectionCodes: [];
	reason: MarketQualityShadowUnavailableReasonV2;
}

export type MarketQualitySyntheticV2Decision =
	| MarketQualitySyntheticEvaluatedDecision
	| MarketQualitySyntheticUnavailableDecision;

interface MarketQualitySyntheticExpectedResult {
	v1: MarketQualitySyntheticEvaluatedDecision;
	v2: MarketQualitySyntheticV2Decision;
}

interface MarketQualitySyntheticScenarioDefinition {
	id: string;
	label: string;
	category: ScenarioCategory;
	targetKey: MarketSourceKey;
	buildCandidates: () => MarketQualityCandidate[];
	expected: MarketQualitySyntheticExpectedResult;
}

export interface MarketQualitySyntheticScenarioResult {
	id: string;
	label: string;
	category: ScenarioCategory;
	targetKey: MarketSourceKey;
	provenance: 'synthetic-deterministic-input';
	claimBoundary: 'expected-policy-behaviour-not-observed-market-outcome';
	expected: MarketQualitySyntheticExpectedResult;
	observed: MarketQualitySyntheticExpectedResult;
	matchesExpected: boolean;
	v1V2Comparison:
		| 'matched'
		| 'acceptance-mismatch'
		| 'rejection-code-only-mismatch'
		| 'v2-unavailable';
}

export interface MarketQualitySyntheticScenarioDocument {
	schemaVersion: typeof MARKET_QUALITY_SYNTHETIC_SCENARIO_SCHEMA_VERSION;
	purpose: 'deterministic-synthetic-policy-verification';
	evaluationTime: typeof MARKET_QUALITY_SYNTHETIC_EVALUATION_TIME;
	activePolicyVersion: typeof MARKET_QUALITY_POLICY.version;
	referencePolicyVersion: typeof MARKET_QUALITY_POLICY_V2.version;
	executionBoundary: {
		networkRead: false;
		databaseRead: false;
		databaseWrite: false;
		activePolicyChanged: false;
		v2Activated: false;
		automaticThresholdSelection: false;
	};
	summary: {
		totalScenarios: number;
		passedScenarios: number;
		failedScenarios: number;
		v1V2MatchedScenarios: number;
		acceptanceMismatchScenarios: number;
		rejectionCodeOnlyMismatchScenarios: number;
		v2UnavailableScenarios: number;
	};
	scenarios: MarketQualitySyntheticScenarioResult[];
}

const EVALUATION_TIME_MS = Date.parse(MARKET_QUALITY_SYNTHETIC_EVALUATION_TIME);
const REJECTION_INDEX = new Map(MARKET_QUALITY_REJECTION_CODES.map((code, index) => [code, index] as const));

function timestamp(offsetMs: number) {
	return new Date(EVALUATION_TIME_MS + offsetMs).toISOString();
}

function candidates(
	overrides: Partial<Record<MarketSourceKey, Partial<MarketQualityCandidate>>> = {},
	ageMs = 1_000,
) {
	const sourceTime = timestamp(-ageMs);
	return MARKET_SOURCE_SPECS.map((spec): MarketQualityCandidate => {
		const bid = spec.role === 'conversion' ? 0.9999 : 9.995;
		const ask = spec.role === 'conversion' ? 1.0001 : 10.005;
		return {
			key: spec.key,
			status: 'available',
			bid,
			ask,
			midpoint: (bid + ask) / 2,
			observedAt: sourceTime,
			receivedAt: sourceTime,
			...overrides[spec.key],
		};
	});
}

function evaluated(accepted: boolean, rejectionCodes: readonly MarketQualityRejectionCode[] = []) {
	return {
		status: 'evaluated' as const,
		accepted,
		rejectionCodes: [...rejectionCodes],
	};
}

function unavailable(reason: MarketQualityShadowUnavailableReasonV2) {
	return {
		status: 'unavailable' as const,
		accepted: null,
		rejectionCodes: [] as [],
		reason,
	};
}

function canonicalCodes(codes: readonly MarketQualityRejectionCode[]) {
	return [...new Set(codes)].sort((left, right) => REJECTION_INDEX.get(left)! - REJECTION_INDEX.get(right)!);
}

const SCENARIOS = [
	{
		id: 'healthy-baseline',
		label: 'Healthy complete five-source catalog',
		category: 'baseline',
		targetKey: 'hyperliquid-tbc-usdc',
		buildCandidates: () => candidates(),
		expected: { v1: evaluated(true), v2: evaluated(true) },
	},
	{
		id: 'crossed-book',
		label: 'Crossed TBC order book (bid above ask)',
		category: 'book-integrity',
		targetKey: 'lbank-tbc-usdt',
		buildCandidates: () => candidates({
			'lbank-tbc-usdt': { bid: 10.1, ask: 9.9, midpoint: 10 },
		}),
		expected: {
			v1: evaluated(false, ['wide-spread']),
			v2: unavailable('fixed-point-assessment-failed'),
		},
	},
	{
		id: 'wide-spread',
		label: 'TBC spread above the configured learning limit',
		category: 'spread',
		targetKey: 'lbank-tbc-usdt',
		buildCandidates: () => candidates({
			'lbank-tbc-usdt': { bid: 9.9, ask: 10.1, midpoint: 10 },
		}),
		expected: {
			v1: evaluated(false, ['wide-spread']),
			v2: evaluated(false, ['wide-spread']),
		},
	},
	{
		id: 'fixed12-one-unit-over-spread',
		label: 'One fixed12 unit beyond the TBC spread boundary',
		category: 'spread',
		targetKey: 'lbank-tbc-usdt',
		buildCandidates: () => candidates({
			'lbank-tbc-usdt': {
				bid: 9.95,
				ask: 10.050000000001,
				midpoint: (9.95 + 10.050000000001) / 2,
			},
		}),
		expected: {
			v1: evaluated(true),
			v2: evaluated(false, ['wide-spread']),
		},
	},
	{
		id: 'stale-source',
		label: 'Source older than the freshness limit',
		category: 'time',
		targetKey: 'hyperliquid-tbc-usdc',
		buildCandidates: () => candidates({}, 90_001),
		expected: {
			v1: evaluated(false, ['stale-source']),
			v2: evaluated(false, ['stale-source']),
		},
	},
	{
		id: 'future-timestamp',
		label: 'Source timestamp beyond the future-skew allowance',
		category: 'time',
		targetKey: 'lbank-tbc-usdt',
		buildCandidates: () => candidates({
			'lbank-tbc-usdt': {
				observedAt: timestamp(10_001),
				receivedAt: timestamp(10_001),
			},
		}),
		expected: {
			v1: evaluated(false, ['future-timestamp']),
			v2: evaluated(false, ['future-timestamp']),
		},
	},
	{
		id: 'receipt-lag',
		label: 'Observation-to-receipt lag above the learning limit',
		category: 'time',
		targetKey: 'hyperliquid-tbc-usdc',
		buildCandidates: () => candidates({
			'hyperliquid-tbc-usdc': {
				observedAt: timestamp(-31_001),
				receivedAt: timestamp(0),
			},
		}),
		expected: {
			v1: evaluated(false, ['receipt-lag']),
			v2: evaluated(false, ['receipt-lag']),
		},
	},
	{
		id: 'observation-skew',
		label: 'One TBC venue lags the newest peer observation',
		category: 'cross-source',
		targetKey: 'mexc-tbc-usdt',
		buildCandidates: () => candidates({
			'mexc-tbc-usdt': {
				observedAt: timestamp(-31_001),
				receivedAt: timestamp(-31_001),
			},
		}),
		expected: {
			v1: evaluated(false, ['observation-skew']),
			v2: evaluated(false, ['observation-skew']),
		},
	},
	{
		id: 'tbc-deviation',
		label: 'Single TBC venue deviates from the three-market median',
		category: 'cross-source',
		targetKey: 'mexc-tbc-usdt',
		buildCandidates: () => candidates({
			'mexc-tbc-usdt': { bid: 10.4, ask: 10.4, midpoint: 10.4 },
		}),
		expected: {
			v1: evaluated(false, ['tbc-deviation']),
			v2: evaluated(false, ['tbc-deviation']),
		},
	},
	{
		id: 'stablecoin-depeg',
		label: 'USDT/USD conversion midpoint outside the peg limit',
		category: 'conversion',
		targetKey: 'kraken-usdt-usd',
		buildCandidates: () => candidates({
			'kraken-usdt-usd': { bid: 0.96, ask: 0.96, midpoint: 0.96 },
		}),
		expected: {
			v1: evaluated(false, ['stablecoin-depeg']),
			v2: evaluated(false, ['stablecoin-depeg']),
		},
	},
	{
		id: 'unavailable-source',
		label: 'Unavailable venue with no quote or timestamps',
		category: 'availability',
		targetKey: 'mexc-tbc-usdt',
		buildCandidates: () => candidates({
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
			v1: evaluated(false, ['unavailable']),
			v2: evaluated(false, ['unavailable']),
		},
	},
	{
		id: 'unavailable-stale-censoring',
		label: 'Unavailable legacy quote whose stale metric is censored in v2',
		category: 'availability',
		targetKey: 'mexc-tbc-usdt',
		buildCandidates: () => candidates({
			'mexc-tbc-usdt': {
				status: 'unavailable',
				bid: null,
				ask: null,
				midpoint: null,
			},
		}, 100_000),
		expected: {
			v1: evaluated(false, ['unavailable', 'stale-source']),
			v2: evaluated(false, ['unavailable']),
		},
	},
] satisfies readonly MarketQualitySyntheticScenarioDefinition[];

function sameCodes(left: readonly MarketQualityRejectionCode[], right: readonly MarketQualityRejectionCode[]) {
	return left.length === right.length && left.every((code, index) => code === right[index]);
}

function sameDecision(
	left: MarketQualitySyntheticEvaluatedDecision | MarketQualitySyntheticV2Decision,
	right: MarketQualitySyntheticEvaluatedDecision | MarketQualitySyntheticV2Decision,
) {
	if (left.status !== right.status || left.accepted !== right.accepted
		|| !sameCodes(left.rejectionCodes, right.rejectionCodes)) return false;
	return left.status === 'evaluated' || right.status === 'evaluated' || left.reason === right.reason;
}

function comparison(
	v1: MarketQualitySyntheticEvaluatedDecision,
	v2: MarketQualitySyntheticV2Decision,
): MarketQualitySyntheticScenarioResult['v1V2Comparison'] {
	if (v2.status === 'unavailable') return 'v2-unavailable';
	if (v1.accepted !== v2.accepted) return 'acceptance-mismatch';
	if (!sameCodes(v1.rejectionCodes, v2.rejectionCodes)) return 'rejection-code-only-mismatch';
	return 'matched';
}

function copyV2Decision(decision: MarketQualitySyntheticV2Decision): MarketQualitySyntheticV2Decision {
	return decision.status === 'evaluated'
		? evaluated(decision.accepted, decision.rejectionCodes)
		: unavailable(decision.reason);
}

function runScenario(definition: MarketQualitySyntheticScenarioDefinition): MarketQualitySyntheticScenarioResult {
	const input = definition.buildCandidates();
	const v1ByKey = assessMarketQuality(input, EVALUATION_TIME_MS);
	const v1 = v1ByKey.get(definition.targetKey);
	if (!v1) throw new Error(`Synthetic scenario ${definition.id} has no v1 result for its target.`);
	const observedV1 = evaluated(v1.accepted,
		canonicalCodes(v1.rejectionReasons.map((reason) => reason.code)));
	const shadow = compareMarketQualityV2Shadow(input, v1ByKey, EVALUATION_TIME_MS);
	let observedV2: MarketQualitySyntheticV2Decision;
	if (shadow.status === 'unavailable') {
		observedV2 = unavailable(shadow.unavailableReason);
	} else {
		const source = shadow.sources.find((item) => item.key === definition.targetKey);
		if (!source) throw new Error(`Synthetic scenario ${definition.id} has no v2 result for its target.`);
		observedV2 = evaluated(source.v2Accepted, canonicalCodes(source.v2RejectionCodes));
	}
	const observed = { v1: observedV1, v2: observedV2 };
	const expected = {
		v1: evaluated(definition.expected.v1.accepted, definition.expected.v1.rejectionCodes),
		v2: copyV2Decision(definition.expected.v2),
	};
	return {
		id: definition.id,
		label: definition.label,
		category: definition.category,
		targetKey: definition.targetKey,
		provenance: 'synthetic-deterministic-input',
		claimBoundary: 'expected-policy-behaviour-not-observed-market-outcome',
		expected,
		observed,
		matchesExpected: sameDecision(definition.expected.v1, observed.v1)
			&& sameDecision(definition.expected.v2, observed.v2),
		v1V2Comparison: comparison(observed.v1, observed.v2),
	};
}

/**
 * Run deterministic, synthetic policy checks without consulting a clock,
 * database, exchange or network. The result is verification evidence only:
 * it never selects thresholds, modifies learning-v1 or activates v2.
 */
export function runMarketQualityV2SyntheticScenarios(): MarketQualitySyntheticScenarioDocument {
	const scenarios = SCENARIOS.map(runScenario);
	return {
		schemaVersion: MARKET_QUALITY_SYNTHETIC_SCENARIO_SCHEMA_VERSION,
		purpose: 'deterministic-synthetic-policy-verification',
		evaluationTime: MARKET_QUALITY_SYNTHETIC_EVALUATION_TIME,
		activePolicyVersion: MARKET_QUALITY_POLICY.version,
		referencePolicyVersion: MARKET_QUALITY_POLICY_V2.version,
		executionBoundary: {
			networkRead: false,
			databaseRead: false,
			databaseWrite: false,
			activePolicyChanged: false,
			v2Activated: false,
			automaticThresholdSelection: false,
		},
		summary: {
			totalScenarios: scenarios.length,
			passedScenarios: scenarios.filter((scenario) => scenario.matchesExpected).length,
			failedScenarios: scenarios.filter((scenario) => !scenario.matchesExpected).length,
			v1V2MatchedScenarios: scenarios.filter((scenario) => scenario.v1V2Comparison === 'matched').length,
			acceptanceMismatchScenarios: scenarios.filter((scenario) => scenario.v1V2Comparison === 'acceptance-mismatch').length,
			rejectionCodeOnlyMismatchScenarios: scenarios.filter((scenario) =>
				scenario.v1V2Comparison === 'rejection-code-only-mismatch').length,
			v2UnavailableScenarios: scenarios.filter((scenario) => scenario.v1V2Comparison === 'v2-unavailable').length,
		},
		scenarios,
	};
}

export function serializeMarketQualityV2SyntheticScenarios(document: MarketQualitySyntheticScenarioDocument) {
	return `${JSON.stringify(document, null, 2)}\n`;
}

if (require.main === module) {
	const document = runMarketQualityV2SyntheticScenarios();
	process.stdout.write(serializeMarketQualityV2SyntheticScenarios(document));
	if (document.summary.failedScenarios > 0) process.exitCode = 1;
}
