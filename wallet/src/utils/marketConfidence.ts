export type MarketConfidenceLevel = 'high' | 'limited' | 'unavailable';

export type MarketDeliveryState = 'off' | 'connecting' | 'connected' | 'reconnecting' | 'stopped';

export const MARKET_CONFIDENCE_POLICY_VERSION = 'learning-confidence-v1';

interface ConfidenceSource {
	venue: string;
	pair: string;
	status: 'available' | 'unavailable';
	transport: 'websocket' | 'rest-fallback' | 'none';
	streamState: string;
	observedAt: string | null;
	receivedAt: string | null;
	quality: {
		accepted: boolean;
		rejectionReasons: ReadonlyArray<{ code: string; message: string }>;
	};
}

export interface ConfidenceSnapshot {
	generatedAt: string;
	sourceStaleSeconds: number;
	qualityPolicy: { version: string; evaluatesDepth?: boolean; evaluatesRecentTrades?: boolean };
	strictEstimate: { status: 'available' | 'suspended'; tbcUsd: number | null };
	indicativeEstimate: { tbcUsd: number | null; coverageWeight: number };
	sources: ReadonlyArray<ConfidenceSource>;
}

export interface MarketConfidence {
	level: MarketConfidenceLevel;
	label: 'High' | 'Limited' | 'Unavailable';
	summary: string;
	reasons: string[];
	boundary: string;
	policyVersion: typeof MARKET_CONFIDENCE_POLICY_VERSION;
}

const CONFIDENCE_BOUNDARY = 'Reference confidence only. It is not a signed price proof and is not production-safe for trading, borrowing or liquidation.';

function percentage(weight: number) {
	return `${Math.round(Math.max(0, Math.min(1, weight)) * 100)}%`;
}

function unavailable(summary: string, reasons: string[]): MarketConfidence {
	return { level: 'unavailable', label: 'Unavailable', summary, reasons, boundary: CONFIDENCE_BOUNDARY, policyVersion: MARKET_CONFIDENCE_POLICY_VERSION };
}

export function deriveMarketConfidence(
	snapshot: ConfidenceSnapshot | null,
	deliveryState: MarketDeliveryState,
	now = Date.now(),
	liveError = '',
): MarketConfidence {
	if (!snapshot) {
		return unavailable('No validated market snapshot is currently available.', [
			liveError || 'Waiting for the backend aggregator to provide a validated snapshot.',
		]);
	}

	const generatedAt = Date.parse(snapshot.generatedAt);
	const staleAfterMs = snapshot.sourceStaleSeconds * 1_000;
	if (!Number.isFinite(generatedAt) || !Number.isFinite(staleAfterMs) || staleAfterMs <= 0) {
		return unavailable('The market snapshot has invalid freshness metadata.', [
			'Freshness cannot be established from the backend response.',
		]);
	}

	const ageMs = Math.max(0, now - generatedAt);
	if (ageMs > staleAfterMs) {
		return unavailable('The last validated market snapshot is stale.', [
			`Snapshot age ${Math.ceil(ageMs / 1_000)}s exceeds the ${snapshot.sourceStaleSeconds}s learning policy limit.`,
			'Displaying the cached TBC/USD value has been stopped until a fresh snapshot arrives.',
		]);
	}

	const expiredContributors = snapshot.sources.filter((source) => {
		if (source.status !== 'available' || !source.quality.accepted) return false;
		const observedAt = source.observedAt == null ? Number.NaN : Date.parse(source.observedAt);
		const receivedAt = source.receivedAt == null ? Number.NaN : Date.parse(source.receivedAt);
		return !Number.isFinite(observedAt) || !Number.isFinite(receivedAt)
			|| now - Math.min(observedAt, receivedAt) > staleAfterMs;
	});
	if (expiredContributors.length > 0) {
		return unavailable('A source used by the displayed snapshot has expired locally.', [
			...expiredContributors.map((source) => `${source.venue} ${source.pair} is older than the ${snapshot.sourceStaleSeconds}s learning policy limit.`),
			'The frontend does not recompute a new price from cached inputs, so the previous TBC/USD value is hidden.',
		]);
	}

	const coverage = Math.max(0, Math.min(1, snapshot.indicativeEstimate.coverageWeight));
	const usdEstimate = snapshot.strictEstimate.tbcUsd ?? snapshot.indicativeEstimate.tbcUsd;
	if (coverage <= 0 || usdEstimate == null || !Number.isFinite(usdEstimate) || usdEstimate <= 0) {
		const acceptedCount = snapshot.sources.filter((source) => source.status === 'available' && source.quality.accepted).length;
		const reasons = [`${acceptedCount}/${snapshot.sources.length} sources pass the current snapshot checks; weighted TBC coverage is ${percentage(coverage)}.`];
		if (snapshot.indicativeEstimate.tbcUsd == null) reasons.push('A current TBC/USD estimate cannot be formed, including the required USD conversion.');
		for (const source of snapshot.sources) {
			for (const rejection of source.quality.rejectionReasons) {
				reasons.push(`${source.venue} ${source.pair}: [${rejection.code}] ${rejection.message}`);
			}
		}
		return unavailable('The accepted inputs cannot produce a current TBC/USD estimate.', reasons);
	}

	const acceptedSources = snapshot.sources.filter((source) => source.status === 'available' && source.quality.accepted);
	const rejectedSources = snapshot.sources.filter((source) => source.status !== 'available' || !source.quality.accepted);
	const degradedTransports = snapshot.sources.filter((source) => source.transport !== 'websocket');
	const degradedStreams = snapshot.sources.filter((source) => source.streamState !== 'live');
	const high = snapshot.strictEstimate.status === 'available'
		&& snapshot.strictEstimate.tbcUsd != null
		&& coverage === 1
		&& acceptedSources.length === snapshot.sources.length
		&& degradedTransports.length === 0
		&& degradedStreams.length === 0
		&& deliveryState === 'connected'
		&& !liveError;

	if (high) {
		return {
			level: 'high',
			label: 'High',
			summary: 'The fresh reference quote has complete coverage and all live delivery checks pass.',
			reasons: [
				`${acceptedSources.length}/${snapshot.sources.length} sources are accepted under ${snapshot.qualityPolicy.version}.`,
				'Weighted TBC coverage is 100%, including both stablecoin conversion feeds.',
				'All exchange feeds and the browser-to-backend stream are live over WebSocket.',
			],
			boundary: CONFIDENCE_BOUNDARY,
			policyVersion: MARKET_CONFIDENCE_POLICY_VERSION,
		};
	}

	const reasons: string[] = [
		`${acceptedSources.length}/${snapshot.sources.length} sources are accepted; weighted TBC coverage is ${percentage(coverage)}.`,
	];
	if (snapshot.strictEstimate.status !== 'available') reasons.push('The strict composite is suspended; the displayed value is indicative.');
	if (deliveryState !== 'connected') reasons.push(`Browser-to-backend WebSocket state is ${deliveryState}.`);
	if (liveError) reasons.push(`Latest live update warning: ${liveError}`);
	for (const source of degradedTransports) {
		reasons.push(`${source.venue} ${source.pair} uses ${source.transport === 'rest-fallback' ? 'REST fallback' : 'no quote transport'}.`);
	}
	for (const source of degradedStreams) {
		reasons.push(`${source.venue} ${source.pair} feed state is ${source.streamState}.`);
	}
	for (const source of rejectedSources) {
		if (source.quality.rejectionReasons.length === 0) reasons.push(`${source.venue} ${source.pair} is unavailable.`);
		for (const rejection of source.quality.rejectionReasons) {
			reasons.push(`${source.venue} ${source.pair}: [${rejection.code}] ${rejection.message}`);
		}
	}

	return {
		level: 'limited',
		label: 'Limited',
		summary: 'A fresh reference value exists, but at least one coverage, quality or delivery signal is degraded.',
		reasons: [...new Set(reasons)],
		boundary: CONFIDENCE_BOUNDARY,
		policyVersion: MARKET_CONFIDENCE_POLICY_VERSION,
	};
}
