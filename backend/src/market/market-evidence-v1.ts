import { keccak256, stringToHex, type Hex } from 'viem';
import {
	MARKET_FEED_STATES,
	MARKET_QUALITY_REJECTION_CODES,
	MARKET_REPORT_V1_POLICY,
	MARKET_SOURCE_SPECS,
	MARKET_TRANSPORTS,
	type MarketFeedState,
	type MarketQualityRejectionCode,
	type MarketSourceKey,
	type MarketTransport,
} from '../../../shared/src/config/market';
import { assessMarketQuality } from './market-quality';
import type { TbcMarketSnapshot } from './market.service';

export const MARKET_EVIDENCE_V1_SCHEMA = 'market-evidence-v1' as const;

type CanonicalDecimal = string;

export interface MarketEvidenceSourceQualityV1 {
	accepted: boolean;
	spreadBps: CanonicalDecimal | null;
	sourceAgeMs: CanonicalDecimal | null;
	receiptLagMs: CanonicalDecimal | null;
	observationSkewMs: CanonicalDecimal | null;
	deviationFromMedianBps: CanonicalDecimal | null;
	stablecoinPegDeviationBps: CanonicalDecimal | null;
	rejectionCodes: MarketQualityRejectionCode[];
}

export interface MarketEvidenceSourceV1 {
	key: MarketSourceKey;
	venue: string;
	pair: string;
	role: string;
	weight: CanonicalDecimal | null;
	status: 'available' | 'unavailable';
	bid: CanonicalDecimal | null;
	ask: CanonicalDecimal | null;
	midpoint: CanonicalDecimal | null;
	observedAt: string | null;
	receivedAt: string | null;
	transport: MarketTransport;
	streamState: MarketFeedState;
	fallbackActive: boolean;
	quality: MarketEvidenceSourceQualityV1;
}

export interface MarketEvidenceV1 {
	schemaVersion: typeof MARKET_EVIDENCE_V1_SCHEMA;
	pair: typeof MARKET_REPORT_V1_POLICY.pair;
	formulaVersion: typeof MARKET_REPORT_V1_POLICY.formulaVersion;
	qualityPolicyVersion: typeof MARKET_REPORT_V1_POLICY.qualityPolicyVersion;
	producerMode: TbcMarketSnapshot['mode'];
	generatedAt: string;
	strict: {
		status: 'available' | 'suspended';
		tbcUsdt: CanonicalDecimal | null;
		tbcUsd: CanonicalDecimal | null;
	};
	sourceCount: number;
	acceptedSourceCount: number;
	sources: MarketEvidenceSourceV1[];
}

export interface MarketEvidenceV1Result {
	evidence: MarketEvidenceV1;
	canonicalJson: string;
	evidenceHash: Hex;
	acceptedSourceCount: number;
	/** Epoch seconds for the oldest source accepted by the strict quality gate. */
	oldestAcceptedObservedAtSeconds: bigint | null;
	/** Oldest accepted observation, or generatedAt when a suspended round accepted none. */
	reportObservedAtSeconds: bigint;
}

const REJECTION_ORDER = new Map(MARKET_QUALITY_REJECTION_CODES.map((code, index) => [code, index] as const));
const SOURCE_KEYS = new Set<string>(MARKET_SOURCE_SPECS.map((source) => source.key));
const TRANSPORTS = new Set<string>(MARKET_TRANSPORTS);
const FEED_STATES = new Set<string>(MARKET_FEED_STATES);
const FIXED_12 = /^-?(?:0|[1-9]\d*)\.\d{12}$/;
const DECIMAL_SCALE = 10n ** BigInt(MARKET_REPORT_V1_POLICY.priceDecimals);

function object(value: unknown, field: string): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${field} must be an object.`);
	return value as Record<string, unknown>;
}

function exactString(value: unknown, expected: string, field: string) {
	if (value !== expected) throw new Error(`${field} does not match market-evidence-v1.`);
	return expected;
}

function boolean(value: unknown, field: string) {
	if (typeof value !== 'boolean') throw new Error(`${field} must be a boolean.`);
	return value;
}

function fixed12(value: number, field: string, positive = false): CanonicalDecimal {
	if (!Number.isFinite(value) || Math.abs(value) >= 1e21) throw new Error(`${field} must be a finite fixed-point number.`);
	const normalized = Object.is(value, -0) ? 0 : value;
	const result = normalized.toFixed(MARKET_REPORT_V1_POLICY.priceDecimals);
	if (!FIXED_12.test(result) || positive && Number(result) <= 0) throw new Error(`${field} is outside the canonical decimal range.`);
	return result;
}

function canonicalFixed12(value: unknown, field: string, positive = false): CanonicalDecimal {
	if (typeof value !== 'string' || value.length > 96 || !FIXED_12.test(value) || value.startsWith('-0.')) {
		throw new Error(`${field} must be a canonical 12-decimal string.`);
	}
	const parsed = Number(value);
	if (!Number.isFinite(parsed) || positive && parsed <= 0) throw new Error(`${field} is outside the canonical decimal range.`);
	return value;
}

function nullableFixed12(value: unknown, field: string, positive = false) {
	return value === null ? null : canonicalFixed12(value, field, positive);
}

function nullableNumber(value: number | null, field: string, positive = false) {
	return value === null ? null : fixed12(value, field, positive);
}

function decimalUnits(value: CanonicalDecimal) {
	const [whole, fraction] = value.split('.');
	return BigInt(whole) * DECIMAL_SCALE + BigInt(fraction);
}

function decimalFromUnits(value: bigint, field: string) {
	if (value <= 0n) throw new Error(`${field} must be positive.`);
	const whole = value / DECIMAL_SCALE;
	const fraction = (value % DECIMAL_SCALE).toString(10).padStart(MARKET_REPORT_V1_POLICY.priceDecimals, '0');
	return `${whole}.${fraction}`;
}

function roundedDivide(numerator: bigint, denominator: bigint) {
	if (numerator < 0n || denominator <= 0n) throw new Error('Canonical market arithmetic received an invalid value.');
	return (numerator + denominator / 2n) / denominator;
}

function derivedMidpoint(bid: CanonicalDecimal, ask: CanonicalDecimal, field: string) {
	return decimalFromUnits(roundedDivide(decimalUnits(bid) + decimalUnits(ask), 2n), field);
}

function timestamp(value: unknown, field: string) {
	if (typeof value !== 'string') throw new Error(`${field} must be an ISO timestamp.`);
	const milliseconds = Date.parse(value);
	if (!Number.isFinite(milliseconds)) throw new Error(`${field} must be an ISO timestamp.`);
	const normalized = new Date(milliseconds).toISOString();
	if (normalized !== value) throw new Error(`${field} must use canonical ISO millisecond form.`);
	return normalized;
}

function nullableTimestamp(value: unknown, field: string) {
	return value === null ? null : timestamp(value, field);
}

function rejectionCodes(value: unknown, field: string) {
	if (!Array.isArray(value)) throw new Error(`${field} must be an array.`);
	const unique = new Set<MarketQualityRejectionCode>();
	for (const item of value) {
		if (typeof item !== 'string' || !REJECTION_ORDER.has(item as MarketQualityRejectionCode)) {
			throw new Error(`${field} contains an unknown quality rejection code.`);
		}
		if (unique.has(item as MarketQualityRejectionCode)) throw new Error(`${field} contains a duplicate quality rejection code.`);
		unique.add(item as MarketQualityRejectionCode);
	}
	return [...unique].sort((left, right) => REJECTION_ORDER.get(left)! - REJECTION_ORDER.get(right)!);
}

function canonicalSource(value: unknown, expected: typeof MARKET_SOURCE_SPECS[number]): MarketEvidenceSourceV1 {
	const source = object(value, `Evidence source ${expected.key}`);
	exactString(source.key, expected.key, `Evidence source ${expected.key} key`);
	exactString(source.venue, expected.venue, `Evidence source ${expected.key} venue`);
	exactString(source.pair, expected.pair, `Evidence source ${expected.key} pair`);
	exactString(source.role, expected.role, `Evidence source ${expected.key} role`);
	const expectedWeight = expected.weight === null ? null : fixed12(expected.weight, `Evidence source ${expected.key} weight`);
	if (source.weight !== expectedWeight) throw new Error(`Evidence source ${expected.key} weight does not match the configured catalog.`);
	if (source.status !== 'available' && source.status !== 'unavailable') throw new Error(`Evidence source ${expected.key} status is invalid.`);
	if (typeof source.transport !== 'string' || !TRANSPORTS.has(source.transport)) throw new Error(`Evidence source ${expected.key} transport is invalid.`);
	if (typeof source.streamState !== 'string' || !FEED_STATES.has(source.streamState)) throw new Error(`Evidence source ${expected.key} stream state is invalid.`);
	const transport = source.transport as MarketTransport;
	const streamState = source.streamState as MarketFeedState;
	const fallbackActive = boolean(source.fallbackActive, `Evidence source ${expected.key} fallback flag`);
	if (fallbackActive !== (transport === 'rest-fallback' || streamState === 'fallback')) {
		throw new Error(`Evidence source ${expected.key} fallback flag is inconsistent.`);
	}

	const bid = nullableFixed12(source.bid, `Evidence source ${expected.key} bid`, true);
	const ask = nullableFixed12(source.ask, `Evidence source ${expected.key} ask`, true);
	const midpoint = nullableFixed12(source.midpoint, `Evidence source ${expected.key} midpoint`, true);
	const observedAt = nullableTimestamp(source.observedAt, `Evidence source ${expected.key} observedAt`);
	const receivedAt = nullableTimestamp(source.receivedAt, `Evidence source ${expected.key} receivedAt`);
	const quality = object(source.quality, `Evidence source ${expected.key} quality`);
	const accepted = boolean(quality.accepted, `Evidence source ${expected.key} quality accepted`);
	const codes = rejectionCodes(quality.rejectionCodes, `Evidence source ${expected.key} rejection codes`);
	if (accepted !== (source.status === 'available' && codes.length === 0)) {
		throw new Error(`Evidence source ${expected.key} quality decision is inconsistent.`);
	}
	if (source.status === 'available') {
		if (bid === null || ask === null || midpoint === null || observedAt === null || receivedAt === null || transport === 'none') {
			throw new Error(`Available evidence source ${expected.key} is incomplete.`);
		}
		if (Number(ask) < Number(bid)) throw new Error(`Evidence source ${expected.key} has a crossed order book.`);
	} else {
		if (bid !== null || ask !== null || midpoint !== null) {
			throw new Error(`Unavailable evidence source ${expected.key} must not carry quote values.`);
		}
		if (!codes.includes('unavailable')) {
			throw new Error(`Unavailable evidence source ${expected.key} lacks the unavailable decision code.`);
		}
	}

	return {
		key: expected.key,
		venue: expected.venue,
		pair: expected.pair,
		role: expected.role,
		weight: expectedWeight,
		status: source.status,
		bid,
		ask,
		midpoint,
		observedAt,
		receivedAt,
		transport,
		streamState,
		fallbackActive,
		quality: {
			accepted,
			spreadBps: nullableFixed12(quality.spreadBps, `Evidence source ${expected.key} spreadBps`),
			sourceAgeMs: nullableFixed12(quality.sourceAgeMs, `Evidence source ${expected.key} sourceAgeMs`),
			receiptLagMs: nullableFixed12(quality.receiptLagMs, `Evidence source ${expected.key} receiptLagMs`),
			observationSkewMs: nullableFixed12(quality.observationSkewMs, `Evidence source ${expected.key} observationSkewMs`),
			deviationFromMedianBps: nullableFixed12(quality.deviationFromMedianBps, `Evidence source ${expected.key} deviationFromMedianBps`),
			stablecoinPegDeviationBps: nullableFixed12(quality.stablecoinPegDeviationBps, `Evidence source ${expected.key} stablecoinPegDeviationBps`),
			rejectionCodes: codes,
		},
	};
}

function canonicalQualityMetric(value: number | null, field: string) {
	return nullableNumber(value, field);
}

/**
 * Recompute every derived source field from the frozen top-of-book and time
 * observations. The coordinator is not trusted to decide acceptance or to
 * supply a midpoint/metric that signers merely echo.
 */
function deriveSources(sources: readonly MarketEvidenceSourceV1[], generatedAt: string) {
	const withDerivedMidpoints = sources.map((source): MarketEvidenceSourceV1 => ({
		...source,
		midpoint: source.status === 'available'
			? derivedMidpoint(source.bid!, source.ask!, `Evidence source ${source.key} midpoint`)
			: null,
	}));
	const qualityByKey = assessMarketQuality(withDerivedMidpoints.map((source) => ({
		key: source.key,
		status: source.status,
		bid: source.bid === null ? null : Number(source.bid),
		ask: source.ask === null ? null : Number(source.ask),
		midpoint: source.midpoint === null ? null : Number(source.midpoint),
		observedAt: source.observedAt,
		receivedAt: source.receivedAt,
	})), Date.parse(generatedAt));

	return withDerivedMidpoints.map((source): MarketEvidenceSourceV1 => {
		const quality = qualityByKey.get(source.key)!;
		return {
			...source,
			quality: {
				accepted: quality.accepted,
				spreadBps: canonicalQualityMetric(quality.spreadBps, `Evidence source ${source.key} spreadBps`),
				sourceAgeMs: canonicalQualityMetric(quality.sourceAgeMs, `Evidence source ${source.key} sourceAgeMs`),
				receiptLagMs: canonicalQualityMetric(quality.receiptLagMs, `Evidence source ${source.key} receiptLagMs`),
				observationSkewMs: canonicalQualityMetric(quality.observationSkewMs, `Evidence source ${source.key} observationSkewMs`),
				deviationFromMedianBps: canonicalQualityMetric(quality.deviationFromMedianBps, `Evidence source ${source.key} deviationFromMedianBps`),
				stablecoinPegDeviationBps: canonicalQualityMetric(quality.stablecoinPegDeviationBps, `Evidence source ${source.key} stablecoinPegDeviationBps`),
				rejectionCodes: rejectionCodes(
					quality.rejectionReasons.map((reason) => reason.code),
					`Evidence source ${source.key} rejection codes`,
				),
			},
		};
	});
}

function deriveStrict(sources: readonly MarketEvidenceSourceV1[]): MarketEvidenceV1['strict'] {
	if (!sources.every((source) => source.quality.accepted)) {
		return { status: 'suspended', tbcUsdt: null, tbcUsd: null };
	}
	const byKey = new Map(sources.map((source) => [source.key, source] as const));
	const midpoint = (key: MarketSourceKey) => decimalUnits(byKey.get(key)!.midpoint!);
	const weight = (key: MarketSourceKey) => decimalUnits(byKey.get(key)!.weight!);

	// Preserve the documented formula exactly with integer fixed-point math:
	// (Hyperliquid TBC/USDC * USDC/USDT * 50%) + LBank*40% + MEXC*10%.
	// A single rounding occurs at the composite boundary, then once more for the
	// documented TBC/USDT -> TBC/USD conversion.
	const weightedNumerator = midpoint('hyperliquid-tbc-usdc')
		* midpoint('kraken-usdc-usdt')
		* weight('hyperliquid-tbc-usdc')
		+ midpoint('lbank-tbc-usdt') * DECIMAL_SCALE * weight('lbank-tbc-usdt')
		+ midpoint('mexc-tbc-usdt') * DECIMAL_SCALE * weight('mexc-tbc-usdt');
	const tbcUsdtUnits = roundedDivide(weightedNumerator, DECIMAL_SCALE * DECIMAL_SCALE);
	const tbcUsdUnits = roundedDivide(tbcUsdtUnits * midpoint('kraken-usdt-usd'), DECIMAL_SCALE);
	return {
		status: 'available',
		tbcUsdt: decimalFromUnits(tbcUsdtUnits, 'Market evidence strict TBC/USDT'),
		tbcUsd: decimalFromUnits(tbcUsdUnits, 'Market evidence strict TBC/USD'),
	};
}

function assertDerivedSource(supplied: MarketEvidenceSourceV1, derived: MarketEvidenceSourceV1) {
	if (supplied.midpoint !== derived.midpoint) {
		throw new Error(`Evidence source ${supplied.key} midpoint does not match its bid/ask derivation.`);
	}
	if (JSON.stringify(supplied.quality) !== JSON.stringify(derived.quality)) {
		throw new Error(`Evidence source ${supplied.key} quality does not match the independently derived policy decision.`);
	}
}

function result(evidence: MarketEvidenceV1): MarketEvidenceV1Result {
	const accepted = evidence.sources.filter((source) => source.quality.accepted);
	const oldest = accepted.reduce<number | null>((current, source) => {
		const observed = Date.parse(source.observedAt!);
		return current === null || observed < current ? observed : current;
	}, null);
	const canonicalJson = JSON.stringify(evidence);
	const generatedAtSeconds = BigInt(Math.floor(Date.parse(evidence.generatedAt) / 1_000));
	const oldestAcceptedObservedAtSeconds = oldest === null ? null : BigInt(Math.floor(oldest / 1_000));
	return {
		evidence,
		canonicalJson,
		evidenceHash: keccak256(stringToHex(canonicalJson)),
		acceptedSourceCount: evidence.acceptedSourceCount,
		oldestAcceptedObservedAtSeconds,
		reportObservedAtSeconds: oldestAcceptedObservedAtSeconds ?? generatedAtSeconds,
	};
}

/**
 * Validate untrusted evidence and rebuild it in one property/source/code order.
 * Prose fields are deliberately absent so UI wording cannot change a report ID.
 */
function canonicalizeMarketEvidenceV1Internal(value: unknown, verifySuppliedDerivations: boolean): MarketEvidenceV1Result {
	const input = object(value, 'Market evidence');
	exactString(input.schemaVersion, MARKET_EVIDENCE_V1_SCHEMA, 'Market evidence schema');
	exactString(input.pair, MARKET_REPORT_V1_POLICY.pair, 'Market evidence pair');
	exactString(input.formulaVersion, MARKET_REPORT_V1_POLICY.formulaVersion, 'Market evidence formula');
	exactString(input.qualityPolicyVersion, MARKET_REPORT_V1_POLICY.qualityPolicyVersion, 'Market evidence quality policy');
	exactString(input.producerMode, 'websocket-aggregator', 'Market evidence producer mode');
	const generatedAt = timestamp(input.generatedAt, 'Market evidence generatedAt');
	if (!Array.isArray(input.sources) || input.sources.length !== MARKET_SOURCE_SPECS.length) {
		throw new Error('Market evidence must contain the complete source catalog.');
	}
	const byKey = new Map<string, unknown>();
	for (const candidate of input.sources) {
		const source = object(candidate, 'Market evidence source');
		if (typeof source.key !== 'string' || !SOURCE_KEYS.has(source.key)) throw new Error('Market evidence contains an unknown source key.');
		if (byKey.has(source.key)) throw new Error('Market evidence contains a duplicate source key.');
		byKey.set(source.key, candidate);
	}
	const suppliedSources = MARKET_SOURCE_SPECS.map((expected) => canonicalSource(byKey.get(expected.key), expected));
	const sources = deriveSources(suppliedSources, generatedAt);
	if (verifySuppliedDerivations) {
		for (let index = 0; index < sources.length; index += 1) {
			assertDerivedSource(suppliedSources[index], sources[index]);
		}
	}
	const acceptedSourceCount = sources.filter((source) => source.quality.accepted).length;
	if (input.sourceCount !== MARKET_SOURCE_SPECS.length
		|| verifySuppliedDerivations && input.acceptedSourceCount !== acceptedSourceCount) {
		throw new Error('Market evidence source counts are inconsistent.');
	}
	const strict = object(input.strict, 'Market evidence strict result');
	if (strict.status !== 'available' && strict.status !== 'suspended') throw new Error('Market evidence strict status is invalid.');
	const suppliedStrict = {
		status: strict.status,
		tbcUsdt: nullableFixed12(strict.tbcUsdt, 'Market evidence strict TBC/USDT', true),
		tbcUsd: nullableFixed12(strict.tbcUsd, 'Market evidence strict TBC/USD', true),
	} as MarketEvidenceV1['strict'];
	const suppliedStrictAvailable = suppliedStrict.status === 'available';
	if (suppliedStrictAvailable !== (suppliedStrict.tbcUsdt !== null && suppliedStrict.tbcUsd !== null)) {
		throw new Error('Market evidence strict prices do not match its status.');
	}
	const derivedStrict = deriveStrict(sources);
	if (verifySuppliedDerivations && JSON.stringify(suppliedStrict) !== JSON.stringify(derivedStrict)) {
		throw new Error('Market evidence strict result does not match the independently derived weighted price.');
	}

	return result({
		schemaVersion: MARKET_EVIDENCE_V1_SCHEMA,
		pair: MARKET_REPORT_V1_POLICY.pair,
		formulaVersion: MARKET_REPORT_V1_POLICY.formulaVersion,
		qualityPolicyVersion: MARKET_REPORT_V1_POLICY.qualityPolicyVersion,
		producerMode: 'websocket-aggregator',
		generatedAt,
		strict: derivedStrict,
		sourceCount: MARKET_SOURCE_SPECS.length,
		acceptedSourceCount,
		sources,
	});
}

export function canonicalizeMarketEvidenceV1(value: unknown): MarketEvidenceV1Result {
	return canonicalizeMarketEvidenceV1Internal(value, true);
}

/** Freeze the report-relevant subset of a live snapshot into deterministic v1 evidence. */
export function buildMarketEvidenceV1(snapshot: TbcMarketSnapshot): MarketEvidenceV1Result {
	const evidence: MarketEvidenceV1 = {
		schemaVersion: MARKET_EVIDENCE_V1_SCHEMA,
		pair: MARKET_REPORT_V1_POLICY.pair,
		formulaVersion: MARKET_REPORT_V1_POLICY.formulaVersion,
		qualityPolicyVersion: MARKET_REPORT_V1_POLICY.qualityPolicyVersion,
		producerMode: snapshot.mode,
		generatedAt: new Date(Date.parse(snapshot.generatedAt)).toISOString(),
		strict: {
			status: snapshot.strictEstimate.status,
			tbcUsdt: nullableNumber(snapshot.strictEstimate.tbcUsdt, 'Market evidence strict TBC/USDT', true),
			tbcUsd: nullableNumber(snapshot.strictEstimate.tbcUsd, 'Market evidence strict TBC/USD', true),
		},
		sourceCount: snapshot.sources.length,
		acceptedSourceCount: snapshot.sources.filter((source) => source.quality.accepted).length,
		sources: snapshot.sources.map((source) => ({
			key: source.key,
			venue: source.venue,
			pair: source.pair,
			role: source.role,
			weight: source.weight === null ? null : fixed12(source.weight, `Evidence source ${source.key} weight`),
			status: source.status,
			bid: nullableNumber(source.bid, `Evidence source ${source.key} bid`, true),
			ask: nullableNumber(source.ask, `Evidence source ${source.key} ask`, true),
			midpoint: nullableNumber(source.midpoint, `Evidence source ${source.key} midpoint`, true),
			observedAt: source.observedAt === null ? null : new Date(Date.parse(source.observedAt)).toISOString(),
			receivedAt: source.receivedAt === null ? null : new Date(Date.parse(source.receivedAt)).toISOString(),
			transport: source.transport,
			streamState: source.streamState,
			fallbackActive: source.transport === 'rest-fallback' || source.streamState === 'fallback',
			quality: {
				accepted: source.quality.accepted,
				spreadBps: nullableNumber(source.quality.spreadBps, `Evidence source ${source.key} spreadBps`),
				sourceAgeMs: nullableNumber(source.quality.sourceAgeMs, `Evidence source ${source.key} sourceAgeMs`),
				receiptLagMs: nullableNumber(source.quality.receiptLagMs, `Evidence source ${source.key} receiptLagMs`),
				observationSkewMs: nullableNumber(source.quality.observationSkewMs, `Evidence source ${source.key} observationSkewMs`),
				deviationFromMedianBps: nullableNumber(source.quality.deviationFromMedianBps, `Evidence source ${source.key} deviationFromMedianBps`),
				stablecoinPegDeviationBps: nullableNumber(source.quality.stablecoinPegDeviationBps, `Evidence source ${source.key} stablecoinPegDeviationBps`),
				rejectionCodes: source.quality.rejectionReasons.map((reason) => reason.code),
			},
		})),
	};
	// Snapshot midpoint/quality/strict fields are presentation output from the
	// coordinator. Rebuild the signable representation from raw quotes here;
	// every independent signer repeats and verifies the same derivation.
	return canonicalizeMarketEvidenceV1Internal(evidence, false);
}

export function hashMarketEvidenceV1(value: unknown) {
	return canonicalizeMarketEvidenceV1(value).evidenceHash;
}
