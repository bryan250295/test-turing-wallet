import {
	getAddress,
	isAddress,
	isAddressEqual,
	zeroAddress,
	type Hex,
} from 'viem';
import {
	validateMarketReportV1,
	type MarketReportV1Attestation,
	type MarketReportV1Context,
	type MarketReportV1Message,
} from './market-report-v1';

const MAX_SIGNER_RESPONSE_BYTES = 8 * 1024;

async function readBoundedSignerResponse(response: Response): Promise<string> {
	const reader = response.body?.getReader();
	if (!reader) return '';

	const decoder = new TextDecoder();
	let body = '';
	let receivedBytes = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;

			receivedBytes += value.byteLength;
			if (receivedBytes > MAX_SIGNER_RESPONSE_BYTES) {
				try {
					await reader.cancel();
				} catch {
					// Preserve the deterministic size error even if the transport cannot cancel cleanly.
				}
				throw new Error('Oracle signer response is too large.');
			}
			body += decoder.decode(value, { stream: true });
		}
		body += decoder.decode();
		return body;
	} finally {
		reader.releaseLock();
	}
}

type MarketReportV1WireMessage = Omit<
	MarketReportV1Message,
	'roundId' | 'observedAt' | 'issuedAt' | 'expiresAt' | 'price'
> & {
	roundId: string;
	observedAt: string;
	issuedAt: string;
	expiresAt: string;
	price: string;
};

export interface MarketSignerRequest<Evidence = unknown> {
	context: MarketReportV1Context;
	report: MarketReportV1Message;
	evidence: Evidence;
}

export interface MarketSignerRequestWire<Evidence = unknown> {
	context: {
		chainId: number;
		verifyingContract: string;
	};
	report: MarketReportV1WireMessage;
	evidence: Evidence;
}

export interface MarketSignerClient<Evidence = unknown> {
	requestAttestation(
		request: MarketSignerRequest<Evidence>,
		options: { signal: AbortSignal },
	): Promise<unknown>;
}

function object(value: unknown, field: string): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${field} must be an object.`);
	return value as Record<string, unknown>;
}

function exactUnsignedInteger(value: unknown, field: string) {
	if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value)) {
		throw new Error(`${field} must be an unsigned base-10 integer string.`);
	}
	return BigInt(value);
}

function number(value: unknown, field: string) {
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
		throw new Error(`${field} must be a non-negative safe integer.`);
	}
	return value;
}

function bytes32(value: unknown, field: string) {
	if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(value)) {
		throw new Error(`${field} must be exactly 32 bytes.`);
	}
	return value.toLowerCase() as Hex;
}

export function marketReportV1ToWire(report: MarketReportV1Message): MarketReportV1WireMessage {
	validateMarketReportV1(report);
	return {
		...report,
		roundId: report.roundId.toString(10),
		observedAt: report.observedAt.toString(10),
		issuedAt: report.issuedAt.toString(10),
		expiresAt: report.expiresAt.toString(10),
		price: report.price.toString(10),
	};
}

export function marketReportV1FromWire(value: unknown): MarketReportV1Message {
	const candidate = object(value, 'report');
	const report: MarketReportV1Message = {
		schemaId: bytes32(candidate.schemaId, 'report.schemaId'),
		pairId: bytes32(candidate.pairId, 'report.pairId'),
		formulaId: bytes32(candidate.formulaId, 'report.formulaId'),
		qualityPolicyId: bytes32(candidate.qualityPolicyId, 'report.qualityPolicyId'),
		signerSetId: bytes32(candidate.signerSetId, 'report.signerSetId'),
		roundId: exactUnsignedInteger(candidate.roundId, 'report.roundId'),
		observedAt: exactUnsignedInteger(candidate.observedAt, 'report.observedAt'),
		issuedAt: exactUnsignedInteger(candidate.issuedAt, 'report.issuedAt'),
		expiresAt: exactUnsignedInteger(candidate.expiresAt, 'report.expiresAt'),
		price: exactUnsignedInteger(candidate.price, 'report.price'),
		decimals: number(candidate.decimals, 'report.decimals'),
		status: number(candidate.status, 'report.status'),
		sourceCount: number(candidate.sourceCount, 'report.sourceCount'),
		acceptedSourceCount: number(candidate.acceptedSourceCount, 'report.acceptedSourceCount'),
		evidenceHash: bytes32(candidate.evidenceHash, 'report.evidenceHash'),
	};
	return validateMarketReportV1(report);
}

export function marketSignerRequestToWire<Evidence>(
	request: MarketSignerRequest<Evidence>,
): MarketSignerRequestWire<Evidence> {
	return {
		context: {
			chainId: request.context.chainId,
			verifyingContract: getAddress(request.context.verifyingContract),
		},
		report: marketReportV1ToWire(request.report),
		evidence: request.evidence,
	};
}

export function marketSignerRequestFromWire(
	value: unknown,
): MarketSignerRequest<unknown> {
	const request = object(value, 'request');
	const context = object(request.context, 'request.context');
	if (typeof context.chainId !== 'number' || !Number.isSafeInteger(context.chainId) || context.chainId <= 0) {
		throw new Error('request.context.chainId is invalid.');
	}
	if (typeof context.verifyingContract !== 'string'
		|| !isAddress(context.verifyingContract, { strict: true })
		|| isAddressEqual(context.verifyingContract, zeroAddress)) {
		throw new Error('request.context.verifyingContract is invalid.');
	}
	return {
		context: {
			chainId: context.chainId,
			verifyingContract: getAddress(context.verifyingContract),
		},
		report: marketReportV1FromWire(request.report),
		evidence: request.evidence,
	};
}

export function parseMarketSignerAttestation(
	value: unknown,
	expectedKeyId: string,
): MarketReportV1Attestation {
	const response = object(value, 'Signer response');
	if (response.keyId !== expectedKeyId) throw new Error('Signer response key ID does not match the requested signer.');
	if (typeof response.signature !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(response.signature)) {
		throw new Error('Signer response signature must be exactly 65 bytes.');
	}
	return { keyId: expectedKeyId, signature: response.signature as Hex };
}

export class HttpMarketSignerClient<Evidence = unknown> implements MarketSignerClient<Evidence> {
	readonly #endpoint: URL;
	readonly #fetch: typeof fetch;

	constructor(endpoint: string, fetcher: typeof fetch = fetch) {
		const parsed = new URL(endpoint);
		if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
			throw new Error('Oracle signer endpoint must be an HTTP(S) URL without credentials.');
		}
		this.#endpoint = parsed;
		this.#fetch = fetcher;
	}

	async requestAttestation(
		request: MarketSignerRequest<Evidence>,
		options: { signal: AbortSignal },
	) {
		const response = await this.#fetch(this.#endpoint, {
			method: 'POST',
			headers: {
				accept: 'application/json',
				'content-type': 'application/json',
			},
			body: JSON.stringify(marketSignerRequestToWire(request)),
			cache: 'no-store',
			redirect: 'error',
			signal: options.signal,
		});
		if (!response.ok) throw new Error('Oracle signer rejected the request.');
		const body = await readBoundedSignerResponse(response);
		try {
			return JSON.parse(body) as unknown;
		} catch {
			throw new Error('Oracle signer response is not valid JSON.');
		}
	}
}
