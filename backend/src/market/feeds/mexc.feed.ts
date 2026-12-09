import type { RawData, WebSocket } from 'ws';
import { ManagedMarketFeed } from './managed-market-feed';
import { marketSourceSpec, type MarketFeedQuote } from './market-feed.types';
import { parseMexcBookTicker } from './mexc-protobuf';

// MEXC currently accepts 100ms or 10ms for the individual book ticker.
// Use the documented 100ms stream rather than the unsupported 50ms variant.
const CHANNEL = 'spot@public.aggre.bookTicker.v3.api.pb@100ms@TBCUSDT';
const SOURCE = marketSourceSpec('mexc-tbc-usdt');

export class MexcFeed extends ManagedMarketFeed {
	readonly id = SOURCE.feedId;
	readonly sourceKeys = [SOURCE.key] as const;

	constructor(protected readonly url: string) { super(); }

	protected onOpen(socket: WebSocket) {
		socket.send(JSON.stringify({ method: 'SUBSCRIPTION', params: [CHANNEL] }));
	}

	protected onMessage(data: RawData, isBinary: boolean): MarketFeedQuote | null {
		if (!isBinary) {
			const response = JSON.parse(this.text(data)) as { code?: unknown };
			if (Number(response.code ?? 0) !== 0) throw new Error('MEXC rejected the market subscription.');
			return null;
		}
		const bytes = data instanceof ArrayBuffer
			? new Uint8Array(data)
			: new Uint8Array(Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data));
		return parseMexcBookTicker(bytes, this.url);
	}

	protected sendApplicationHeartbeat(socket: WebSocket) {
		socket.send(JSON.stringify({ method: 'PING' }));
	}
}
