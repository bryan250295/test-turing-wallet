import assert from 'node:assert/strict';
import test from 'node:test';
import type { WebSocket } from 'ws';
import { marketRequestSymbol } from '../../../../shared/src/config/market';
import { HyperliquidFeed, parseHyperliquidBook } from './hyperliquid.feed';
import { KrakenFeed, parseKrakenTicker } from './kraken.feed';
import { LbankFeed, parseLbankV2Depth, parseLbankV3Depth } from './lbank.feed';
import { MexcFeed } from './mexc.feed';
import { MEXC_BOOK_TICKER_CHANNEL, encodeMexcBookTickerForTest, parseMexcBookTicker } from './mexc-protobuf';

const observedAt = '2025-01-01T00:00:00.000Z';
const observedAtMs = Date.parse(observedAt);
const hyperliquidSymbol = marketRequestSymbol('hyperliquid-tbc-usdc', 'websocket');
const lbankSymbol = marketRequestSymbol('lbank-tbc-usdt', 'websocket');
const mexcSymbol = marketRequestSymbol('mexc-tbc-usdt', 'websocket');
const krakenUsdcUsdtSymbol = marketRequestSymbol('kraken-usdc-usdt', 'websocket');
const krakenUsdtUsdSymbol = marketRequestSymbol('kraken-usdt-usd', 'websocket');

function captureOpenMessages(feed: unknown): Record<string, unknown>[] {
	const messages: Record<string, unknown>[] = [];
	const socket = {
		send(value: string) {
			messages.push(JSON.parse(value) as Record<string, unknown>);
		},
	} as unknown as WebSocket;
	(feed as { onOpen(socket: WebSocket): void }).onOpen(socket);
	return messages;
}

function assertReceivedTimestamp(value: string) {
	assert.equal(Number.isFinite(Date.parse(value)), true);
}

test('parses a Hyperliquid TBC/USDC BBO update', () => {
	const quote = parseHyperliquidBook({
		channel: 'bbo',
		data: {
			coin: hyperliquidSymbol,
			time: observedAtMs,
			bbo: [{ px: '3.1000', sz: '12.5', n: 2 }, { px: '3.1200', sz: '8', n: 1 }],
		},
	});

	assert.ok(quote);
	assert.equal(quote.key, 'hyperliquid-tbc-usdc');
	assert.equal(quote.bid, 3.1);
	assert.equal(quote.ask, 3.12);
	assert.equal(quote.observedAt, observedAt);
	assertReceivedTimestamp(quote.receivedAt);
	assert.deepEqual(quote.provenance, {
		schemaVersion: 'market-source-provenance-v1', feedId: 'hyperliquid', upstreamSymbol: hyperliquidSymbol,
		endpoint: { protocol: 'wss', host: 'api.hyperliquid.xyz', disclosure: 'official' },
		timestampBasis: 'exchange-event', payloadAuthentication: 'none',
	});
});

test('parses a Hyperliquid TBC/USDC L2 book snapshot', () => {
	const quote = parseHyperliquidBook({
		channel: 'l2Book',
		data: {
			coin: hyperliquidSymbol,
			time: observedAtMs,
			levels: [[{ px: '3.1000', sz: '12.5', n: 2 }], [{ px: '3.1200', sz: '8', n: 1 }]],
		},
	});

	assert.ok(quote);
	assert.equal(quote.bid, 3.1);
	assert.equal(quote.ask, 3.12);
	assert.equal(quote.observedAt, observedAt);
});

test('parses both supported Kraken conversion tickers', () => {
	const usdcUsdt = parseKrakenTicker({
		channel: 'ticker',
		type: 'snapshot',
		data: [{ symbol: krakenUsdcUsdtSymbol, bid: 0.9998, ask: 1.0002, timestamp: observedAt }],
	});
	const usdtUsd = parseKrakenTicker({
		channel: 'ticker',
		type: 'update',
		data: [{ symbol: krakenUsdtUsdSymbol, bid: 0.9997, ask: 1.0001, timestamp: observedAt }],
	});

	assert.ok(usdcUsdt);
	assert.equal(usdcUsdt.key, 'kraken-usdc-usdt');
	assert.equal(usdcUsdt.bid, 0.9998);
	assert.equal(usdcUsdt.ask, 1.0002);
	assert.equal(usdcUsdt.provenance.upstreamSymbol, krakenUsdcUsdtSymbol);
	assert.deepEqual(usdcUsdt.provenance.endpoint, { protocol: 'wss', host: 'ws.kraken.com', disclosure: 'official' });
	assert.equal(usdcUsdt.provenance.timestampBasis, 'exchange-event');
	assert.ok(usdtUsd);
	assert.equal(usdtUsd.key, 'kraken-usdt-usd');
	assert.equal(usdtUsd.bid, 0.9997);
	assert.equal(usdtUsd.ask, 1.0001);
});

test('parses an LBank V2 depth update', () => {
	const quote = parseLbankV2Depth({
		type: 'depth',
		pair: lbankSymbol,
		TS: observedAt,
		depth: {
			bids: [['3.08', '21'], ['3.07', '12']],
			asks: [['3.11', '9'], ['3.12', '5']],
		},
	});

	assert.ok(quote);
	assert.equal(quote.key, 'lbank-tbc-usdt');
	assert.equal(quote.bid, 3.08);
	assert.equal(quote.ask, 3.11);
	assert.equal(quote.observedAt, observedAt);
	assert.equal(quote.provenance.upstreamSymbol, lbankSymbol);
	assert.deepEqual(quote.provenance.endpoint, { protocol: 'wss', host: 'api.lbank.info', disclosure: 'official' });
});

test('interprets LBank V2 timezone-less server timestamps as UTC+8', () => {
	const quote = parseLbankV2Depth({
		type: 'depth', pair: lbankSymbol, TS: '2025-01-01T08:00:00.000',
		depth: { bids: [['3.08', '1']], asks: [['3.11', '1']] },
	});

	assert.ok(quote);
	assert.equal(quote.observedAt, observedAt);
});

test('parses an LBank V3 depth update', () => {
	const quote = parseLbankV3Depth({
		op: 'push',
		data: {
			s: lbankSymbol,
			l: 25,
			b: [['3.09', '7']],
			a: [['3.13', '4']],
			t: observedAtMs,
			q: 42,
		},
	});

	assert.ok(quote);
	assert.equal(quote.key, 'lbank-tbc-usdt');
	assert.equal(quote.bid, 3.09);
	assert.equal(quote.ask, 3.13);
	assert.equal(quote.observedAt, observedAt);
	assert.deepEqual(quote.provenance.endpoint, { protocol: 'wss', host: 'openapi.lbank.com', disclosure: 'official' });
});

test('round-trips a MEXC protobuf book-ticker fixture', () => {
	const bytes = encodeMexcBookTickerForTest({ bidPrice: '3.105', askPrice: '3.115', timestamp: observedAtMs });
	const quote = parseMexcBookTicker(bytes);

	assert.ok(quote);
	assert.equal(quote.key, 'mexc-tbc-usdt');
	assert.equal(quote.bid, 3.105);
	assert.equal(quote.ask, 3.115);
	assert.equal(quote.observedAt, observedAt);
	assert.equal(quote.provenance.upstreamSymbol, mexcSymbol);
	assert.deepEqual(quote.provenance.endpoint, { protocol: 'wss', host: 'wbs-api.mexc.com', disclosure: 'official' });
	assert.equal(quote.provenance.timestampBasis, 'exchange-event');
});

test('redacts a custom active endpoint and labels a missing exchange time honestly', () => {
	const quote = parseLbankV3Depth({
		op: 'push',
		data: { s: lbankSymbol, l: 25, b: [['3.09', '7']], a: [['3.13', '4']] },
	}, 'wss://market-proxy.internal.example/lbank');

	assert.ok(quote);
	assert.deepEqual(quote.provenance.endpoint, { protocol: 'wss', host: null, disclosure: 'custom-redacted' });
	assert.equal(quote.provenance.timestampBasis, 'backend-receipt-fallback');
	assert.ok(Date.parse(quote.observedAt) <= Date.parse(quote.receivedAt));
});

test('uses the MEXC wrapper event time instead of a stale resting-order time', () => {
	const bytes = encodeMexcBookTickerForTest({
		bidPrice: '3.105', askPrice: '3.115', timestamp: observedAtMs,
		lastOrderTimestamp: observedAtMs - 10 * 60_000,
	});
	const quote = parseMexcBookTicker(bytes);

	assert.ok(quote);
	assert.equal(quote.observedAt, observedAt);
});

test('ignores acknowledgement and unrelated messages', () => {
	assert.equal(parseHyperliquidBook({ channel: 'subscriptionResponse', data: {} }), null);
	assert.equal(parseHyperliquidBook({ channel: 'pong' }), null);
	assert.equal(parseKrakenTicker({ method: 'subscribe', success: true }), null);
	assert.equal(parseKrakenTicker({ channel: 'ticker', data: [{ symbol: 'BTC/USD', bid: 1, ask: 2 }] }), null);
	assert.equal(parseLbankV2Depth({ type: 'ack', pair: lbankSymbol }), null);
	assert.equal(parseLbankV3Depth({ op: 'sub', data: {} }), null);
	assert.equal(parseMexcBookTicker(new Uint8Array()), null);
});

test('rejects non-positive and crossed order books', () => {
	assert.throws(() => parseHyperliquidBook({
		channel: 'bbo', data: { coin: hyperliquidSymbol, time: observedAtMs, bbo: [{ px: '3.2' }, { px: '3.1' }] },
	}), /invalid or crossed order book/);

	assert.throws(() => parseKrakenTicker({
		channel: 'ticker', data: [{ symbol: krakenUsdtUsdSymbol, bid: 1.01, ask: 1, timestamp: observedAt }],
	}), /invalid or crossed order book/);

	assert.throws(() => parseLbankV2Depth({
		type: 'depth', pair: lbankSymbol, depth: { bids: [['0', '1']], asks: [['3.1', '1']] },
	}), /invalid price/);

	assert.throws(() => parseLbankV3Depth({
		data: { s: lbankSymbol, b: [['3.2', '1']], a: [['3.1', '1']], t: observedAtMs },
	}), /invalid or crossed order book/);

	assert.throws(() => parseMexcBookTicker(encodeMexcBookTickerForTest({
		bidPrice: '3.2', askPrice: '3.1', timestamp: observedAtMs,
	})), /invalid or crossed order book/);
});

test('Hyperliquid subscription uses the catalog WebSocket request symbol', () => {
	const [message] = captureOpenMessages(new HyperliquidFeed());
	assert.deepEqual(message, {
		method: 'subscribe',
		subscription: { type: 'l2Book', coin: hyperliquidSymbol, nSigFigs: 5 },
	});
});

test('LBank V3 and V2 subscriptions use the catalog WebSocket request symbol', () => {
	const feed = new LbankFeed('wss://openapi.lbank.com/wss/openapi/public', 'wss://api.lbank.info/ws/V2/');
	const [v3] = captureOpenMessages(feed);
	const v3Topics = v3.tps as { p?: { pairs?: unknown } }[];
	assert.deepEqual(v3Topics[0]?.p?.pairs, [lbankSymbol]);

	assert.equal((feed as unknown as { useCompatibilityEndpoint(): boolean }).useCompatibilityEndpoint(), true);
	const [v2] = captureOpenMessages(feed);
	assert.equal(v2.pair, lbankSymbol);
});

test('MEXC subscription channel uses the catalog WebSocket request symbol', () => {
	const [message] = captureOpenMessages(new MexcFeed('wss://wbs-api.mexc.com/ws'));
	assert.deepEqual(message, { method: 'SUBSCRIPTION', params: [MEXC_BOOK_TICKER_CHANNEL] });
	assert.equal(MEXC_BOOK_TICKER_CHANNEL.endsWith(`@${mexcSymbol}`), true);
});

test('Kraken subscription uses both catalog WebSocket request symbols', () => {
	const [message] = captureOpenMessages(new KrakenFeed());
	const params = message.params as { symbol?: unknown };
	assert.deepEqual(params.symbol, [krakenUsdcUsdtSymbol, krakenUsdtUsdSymbol]);
});
