import type { RawData, WebSocket } from 'ws';
import { marketRequestSymbol } from '../../../../shared/src/config/market';
import { ManagedMarketFeed } from './managed-market-feed';
import { checkedQuote, marketQuoteIdentity, marketSourceSpec, positive, quoteProvenance, record, type MarketFeedQuote, type MarketSourceKey } from './market-feed.types';

const USDC_USDT_SOURCE = marketSourceSpec('kraken-usdc-usdt');
const USDT_USD_SOURCE = marketSourceSpec('kraken-usdt-usd');
const USDC_USDT_WEBSOCKET_SYMBOL = marketRequestSymbol(USDC_USDT_SOURCE.key, 'websocket');
const USDT_USD_WEBSOCKET_SYMBOL = marketRequestSymbol(USDT_USD_SOURCE.key, 'websocket');
const ENDPOINT = 'wss://ws.kraken.com/v2';

const PAIRS = {
	[USDC_USDT_WEBSOCKET_SYMBOL]: USDC_USDT_SOURCE.key,
	[USDT_USD_WEBSOCKET_SYMBOL]: USDT_USD_SOURCE.key,
} as const satisfies Record<string, MarketSourceKey>;

export function parseKrakenTicker(value: unknown, endpointUrl = ENDPOINT): MarketFeedQuote | null {
	const message = record(value);
	if (message.channel !== 'ticker' || !Array.isArray(message.data) || !message.data[0]) return null;
	const ticker = record(message.data[0]);
	const key = PAIRS[String(ticker.symbol) as keyof typeof PAIRS];
	if (!key) return null;
	const hasExchangeTime = typeof ticker.timestamp === 'string' && Number.isFinite(Date.parse(ticker.timestamp));
	const timestamp = hasExchangeTime ? String(ticker.timestamp) : new Date().toISOString();
	return checkedQuote({
		...marketQuoteIdentity(key),
		bid: positive(ticker.bid), ask: positive(ticker.ask), observedAt: timestamp,
		provenance: quoteProvenance(key, endpointUrl, hasExchangeTime ? 'exchange-event' : 'backend-receipt-fallback'),
	});
}

export class KrakenFeed extends ManagedMarketFeed {
	readonly id = USDC_USDT_SOURCE.feedId;
	readonly sourceKeys = [USDC_USDT_SOURCE.key, USDT_USD_SOURCE.key] as const;
	protected readonly url = ENDPOINT;

	protected onOpen(socket: WebSocket) {
		socket.send(JSON.stringify({
			method: 'subscribe',
			params: { channel: 'ticker', symbol: [USDC_USDT_WEBSOCKET_SYMBOL, USDT_USD_WEBSOCKET_SYMBOL], event_trigger: 'bbo', snapshot: true },
			req_id: 1,
		}));
	}

	protected onMessage(data: RawData, isBinary: boolean) {
		if (isBinary) throw new Error('Unexpected binary Kraken message.');
		return parseKrakenTicker(JSON.parse(this.text(data)) as unknown, this.url);
	}

	protected sendApplicationHeartbeat(socket: WebSocket) {
		socket.send(JSON.stringify({ method: 'ping', req_id: Date.now() }));
	}
}
