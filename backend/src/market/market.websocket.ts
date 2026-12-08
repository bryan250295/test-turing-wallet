import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Socket } from 'node:net';
import { Logger } from '@nestjs/common';
import { WebSocket, WebSocketServer } from 'ws';
import { MARKET_STREAM_VERSION } from '../../../shared/src/config/market';
import { MarketService, type TbcMarketSnapshot } from './market.service';

const PATH = '/api/market/tbc-usd/ws';
const MAX_CLIENTS = 100;
const MAX_BUFFERED_BYTES = 64 * 1024;
const CLIENT_BROADCAST_COALESCE_MS = 5_000;
const APPLICATION_HEARTBEAT_MS = 30_000;

export interface MarketWebSocketDeliveryTiming {
	/** Defaults to the production 5-second leading/trailing throttle. */
	minBroadcastIntervalMs?: number;
	/** Defaults to the production 30-second full-snapshot heartbeat. */
	applicationHeartbeatMs?: number;
}

/**
 * Browser clients do not need a new payload merely because collection or
 * evaluation timestamps advanced. Keep those values in the latest snapshot
 * for the bounded application heartbeat, while treating only quote, quality,
 * transport and availability changes as event-driven updates.
 */
function semanticFingerprint(snapshot: TbcMarketSnapshot) {
	return JSON.stringify({
		mode: snapshot.mode,
		cacheSeconds: snapshot.cacheSeconds,
		fallbackPollSeconds: snapshot.fallbackPollSeconds,
		sourceStaleSeconds: snapshot.sourceStaleSeconds,
		qualityPolicy: snapshot.qualityPolicy,
		strictEstimate: snapshot.strictEstimate,
		indicativeEstimate: snapshot.indicativeEstimate,
		sources: snapshot.sources.map((source) => ({
			key: source.key,
			venue: source.venue,
			pair: source.pair,
			role: source.role,
			weight: source.weight,
			status: source.status,
			bid: source.bid,
			ask: source.ask,
			midpoint: source.midpoint,
			transport: source.transport,
			streamState: source.streamState,
			error: source.error,
			quality: {
				accepted: source.quality.accepted,
				spreadBps: source.quality.spreadBps,
				deviationFromMedianBps: source.quality.deviationFromMedianBps,
				stablecoinPegDeviationBps: source.quality.stablecoinPegDeviationBps,
				rejectionReasons: source.quality.rejectionReasons,
			},
		})),
		disclaimer: snapshot.disclaimer,
	});
}

function reject(socket: Socket, status: number, message: string) {
	if (socket.destroyed) return;
	socket.end(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

export function attachMarketWebSocket(
	server: HttpServer,
	market: MarketService,
	allowedOrigin: string,
	timing: MarketWebSocketDeliveryTiming = {},
) {
	const logger = new Logger('MarketWebSocket');
	const webSockets = new WebSocketServer({ noServer: true, maxPayload: 1024 });
	const alive = new WeakMap<WebSocket, boolean>();
	const activeClients = new Set<WebSocket>();
	const minBroadcastIntervalMs = timing.minBroadcastIntervalMs ?? CLIENT_BROADCAST_COALESCE_MS;
	const applicationHeartbeatMs = timing.applicationHeartbeatMs ?? APPLICATION_HEARTBEAT_MS;
	if (!Number.isFinite(minBroadcastIntervalMs) || minBroadcastIntervalMs <= 0) {
		throw new Error('Market WebSocket broadcast interval must be positive.');
	}
	if (!Number.isFinite(applicationHeartbeatMs) || applicationHeartbeatMs <= 0) {
		throw new Error('Market WebSocket heartbeat interval must be positive.');
	}
	let unsubscribeMarket: (() => void) | undefined;
	let latestSnapshot: TbcMarketSnapshot | undefined;
	let publishedFingerprint: string | undefined;
	let lastPublishedAt = 0;
	let pendingSnapshot: TbcMarketSnapshot | undefined;
	let pendingFingerprint: string | undefined;
	let broadcastTimer: NodeJS.Timeout | undefined;
	let applicationHeartbeatTimer: NodeJS.Timeout | undefined;

	const payload = (snapshot: TbcMarketSnapshot) => JSON.stringify({
		type: 'market-snapshot',
		version: MARKET_STREAM_VERSION,
		data: snapshot,
	});

	const send = (client: WebSocket, value: string) => {
		if (client.readyState !== WebSocket.OPEN) return;
		if (client.bufferedAmount > MAX_BUFFERED_BYTES) {
			client.close(1013, 'Market stream client is too slow');
			return;
		}
		client.send(value, (error) => {
			if (error) client.terminate();
		});
	};

	const clearApplicationHeartbeat = () => {
		if (applicationHeartbeatTimer) clearTimeout(applicationHeartbeatTimer);
		applicationHeartbeatTimer = undefined;
	};

	const armApplicationHeartbeat = () => {
		clearApplicationHeartbeat();
		if (!activeClients.size) return;
		applicationHeartbeatTimer = setTimeout(() => {
			applicationHeartbeatTimer = undefined;
			// A semantic change already has a near-term delivery deadline. Let that
			// coalesced update replace the heartbeat instead of sending twice.
			if (broadcastTimer) {
				armApplicationHeartbeat();
				return;
			}
			const snapshot = latestSnapshot;
			if (!snapshot) {
				armApplicationHeartbeat();
				return;
			}
			broadcast(snapshot, semanticFingerprint(snapshot));
		}, applicationHeartbeatMs);
		applicationHeartbeatTimer.unref();
	};

	const broadcast = (snapshot: TbcMarketSnapshot, fingerprint: string) => {
		const value = payload(snapshot);
		for (const client of activeClients) send(client, value);
		publishedFingerprint = fingerprint;
		lastPublishedAt = Date.now();
		armApplicationHeartbeat();
	};

	const clearPendingBroadcast = () => {
		if (broadcastTimer) clearTimeout(broadcastTimer);
		broadcastTimer = undefined;
		pendingSnapshot = undefined;
		pendingFingerprint = undefined;
	};

	const acceptSnapshot = (snapshot: TbcMarketSnapshot) => {
		latestSnapshot = snapshot;
		const fingerprint = semanticFingerprint(snapshot);
		if (publishedFingerprint === undefined) {
			broadcast(snapshot, fingerprint);
			return;
		}
		if (fingerprint === publishedFingerprint) {
			clearPendingBroadcast();
			return;
		}
		const remainingInterval = Math.max(0, minBroadcastIntervalMs - (Date.now() - lastPublishedAt));
		if (remainingInterval === 0) {
			clearPendingBroadcast();
			broadcast(snapshot, fingerprint);
			return;
		}
		pendingSnapshot = snapshot;
		pendingFingerprint = fingerprint;
		if (broadcastTimer) return;
		broadcastTimer = setTimeout(() => {
			broadcastTimer = undefined;
			const nextSnapshot = pendingSnapshot;
			const nextFingerprint = pendingFingerprint;
			pendingSnapshot = undefined;
			pendingFingerprint = undefined;
			if (!nextSnapshot || !nextFingerprint || nextFingerprint === publishedFingerprint) return;
			broadcast(nextSnapshot, nextFingerprint);
		}, remainingInterval);
		broadcastTimer.unref();
	};

	const stopMarketDelivery = () => {
		const unsubscribe = unsubscribeMarket;
		unsubscribeMarket = undefined;
		unsubscribe?.();
		clearPendingBroadcast();
		clearApplicationHeartbeat();
		latestSnapshot = undefined;
		publishedFingerprint = undefined;
		lastPublishedAt = 0;
	};

	const ensureMarketDelivery = () => {
		if (!unsubscribeMarket) unsubscribeMarket = market.subscribe(acceptSnapshot);
	};

	webSockets.on('connection', (client, request) => {
		activeClients.add(client);
		alive.set(client, true);
		client.on('pong', () => alive.set(client, true));
		client.on('message', () => client.close(1008, 'Read-only market stream'));
		if (latestSnapshot) send(client, payload(latestSnapshot));
		ensureMarketDelivery();
		let cleaned = false;
		const cleanup = () => {
			if (cleaned) return;
			cleaned = true;
			activeClients.delete(client);
			if (!activeClients.size) stopMarketDelivery();
		};
		client.once('close', cleanup);
		client.once('error', () => {
			if (client.readyState !== WebSocket.CLOSED) client.terminate();
		});
		logger.log({ remoteAddress: request.socket.remoteAddress }, 'Market WebSocket connected');
	});

	const heartbeat = setInterval(() => {
		for (const client of activeClients) {
			if (alive.get(client) === false) {
				client.terminate();
				continue;
			}
			alive.set(client, false);
			client.ping();
		}
	}, 30_000);
	heartbeat.unref();

	server.on('upgrade', (request: IncomingMessage, socket: Socket, head: Buffer) => {
		let pathname = '';
		try { pathname = new URL(request.url ?? '', allowedOrigin).pathname; } catch { return; }
		if (pathname !== PATH) return;
		if (request.headers.origin !== allowedOrigin) {
			reject(socket, 403, 'Forbidden');
			return;
		}
		if (webSockets.clients.size >= MAX_CLIENTS) {
			reject(socket, 503, 'Service Unavailable');
			return;
		}
		webSockets.handleUpgrade(request, socket, head, (client) => webSockets.emit('connection', client, request));
	});

	server.once('close', () => {
		clearInterval(heartbeat);
		stopMarketDelivery();
		for (const client of activeClients) client.terminate();
		activeClients.clear();
		webSockets.close();
		logger.log('Market WebSocket closed');
	});
}
