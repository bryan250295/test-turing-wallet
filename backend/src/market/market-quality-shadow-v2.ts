import {
	MARKET_QUALITY_POLICY,
	MARKET_SOURCE_SPECS,
	type MarketQualityRejectionCode,
	type MarketSourceKey,
} from '../../../shared/src/config/market';
import type { MarketQualityCandidate, MarketSourceQuality } from './market-quality';
import {
	MARKET_QUALITY_POLICY_V2,
	assessMarketQualityV2,
	canonicalFixed12FromNumberV2,
	type MarketQualityCandidateV2,
} from './market-quality-v2';

export type MarketQualityShadowUnavailableReasonV2 =
	| 'invalid-evaluation-time'
	| 'candidate-adaptation-failed'
	| 'fixed-point-assessment-failed'
	| 'missing-v1-result';

export interface MarketQualityShadowSourceComparisonV2 {
	key: MarketSourceKey;
	matches: boolean;
	v1Accepted: boolean;
	v2Accepted: boolean;
	v1RejectionCodes: MarketQualityRejectionCode[];
	v2RejectionCodes: MarketQualityRejectionCode[];
}

interface MarketQualityShadowDiagnosticBaseV2 {
	activePolicyVersion: typeof MARKET_QUALITY_POLICY.version;
	shadowPolicyVersion: typeof MARKET_QUALITY_POLICY_V2.version;
}

export interface MarketQualityShadowComparedV2 extends MarketQualityShadowDiagnosticBaseV2 {
	status: 'matched' | 'mismatch';
	matches: boolean;
	unavailableReason: null;
	sources: MarketQualityShadowSourceComparisonV2[];
	mismatches: MarketQualityShadowSourceComparisonV2[];
}

export interface MarketQualityShadowUnavailableV2 extends MarketQualityShadowDiagnosticBaseV2 {
	status: 'unavailable';
	matches: null;
	unavailableReason: MarketQualityShadowUnavailableReasonV2;
	sources: [];
	mismatches: [];
}

export type MarketQualityShadowDiagnosticV2 = MarketQualityShadowComparedV2 | MarketQualityShadowUnavailableV2;

function unavailable(unavailableReason: MarketQualityShadowUnavailableReasonV2): MarketQualityShadowUnavailableV2 {
	return {
		activePolicyVersion: MARKET_QUALITY_POLICY.version,
		shadowPolicyVersion: MARKET_QUALITY_POLICY_V2.version,
		status: 'unavailable',
		matches: null,
		unavailableReason,
		sources: [],
		mismatches: [],
	};
}

function timestampMs(value: string | null, key: MarketSourceKey, field: 'observedAt' | 'receivedAt') {
	if (value === null) throw new Error(`${key} ${field} is missing.`);
	const parsed = Date.parse(value);
	if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error(`${key} ${field} is invalid.`);
	return BigInt(parsed);
}

export function adaptMarketQualityCandidateV2(candidate: MarketQualityCandidate): MarketQualityCandidateV2 {
	if (candidate.status === 'unavailable') {
		return {
			key: candidate.key,
			status: 'unavailable',
			bid: null,
			ask: null,
			observedAtMs: null,
			receivedAtMs: null,
		};
	}
	if (candidate.bid === null || candidate.ask === null) throw new Error(`${candidate.key} quote is incomplete.`);
	return {
		key: candidate.key,
		status: 'available',
		bid: canonicalFixed12FromNumberV2(candidate.bid, { field: `${candidate.key} bid` }),
		ask: canonicalFixed12FromNumberV2(candidate.ask, { field: `${candidate.key} ask` }),
		observedAtMs: timestampMs(candidate.observedAt, candidate.key, 'observedAt'),
		receivedAtMs: timestampMs(candidate.receivedAt, candidate.key, 'receivedAt'),
	};
}

function sameCodes(left: readonly MarketQualityRejectionCode[], right: readonly MarketQualityRejectionCode[]) {
	return left.length === right.length && left.every((code, index) => code === right[index]);
}

/**
 * Compare the authoritative learning-v1 decision with the deterministic v2
 * reference in observation-only mode. Any conversion or catalog error is
 * represented as an unavailable diagnostic and never escapes to the caller.
 *
 * This function does not alter v1 decisions, snapshots, signed reports or
 * stream schemas. It deliberately compares the ordered rejection-code lists so
 * a future migration can detect both policy and canonicalization differences.
 */
export function compareMarketQualityV2Shadow(
	candidates: readonly MarketQualityCandidate[],
	v1ByKey: ReadonlyMap<MarketSourceKey, MarketSourceQuality>,
	nowMs: number,
): MarketQualityShadowDiagnosticV2 {
	if (!Number.isSafeInteger(nowMs) || nowMs < 0) return unavailable('invalid-evaluation-time');

	let adapted: MarketQualityCandidateV2[];
	try {
		adapted = candidates.map(adaptMarketQualityCandidateV2);
	} catch {
		return unavailable('candidate-adaptation-failed');
	}

	let v2: ReturnType<typeof assessMarketQualityV2>;
	try {
		v2 = assessMarketQualityV2(adapted, BigInt(nowMs));
	} catch {
		return unavailable('fixed-point-assessment-failed');
	}

	const v2ByKey = new Map(v2.sources.map((source) => [source.key, source] as const));
	const sources: MarketQualityShadowSourceComparisonV2[] = [];
	for (const spec of MARKET_SOURCE_SPECS) {
		const v1 = v1ByKey.get(spec.key);
		const sourceV2 = v2ByKey.get(spec.key);
		if (!v1 || !sourceV2) return unavailable('missing-v1-result');
		const v1RejectionCodes = v1.rejectionReasons.map((reason) => reason.code);
		const v2RejectionCodes = [...sourceV2.rejectionCodes];
		const matches = v1.accepted === sourceV2.accepted && sameCodes(v1RejectionCodes, v2RejectionCodes);
		sources.push({
			key: spec.key,
			matches,
			v1Accepted: v1.accepted,
			v2Accepted: sourceV2.accepted,
			v1RejectionCodes,
			v2RejectionCodes,
		});
	}
	const mismatches = sources.filter((source) => !source.matches);
	return {
		activePolicyVersion: MARKET_QUALITY_POLICY.version,
		shadowPolicyVersion: MARKET_QUALITY_POLICY_V2.version,
		status: mismatches.length ? 'mismatch' : 'matched',
		matches: mismatches.length === 0,
		unavailableReason: null,
		sources,
		mismatches,
	};
}
