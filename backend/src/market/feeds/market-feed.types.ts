import {
	marketQuoteIdentity,
	marketSourceSpec,
	type MarketFeedId,
	type MarketFeedState,
	type MarketRole,
	type MarketSourceKey,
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

export function record(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Unexpected market WebSocket message.');
	return value as Record<string, unknown>;
}

export function positive(value: unknown): number {
	const parsed = typeof value === 'number' ? value : Number(value);
	if (!Number.isFinite(parsed) || parsed <= 0) throw new Error('Market feed returned an invalid price.');
	return parsed;
}
