import { Root } from 'protobufjs';
import { checkedQuote, marketQuoteIdentity, positive, quoteProvenance, record, type MarketFeedQuote } from './market-feed.types';

const ENDPOINT = 'wss://wbs-api.mexc.com/ws';

const root = Root.fromJSON({
	nested: {
		PublicAggreBookTickerV3Api: {
			fields: {
				bidPrice: { type: 'string', id: 1 }, bidQuantity: { type: 'string', id: 2 },
				askPrice: { type: 'string', id: 3 }, askQuantity: { type: 'string', id: 4 },
				version: { type: 'string', id: 5 }, lastOrderCreateTime: { type: 'int64', id: 6 },
			},
		},
		PushDataV3ApiWrapper: {
			fields: {
				channel: { type: 'string', id: 1 }, symbol: { type: 'string', id: 3 }, symbolId: { type: 'string', id: 4 },
				createTime: { type: 'int64', id: 5 }, sendTime: { type: 'int64', id: 6 },
				publicAggreBookTicker: { type: 'PublicAggreBookTickerV3Api', id: 315 },
			},
		},
	},
});
const wrapper = root.lookupType('PushDataV3ApiWrapper');

export function parseMexcBookTicker(bytes: Uint8Array, endpointUrl = ENDPOINT): MarketFeedQuote | null {
	const decoded = record(wrapper.toObject(wrapper.decode(bytes), { longs: Number, defaults: false }));
	if (decoded.symbol !== 'TBCUSDT' || !String(decoded.channel ?? '').includes('bookTicker')) return null;
	const ticker = record(decoded.publicAggreBookTicker);
	// lastOrderCreateTime describes the resting top order and can legitimately be
	// old even while MEXC is sending a fresh book update. Prefer the wrapper event
	// time so unchanged orders do not make a healthy stream look stale.
	const observed = Number(decoded.sendTime ?? decoded.createTime ?? ticker.lastOrderCreateTime);
	const hasExchangeTime = Number.isFinite(observed) && observed > 0;
	return checkedQuote({
		...marketQuoteIdentity('mexc-tbc-usdt'),
		bid: positive(ticker.bidPrice), ask: positive(ticker.askPrice),
		observedAt: hasExchangeTime ? new Date(observed).toISOString() : new Date().toISOString(),
		provenance: quoteProvenance('mexc-tbc-usdt', endpointUrl, hasExchangeTime ? 'exchange-event' : 'backend-receipt-fallback'),
	});
}

export function encodeMexcBookTickerForTest(value: { bidPrice: string; askPrice: string; timestamp: number; lastOrderTimestamp?: number }) {
	return wrapper.encode(wrapper.create({
		channel: 'spot@public.aggre.bookTicker.v3.api.pb@100ms@TBCUSDT', symbol: 'TBCUSDT', sendTime: value.timestamp,
		publicAggreBookTicker: { bidPrice: value.bidPrice, askPrice: value.askPrice, lastOrderCreateTime: value.lastOrderTimestamp ?? value.timestamp },
	})).finish();
}
