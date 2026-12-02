import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { WebSocket } from 'ws';
import { MARKET_ORACLE_RUNTIME_STREAM_VERSION } from '../../../shared/src/config/market';
import type { MarketOracleRuntimeService, PublicMarketOracleRuntimeStatus } from './market-oracle-runtime.service';
import { attachMarketReportWebSocket } from './market-report.websocket';

const ALLOWED_ORIGIN = 'http://localhost:5173';
const STATUS: PublicMarketOracleRuntimeStatus = {
	version: 'market-oracle-runtime-v1',
	updatedAt: '2026-12-02T12:00:00.000Z',
	coordination: {
		version: 'market-report-coordinator-v1',
		configured: false,
		status: 'not-configured',
		roundId: null,
		reportId: null,
		issuedAtSeconds: null,
		expiresAtSeconds: null,
		sourceStatus: null,
		quorum: { required: 2, valid: 0 },
		failure: null,
		signers: [],
	},
	report: null,
	consumer: {
		status: 'not-configured',
		message: 'No consumer configured.',
	},
	trustBoundary: {
		cryptographicQuorum: false,
		operationalIndependence: false,
		message: 'Unsigned learning estimate.',
	},
};

async function listeningServer() {
	const server = createServer((_request, response) => {
		response.writeHead(404).end();
	});
	const runtime = {
		subscribe(listener: (status: PublicMarketOracleRuntimeStatus) => void) {
			listener(STATUS);
			return () => undefined;
		},
	} as unknown as MarketOracleRuntimeService;
	attachMarketReportWebSocket(server, runtime, ALLOWED_ORIGIN);
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	const address = server.address();
	assert.ok(address && typeof address === 'object');
	return { server, url: `ws://127.0.0.1:${address.port}/api/market/tbc-usd/reports/ws` };
}

test('dedicated Oracle status WebSocket is same-origin, sanitized and read-only', async () => {
	const { server, url } = await listeningServer();
	try {
		const wrongOrigin = new WebSocket(url, { headers: { origin: 'https://attacker.example' } });
		const rejectedStatus = await new Promise<number>((resolve, reject) => {
			wrongOrigin.once('unexpected-response', (_request, response) => {
				response.resume();
				resolve(response.statusCode ?? 0);
			});
			wrongOrigin.once('open', () => reject(new Error('wrong-origin WebSocket unexpectedly opened')));
			wrongOrigin.once('error', () => undefined);
		});
		assert.equal(rejectedStatus, 403);

		const client = new WebSocket(url, { headers: { origin: ALLOWED_ORIGIN } });
		const opened = once(client, 'open');
		const firstMessage = once(client, 'message');
		await opened;
		const [raw] = await firstMessage;
		const event = JSON.parse(raw.toString()) as Record<string, unknown>;
		assert.equal(event.type, 'market-oracle-runtime-status');
		assert.equal(event.version, MARKET_ORACLE_RUNTIME_STREAM_VERSION);
		assert.deepEqual(event.data, STATUS);
		assert.equal(raw.toString().includes('signature'), false);

		const closed = once(client, 'close');
		client.send(JSON.stringify({ action: 'sign-this' }));
		const [code, reason] = await closed;
		assert.equal(code, 1008);
		assert.equal(reason.toString(), 'Read-only Oracle status stream');
	} finally {
		server.close();
		await once(server, 'close');
	}
});
