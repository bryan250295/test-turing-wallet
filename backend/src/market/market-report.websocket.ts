import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Socket } from 'node:net';
import { Logger } from '@nestjs/common';
import { WebSocket, WebSocketServer } from 'ws';
import { MARKET_ORACLE_RUNTIME_STREAM_VERSION } from '../../../shared/src/config/market';
import { MarketOracleRuntimeService } from './market-oracle-runtime.service';

const PATH = '/api/market/tbc-usd/reports/ws';
const MAX_CLIENTS = 100;
const MAX_BUFFERED_BYTES = 64 * 1024;

function reject(socket: Socket, status: number, message: string) {
	if (socket.destroyed) return;
	socket.end(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

/** Read-only, same-origin stream. Signatures and signer URLs never cross this boundary. */
export function attachMarketReportWebSocket(
	server: HttpServer,
	runtime: MarketOracleRuntimeService,
	allowedOrigin: string,
) {
	const logger = new Logger('MarketReportWebSocket');
	const webSockets = new WebSocketServer({ noServer: true, maxPayload: 1024 });
	const alive = new WeakMap<WebSocket, boolean>();

	webSockets.on('connection', (client, request) => {
		alive.set(client, true);
		client.on('pong', () => alive.set(client, true));
		client.on('message', () => client.close(1008, 'Read-only Oracle status stream'));
		const unsubscribe = runtime.subscribe((status) => {
			if (client.readyState !== WebSocket.OPEN) return;
			if (client.bufferedAmount > MAX_BUFFERED_BYTES) {
				client.close(1013, 'Oracle status client is too slow');
				return;
			}
			client.send(JSON.stringify({
				type: 'market-oracle-runtime-status',
				version: MARKET_ORACLE_RUNTIME_STREAM_VERSION,
				data: status,
			}), (error) => {
				if (error) client.terminate();
			});
		});
		client.once('close', unsubscribe);
		client.once('error', unsubscribe);
		logger.log({ remoteAddress: request.socket.remoteAddress }, 'Market report WebSocket connected');
	});

	const heartbeat = setInterval(() => {
		for (const client of webSockets.clients) {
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
		webSockets.close();
		logger.log('Market report WebSocket closed');
	});
}
