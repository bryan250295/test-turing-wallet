import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { OracleSignerEquivocationError } from './oracle-signer-store';
import {
	OracleSignerUnavailableError,
	OracleSignerValidationError,
	type OracleSignerRuntime,
} from './oracle-signer-runtime';
import { parseOracleSignerWireRequest } from './oracle-signer-wire';

const DEFAULT_MAX_BODY_BYTES = 32 * 1024;

class OracleSignerPayloadTooLargeError extends Error {}

function sendJson(response: ServerResponse, status: number, body: unknown) {
	const serialized = JSON.stringify(body);
	response.statusCode = status;
	response.setHeader('Content-Type', 'application/json; charset=utf-8');
	response.setHeader('Content-Length', Buffer.byteLength(serialized));
	response.setHeader('Cache-Control', 'no-store');
	response.setHeader('X-Content-Type-Options', 'nosniff');
	response.end(serialized);
}

async function jsonBody(request: IncomingMessage, maxBodyBytes: number) {
	const contentType = request.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase();
	if (contentType !== 'application/json') throw new OracleSignerValidationError('Content-Type must be application/json.');
	const chunks: Buffer[] = [];
	let bytes = 0;
	let oversized = false;
	for await (const value of request) {
		const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value as Uint8Array);
		bytes += chunk.length;
		if (bytes > maxBodyBytes) {
			oversized = true;
			continue;
		}
		chunks.push(chunk);
	}
	if (oversized) throw new OracleSignerPayloadTooLargeError();
	if (!bytes) throw new OracleSignerValidationError('A JSON request body is required.');
	try {
		return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
	} catch {
		throw new OracleSignerValidationError('Request body must be valid JSON.');
	}
}

export function createOracleSignerHttpServer(runtime: OracleSignerRuntime, maxBodyBytes = DEFAULT_MAX_BODY_BYTES) {
	if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes <= 0) throw new Error('Oracle signer body limit is invalid.');
	const server = createServer(async (request, response) => {
		try {
			const url = new URL(request.url ?? '/', 'http://oracle-signer.invalid');
			if (request.method === 'GET' && url.pathname === '/health') {
				const health = runtime.health();
				sendJson(response, health.status === 'ready' ? 200 : 503, health);
				return;
			}
			if (request.method === 'POST' && url.pathname === '/sign') {
				const body = await jsonBody(request, maxBodyBytes);
				let parsed;
				try {
					parsed = parseOracleSignerWireRequest(body);
				} catch (error) {
					throw new OracleSignerValidationError(error instanceof Error ? error.message : 'Oracle signer request is invalid.');
				}
				const result = await runtime.sign(parsed);
				sendJson(response, 200, result);
				return;
			}
			sendJson(response, 404, { code: 'NOT_FOUND', message: 'Not found.' });
		} catch (error) {
			if (error instanceof OracleSignerPayloadTooLargeError) {
				sendJson(response, 413, { code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large.' });
				return;
			}
			if (error instanceof OracleSignerEquivocationError) {
				sendJson(response, 409, { code: error.code, message: error.message });
				return;
			}
			if (error instanceof OracleSignerUnavailableError) {
				sendJson(response, 503, { code: error.code, message: error.message });
				return;
			}
			if (error instanceof OracleSignerValidationError) {
				sendJson(response, 422, {
					code: error.code,
					message: error.message,
				});
				return;
			}
			sendJson(response, 500, { code: 'INTERNAL_ERROR', message: 'Oracle signer could not process the request.' });
		}
	});
	server.requestTimeout = 5_000;
	server.headersTimeout = 5_000;
	server.keepAliveTimeout = 5_000;
	return server;
}
