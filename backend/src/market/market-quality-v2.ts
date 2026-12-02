import {
	MARKET_QUALITY_REJECTION_CODES,
	MARKET_SOURCE_SPECS,
	marketSourceSpec,
	type MarketQualityRejectionCode,
	type MarketSourceKey,
} from '../../../shared/src/config/market';

/**
 * Draft learning policy for a future signed-report version. It deliberately
 * does not replace learning-v1 until the evidence/report schema is versioned.
 */
export const MARKET_QUALITY_POLICY_V2 = {
	version: 'learning-fixed-point-v2',
	priceDecimals: 12,
	maxSourceAgeMs: 90_000n,
	maxFutureSkewMs: 10_000n,
	maxReceiptLagMs: 30_000n,
	maxObservationSkewMs: 30_000n,
	maxTbcSpreadBps: 100n,
	maxConversionSpreadBps: 50n,
	maxTbcDeviationBps: 300n,
	maxStablecoinPegDeviationBps: 300n,
	evaluatesDepth: false,
	evaluatesRecentTrades: false,
} as const;

export type CanonicalFixed12V2 = string;

export interface MarketQualityCandidateV2 {
	key: MarketSourceKey;
	status: 'available' | 'unavailable';
	/** Canonical unsigned decimal with exactly 12 fractional digits. */
	bid: CanonicalFixed12V2 | null;
	/** Canonical unsigned decimal with exactly 12 fractional digits. */
	ask: CanonicalFixed12V2 | null;
	/** Epoch milliseconds; BigInt avoids host-language date/float semantics. */
	observedAtMs: bigint | null;
	/** Epoch milliseconds; BigInt avoids host-language date/float semantics. */
	receivedAtMs: bigint | null;
}

export interface MarketSourceQualityV2 {
	key: MarketSourceKey;
	accepted: boolean;
	midpoint: CanonicalFixed12V2 | null;
	spreadBps: CanonicalFixed12V2 | null;
	sourceAgeMs: string | null;
	receiptLagMs: string | null;
	observationSkewMs: string | null;
	deviationFromMedianBps: CanonicalFixed12V2 | null;
	stablecoinPegDeviationBps: CanonicalFixed12V2 | null;
	rejectionCodes: MarketQualityRejectionCode[];
}

export interface MarketQualityAssessmentV2 {
	policyVersion: typeof MARKET_QUALITY_POLICY_V2.version;
	priceDecimals: typeof MARKET_QUALITY_POLICY_V2.priceDecimals;
	sources: MarketSourceQualityV2[];
}

export interface ExactBasisPointsV2 {
	/** Half-up rounded for display only; the decision uses the exact fraction. */
	value: CanonicalFixed12V2;
	exceedsLimit: boolean;
}

export interface CanonicalFixed12FromNumberOptionsV2 {
	field?: string;
	/** Prices use false; zero-valued metrics or weights may opt in explicitly. */
	allowZero?: boolean;
}

interface ParsedCandidateV2 extends MarketQualityCandidateV2 {
	bidUnits: bigint | null;
	askUnits: bigint | null;
	midpointUnits: bigint | null;
}

interface MutableQualityV2 extends Omit<MarketSourceQualityV2, 'accepted' | 'rejectionCodes'> {
	rejections: Set<MarketQualityRejectionCode>;
}

const PRICE_SCALE = 10n ** BigInt(MARKET_QUALITY_POLICY_V2.priceDecimals);
const BPS_SCALE = 10_000n;
const CANONICAL_FIXED_12 = /^(?:0|[1-9]\d*)\.\d{12}$/;
const REJECTION_ORDER = new Map(MARKET_QUALITY_REJECTION_CODES.map((code, index) => [code, index] as const));

function assertNonNegative(value: bigint, field: string) {
	if (value < 0n) throw new Error(`${field} must be non-negative.`);
	return value;
}

/** Parse one unambiguous unsigned 12-decimal value into integer units. */
export function parseCanonicalFixed12V2(value: string, field = 'Fixed-point value') {
	if (value.length > 96 || !CANONICAL_FIXED_12.test(value)) {
		throw new Error(`${field} must be a canonical unsigned 12-decimal string.`);
	}
	const [whole, fraction] = value.split('.');
	return BigInt(whole) * PRICE_SCALE + BigInt(fraction);
}

/**
 * Strict shadow-mode boundary for legacy JavaScript-number feeds.
 *
 * The adapter never emits exponent notation and never silently rounds a value
 * that cannot round-trip through exactly 12 decimal places. Callers must opt in
 * to zero explicitly; negative zero is normalized to canonical zero.
 */
export function canonicalFixed12FromNumberV2(
	value: number,
	options: CanonicalFixed12FromNumberOptionsV2 = {},
): CanonicalFixed12V2 {
	const field = options.field ?? 'Numeric fixed-point value';
	const allowZero = options.allowZero ?? false;
	if (!Number.isFinite(value) || Math.abs(value) >= 1e21) {
		throw new Error(`${field} must be finite and use non-exponential fixed-point range.`);
	}
	const normalized = Object.is(value, -0) ? 0 : value;
	if (normalized < 0 || !allowZero && normalized === 0) {
		throw new Error(`${field} must be ${allowZero ? 'non-negative' : 'positive'}.`);
	}
	const canonical = normalized.toFixed(MARKET_QUALITY_POLICY_V2.priceDecimals);
	if (!CANONICAL_FIXED_12.test(canonical) || Number(canonical) !== normalized) {
		throw new Error(`${field} cannot be represented exactly with 12 decimal places.`);
	}
	return canonical;
}

function formatFixed12Units(value: bigint): CanonicalFixed12V2 {
	assertNonNegative(value, 'Fixed-point units');
	const whole = value / PRICE_SCALE;
	const fraction = (value % PRICE_SCALE).toString(10).padStart(MARKET_QUALITY_POLICY_V2.priceDecimals, '0');
	return `${whole}.${fraction}`;
}

function roundHalfUp(numerator: bigint, denominator: bigint) {
	assertNonNegative(numerator, 'Rounding numerator');
	if (denominator <= 0n) throw new Error('Rounding denominator must be positive.');
	return (numerator + denominator / 2n) / denominator;
}

/** Derive the midpoint with one specified half-up rounding at 12 decimals. */
export function deriveMidpointV2(bidUnits: bigint, askUnits: bigint) {
	if (bidUnits <= 0n || askUnits <= 0n) throw new Error('Bid and ask must be positive.');
	if (askUnits < bidUnits) throw new Error('Ask must be greater than or equal to bid.');
	return roundHalfUp(bidUnits + askUnits, 2n);
}

/**
 * Measure |distance/reference| in basis points. Threshold comparison is exact:
 * distance * 10,000 > limit * reference. Rounded display output never affects
 * acceptance, including a value one 10^-12 price unit beyond a boundary.
 */
export function measureBasisPointsV2(distanceUnits: bigint, referenceUnits: bigint, limitBps: bigint): ExactBasisPointsV2 {
	assertNonNegative(distanceUnits, 'Basis-point distance');
	if (referenceUnits <= 0n) throw new Error('Basis-point reference must be positive.');
	assertNonNegative(limitBps, 'Basis-point limit');
	const numerator = distanceUnits * BPS_SCALE;
	return {
		value: formatFixed12Units(roundHalfUp(numerator * PRICE_SCALE, referenceUnits)),
		exceedsLimit: numerator > limitBps * referenceUnits,
	};
}

function parsedCandidate(candidate: MarketQualityCandidateV2): ParsedCandidateV2 {
	if (candidate.status === 'unavailable') {
		if (candidate.bid !== null || candidate.ask !== null || candidate.observedAtMs !== null || candidate.receivedAtMs !== null) {
			throw new Error(`Unavailable source ${candidate.key} must not carry quote or timestamp values.`);
		}
		return { ...candidate, bidUnits: null, askUnits: null, midpointUnits: null };
	}
	if (candidate.bid === null || candidate.ask === null || candidate.observedAtMs === null || candidate.receivedAtMs === null) {
		throw new Error(`Available source ${candidate.key} is incomplete.`);
	}
	const bidUnits = parseCanonicalFixed12V2(candidate.bid, `${candidate.key} bid`);
	const askUnits = parseCanonicalFixed12V2(candidate.ask, `${candidate.key} ask`);
	if (bidUnits <= 0n || askUnits <= 0n) throw new Error(`Available source ${candidate.key} prices must be positive.`);
	assertNonNegative(candidate.observedAtMs, `${candidate.key} observedAtMs`);
	assertNonNegative(candidate.receivedAtMs, `${candidate.key} receivedAtMs`);
	return {
		...candidate,
		bidUnits,
		askUnits,
		midpointUnits: deriveMidpointV2(bidUnits, askUnits),
	};
}

function addRejection(quality: MutableQualityV2, code: MarketQualityRejectionCode) {
	quality.rejections.add(code);
}

function orderedRejections(rejections: ReadonlySet<MarketQualityRejectionCode>) {
	return [...rejections].sort((left, right) => REJECTION_ORDER.get(left)! - REJECTION_ORDER.get(right)!);
}

function absoluteDifference(left: bigint, right: bigint) {
	return left >= right ? left - right : right - left;
}

/**
 * Deterministic Quality Gate v2 reference implementation.
 *
 * The input must contain the complete five-source catalog exactly once. All
 * price arithmetic and all threshold decisions use BigInt cross-products.
 * Output order and rejection-code order are canonical and input-order neutral.
 */
export function assessMarketQualityV2(candidates: readonly MarketQualityCandidateV2[], nowMs: bigint): MarketQualityAssessmentV2 {
	assertNonNegative(nowMs, 'nowMs');
	if (candidates.length !== MARKET_SOURCE_SPECS.length) {
		throw new Error('Quality Gate v2 requires the complete market source catalog.');
	}
	const inputByKey = new Map<MarketSourceKey, MarketQualityCandidateV2>();
	for (const candidate of candidates) {
		marketSourceSpec(candidate.key);
		if (inputByKey.has(candidate.key)) throw new Error(`Quality Gate v2 contains duplicate source ${candidate.key}.`);
		inputByKey.set(candidate.key, candidate);
	}
	const parsed = MARKET_SOURCE_SPECS.map((spec) => {
		const candidate = inputByKey.get(spec.key);
		if (!candidate) throw new Error(`Quality Gate v2 is missing source ${spec.key}.`);
		return parsedCandidate(candidate);
	});
	const byKey = new Map(parsed.map((candidate) => [candidate.key, candidate] as const));
	const mutable = new Map<MarketSourceKey, MutableQualityV2>();

	for (const candidate of parsed) {
		const available = candidate.status === 'available';
		const sourceAge = available
			? nowMs > (candidate.observedAtMs! < candidate.receivedAtMs! ? candidate.observedAtMs! : candidate.receivedAtMs!)
				? nowMs - (candidate.observedAtMs! < candidate.receivedAtMs! ? candidate.observedAtMs! : candidate.receivedAtMs!)
				: 0n
			: null;
		const receiptLag = available ? candidate.receivedAtMs! - candidate.observedAtMs! : null;
		const spread = available
			? measureBasisPointsV2(candidate.askUnits! - candidate.bidUnits!, candidate.midpointUnits!,
				marketSourceSpec(candidate.key).role === 'conversion'
					? MARKET_QUALITY_POLICY_V2.maxConversionSpreadBps
					: MARKET_QUALITY_POLICY_V2.maxTbcSpreadBps)
			: null;
		const quality: MutableQualityV2 = {
			key: candidate.key,
			midpoint: candidate.midpointUnits === null ? null : formatFixed12Units(candidate.midpointUnits),
			spreadBps: spread?.value ?? null,
			sourceAgeMs: sourceAge?.toString(10) ?? null,
			receiptLagMs: receiptLag?.toString(10) ?? null,
			observationSkewMs: null,
			deviationFromMedianBps: null,
			stablecoinPegDeviationBps: null,
			rejections: new Set(),
		};
		if (!available) {
			addRejection(quality, 'unavailable');
		} else {
			if (sourceAge! > MARKET_QUALITY_POLICY_V2.maxSourceAgeMs) addRejection(quality, 'stale-source');
			if (candidate.observedAtMs! > nowMs + MARKET_QUALITY_POLICY_V2.maxFutureSkewMs
				|| candidate.receivedAtMs! > nowMs + MARKET_QUALITY_POLICY_V2.maxFutureSkewMs) {
				addRejection(quality, 'future-timestamp');
			}
			if (receiptLag! < -MARKET_QUALITY_POLICY_V2.maxFutureSkewMs
				|| receiptLag! > MARKET_QUALITY_POLICY_V2.maxReceiptLagMs) {
				addRejection(quality, 'receipt-lag');
			}
			if (spread!.exceedsLimit) addRejection(quality, 'wide-spread');
			if (marketSourceSpec(candidate.key).role === 'conversion') {
				const peg = measureBasisPointsV2(
					absoluteDifference(candidate.midpointUnits!, PRICE_SCALE),
					PRICE_SCALE,
					MARKET_QUALITY_POLICY_V2.maxStablecoinPegDeviationBps,
				);
				quality.stablecoinPegDeviationBps = peg.value;
				if (peg.exceedsLimit) addRejection(quality, 'stablecoin-depeg');
			}
		}
		mutable.set(candidate.key, quality);
	}

	const timeEligible = parsed.filter((candidate) => candidate.status === 'available'
		&& marketSourceSpec(candidate.key).role === 'tbc-market'
		&& mutable.get(candidate.key)!.rejections.size === 0);
	if (timeEligible.length > 0) {
		const newest = timeEligible.reduce((current, candidate) => candidate.observedAtMs! > current ? candidate.observedAtMs! : current, 0n);
		for (const candidate of timeEligible) {
			const skew = newest - candidate.observedAtMs!;
			const quality = mutable.get(candidate.key)!;
			quality.observationSkewMs = skew.toString(10);
			if (skew > MARKET_QUALITY_POLICY_V2.maxObservationSkewMs) addRejection(quality, 'observation-skew');
		}
	}

	const preliminarilyAccepted = (key: MarketSourceKey) => {
		const candidate = byKey.get(key)!;
		return candidate.status === 'available' && mutable.get(key)!.rejections.size === 0;
	};
	const normalizedTbcNumerators = new Map<MarketSourceKey, bigint>();
	if (preliminarilyAccepted('hyperliquid-tbc-usdc') && preliminarilyAccepted('kraken-usdc-usdt')) {
		normalizedTbcNumerators.set(
			'hyperliquid-tbc-usdc',
			byKey.get('hyperliquid-tbc-usdc')!.midpointUnits! * byKey.get('kraken-usdc-usdt')!.midpointUnits!,
		);
	}
	for (const key of ['lbank-tbc-usdt', 'mexc-tbc-usdt'] as const) {
		if (preliminarilyAccepted(key)) normalizedTbcNumerators.set(key, byKey.get(key)!.midpointUnits! * PRICE_SCALE);
	}
	if (normalizedTbcNumerators.size === 3) {
		const ordered = [...normalizedTbcNumerators.values()].sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
		const medianNumerator = ordered[1];
		for (const [key, priceNumerator] of normalizedTbcNumerators) {
			const deviation = measureBasisPointsV2(
				absoluteDifference(priceNumerator, medianNumerator),
				medianNumerator,
				MARKET_QUALITY_POLICY_V2.maxTbcDeviationBps,
			);
			const quality = mutable.get(key)!;
			quality.deviationFromMedianBps = deviation.value;
			if (deviation.exceedsLimit) addRejection(quality, 'tbc-deviation');
		}
	}

	return {
		policyVersion: MARKET_QUALITY_POLICY_V2.version,
		priceDecimals: MARKET_QUALITY_POLICY_V2.priceDecimals,
		sources: MARKET_SOURCE_SPECS.map((spec): MarketSourceQualityV2 => {
			const quality = mutable.get(spec.key)!;
			const rejectionCodes = orderedRejections(quality.rejections);
			return {
				key: quality.key,
				accepted: byKey.get(spec.key)!.status === 'available' && rejectionCodes.length === 0,
				midpoint: quality.midpoint,
				spreadBps: quality.spreadBps,
				sourceAgeMs: quality.sourceAgeMs,
				receiptLagMs: quality.receiptLagMs,
				observationSkewMs: quality.observationSkewMs,
				deviationFromMedianBps: quality.deviationFromMedianBps,
				stablecoinPegDeviationBps: quality.stablecoinPegDeviationBps,
				rejectionCodes,
			};
		}),
	};
}
