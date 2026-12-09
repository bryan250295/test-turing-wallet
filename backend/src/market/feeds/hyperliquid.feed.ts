import type { RawData, WebSocket } from 'ws';
import { marketRequestSymbol } from '../../../../shared/src/config/market';
import { ManagedMarketFeed } from './managed-market-feed';
import { checkedQuote, marketQuoteIdentity, marketSourceSpec, positive, quoteProvenance, record, type MarketFeedQuote } from './market-feed.types';

const SOURCE = marketSourceSpec('hyperliquid-tbc-usdc');
const WEBSOCKET_SYMBOL = marketRequestSymbol(SOURCE.key, 'websocket');
const ENDPOINT = 'wss://api.hyperliquid.xyz/ws';

export function parseHyperliquidBook(value: unknown, endpointUrl = ENDPOINT): MarketFeedQuote | null {
	const message = record(value);
	if (message.channel !== 'bbo' && message.channel !== 'l2Book') return null;
	const data = record(message.data);
	if (data.coin !== WEBSOCKET_SYMBOL) return null;

	let bid: Record<string, unknown>;
	let ask: Record<string, unknown>;
	if (message.channel === 'bbo') {
		if (!Array.isArray(data.bbo) || data.bbo.length !== 2 || !data.bbo[0] || !data.bbo[1]) return null;
		bid = record(data.bbo[0]);
		ask = record(data.bbo[1]);
	} else {
		if (!Array.isArray(data.levels) || !Array.isArray(data.levels[0]) || !Array.isArray(data.levels[1]) || !data.levels[0][0] || !data.levels[1][0]) return null;
		bid = record(data.levels[0][0]);
		ask = record(data.levels[1][0]);
	}

	const time = Number(data.time);
	const hasExchangeTime = Number.isFinite(time) && time > 0;
	return checkedQuote({
		...marketQuoteIdentity(SOURCE.key),
		bid: positive(bid.px), ask: positive(ask.px), observedAt: hasExchangeTime ? new Date(time).toISOString() : new Date().toISOString(),
		provenance: quoteProvenance(SOURCE.key, endpointUrl, hasExchangeTime ? 'exchange-event' : 'backend-receipt-fallback'),
	});
}

export class HyperliquidFeed extends ManagedMarketFeed {
	readonly id = SOURCE.feedId;
	readonly sourceKeys = [SOURCE.key] as const;
	protected readonly url = ENDPOINT;

	protected onOpen(socket: WebSocket) {
		// BBO is emitted only when the best prices change. This thin market can
		// remain unchanged past the first-quote timeout, while l2Book supplies an
		// immediate snapshot and then updates on subsequent blocks.
		socket.send(JSON.stringify({ method: 'subscribe', subscription: { type: 'l2Book', coin: WEBSOCKET_SYMBOL, nSigFigs: 5 } }));
	}

	protected onMessage(data: RawData, isBinary: boolean) {
		if (isBinary) throw new Error('Unexpected binary Hyperliquid message.');
		return parseHyperliquidBook(JSON.parse(this.text(data)) as unknown, this.url);
	}

	protected sendApplicationHeartbeat(socket: WebSocket) {
		socket.send(JSON.stringify({ method: 'ping' }));
	}
}
