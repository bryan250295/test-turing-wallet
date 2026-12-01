import { randomUUID } from 'node:crypto';
import type { RawData, WebSocket } from 'ws';
import { ManagedMarketFeed } from './managed-market-feed';
import { checkedQuote, marketQuoteIdentity, marketSourceSpec, positive, record, type MarketFeedQuote } from './market-feed.types';

const SOURCE = marketSourceSpec('lbank-tbc-usdt');

export function parseLbankV2Depth(value: unknown): MarketFeedQuote | null {
	const message = record(value);
	if (message.type !== 'depth' || message.pair !== 'tbc_usdt') return null;
	const depth = record(message.depth);
	if (!Array.isArray(depth.bids) || !Array.isArray(depth.asks) || !Array.isArray(depth.bids[0]) || !Array.isArray(depth.asks[0])) return null;
	const rawTime = typeof message.TS === 'string' ? message.TS : '';
	// LBank V2 sends wall-clock text without an offset; its documented server time is UTC+8.
	const parsedTime = rawTime ? Date.parse(/[zZ]|[+-]\d\d:\d\d$/.test(rawTime) ? rawTime : `${rawTime}+08:00`) : Number.NaN;
	return checkedQuote({
		...marketQuoteIdentity(SOURCE.key),
		bid: positive(depth.bids[0][0]), ask: positive(depth.asks[0][0]),
		observedAt: Number.isFinite(parsedTime) ? new Date(parsedTime).toISOString() : new Date().toISOString(),
	});
}

export function parseLbankV3Depth(value: unknown): MarketFeedQuote | null {
	const message = record(value);
	const data = record(message.data);
	if (data.s !== 'tbc_usdt' || !Array.isArray(data.b) || !Array.isArray(data.a) || !Array.isArray(data.b[0]) || !Array.isArray(data.a[0])) return null;
	const observed = Number(data.t);
	return checkedQuote({
		...marketQuoteIdentity(SOURCE.key),
		bid: positive(data.b[0][0]), ask: positive(data.a[0][0]),
		observedAt: Number.isFinite(observed) && observed > 0 ? new Date(observed).toISOString() : new Date().toISOString(),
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
			socket.send(JSON.stringify({ action: 'subscribe', subscribe: 'depth', depth: '10', pair: 'tbc_usdt' }));
			return;
		}
		socket.send(JSON.stringify({
			op: 'sub', ts: Date.now(), tid: randomUUID(),
			tps: [{ t: 'depth', ch: 'spot', p: { pairs: ['tbc_usdt'], l: 25 } }],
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
		return this.useV2 ? parseLbankV2Depth(value) : parseLbankV3Depth(value);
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
