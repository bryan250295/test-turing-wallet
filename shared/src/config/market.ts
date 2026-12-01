export const MARKET_STREAM_VERSION = 1 as const;

export const MARKET_FEED_STATES = ['idle', 'connecting', 'live', 'retrying', 'fallback', 'stopped'] as const;
export const MARKET_TRANSPORTS = ['websocket', 'rest-fallback', 'none'] as const;
export const MARKET_FEED_IDS = ['hyperliquid', 'lbank', 'mexc', 'kraken'] as const;
export const MARKET_VENUES = ['Hyperliquid', 'LBank', 'MEXC', 'Kraken'] as const;
export const MARKET_ROLES = ['tbc-market', 'conversion'] as const;

export type MarketFeedState = typeof MARKET_FEED_STATES[number];
export type MarketTransport = typeof MARKET_TRANSPORTS[number];
export type MarketFeedId = typeof MARKET_FEED_IDS[number];
export type MarketVenue = typeof MARKET_VENUES[number];
export type MarketRole = typeof MARKET_ROLES[number];

interface MarketSourceShape {
	key: string;
	feedId: MarketFeedId;
	venue: MarketVenue;
	pair: string;
	role: MarketRole;
	weight: number | null;
}

export const MARKET_SOURCE_SPECS = [
	{ key: 'hyperliquid-tbc-usdc', feedId: 'hyperliquid', venue: 'Hyperliquid', pair: 'TBC/USDC', role: 'tbc-market', weight: 0.5 },
	{ key: 'lbank-tbc-usdt', feedId: 'lbank', venue: 'LBank', pair: 'TBC/USDT', role: 'tbc-market', weight: 0.4 },
	{ key: 'mexc-tbc-usdt', feedId: 'mexc', venue: 'MEXC', pair: 'TBC/USDT', role: 'tbc-market', weight: 0.1 },
	{ key: 'kraken-usdc-usdt', feedId: 'kraken', venue: 'Kraken', pair: 'USDC/USDT', role: 'conversion', weight: null },
	{ key: 'kraken-usdt-usd', feedId: 'kraken', venue: 'Kraken', pair: 'USDT/USD', role: 'conversion', weight: null },
] as const satisfies readonly MarketSourceShape[];

type MarketSourceSpec = typeof MARKET_SOURCE_SPECS[number];
export type MarketSourceKey = MarketSourceSpec['key'];
type MarketSourceSpecFor<K extends MarketSourceKey> = Extract<MarketSourceSpec, { key: K }>;

export function marketSourceSpec<K extends MarketSourceKey>(key: K): MarketSourceSpecFor<K> {
	const spec = MARKET_SOURCE_SPECS.find((candidate) => candidate.key === key);
	if (!spec) throw new Error(`Unknown market source ${key}.`);
	return spec as MarketSourceSpecFor<K>;
}

export function marketQuoteIdentity<K extends MarketSourceKey>(key: K) {
	const spec = marketSourceSpec(key);
	return { key: spec.key, venue: spec.venue, pair: spec.pair, role: spec.role, weight: spec.weight };
}

export function marketCompositeWeight(key: MarketSourceKey) {
	const weight = marketSourceSpec(key).weight;
	if (weight == null) throw new Error(`Market source ${key} does not have a composite weight.`);
	return weight;
}
