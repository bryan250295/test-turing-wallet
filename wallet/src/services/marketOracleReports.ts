import {
	MARKET_ORACLE_RUNTIME_STREAM_VERSION,
	MARKET_REPORT_V1_POLICY,
} from '../../../shared/src/config/market';
import { backendData } from './backendClient';

export const MARKET_ORACLE_COORDINATION_STATUSES = [
	'not-configured',
	'collecting',
	'verified',
	'failed',
	'suspended',
	'expired',
] as const;

export const MARKET_ORACLE_SIGNER_STATES = [
	'not-requested',
	'pending',
	'verified',
	'timeout',
	'unavailable',
	'invalid',
	'not-required',
] as const;

export type MarketOracleCoordinationStatus = typeof MARKET_ORACLE_COORDINATION_STATUSES[number];
export type MarketOracleSignerState = typeof MARKET_ORACLE_SIGNER_STATES[number];

type MarketOracleFailure = 'candidate-invalid' | 'quorum-not-reached' | 'report-expired' | null;

export interface MarketOracleRuntimeStatus {
	version: 'market-oracle-runtime-v1';
	updatedAt: string;
	coordination: {
		version: 'market-report-coordinator-v1';
		configured: boolean;
		status: MarketOracleCoordinationStatus;
		roundId: string | null;
		reportId: string | null;
		issuedAtSeconds: string | null;
		expiresAtSeconds: string | null;
		sourceStatus: 'available' | 'suspended' | null;
		quorum: { required: number; valid: number };
		failure: MarketOracleFailure;
		signers: Array<{ keyId: string; state: MarketOracleSignerState }>;
	};
	report: {
		pair: typeof MARKET_REPORT_V1_POLICY.pair;
		reportId: string;
		roundId: string;
		price: string | null;
		decimals: number;
		status: 'available' | 'suspended';
		observedAt: string;
		issuedAt: string;
		expiresAt: string;
		evidenceHash: string;
	} | null;
	consumer: {
		status: 'not-configured';
		message: string;
	};
	trustBoundary: {
		cryptographicQuorum: boolean;
		operationalIndependence: false;
		message: string;
	};
}

const COORDINATION_STATUS_SET: ReadonlySet<string> = new Set(MARKET_ORACLE_COORDINATION_STATUSES);
const SIGNER_STATE_SET: ReadonlySet<string> = new Set(MARKET_ORACLE_SIGNER_STATES);
const FAILURE_SET: ReadonlySet<string> = new Set(['candidate-invalid', 'quorum-not-reached', 'report-expired']);
const KEY_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/;
const UNSIGNED_INTEGER_PATTERN = /^(?:0|[1-9]\d*)$/;
const POSITIVE_DECIMAL_PATTERN = /^(?:0|[1-9]\d{0,45})(?:\.\d{1,12})?$/;
const HASH_PATTERN = /^0x[0-9a-fA-F]{64}$/;
const MAX_UINT192 = (1n << 192n) - 1n;

function object(value: unknown, message: string) {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(message);
	return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[], message: string) {
	const actual = Object.keys(value).sort();
	const expected = [...keys].sort();
	if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) throw new Error(message);
}

function text(value: unknown, message: string, maxLength = 512) {
	if (typeof value !== 'string' || !value.trim() || value.length > maxLength) throw new Error(message);
	return value;
}

function dateTime(value: unknown, message: string) {
	const parsed = text(value, message, 64);
	if (!Number.isFinite(Date.parse(parsed))) throw new Error(message);
	return parsed;
}

function unsignedInteger(value: unknown, message: string) {
	const parsed = text(value, message, 64);
	if (!UNSIGNED_INTEGER_PATTERN.test(parsed)) throw new Error(message);
	return parsed;
}

function optionalUnsignedInteger(value: unknown, message: string) {
	return value === null ? null : unsignedInteger(value, message);
}

function hash(value: unknown, message: string) {
	const parsed = text(value, message, 66);
	if (!HASH_PATTERN.test(parsed)) throw new Error(message);
	return parsed;
}

function optionalHash(value: unknown, message: string) {
	return value === null ? null : hash(value, message);
}

function epochSeconds(value: string) {
	const numeric = Number(value);
	if (!Number.isSafeInteger(numeric) || numeric < 0) throw new Error('Invalid Oracle report epoch time.');
	return numeric;
}

function isoEpochSeconds(value: string) {
	const milliseconds = Date.parse(value);
	if (!Number.isFinite(milliseconds) || milliseconds % 1_000 !== 0) throw new Error('Invalid Oracle report timestamp precision.');
	return milliseconds / 1_000;
}

function parseCoordination(value: unknown): MarketOracleRuntimeStatus['coordination'] {
	const candidate = object(value, 'Invalid Oracle coordination status.');
	exactKeys(candidate, [
		'version', 'configured', 'status', 'roundId', 'reportId', 'issuedAtSeconds', 'expiresAtSeconds',
		'sourceStatus', 'quorum', 'failure', 'signers',
	], 'Invalid Oracle coordination fields.');
	if (candidate.version !== 'market-report-coordinator-v1' || typeof candidate.configured !== 'boolean'
		|| !COORDINATION_STATUS_SET.has(String(candidate.status))) {
		throw new Error('Unsupported Oracle coordination status.');
	}
	const status = candidate.status as MarketOracleCoordinationStatus;
	const roundId = optionalUnsignedInteger(candidate.roundId, 'Invalid Oracle report round ID.');
	const reportId = optionalHash(candidate.reportId, 'Invalid Oracle report ID.');
	const issuedAtSeconds = optionalUnsignedInteger(candidate.issuedAtSeconds, 'Invalid Oracle report issue time.');
	const expiresAtSeconds = optionalUnsignedInteger(candidate.expiresAtSeconds, 'Invalid Oracle report expiry time.');
	if (candidate.sourceStatus !== null && candidate.sourceStatus !== 'available' && candidate.sourceStatus !== 'suspended') {
		throw new Error('Invalid Oracle source status.');
	}
	const quorum = object(candidate.quorum, 'Invalid Oracle quorum status.');
	exactKeys(quorum, ['required', 'valid'], 'Invalid Oracle quorum fields.');
	if (quorum.required !== MARKET_REPORT_V1_POLICY.quorum || typeof quorum.valid !== 'number'
		|| !Number.isSafeInteger(quorum.valid) || quorum.valid < 0 || quorum.valid > MARKET_REPORT_V1_POLICY.signerCount) {
		throw new Error('Invalid Oracle quorum count.');
	}
	const failure = candidate.failure === null
		? null
		: FAILURE_SET.has(String(candidate.failure)) ? candidate.failure as Exclude<MarketOracleFailure, null> : null;
	if (candidate.failure !== null && failure === null) throw new Error('Invalid Oracle coordination failure.');
	if (!Array.isArray(candidate.signers)) throw new Error('Invalid Oracle signer status list.');
	if (candidate.signers.length !== (candidate.configured ? MARKET_REPORT_V1_POLICY.signerCount : 0)) {
		throw new Error('Unexpected Oracle signer status count.');
	}
	const signerIds = new Set<string>();
	const signers = candidate.signers.map((value) => {
		const signer = object(value, 'Invalid Oracle signer status.');
		exactKeys(signer, ['keyId', 'state'], 'Invalid Oracle signer status fields.');
		const keyId = text(signer.keyId, 'Invalid Oracle signer key ID.', 96);
		if (!KEY_ID_PATTERN.test(keyId) || signerIds.has(keyId) || !SIGNER_STATE_SET.has(String(signer.state))) {
			throw new Error('Invalid or duplicate Oracle signer status.');
		}
		signerIds.add(keyId);
		return { keyId, state: signer.state as MarketOracleSignerState };
	});
	const verifiedSigners = signers.filter((signer) => signer.state === 'verified').length;
	if (verifiedSigners !== quorum.valid) throw new Error('Inconsistent Oracle signer quorum.');
	if (!candidate.configured) {
		if (status !== 'not-configured' || roundId !== null || reportId !== null || issuedAtSeconds !== null
			|| expiresAtSeconds !== null || candidate.sourceStatus !== null || quorum.valid !== 0 || failure !== null) {
			throw new Error('Inconsistent unconfigured Oracle status.');
		}
	}
	if (issuedAtSeconds !== null && expiresAtSeconds !== null && epochSeconds(issuedAtSeconds) >= epochSeconds(expiresAtSeconds)) {
		throw new Error('Inconsistent Oracle report validity window.');
	}
	if ((status === 'verified' || status === 'suspended')
		&& (quorum.valid < MARKET_REPORT_V1_POLICY.quorum || failure !== null || reportId === null)) {
		throw new Error('Inconsistent verified Oracle quorum.');
	}
	if (status === 'expired'
		&& (quorum.valid < MARKET_REPORT_V1_POLICY.quorum || failure !== 'report-expired' || reportId === null)) {
		throw new Error('Inconsistent expired Oracle report.');
	}
	if (status === 'failed' && failure === null) throw new Error('Missing Oracle coordination failure.');
	if (status === 'collecting' && failure !== null) throw new Error('Unexpected collecting Oracle failure.');
	if (status === 'suspended' && candidate.sourceStatus !== 'suspended') throw new Error('Inconsistent suspended Oracle status.');
	if (status === 'verified' && candidate.sourceStatus !== 'available') throw new Error('Inconsistent available Oracle status.');
	return {
		version: 'market-report-coordinator-v1',
		configured: candidate.configured,
		status, roundId, reportId, issuedAtSeconds, expiresAtSeconds,
		sourceStatus: candidate.sourceStatus,
		quorum: { required: MARKET_REPORT_V1_POLICY.quorum, valid: quorum.valid },
		failure,
		signers,
	};
}

function parseReport(value: unknown): MarketOracleRuntimeStatus['report'] {
	if (value === null) return null;
	const candidate = object(value, 'Invalid signed Oracle report summary.');
	exactKeys(candidate, [
		'pair', 'reportId', 'roundId', 'price', 'decimals', 'status', 'observedAt', 'issuedAt', 'expiresAt', 'evidenceHash',
	], 'Invalid signed Oracle report summary fields.');
	if (candidate.pair !== MARKET_REPORT_V1_POLICY.pair || candidate.decimals !== MARKET_REPORT_V1_POLICY.priceDecimals
		|| (candidate.status !== 'available' && candidate.status !== 'suspended')) {
		throw new Error('Unsupported signed Oracle report summary.');
	}
	const price = candidate.price === null ? null : text(candidate.price, 'Invalid Oracle report price.', 64);
	if (price !== null) {
		if (!POSITIVE_DECIMAL_PATTERN.test(price) || !/[1-9]/.test(price)) throw new Error('Invalid Oracle report price.');
		const [integer, fraction = ''] = price.split('.');
		const scaled = BigInt(`${integer}${fraction.padEnd(MARKET_REPORT_V1_POLICY.priceDecimals, '0')}`);
		if (scaled > MAX_UINT192) throw new Error('Oracle report price exceeds uint192.');
	}
	if ((candidate.status === 'available') !== (price !== null)) throw new Error('Inconsistent Oracle report price status.');
	const observedAt = dateTime(candidate.observedAt, 'Invalid Oracle observation time.');
	const issuedAt = dateTime(candidate.issuedAt, 'Invalid Oracle issue time.');
	const expiresAt = dateTime(candidate.expiresAt, 'Invalid Oracle expiry time.');
	if (isoEpochSeconds(observedAt) > isoEpochSeconds(issuedAt) || isoEpochSeconds(issuedAt) >= isoEpochSeconds(expiresAt)) {
		throw new Error('Inconsistent Oracle report timestamps.');
	}
	return {
		pair: MARKET_REPORT_V1_POLICY.pair,
		reportId: hash(candidate.reportId, 'Invalid Oracle report ID.'),
		roundId: unsignedInteger(candidate.roundId, 'Invalid Oracle report round ID.'),
		price,
		decimals: MARKET_REPORT_V1_POLICY.priceDecimals,
		status: candidate.status,
		observedAt, issuedAt, expiresAt,
		evidenceHash: hash(candidate.evidenceHash, 'Invalid Oracle evidence hash.'),
	};
}

export function parseMarketOracleRuntimeStatus(value: unknown): MarketOracleRuntimeStatus {
	const candidate = object(value, 'Invalid Oracle runtime status.');
	exactKeys(candidate, ['version', 'updatedAt', 'coordination', 'report', 'consumer', 'trustBoundary'], 'Invalid Oracle runtime fields.');
	if (candidate.version !== 'market-oracle-runtime-v1') throw new Error('Unsupported Oracle runtime status version.');
	const updatedAt = dateTime(candidate.updatedAt, 'Invalid Oracle runtime update time.');
	const coordination = parseCoordination(candidate.coordination);
	const report = parseReport(candidate.report);
	const consumer = object(candidate.consumer, 'Invalid Oracle consumer status.');
	exactKeys(consumer, ['status', 'message'], 'Invalid Oracle consumer status fields.');
	if (consumer.status !== 'not-configured') throw new Error('Unsupported Oracle consumer status.');
	const trustBoundary = object(candidate.trustBoundary, 'Invalid Oracle trust boundary.');
	exactKeys(trustBoundary, ['cryptographicQuorum', 'operationalIndependence', 'message'], 'Invalid Oracle trust boundary fields.');
	if (typeof trustBoundary.cryptographicQuorum !== 'boolean' || trustBoundary.operationalIndependence !== false) {
		throw new Error('Invalid Oracle trust-boundary status.');
	}
	if ((coordination.status === 'verified' || coordination.status === 'suspended') !== trustBoundary.cryptographicQuorum) {
		throw new Error('Inconsistent Oracle cryptographic-quorum status.');
	}
	if (report === null) {
		if (coordination.status === 'verified'
			|| coordination.status === 'suspended'
			|| coordination.status === 'expired') {
			throw new Error('Missing Oracle report summary.');
		}
	} else {
		if (coordination.status === 'not-configured'
			|| coordination.status === 'collecting'
			|| coordination.status === 'failed') {
			throw new Error('Unsigned Oracle candidate cannot expose a report summary.');
		}
		if (coordination.reportId !== report.reportId || coordination.roundId !== report.roundId
			|| coordination.sourceStatus !== report.status
			|| coordination.issuedAtSeconds !== String(isoEpochSeconds(report.issuedAt))
			|| coordination.expiresAtSeconds !== String(isoEpochSeconds(report.expiresAt))) {
			throw new Error('Oracle report summary does not match its coordination status.');
		}
	}
	return {
		version: 'market-oracle-runtime-v1', updatedAt, coordination, report,
		consumer: { status: 'not-configured', message: text(consumer.message, 'Invalid Oracle consumer message.') },
		trustBoundary: {
			cryptographicQuorum: trustBoundary.cryptographicQuorum,
			operationalIndependence: false,
			message: text(trustBoundary.message, 'Invalid Oracle trust-boundary message.'),
		},
	};
}

export function parseMarketOracleRuntimeMessage(data: string) {
	let parsed: unknown;
	try { parsed = JSON.parse(data); }
	catch { throw new Error('The Oracle status stream returned invalid JSON.'); }
	const message = object(parsed, 'Invalid Oracle status stream message.');
	exactKeys(message, ['type', 'version', 'data'], 'Invalid Oracle status stream fields.');
	if (message.type !== 'market-oracle-runtime-status' || message.version !== MARKET_ORACLE_RUNTIME_STREAM_VERSION) {
		throw new Error('Unsupported Oracle status stream message.');
	}
	return parseMarketOracleRuntimeStatus(message.data);
}

export async function fetchLatestMarketOracleRuntimeStatus(signal?: AbortSignal) {
	const value = await backendData('/api/market/tbc-usd/reports/latest', undefined, false, signal ?? AbortSignal.timeout(12_000));
	return parseMarketOracleRuntimeStatus(value);
}
