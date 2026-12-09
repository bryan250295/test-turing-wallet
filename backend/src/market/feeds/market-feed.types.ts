import {
	MARKET_SOURCE_PROVENANCE_SCHEMA_VERSION,
	marketQuoteIdentity,
	marketSourceSpec,
	type MarketFeedId,
	type MarketFeedState,
	type MarketRole,
	type MarketSourceKey,
	type MarketSourceProvenance,
	type MarketSourceTimestampBasis,
	type MarketTransport,
	type MarketVenue,
} from '../../../../shared/src/config/market';

export { marketQuoteIdentity, marketSourceSpec };
export type { MarketFeedId, MarketFeedState, MarketSourceKey, MarketTransport };

export interface MarketFeedQuote {
	key: MarketSourceKey;
	venue: MarketVenue;
	pair: string;
	role: MarketRole;
	weight: number | null;
	bid: number;
	ask: number;
	observedAt: string;
	receivedAt: string;
	provenance: MarketSourceProvenance;
}

export interface MarketFeedStatus {
	feedId: MarketFeedId;
	state: MarketFeedState;
	error: string | null;
}

export interface MarketFeedCallbacks {
	onQuote: (quote: MarketFeedQuote) => boolean;
	onState: (status: MarketFeedStatus) => void;
}

export interface MarketFeed {
	readonly id: MarketFeedId;
	readonly sourceKeys: readonly MarketSourceKey[];
	start(callbacks: MarketFeedCallbacks): void;
	requestRecovery(): void;
	stop(): void;
}

export function checkedQuote<T extends Omit<MarketFeedQuote, 'receivedAt'>>(quote: T): MarketFeedQuote {
	if (!Number.isFinite(quote.bid) || quote.bid <= 0 || !Number.isFinite(quote.ask) || quote.ask <= 0 || quote.ask < quote.bid) {
		throw new Error('Market feed returned an invalid or crossed order book.');
	}
	if (!Number.isFinite(Date.parse(quote.observedAt))) throw new Error('Market feed returned an invalid timestamp.');
	return { ...quote, receivedAt: new Date().toISOString() };
}

/**
 * Project an upstream URL into a deliberately bounded public identity. Official
 * exchange hosts are shown; custom proxies remain usable but their hostnames are
 * redacted so an internal deployment name cannot leak through the public feed.
 */
export function quoteProvenance(
	key: MarketSourceKey,
	endpointUrl: string,
	timestampBasis: MarketSourceTimestampBasis,
): MarketSourceProvenance {
	const spec = marketSourceSpec(key);
	const endpoint = new URL(endpointUrl);
	const protocol = endpoint.protocol === 'wss:' ? 'wss'
		: endpoint.protocol === 'https:' ? 'https'
			: null;
	if (!protocol) throw new Error('Market source provenance requires a secure public endpoint protocol.');
	const officialHosts = protocol === 'wss'
		? spec.officialEndpointHosts.websocket
		: spec.officialEndpointHosts.rest;
	const hostname = endpoint.hostname.toLowerCase();
	const official = officialHosts.some((host) => host === hostname);
	return {
		schemaVersion: MARKET_SOURCE_PROVENANCE_SCHEMA_VERSION,
		feedId: spec.feedId,
		upstreamSymbol: spec.upstreamSymbol,
		endpoint: {
			protocol,
			host: official ? hostname : null,
			disclosure: official ? 'official' : 'custom-redacted',
		},
		timestampBasis,
		payloadAuthentication: 'none',
	};
}

export function record(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Unexpected market WebSocket message.');
	return value as Record<string, unknown>;
}

export function positive(value: unknown): number {
	const parsed = typeof value === 'number' ? value : Number(value);
	if (!Number.isFinite(parsed) || parsed <= 0) throw new Error('Market feed returned an invalid price.');
	return parsed;
}
