import type { Address, Hex } from 'viem';
import type { MarketReportV1Context, MarketReportV1Message } from '../market/market-report-v1';

export interface OracleSignerWireRequest {
	context: {
		chainId: number;
		verifyingContract: string;
	};
	report: Record<string, unknown>;
	evidence: unknown;
}

export interface OracleSignerSignRequest {
	context: MarketReportV1Context;
	report: MarketReportV1Message;
	evidence: unknown;
}

export interface OracleSignerSignResponse {
	keyId: string;
	address: Address;
	reportId: Hex;
	signature: Hex;
}

function record(value: unknown, field: string) {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${field} must be an object.`);
	return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[], field: string) {
	const actual = Object.keys(value).sort();
	const wanted = [...expected].sort();
	if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) {
		throw new Error(`${field} contains missing or unsupported fields.`);
	}
}

function decimalBigInt(value: unknown, field: string) {
	if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value)) throw new Error(`${field} must be an unsigned base-10 integer string.`);
	return BigInt(value);
}

function smallInteger(value: unknown, field: string) {
	if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(`${field} must be an unsigned safe integer.`);
	return value as number;
}

function hex32(value: unknown, field: string) {
	if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(value)) throw new Error(`${field} must be exactly 32 bytes.`);
	return value.toLowerCase() as Hex;
}

const REPORT_KEYS = [
	'schemaId', 'pairId', 'formulaId', 'qualityPolicyId', 'signerSetId',
	'roundId', 'observedAt', 'issuedAt', 'expiresAt', 'price', 'decimals',
	'status', 'sourceCount', 'acceptedSourceCount', 'evidenceHash',
] as const;

/** Parse the JSON boundary without coercing numbers or accepting extra fields. */
export function parseOracleSignerWireRequest(value: unknown): OracleSignerSignRequest {
	const request = record(value, 'request');
	exactKeys(request, ['context', 'report', 'evidence'], 'request');
	const context = record(request.context, 'context');
	exactKeys(context, ['chainId', 'verifyingContract'], 'context');
	if (!Number.isSafeInteger(context.chainId) || (context.chainId as number) <= 0) throw new Error('context.chainId must be a positive safe integer.');
	if (typeof context.verifyingContract !== 'string') throw new Error('context.verifyingContract must be a string.');

	const report = record(request.report, 'report');
	exactKeys(report, REPORT_KEYS, 'report');
	if (!Object.prototype.hasOwnProperty.call(request, 'evidence')) throw new Error('evidence is required.');

	return {
		context: {
			chainId: context.chainId as number,
			verifyingContract: context.verifyingContract as Address,
		},
		report: {
			schemaId: hex32(report.schemaId, 'report.schemaId'),
			pairId: hex32(report.pairId, 'report.pairId'),
			formulaId: hex32(report.formulaId, 'report.formulaId'),
			qualityPolicyId: hex32(report.qualityPolicyId, 'report.qualityPolicyId'),
			signerSetId: hex32(report.signerSetId, 'report.signerSetId'),
			roundId: decimalBigInt(report.roundId, 'report.roundId'),
			observedAt: decimalBigInt(report.observedAt, 'report.observedAt'),
			issuedAt: decimalBigInt(report.issuedAt, 'report.issuedAt'),
			expiresAt: decimalBigInt(report.expiresAt, 'report.expiresAt'),
			price: decimalBigInt(report.price, 'report.price'),
			decimals: smallInteger(report.decimals, 'report.decimals'),
			status: smallInteger(report.status, 'report.status'),
			sourceCount: smallInteger(report.sourceCount, 'report.sourceCount'),
			acceptedSourceCount: smallInteger(report.acceptedSourceCount, 'report.acceptedSourceCount'),
			evidenceHash: hex32(report.evidenceHash, 'report.evidenceHash'),
		},
		evidence: request.evidence,
	};
}
