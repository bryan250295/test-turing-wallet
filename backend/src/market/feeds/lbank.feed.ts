import { randomUUID } from 'node:crypto';
import type { RawData, WebSocket } from 'ws';
import { marketRequestSymbol } from '../../../../shared/src/config/market';
import { ManagedMarketFeed } from './managed-market-feed';
import { checkedQuote, marketQuoteIdentity, marketSourceSpec, positive, quoteProvenance, record, type MarketFeedQuote } from './market-feed.types';

const SOURCE = marketSourceSpec('lbank-tbc-usdt');
const WEBSOCKET_SYMBOL = marketRequestSymbol(SOURCE.key, 'websocket');
const V3_ENDPOINT = 'wss://openapi.lbank.com/wss/openapi/public';
const V2_ENDPOINT = 'wss://api.lbank.info/ws/V2/';

export function parseLbankV2Depth(value: unknown, endpointUrl = V2_ENDPOINT): MarketFeedQuote | null {
	const message = record(value);
	if (message.type !== 'depth' || message.pair !== WEBSOCKET_SYMBOL) return null;
	const depth = record(message.depth);
	if (!Array.isArray(depth.bids) || !Array.isArray(depth.asks) || !Array.isArray(depth.bids[0]) || !Array.isArray(depth.asks[0])) return null;
	const rawTime = typeof message.TS === 'string' ? message.TS : '';
	// LBank V2 sends wall-clock text without an offset; its documented server time is UTC+8.
	const parsedTime = rawTime ? Date.parse(/[zZ]|[+-]\d\d:\d\d$/.test(rawTime) ? rawTime : `${rawTime}+08:00`) : Number.NaN;
	const hasExchangeTime = Number.isFinite(parsedTime);
	return checkedQuote({
		...marketQuoteIdentity(SOURCE.key),
		bid: positive(depth.bids[0][0]), ask: positive(depth.asks[0][0]),
		observedAt: hasExchangeTime ? new Date(parsedTime).toISOString() : new Date().toISOString(),
		provenance: quoteProvenance(SOURCE.key, endpointUrl, hasExchangeTime ? 'exchange-event' : 'backend-receipt-fallback'),
	});
}

export function parseLbankV3Depth(value: unknown, endpointUrl = V3_ENDPOINT): MarketFeedQuote | null {
	const message = record(value);
	const data = record(message.data);
	if (data.s !== WEBSOCKET_SYMBOL || !Array.isArray(data.b) || !Array.isArray(data.a) || !Array.isArray(data.b[0]) || !Array.isArray(data.a[0])) return null;
	const observed = Number(data.t);
	const hasExchangeTime = Number.isFinite(observed) && observed > 0;
	return checkedQuote({
		...marketQuoteIdentity(SOURCE.key),
		bid: positive(data.b[0][0]), ask: positive(data.a[0][0]),
		observedAt: hasExchangeTime ? new Date(observed).toISOString() : new Date().toISOString(),
		provenance: quoteProvenance(SOURCE.key, endpointUrl, hasExchangeTime ? 'exchange-event' : 'backend-receipt-fallback'),
	});
}

export class LbankFeed extends ManagedMarketFeed {
	readonly id = SOURCE.feedId;
	readonly sourceKeys = [SOURCE.key] as const;
	private useV2 = false;

	constructor(private readonly v3Url: string, private readonly v2Url: string) { super(); }

	protected get url() { return this.useV2 ? this.v2Url : this.v3Url; }

	protected onOpen(socket: WebSocket) {
		if (this.useV2) {
			socket.send(JSON.stringify({ action: 'subscribe', subscribe: 'depth', depth: '10', pair: WEBSOCKET_SYMBOL }));
			return;
		}
		socket.send(JSON.stringify({
			op: 'sub', ts: Date.now(), tid: randomUUID(),
			tps: [{ t: 'depth', ch: 'spot', p: { pairs: [WEBSOCKET_SYMBOL], l: 25 } }],
		}));
	}

	protected onMessage(data: RawData, isBinary: boolean, socket: WebSocket) {
		if (isBinary) throw new Error('Unexpected binary LBank message.');
		const value = JSON.parse(this.text(data)) as unknown;
		const message = record(value);
		if (this.useV2 && message.action === 'ping' && typeof message.ping === 'string') {
			socket.send(JSON.stringify({ action: 'pong', pong: message.ping }));
			return null;
		}
		if (!this.useV2 && (message.op === 'pong' || message.op === 'sub')) return null;
		return this.useV2 ? parseLbankV2Depth(value, this.url) : parseLbankV3Depth(value, this.url);
	}

	protected sendApplicationHeartbeat(socket: WebSocket) {
		if (this.useV2) socket.send(JSON.stringify({ action: 'ping', ping: randomUUID() }));
		else socket.send(JSON.stringify({ op: 'ping', ts: Date.now() }));
	}

	protected prepareRecovery() { this.useV2 = false; }

	protected useCompatibilityEndpoint() {
		if (this.useV2) return false;
		this.useV2 = true;
		return true;
	}
}
