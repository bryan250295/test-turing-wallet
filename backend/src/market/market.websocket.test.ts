import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { WebSocket } from 'ws';
import {
	MARKET_QUALITY_POLICY,
	MARKET_SOURCE_SPECS,
	MARKET_STREAM_VERSION,
} from '../../../shared/src/config/market';
import type { MarketService, TbcMarketSnapshot } from './market.service';
import { quoteProvenance } from './feeds/market-feed.types';
import { attachMarketWebSocket } from './market.websocket';
import { MarketWebSocketDeliveryMetricsService } from './market-websocket-delivery-metrics.service';

const ALLOWED_ORIGIN = 'http://localhost:5173';

class FakeMarketService {
	readonly listeners = new Set<(snapshot: TbcMarketSnapshot) => void>();
	subscribeCount = 0;
	unsubscribeCount = 0;

	subscribe(listener: (snapshot: TbcMarketSnapshot) => void) {
		this.subscribeCount += 1;
		this.listeners.add(listener);
		return () => {
			if (!this.listeners.delete(listener)) return;
			this.unsubscribeCount += 1;
		};
	}

	emit(snapshot: TbcMarketSnapshot) {
		for (const listener of this.listeners) listener(snapshot);
	}
}

function snapshot(price: number, generatedAt: string, timingOffsetMs = 0): TbcMarketSnapshot {
	const observedAt = new Date(Date.parse(generatedAt) - timingOffsetMs).toISOString();
	const sources = MARKET_SOURCE_SPECS.map((spec) => {
		const sourcePrice = spec.role === 'conversion' ? 1 : price;
		return {
			...spec,
			status: 'available' as const,
			bid: sourcePrice,
			ask: sourcePrice,
			midpoint: sourcePrice,
			observedAt,
			receivedAt: generatedAt,
			transport: 'websocket' as const,
			streamState: 'live' as const,
			error: null,
			provenance: quoteProvenance(spec.key, `wss://${spec.officialEndpointHosts.websocket[0]}`, 'exchange-event'),
			quality: {
				accepted: true,
				spreadBps: 0,
				sourceAgeMs: timingOffsetMs,
				receiptLagMs: timingOffsetMs,
				observationSkewMs: timingOffsetMs,
				deviationFromMedianBps: 0,
				stablecoinPegDeviationBps: spec.role === 'conversion' ? 0 : null,
				rejectionReasons: [],
			},
		};
	});
	return {
		mode: 'websocket-aggregator',
		generatedAt,
		cacheSeconds: 20,
		fallbackPollSeconds: 20,
		sourceStaleSeconds: 90,
		qualityPolicy: MARKET_QUALITY_POLICY,
		strictEstimate: {
			status: 'available',
			tbcUsdt: price,
			tbcUsd: price,
			reason: 'All required sources passed the learning quality gate (5 WebSocket, 0 REST fallback).',
		},
		indicativeEstimate: {
			tbcUsdt: price,
			tbcUsd: price,
			coverageWeight: 1,
			reason: 'Matches the complete weighted market estimate.',
		},
		sources,
		disclaimer: 'Learning only.',
	};
}

test('a live source endpoint transition is a material stream-v3 update', async () => {
	const server = createServer((_request, response) => response.writeHead(404).end());
	const market = new FakeMarketService();
	const deliveryMetrics = new MarketWebSocketDeliveryMetricsService();
	attachMarketWebSocket(server, market as unknown as MarketService, ALLOWED_ORIGIN, deliveryMetrics, {
		minBroadcastIntervalMs: 5,
		applicationHeartbeatMs: 60_000,
	});
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	const address = server.address();
	assert.ok(address && typeof address === 'object');
	const messages: Array<Record<string, unknown>> = [];
	let client: WebSocket | undefined;

	try {
		client = await openClient(`ws://127.0.0.1:${address.port}/api/market/tbc-usd/ws`, messages);
		market.emit(snapshot(2.8, '2026-12-08T08:00:00.000Z'));
		await waitFor(() => messages.length === 1);
		await delay(10);

		const compatibility = snapshot(2.8, '2026-12-08T08:00:01.000Z');
		const lbank = compatibility.sources.find((source) => source.key === 'lbank-tbc-usdt')!;
		lbank.provenance = quoteProvenance('lbank-tbc-usdt', 'wss://api.lbank.info/ws/V2/', 'exchange-event');
		market.emit(compatibility);
		await waitFor(() => messages.length === 2);
		const delivered = messages[1]?.data as TbcMarketSnapshot;
		assert.equal(delivered.sources.find((source) => source.key === 'lbank-tbc-usdt')?.provenance?.endpoint.host, 'api.lbank.info');
		assert.equal(messages[1]?.version, 3);
	} finally {
		if (client) await closeClient(client);
		server.close();
		await once(server, 'close');
	}
});

function delay(milliseconds: number) {
	return new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
}

async function waitFor(predicate: () => boolean, timeoutMs = 3_000) {
	const deadline = Date.now() + timeoutMs;
	while (!predicate()) {
		if (Date.now() >= deadline) throw new Error('Timed out waiting for market WebSocket state.');
		await delay(10);
	}
}

async function openClient(url: string, messages: Array<Record<string, unknown>>) {
	const client = new WebSocket(url, { headers: { origin: ALLOWED_ORIGIN } });
	client.on('message', (raw) => messages.push(JSON.parse(raw.toString()) as Record<string, unknown>));
	await once(client, 'open');
	return client;
}

async function closeClient(client: WebSocket) {
	if (client.readyState === WebSocket.CLOSED) return;
	const closed = once(client, 'close');
	client.close();
	await closed;
}

test('browser market delivery shares one lazy subscription and applies dedup, heartbeat and leading/trailing throttle', async () => {
	const server = createServer((_request, response) => response.writeHead(404).end());
	const market = new FakeMarketService();
	const deliveryMetrics = new MarketWebSocketDeliveryMetricsService();
	attachMarketWebSocket(server, market as unknown as MarketService, ALLOWED_ORIGIN, deliveryMetrics, {
		// Keep a wide deterministic window under the full parallel Market suite;
		// an 80 ms wall-clock window can expire while another test blocks the runner.
		minBroadcastIntervalMs: 1_000,
		applicationHeartbeatMs: 2_000,
	});
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	const address = server.address();
	assert.ok(address && typeof address === 'object');
	const url = `ws://127.0.0.1:${address.port}/api/market/tbc-usd/ws`;
	const firstMessages: Array<Record<string, unknown>> = [];
	const secondMessages: Array<Record<string, unknown>> = [];
	let first: WebSocket | undefined;
	let second: WebSocket | undefined;
	let third: WebSocket | undefined;

	try {
		first = await openClient(url, firstMessages);
		assert.equal(market.subscribeCount, 1);
		market.emit(snapshot(2.8, '2026-12-08T08:00:00.000Z'));
		await waitFor(() => firstMessages.length === 1);
		assert.equal(firstMessages[0]?.type, 'market-snapshot');
		assert.equal(firstMessages[0]?.version, MARKET_STREAM_VERSION);

		// Changes emitted synchronously after a publish are guaranteed to be inside
		// the interval regardless of parallel test-runner load.
		market.emit(snapshot(2.9, '2026-12-08T08:00:01.000Z'));
		market.emit(snapshot(2.95, '2026-12-08T08:00:02.000Z'));
		assert.equal(firstMessages.length, 1, 'a change inside the interval waits for the trailing edge');
		await waitFor(() => firstMessages.length === 2);
		const changed = firstMessages[1]?.data as TbcMarketSnapshot;
		assert.equal(changed.strictEstimate.tbcUsd, 2.95, 'the trailing edge publishes only the latest coalesced quote');

		await delay(1_100);
		market.emit(snapshot(3, '2026-12-08T08:00:03.000Z'));
		await waitFor(() => firstMessages.length === 3, 60);
		const leading = firstMessages[2]?.data as TbcMarketSnapshot;
		assert.equal(leading.strictEstimate.tbcUsd, 3, 'the first change after a quiet interval is sent immediately');

		// A semantically identical update refreshes the stored timestamps without
		// producing an event-driven broadcast.
		market.emit(snapshot(3, '2026-12-08T08:00:04.000Z', 125));
		assert.equal(firstMessages.length, 3);
		second = await openClient(url, secondMessages);
		await waitFor(() => secondMessages.length === 1);
		assert.equal(market.subscribeCount, 1, 'all browser clients must share one MarketService subscription');
		const lateJoin = secondMessages[0]?.data as TbcMarketSnapshot;
		assert.equal(lateJoin.generatedAt, '2026-12-08T08:00:04.000Z', 'late clients receive the freshest full snapshot');

		// Timestamp and continuously changing age metrics are carried by the next
		// heartbeat, but do not justify an event-driven browser payload on their own.
		await waitFor(() => firstMessages.length === 4 && secondMessages.length === 2, 5_000);
		const heartbeatSnapshot = firstMessages[3]?.data as TbcMarketSnapshot;
		assert.equal(heartbeatSnapshot.generatedAt, '2026-12-08T08:00:04.000Z');

		await closeClient(first);
		first = undefined;
		assert.equal(market.unsubscribeCount, 0, 'the shared subscription stays active for the remaining client');
		await closeClient(second);
		second = undefined;
		await waitFor(() => market.unsubscribeCount === 1);

		const thirdMessages: Array<Record<string, unknown>> = [];
		third = await openClient(url, thirdMessages);
		assert.equal(market.subscribeCount, 2, 'a new first client starts a fresh lazy subscription');
		await delay(100);
		assert.equal(thirdMessages.length, 0, 'stale cached payloads are not reused after the last client leaves');
		market.emit(snapshot(3.1, '2026-12-08T08:00:05.000Z'));
		await waitFor(() => thirdMessages.length === 1);

		const unavailable = snapshot(3.1, '2026-12-08T08:00:06.000Z');
		const unavailableSource = unavailable.sources[0]!;
		unavailableSource.status = 'unavailable';
		unavailableSource.transport = 'rest-fallback';
		unavailableSource.streamState = 'retrying';
		unavailableSource.error = 'Test transport degradation.';
		unavailableSource.quality.accepted = false;
		unavailableSource.quality.rejectionReasons = [{ code: 'unavailable', message: 'Test source unavailable.' }];
		unavailable.strictEstimate = {
			status: 'suspended',
			tbcUsdt: null,
			tbcUsd: null,
			reason: 'Test source unavailable.',
		};
		market.emit(unavailable);
		await waitFor(() => thirdMessages.length === 2);
		const degraded = thirdMessages[1]?.data as TbcMarketSnapshot;
		assert.equal(degraded.strictEstimate.status, 'suspended', 'availability and quality transitions are material');
		assert.equal(degraded.sources[0]?.streamState, 'retrying', 'transport state transitions are material');

		await closeClient(third);
		third = undefined;
		await waitFor(() => market.unsubscribeCount === 2);

		const metrics = deliveryMetrics.snapshot();
		assert.deepEqual(metrics.scope, {
			lifetime: 'process',
			persistence: 'none',
			databaseWrites: 0,
			metricsStoreClientIdentity: false,
		});
		assert.deepEqual(metrics.gauges, { activeClients: 0, peakActiveClients: 2 });
		const { clientBytesAttempted, ...fixedCounters } = metrics.counters;
		assert.deepEqual(fixedCounters, {
			connectionsAccepted: 3,
			disconnections: 3,
			upstreamSubscriptionsStarted: 2,
			upstreamSubscriptionsStopped: 2,
			snapshotsReceived: 7,
			semanticDuplicatesSuppressed: 1,
			throttleDeferrals: 2,
			coalescedSnapshotReplacements: 1,
			eventBroadcasts: 5,
			heartbeatBroadcasts: 1,
			lateJoinMessageAttempts: 1,
			payloadSerializations: 6,
			clientMessageAttempts: 8,
			slowClientClosures: 0,
			sendFailures: 0,
		});
		assert.ok(clientBytesAttempted > metrics.counters.clientMessageAttempts);
	} finally {
		if (first) await closeClient(first);
		if (second) await closeClient(second);
		if (third) await closeClient(third);
		server.close();
		await once(server, 'close');
	}
});
