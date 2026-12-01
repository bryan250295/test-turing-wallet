import {
	MARKET_QUALITY_POLICY,
	marketSourceSpec,
	type MarketQualityRejectionCode,
	type MarketSourceKey,
} from '../../../shared/src/config/market';

export interface MarketQualityCandidate {
	key: MarketSourceKey;
	status: 'available' | 'unavailable';
	bid: number | null;
	ask: number | null;
	midpoint: number | null;
	observedAt: string | null;
	receivedAt: string | null;
}

export interface MarketQualityRejection {
	code: MarketQualityRejectionCode;
	message: string;
}

export interface MarketSourceQuality {
	accepted: boolean;
	spreadBps: number | null;
	sourceAgeMs: number | null;
	receiptLagMs: number | null;
	observationSkewMs: number | null;
	deviationFromMedianBps: number | null;
	stablecoinPegDeviationBps: number | null;
	rejectionReasons: MarketQualityRejection[];
}

interface MutableQuality extends Omit<MarketSourceQuality, 'accepted'> {
	rejectionReasons: MarketQualityRejection[];
}

function parsedTime(value: string | null) {
	if (!value) return null;
	const parsed = Date.parse(value);
	return Number.isFinite(parsed) ? parsed : null;
}

function median(values: readonly number[]) {
	const ordered = [...values].sort((left, right) => left - right);
	const middle = Math.floor(ordered.length / 2);
	return ordered.length % 2 ? ordered[middle] : (ordered[middle - 1] + ordered[middle]) / 2;
}

function basisPoints(numerator: number, denominator: number) {
	return Math.abs(numerator) / denominator * 10_000;
}

function exceedsLimit(value: number, limit: number) {
	// Decimal market inputs are represented as binary floats. The small margin
	// keeps a mathematically exact boundary from failing on representation noise.
	return value > limit + 1e-9;
}

function reject(quality: MutableQuality, code: MarketQualityRejectionCode, message: string) {
	if (!quality.rejectionReasons.some((reason) => reason.code === code)) {
		quality.rejectionReasons.push({ code, message });
	}
}

/**
 * Evaluate only the quality signals the current feeds actually provide.
 * Order-book depth and recent-trade age remain explicitly out of scope until
 * the exchange adapters collect those fields.
 */
export function assessMarketQuality(candidates: readonly MarketQualityCandidate[], now = Date.now()) {
	const byKey = new Map(candidates.map((candidate) => [candidate.key, candidate] as const));
	const mutable = new Map<MarketSourceKey, MutableQuality>();

	for (const candidate of candidates) {
		const observedAt = parsedTime(candidate.observedAt);
		const receivedAt = parsedTime(candidate.receivedAt);
		const quality: MutableQuality = {
			spreadBps: candidate.bid != null && candidate.ask != null && candidate.midpoint != null
				? basisPoints(candidate.ask - candidate.bid, candidate.midpoint)
				: null,
			sourceAgeMs: observedAt != null && receivedAt != null
				? Math.max(0, now - Math.min(observedAt, receivedAt))
				: null,
			receiptLagMs: observedAt != null && receivedAt != null ? receivedAt - observedAt : null,
			observationSkewMs: null,
			deviationFromMedianBps: null,
			stablecoinPegDeviationBps: null,
			rejectionReasons: [],
		};
		if (quality.sourceAgeMs != null && quality.sourceAgeMs > MARKET_QUALITY_POLICY.maxSourceAgeMs) {
			reject(quality, 'stale-source', `The source is older than ${MARKET_QUALITY_POLICY.maxSourceAgeMs / 1_000} seconds.`);
		}

		if (candidate.status !== 'available') {
			reject(quality, 'unavailable', 'The source has no fresh usable quote.');
		} else {
			if (observedAt == null || receivedAt == null || observedAt > now + MARKET_QUALITY_POLICY.maxFutureSkewMs || receivedAt > now + MARKET_QUALITY_POLICY.maxFutureSkewMs) {
				reject(quality, 'future-timestamp', `The source timestamp is more than ${MARKET_QUALITY_POLICY.maxFutureSkewMs / 1_000} seconds in the future.`);
			}
			if (quality.receiptLagMs == null || quality.receiptLagMs < -MARKET_QUALITY_POLICY.maxFutureSkewMs || quality.receiptLagMs > MARKET_QUALITY_POLICY.maxReceiptLagMs) {
				reject(quality, 'receipt-lag', `Observation-to-receipt delay is outside the learning limit of ${MARKET_QUALITY_POLICY.maxReceiptLagMs / 1_000} seconds.`);
			}
			const spreadLimit = marketSourceSpec(candidate.key).role === 'conversion'
				? MARKET_QUALITY_POLICY.maxConversionSpreadBps
				: MARKET_QUALITY_POLICY.maxTbcSpreadBps;
			if (quality.spreadBps == null || exceedsLimit(quality.spreadBps, spreadLimit)) {
				reject(quality, 'wide-spread', `Bid/ask spread exceeds the learning limit of ${spreadLimit} bps.`);
			}
			if (marketSourceSpec(candidate.key).role === 'conversion' && candidate.midpoint != null) {
				quality.stablecoinPegDeviationBps = basisPoints(candidate.midpoint - 1, 1);
				if (exceedsLimit(quality.stablecoinPegDeviationBps, MARKET_QUALITY_POLICY.maxStablecoinPegDeviationBps)) {
					reject(quality, 'stablecoin-depeg', `Stablecoin conversion is more than ${MARKET_QUALITY_POLICY.maxStablecoinPegDeviationBps} bps from parity.`);
				}
			}
		}
		mutable.set(candidate.key, quality);
	}

	// Observation skew is meaningful between the three sources measuring the
	// same TBC market. Independent stablecoin conversion pairs can legitimately
	// update less often and are governed by their own freshness limit instead.
	const timeEligible = candidates.filter((candidate) => {
		const quality = mutable.get(candidate.key)!;
		return marketSourceSpec(candidate.key).role === 'tbc-market'
			&& candidate.status === 'available'
			&& quality.rejectionReasons.length === 0
			&& parsedTime(candidate.observedAt) != null;
	});
	const newestObservation = timeEligible.length
		? Math.max(...timeEligible.map((candidate) => parsedTime(candidate.observedAt)!))
		: null;
	if (newestObservation != null) {
		for (const candidate of timeEligible) {
			const quality = mutable.get(candidate.key)!;
			quality.observationSkewMs = newestObservation - parsedTime(candidate.observedAt)!;
			if (exceedsLimit(quality.observationSkewMs, MARKET_QUALITY_POLICY.maxObservationSkewMs)) {
				reject(quality, 'observation-skew', `Observation lags the newest source by more than ${MARKET_QUALITY_POLICY.maxObservationSkewMs / 1_000} seconds.`);
			}
		}
	}

	const preliminarilyAccepted = (key: MarketSourceKey) => {
		const candidate = byKey.get(key);
		const quality = mutable.get(key);
		return candidate?.status === 'available' && quality?.rejectionReasons.length === 0 && candidate.midpoint != null;
	};
	const normalizedTbc = new Map<MarketSourceKey, number>();
	if (preliminarilyAccepted('hyperliquid-tbc-usdc') && preliminarilyAccepted('kraken-usdc-usdt')) {
		normalizedTbc.set(
			'hyperliquid-tbc-usdc',
			byKey.get('hyperliquid-tbc-usdc')!.midpoint! * byKey.get('kraken-usdc-usdt')!.midpoint!,
		);
	}
	for (const key of ['lbank-tbc-usdt', 'mexc-tbc-usdt'] as const) {
		if (preliminarilyAccepted(key)) normalizedTbc.set(key, byKey.get(key)!.midpoint!);
	}

	// Three independent TBC markets are required before a median can identify a
	// single outlier. With only two values, deviation remains unevaluated.
	if (normalizedTbc.size === 3) {
		const center = median([...normalizedTbc.values()]);
		for (const [key, price] of normalizedTbc) {
			const quality = mutable.get(key)!;
			quality.deviationFromMedianBps = basisPoints(price - center, center);
			if (exceedsLimit(quality.deviationFromMedianBps, MARKET_QUALITY_POLICY.maxTbcDeviationBps)) {
				reject(quality, 'tbc-deviation', `Normalized TBC price differs from the source median by more than ${MARKET_QUALITY_POLICY.maxTbcDeviationBps} bps.`);
			}
		}
	}

	return new Map<MarketSourceKey, MarketSourceQuality>(candidates.map((candidate) => {
		const quality = mutable.get(candidate.key)!;
		return [candidate.key, {
			...quality,
			accepted: candidate.status === 'available' && quality.rejectionReasons.length === 0,
		}] as const;
	}));
}
