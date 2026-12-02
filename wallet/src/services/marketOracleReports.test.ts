import assert from 'node:assert/strict';
import test from 'node:test';
import { MARKET_ORACLE_RUNTIME_STREAM_VERSION } from '../../../shared/src/config/market';
import {
	parseMarketOracleRuntimeMessage,
	parseMarketOracleRuntimeStatus,
} from './marketOracleReports';

const REPORT_ID = `0x${'11'.repeat(32)}`;
const EVIDENCE_HASH = `0x${'22'.repeat(32)}`;

function failedStatus(): Record<string, unknown> {
	return {
		version: 'market-oracle-runtime-v1',
		updatedAt: '2026-12-02T12:00:06.000Z',
		coordination: {
			version: 'market-report-coordinator-v1',
			configured: true,
			status: 'failed',
			roundId: '29937601',
			reportId: REPORT_ID,
			issuedAtSeconds: '1796256061',
			expiresAtSeconds: '1796256106',
			sourceStatus: 'available',
			quorum: { required: 2, valid: 1 },
			failure: 'quorum-not-reached',
			signers: [
				{ keyId: 'oracle-1', state: 'verified' },
				{ keyId: 'oracle-2', state: 'unavailable' },
				{ keyId: 'oracle-3', state: 'unavailable' },
			],
		},
		report: null,
		consumer: { status: 'not-configured', message: 'No consumer configured.' },
		trustBoundary: {
			cryptographicQuorum: false,
			operationalIndependence: false,
			message: 'Signers validate the same coordinator-supplied evidence.',
		},
	};
}

function expiredStatus(): Record<string, unknown> {
	const status = failedStatus();
	const coordination = status.coordination as Record<string, unknown>;
	coordination.status = 'expired';
	coordination.failure = 'report-expired';
	coordination.quorum = { required: 2, valid: 2 };
	coordination.signers = [
		{ keyId: 'oracle-1', state: 'verified' },
		{ keyId: 'oracle-2', state: 'verified' },
		{ keyId: 'oracle-3', state: 'not-required' },
	];
	status.report = {
		pair: 'TBC/USD',
		reportId: REPORT_ID,
		roundId: '29937601',
		price: '2.75',
		decimals: 12,
		status: 'available',
		observedAt: new Date(1_796_256_055_000).toISOString(),
		issuedAt: new Date(1_796_256_061_000).toISOString(),
		expiresAt: new Date(1_796_256_106_000).toISOString(),
		evidenceHash: EVIDENCE_HASH,
	};
	return status;
}

function stream(value: unknown) {
	return JSON.stringify({
		type: 'market-oracle-runtime-status',
		version: MARKET_ORACLE_RUNTIME_STREAM_VERSION,
		data: value,
	});
}

test('REST and WebSocket parsers accept the same sanitized failed candidate without a report summary', () => {
	const status = failedStatus();
	const fromRest = parseMarketOracleRuntimeStatus(status);
	const fromWebSocket = parseMarketOracleRuntimeMessage(stream(status));

	assert.deepEqual(fromWebSocket, fromRest);
	assert.equal(fromRest.coordination.status, 'failed');
	assert.equal(fromRest.coordination.reportId, REPORT_ID);
	assert.equal(fromRest.report, null);
});

test('REST and WebSocket parsers both reject a report summary attached to a failed candidate', () => {
	const status = failedStatus();
	status.report = {
		pair: 'TBC/USD',
		reportId: REPORT_ID,
		roundId: '29937601',
		price: '2.75',
		decimals: 12,
		status: 'available',
		observedAt: '2026-12-02T12:00:55.000Z',
		issuedAt: '2026-12-02T12:01:01.000Z',
		expiresAt: '2026-12-02T12:01:46.000Z',
		evidenceHash: EVIDENCE_HASH,
	};

	assert.throws(
		() => parseMarketOracleRuntimeStatus(status),
		/Unsigned Oracle candidate cannot expose a report summary/,
	);
	assert.throws(
		() => parseMarketOracleRuntimeMessage(stream(status)),
		/Unsigned Oracle candidate cannot expose a report summary/,
	);
});

test('REST and WebSocket parsers accept an expired report only after a verified quorum', () => {
	const status = expiredStatus();
	const fromRest = parseMarketOracleRuntimeStatus(status);
	const fromWebSocket = parseMarketOracleRuntimeMessage(stream(status));

	assert.deepEqual(fromWebSocket, fromRest);
	assert.equal(fromRest.coordination.status, 'expired');
	assert.equal(fromRest.coordination.quorum.valid, 2);
	assert.equal(fromRest.report?.reportId, REPORT_ID);
});

test('parser rejects an unsigned failed candidate mislabeled as expired', () => {
	const status = failedStatus();
	const coordination = status.coordination as Record<string, unknown>;
	coordination.status = 'expired';
	coordination.failure = 'report-expired';

	assert.throws(
		() => parseMarketOracleRuntimeStatus(status),
		/Inconsistent expired Oracle report/,
	);
});

test('parser rejects an expired quorum without its signed report summary', () => {
	const status = expiredStatus();
	status.report = null;

	assert.throws(
		() => parseMarketOracleRuntimeStatus(status),
		/Missing Oracle report summary/,
	);
});
