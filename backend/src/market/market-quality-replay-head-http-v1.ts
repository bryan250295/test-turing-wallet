import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import {
	MAX_MARKET_QUALITY_REPLAY_HEAD_CAS_REQUEST_V1_BYTES,
	parseMarketQualityReplayHeadCasRequestV1,
	parseMarketQualityReplayHeadScopeHeadersV1,
	type MarketQualityReplayHeadCasRequestV1,
	type MarketQualityReplayHeadScopeHeaderSourceV1,
} from '../../scripts/publish-market-quality-replay-head-v1';
import { serializeMarketQualityReplayHeadReceiptV1 } from './market-quality-replay-head-receipt-v1';
import {
	MarketQualityReplayHeadServiceV1Error,
	type MarketQualityReplayHeadServiceV1,
} from './market-quality-replay-head-service-contract-v1';

export const MARKET_QUALITY_REPLAY_HEAD_HTTP_V1_PATH = '/v1/replay-head' as const;
export const MARKET_QUALITY_REPLAY_HEAD_HTTP_V1_MAX_BODY_BYTES =
	MAX_MARKET_QUALITY_REPLAY_HEAD_CAS_REQUEST_V1_BYTES;

export interface MarketQualityReplayHeadHttpHandlerV1Options {
	service: MarketQualityReplayHeadServiceV1;
	/** Optional pre-loaded secret. Key-file loading belongs to the process/CLI boundary. */
	bearerToken?: string | null;
}

interface HttpFailureOptions {
	status: number;
	code: string;
	message: string;
	headers?: Readonly<Record<string, string>>;
}

class HttpFailure extends Error {
	readonly status: number;
	readonly code: string;
	readonly headers: Readonly<Record<string, string>>;

	constructor(options: HttpFailureOptions) {
		super(options.message);
		this.name = 'MarketQualityReplayHeadHttpV1Error';
		this.status = options.status;
		this.code = options.code;
		this.headers = options.headers ?? {};
	}
}

function fail(status: number, code: string, message: string, headers?: Readonly<Record<string, string>>): never {
	throw new HttpFailure({ status, code, message, headers });
}

function rawHeaderValues(request: IncomingMessage, name: string) {
	const values: string[] = [];
	for (let index = 0; index < request.rawHeaders.length; index += 2) {
		if (request.rawHeaders[index]!.toLowerCase() === name) {
			values.push(request.rawHeaders[index + 1] ?? '');
		}
	}
	return values;
}

function oneHeader(request: IncomingMessage, name: string) {
	const values = rawHeaderValues(request, name);
	if (values.length > 1) fail(400, 'ambiguous-header', 'The request contains an ambiguous header.');
	return values[0] ?? null;
}

function scopeHeaderSource(request: IncomingMessage): MarketQualityReplayHeadScopeHeaderSourceV1 {
	const headers: Record<string, string | readonly string[]> = {};
	for (let index = 0; index < request.rawHeaders.length; index += 2) {
		const name = request.rawHeaders[index]!;
		const value = request.rawHeaders[index + 1] ?? '';
		const previous = headers[name];
		if (previous === undefined) headers[name] = value;
		else headers[name] = typeof previous === 'string' ? [previous, value] : [...previous, value];
	}
	return headers;
}

function sameScope(
	left: ReturnType<typeof parseMarketQualityReplayHeadScopeHeadersV1>,
	right: MarketQualityReplayHeadCasRequestV1,
) {
	return left.storeId === right.storeId
		&& left.environmentId === right.environmentId
		&& left.namespaceId === right.namespaceId
		&& left.ledgerId === right.ledgerId
		&& left.deploymentId === right.deploymentId;
}

function secureTokenEquals(candidate: string, expected: string) {
	const candidateDigest = createHash('sha256').update(candidate, 'utf8').digest();
	const expectedDigest = createHash('sha256').update(expected, 'utf8').digest();
	return timingSafeEqual(candidateDigest, expectedDigest);
}

function authorize(request: IncomingMessage, bearerToken: string | null) {
	if (bearerToken === null) return;
	const authorization = oneHeader(request, 'authorization');
	const expected = `Bearer ${bearerToken}`;
	if (authorization === null || !secureTokenEquals(authorization, expected)) {
		fail(401, 'unauthorized', 'Bearer authentication is required.', {
			'www-authenticate': 'Bearer',
		});
	}
}

function isJsonContentType(value: string | null) {
	if (value === null) return false;
	return /^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(value.trim());
}

async function readBoundedBody(request: IncomingMessage) {
	const declared = oneHeader(request, 'content-length');
	if (declared !== null) {
		if (!/^(?:0|[1-9][0-9]*)$/.test(declared)) {
			fail(400, 'invalid-content-length', 'The request content length is invalid.');
		}
		if (Number(declared) > MARKET_QUALITY_REPLAY_HEAD_HTTP_V1_MAX_BODY_BYTES) {
			request.resume();
			fail(413, 'request-too-large', 'The request body exceeds the service limit.');
		}
	}

	const chunks: Buffer[] = [];
	let total = 0;
	for await (const chunk of request) {
		const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
		total += buffer.length;
		if (total > MARKET_QUALITY_REPLAY_HEAD_HTTP_V1_MAX_BODY_BYTES) {
			request.resume();
			fail(413, 'request-too-large', 'The request body exceeds the service limit.');
		}
		chunks.push(buffer);
	}
	return Buffer.concat(chunks, total).toString('utf8');
}

function validateHttpIdentityAndPreconditions(
	request: IncomingMessage,
	body: MarketQualityReplayHeadCasRequestV1,
) {
	const idempotencyKey = oneHeader(request, 'idempotency-key');
	if (idempotencyKey === null) {
		fail(428, 'idempotency-key-required', 'Idempotency-Key is required.');
	}
	if (idempotencyKey !== body.candidate.checkpointId) {
		fail(400, 'invalid-idempotency-key', 'Idempotency-Key does not identify the candidate checkpoint.');
	}

	const ifMatch = oneHeader(request, 'if-match');
	const ifNoneMatch = oneHeader(request, 'if-none-match');
	if (body.expected.revision === '0') {
		if (ifMatch === null && ifNoneMatch === null) {
			fail(428, 'precondition-required', 'A compare-and-set precondition is required.');
		}
		if (ifMatch !== null || ifNoneMatch !== '*') {
			fail(412, 'precondition-failed', 'The bootstrap precondition does not match the declared expected head.');
		}
		return;
	}

	if (ifMatch === null && ifNoneMatch === null) {
		fail(428, 'precondition-required', 'A compare-and-set precondition is required.');
	}
	if (ifNoneMatch !== null || ifMatch !== `"${body.expected.receiptId}"`) {
		fail(412, 'precondition-failed', 'The successor precondition does not match the declared expected head.');
	}
}

function rejectUnexpectedGetBody(request: IncomingMessage) {
	const contentLength = oneHeader(request, 'content-length');
	const transferEncoding = oneHeader(request, 'transfer-encoding');
	if ((contentLength !== null && contentLength !== '0') || transferEncoding !== null) {
		fail(400, 'unexpected-body', 'GET does not accept a request body.');
	}
}

/**
 * Leave the socket in a deterministic state when a request is rejected before
 * its body is consumed. A single, declared body within the protocol limit is
 * drained so a keep-alive connection remains usable. Ambiguous, chunked or
 * oversized bodies are not trusted to terminate: respond with Connection:
 * close and destroy the request only after the error response is flushed.
 */
function discardRejectedRequestBody(request: IncomingMessage, response: ServerResponse) {
	if (request.complete || request.readableEnded || request.destroyed) return;
	const contentLengths = rawHeaderValues(request, 'content-length');
	const transferEncodings = rawHeaderValues(request, 'transfer-encoding');
	const contentLength = contentLengths.length === 1 && /^(?:0|[1-9][0-9]*)$/.test(contentLengths[0]!)
		? BigInt(contentLengths[0]!)
		: null;
	const canDrain = transferEncodings.length === 0
		&& contentLength !== null
		&& contentLength <= BigInt(MARKET_QUALITY_REPLAY_HEAD_HTTP_V1_MAX_BODY_BYTES);
	// A rejected client may reset before either cleanup path completes.
	request.once('error', () => undefined);
	if (canDrain) {
		request.resume();
		return;
	}

	response.shouldKeepAlive = false;
	if (!response.headersSent) response.setHeader('connection', 'close');
	response.once('finish', () => {
		if (!request.destroyed) request.destroy();
	});
}

function responseHeaders(additional: Readonly<Record<string, string>> = {}) {
	return {
		'cache-control': 'no-store',
		'x-content-type-options': 'nosniff',
		...additional,
	};
}

function sendJson(
	response: ServerResponse,
	status: number,
	value: unknown,
	additionalHeaders: Readonly<Record<string, string>> = {},
) {
	const body = `${JSON.stringify(value)}\n`;
	response.writeHead(status, responseHeaders({
		'content-type': 'application/json; charset=utf-8',
		'content-length': String(Buffer.byteLength(body)),
		...additionalHeaders,
	}));
	response.end(body);
}

function sendReceipt(
	response: ServerResponse,
	receipt: Parameters<typeof serializeMarketQualityReplayHeadReceiptV1>[0],
	additionalHeaders: Readonly<Record<string, string>> = {},
) {
	const body = serializeMarketQualityReplayHeadReceiptV1(receipt);
	response.writeHead(200, responseHeaders({
		'content-type': 'application/json; charset=utf-8',
		'content-length': String(Buffer.byteLength(body)),
		etag: `"${receipt.receiptId}"`,
		...additionalHeaders,
	}));
	response.end(body);
}

function mappedServiceFailure(error: MarketQualityReplayHeadServiceV1Error) {
	switch (error.code) {
		case 'unknown-scope':
			return new HttpFailure({ status: 404, code: 'scope-not-found', message: 'The replay-head scope was not found.' });
		case 'idempotency-conflict':
			return new HttpFailure({ status: 409, code: 'idempotency-conflict', message: 'The idempotency identity is already bound to different request bytes.' });
		case 'invalid-request':
			return new HttpFailure({ status: 400, code: 'invalid-request', message: 'The replay-head request is invalid.' });
		case 'cas-rejected':
			return new HttpFailure({ status: 412, code: 'precondition-failed', message: 'The compare-and-set request was rejected.' });
		case 'storage-corruption':
			return new HttpFailure({ status: 503, code: 'storage-unavailable', message: 'The replay-head store is unavailable.' });
		case 'storage-unavailable':
			return new HttpFailure({ status: 503, code: 'storage-unavailable', message: 'The replay-head store is unavailable.' });
	}
}

/**
 * Build an exact-path Node HTTP handler around a replay-head storage service.
 *
 * The handler intentionally does not load keys/tokens or open a socket. Those
 * process concerns stay at a separate deployment boundary.
 */
export function createMarketQualityReplayHeadHttpHandlerV1(
	options: MarketQualityReplayHeadHttpHandlerV1Options,
) {
	const bearerToken = options.bearerToken ?? null;
	if (bearerToken !== null && !/^[\x21-\x7e]{1,4096}$/.test(bearerToken)) {
		throw new Error('Replay head HTTP bearer token must contain one printable ASCII token.');
	}

	return async (request: IncomingMessage, response: ServerResponse) => {
		try {
			if (request.url !== MARKET_QUALITY_REPLAY_HEAD_HTTP_V1_PATH) {
				fail(404, 'not-found', 'The requested resource was not found.');
			}
			if (request.method !== 'GET' && request.method !== 'PUT') {
				fail(405, 'method-not-allowed', 'Only GET and PUT are supported.', { allow: 'GET, PUT' });
			}
			authorize(request, bearerToken);
			const scopeHeaders = scopeHeaderSource(request);
			let scope;
			try {
				scope = parseMarketQualityReplayHeadScopeHeadersV1(scopeHeaders);
			} catch {
				fail(400, 'invalid-scope-headers', 'The replay-head scope headers are invalid.');
			}

			if (request.method === 'GET') {
				rejectUnexpectedGetBody(request);
				const receipt = await options.service.getCurrentHead(scope);
				if (receipt === null) fail(404, 'head-not-found', 'No replay head has been committed for this scope.');
				sendReceipt(response, receipt);
				return;
			}

			if (!isJsonContentType(oneHeader(request, 'content-type'))) {
				fail(415, 'unsupported-media-type', 'Content-Type must be application/json.');
			}
			if (oneHeader(request, 'content-encoding') !== null) {
				request.resume();
				fail(415, 'unsupported-content-encoding', 'Compressed request bodies are not supported.');
			}
			const rawBody = await readBoundedBody(request);
			let body;
			try {
				body = parseMarketQualityReplayHeadCasRequestV1(rawBody);
			} catch {
				fail(400, 'invalid-request', 'The replay-head request body is invalid.');
			}
			if (!sameScope(scope, body)) {
				fail(400, 'scope-mismatch', 'The request scope does not match its routing headers.');
			}
			validateHttpIdentityAndPreconditions(request, body);
			const result = await options.service.compareAndSet(rawBody, scopeHeaders);
			sendReceipt(response, result.receipt, {
				'x-replay-head-idempotent': result.idempotent ? 'true' : 'false',
			});
		} catch (error) {
			discardRejectedRequestBody(request, response);
			const failure = error instanceof HttpFailure
				? error
				: error instanceof MarketQualityReplayHeadServiceV1Error
					? mappedServiceFailure(error)
					: new HttpFailure({
						status: 500,
						code: 'internal-error',
						message: 'The replay-head service could not complete the request.',
					});
			if (!response.headersSent) {
				sendJson(response, failure.status, {
					error: { code: failure.code, message: failure.message },
				}, failure.headers);
			} else if (!response.writableEnded) {
				response.end();
			}
		}
	};
}
