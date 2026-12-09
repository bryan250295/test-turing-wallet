import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import type { RawData, WebSocket } from 'ws';
import { WebSocketServer } from 'ws';
import { ManagedMarketFeed, type ManagedMarketFeedTiming } from './managed-market-feed';
import { quoteProvenance, type MarketFeedQuote, type MarketFeedStatus, type MarketSourceKey } from './market-feed.types';

const FIRST_KEY = 'kraken-usdc-usdt' as const;
const SECOND_KEY = 'kraken-usdt-usd' as const;

function quote(key: typeof FIRST_KEY | typeof SECOND_KEY): MarketFeedQuote {
	const now = new Date().toISOString();
	return {
		key,
		venue: 'Kraken',
		pair: key === FIRST_KEY ? 'USDC/USDT' : 'USDT/USD',
		role: 'conversion',
		weight: null,
		bid: 0.99,
		ask: 1.01,
		observedAt: now,
		receivedAt: now,
		provenance: quoteProvenance(key, 'wss://ws.kraken.com/v2', 'exchange-event'),
	};
}

class TestFeed extends ManagedMarketFeed {
	readonly id = 'kraken' as const;
	readonly sourceKeys = [FIRST_KEY, SECOND_KEY] as const;

	constructor(protected readonly url: string, timing: Partial<ManagedMarketFeedTiming>) {
		super(0, timing);
	}

	protected onOpen(_socket: WebSocket) {}

	protected onMessage(data: RawData, isBinary: boolean) {
		if (isBinary) throw new Error('Unexpected binary test message.');
		const message = JSON.parse(this.text(data)) as { key?: MarketSourceKey };
		if (message.key !== FIRST_KEY && message.key !== SECOND_KEY) return null;
		return quote(message.key);
	}
}

async function openServer(onConnection?: (socket: WebSocket) => void) {
	const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
	if (onConnection) server.on('connection', onConnection);
	await once(server, 'listening');
	const address = server.address() as AddressInfo;
	return { server, url: `ws://127.0.0.1:${address.port}` };
}

async function closeServer(server: WebSocketServer) {
	for (const client of server.clients) client.terminate();
	await new Promise<void>((resolve) => server.close(() => resolve()));
}

async function waitFor(predicate: () => boolean, timeoutMs = 1_000) {
	const deadline = Date.now() + timeoutMs;
	while (!predicate()) {
		if (Date.now() >= deadline) throw new Error('Timed out waiting for test condition.');
		await delay(5);
	}
}

const QUIET_TIMING: Partial<ManagedMarketFeedTiming> = {
	retryDelaysMs: [1_000],
	heartbeatMs: 1_000,
	firstQuoteTimeoutMs: 500,
	sourceInactivityTimeoutMs: 500,
	stabilityWindowMs: 1_000,
};

test('becomes live only after every required source has an accepted quote', async () => {
	let resolvePeer!: (socket: WebSocket) => void;
	const peerReady = new Promise<WebSocket>((resolve) => { resolvePeer = resolve; });
	const { server, url } = await openServer(resolvePeer);
	const feed = new TestFeed(url, QUIET_TIMING);
	const states: MarketFeedStatus[] = [];
	let acceptFirst = false;

	try {
		feed.start({
			onQuote: (value) => value.key !== FIRST_KEY || acceptFirst,
			onState: (status) => states.push(status),
		});
		const peer = await peerReady;
		peer.send(JSON.stringify({ key: FIRST_KEY }));
		peer.send(JSON.stringify({ key: SECOND_KEY }));
		await delay(25);
		assert.equal(states.some(({ state }) => state === 'live'), false);

		acceptFirst = true;
		peer.send(JSON.stringify({ key: FIRST_KEY }));
		await waitFor(() => states.some(({ state }) => state === 'live'));
		assert.equal(states.filter(({ state }) => state === 'live').length, 1);
	} finally {
		feed.stop();
		await closeServer(server);
	}
});

test('terminates a live socket when one accepted source becomes inactive', async () => {
	let resolvePeer!: (socket: WebSocket) => void;
	const peerReady = new Promise<WebSocket>((resolve) => { resolvePeer = resolve; });
	const { server, url } = await openServer(resolvePeer);
	const feed = new TestFeed(url, {
		...QUIET_TIMING,
		sourceInactivityTimeoutMs: 70,
	});
	const states: MarketFeedStatus[] = [];
	let firstSourceUpdates = 0;
	let keepFirstSourceAlive: NodeJS.Timeout | undefined;

	try {
		feed.start({
			onQuote: (value) => {
				if (value.key === FIRST_KEY) firstSourceUpdates += 1;
				return true;
			},
			onState: (status) => states.push(status),
		});
		const peer = await peerReady;
		peer.send(JSON.stringify({ key: FIRST_KEY }));
		peer.send(JSON.stringify({ key: SECOND_KEY }));
		await waitFor(() => states.some(({ state }) => state === 'live'));

		keepFirstSourceAlive = setInterval(() => {
			if (peer.readyState === peer.OPEN) peer.send(JSON.stringify({ key: FIRST_KEY }));
		}, 15);
		await once(peer, 'close');
		await waitFor(() => states.some(({ state }) => state === 'retrying'));
		assert.ok(firstSourceUpdates >= 2, 'the active source continued updating before the other watchdog fired');
	} finally {
		if (keepFirstSourceAlive) clearInterval(keepFirstSourceAlive);
		feed.stop();
		await closeServer(server);
	}
});

test('emits a same-state update when a prior retry error is cleared', async () => {
	const { server, url } = await openServer((socket) => {
		setTimeout(() => socket.close(1011, 'test close'), 5).unref();
	});
	const feed = new TestFeed(url, {
		...QUIET_TIMING,
		retryDelaysMs: [15, 1_000],
	});
	const states: MarketFeedStatus[] = [];

	try {
		feed.start({
			onQuote: () => true,
			onState: (status) => states.push(status),
		});
		await waitFor(() => {
			const retryWithError = states.findIndex(({ state, error }) => state === 'retrying' && error !== null);
			return retryWithError >= 0 && states.slice(retryWithError + 1)
				.some(({ state, error }) => state === 'retrying' && error === null);
		});
	} finally {
		feed.stop();
		await closeServer(server);
	}
});

test('startup quotes do not let a flapping server reconnect forever', async () => {
	let connectionCount = 0;
	const { server, url } = await openServer((socket) => {
		connectionCount += 1;
		setTimeout(() => {
			if (socket.readyState !== socket.OPEN) return;
			socket.send(JSON.stringify({ key: FIRST_KEY }));
			socket.send(JSON.stringify({ key: SECOND_KEY }));
			setTimeout(() => socket.close(1011, 'flapping test'), 5).unref();
		}, 1).unref();
	});
	const feed = new TestFeed(url, {
		...QUIET_TIMING,
		retryDelaysMs: [5, 5],
		sourceInactivityTimeoutMs: 100,
		stabilityWindowMs: 200,
	});
	const states: MarketFeedStatus[] = [];

	try {
		feed.start({
			onQuote: () => true,
			onState: (status) => states.push(status),
		});
		await waitFor(() => states.some(({ state }) => state === 'fallback'));
		assert.equal(connectionCount, 3, 'initial connection plus the two configured retries');
		assert.equal(states.filter(({ state }) => state === 'live').length, 3);
		await delay(30);
		assert.equal(connectionCount, 3, 'fallback state must stop automatic reconnects');
	} finally {
		feed.stop();
		await closeServer(server);
	}
});
