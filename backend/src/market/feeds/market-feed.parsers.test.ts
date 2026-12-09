import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHyperliquidBook } from './hyperliquid.feed';
import { parseKrakenTicker } from './kraken.feed';
import { parseLbankV2Depth, parseLbankV3Depth } from './lbank.feed';
import { encodeMexcBookTickerForTest, parseMexcBookTicker } from './mexc-protobuf';

const observedAt = '2025-01-01T00:00:00.000Z';
const observedAtMs = Date.parse(observedAt);

function assertReceivedTimestamp(value: string) {
	assert.equal(Number.isFinite(Date.parse(value)), true);
}

test('parses a Hyperliquid TBC/USDC BBO update', () => {
	const quote = parseHyperliquidBook({
		channel: 'bbo',
		data: {
			coin: '@1059',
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
		schemaVersion: 'market-source-provenance-v1', feedId: 'hyperliquid', upstreamSymbol: '@1059',
		endpoint: { protocol: 'wss', host: 'api.hyperliquid.xyz', disclosure: 'official' },
		timestampBasis: 'exchange-event', payloadAuthentication: 'none',
	});
});

test('parses a Hyperliquid TBC/USDC L2 book snapshot', () => {
	const quote = parseHyperliquidBook({
		channel: 'l2Book',
		data: {
			coin: '@1059',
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
		data: [{ symbol: 'USDC/USDT', bid: 0.9998, ask: 1.0002, timestamp: observedAt }],
	});
	const usdtUsd = parseKrakenTicker({
		channel: 'ticker',
		type: 'update',
		data: [{ symbol: 'USDT/USD', bid: 0.9997, ask: 1.0001, timestamp: observedAt }],
	});

	assert.ok(usdcUsdt);
	assert.equal(usdcUsdt.key, 'kraken-usdc-usdt');
	assert.equal(usdcUsdt.bid, 0.9998);
	assert.equal(usdcUsdt.ask, 1.0002);
	assert.equal(usdcUsdt.provenance.upstreamSymbol, 'USDC/USDT');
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
		pair: 'tbc_usdt',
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
	assert.equal(quote.provenance.upstreamSymbol, 'tbc_usdt');
	assert.deepEqual(quote.provenance.endpoint, { protocol: 'wss', host: 'api.lbank.info', disclosure: 'official' });
});

test('interprets LBank V2 timezone-less server timestamps as UTC+8', () => {
	const quote = parseLbankV2Depth({
		type: 'depth', pair: 'tbc_usdt', TS: '2025-01-01T08:00:00.000',
		depth: { bids: [['3.08', '1']], asks: [['3.11', '1']] },
	});

	assert.ok(quote);
	assert.equal(quote.observedAt, observedAt);
});

test('parses an LBank V3 depth update', () => {
	const quote = parseLbankV3Depth({
		op: 'push',
		data: {
			s: 'tbc_usdt',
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
	assert.equal(quote.provenance.upstreamSymbol, 'TBCUSDT');
	assert.deepEqual(quote.provenance.endpoint, { protocol: 'wss', host: 'wbs-api.mexc.com', disclosure: 'official' });
	assert.equal(quote.provenance.timestampBasis, 'exchange-event');
});

test('redacts a custom active endpoint and labels a missing exchange time honestly', () => {
	const quote = parseLbankV3Depth({
		op: 'push',
		data: { s: 'tbc_usdt', l: 25, b: [['3.09', '7']], a: [['3.13', '4']] },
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
	assert.equal(parseLbankV2Depth({ type: 'ack', pair: 'tbc_usdt' }), null);
	assert.equal(parseLbankV3Depth({ op: 'sub', data: {} }), null);
	assert.equal(parseMexcBookTicker(new Uint8Array()), null);
});

test('rejects non-positive and crossed order books', () => {
	assert.throws(() => parseHyperliquidBook({
		channel: 'bbo', data: { coin: '@1059', time: observedAtMs, bbo: [{ px: '3.2' }, { px: '3.1' }] },
	}), /invalid or crossed order book/);

	assert.throws(() => parseKrakenTicker({
		channel: 'ticker', data: [{ symbol: 'USDT/USD', bid: 1.01, ask: 1, timestamp: observedAt }],
	}), /invalid or crossed order book/);

	assert.throws(() => parseLbankV2Depth({
		type: 'depth', pair: 'tbc_usdt', depth: { bids: [['0', '1']], asks: [['3.1', '1']] },
	}), /invalid price/);

	assert.throws(() => parseLbankV3Depth({
		data: { s: 'tbc_usdt', b: [['3.2', '1']], a: [['3.1', '1']], t: observedAtMs },
	}), /invalid or crossed order book/);

	assert.throws(() => parseMexcBookTicker(encodeMexcBookTickerForTest({
		bidPrice: '3.2', askPrice: '3.1', timestamp: observedAtMs,
	})), /invalid or crossed order book/);
});
