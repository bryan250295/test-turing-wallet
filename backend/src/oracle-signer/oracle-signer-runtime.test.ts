import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { getAddress, keccak256, recoverTypedDataAddress, stringToHex, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { MARKET_SOURCE_SPECS } from '../../../shared/src/config/market';
import { buildMarketEvidenceV1 } from '../market/market-evidence-v1';
import {
	buildMarketReportV1,
	marketDecimalToUnits,
	marketReportV1TypedData,
	type MarketOracleSigner,
	type MarketReportV1Context,
	type MarketReportV1Message,
} from '../market/market-report-v1';
import type { TbcMarketSnapshot } from '../market/market.service';
import { loadOracleSignerConfig } from './oracle-signer-config';
import { createOracleSignerHttpServer } from './oracle-signer-http';
import { OracleSignerRuntime, OracleSignerUnavailableError } from './oracle-signer-runtime';
import {
	FileOracleSignerCommitStore,
	MemoryOracleSignerCommitStore,
	OracleSignerEquivocationError,
	type OracleSignerCommitStore,
} from './oracle-signer-store';
import { parseOracleSignerWireRequest } from './oracle-signer-wire';

// Public deterministic test keys only. Never deploy them.
const KEYS = [11n, 12n, 13n].map((value) => `0x${value.toString(16).padStart(64, '0')}` as Hex);
const ACCOUNTS = KEYS.map((key) => privateKeyToAccount(key));
const SIGNERS: readonly MarketOracleSigner[] = ACCOUNTS.map((account, index) => ({
	keyId: `oracle-runtime-test-${index + 1}`,
	address: account.address,
}));
const CONTEXT: MarketReportV1Context = {
	chainId: 998,
	verifyingContract: '0x1111111111111111111111111111111111111111' as Address,
};
const ISSUED_AT = 1_796_256_005n;
const OBSERVED_AT = ISSUED_AT - 10n;

function snapshot(price = 2.754874123456): TbcMarketSnapshot {
	return {
		mode: 'websocket-aggregator',
		generatedAt: new Date(Number(ISSUED_AT) * 1_000).toISOString(),
		cacheSeconds: 20,
		fallbackPollSeconds: 20,
		sourceStaleSeconds: 90,
		qualityPolicy: {
			version: 'learning-v1',
			maxSourceAgeMs: 90_000,
			maxFutureSkewMs: 10_000,
			maxReceiptLagMs: 30_000,
			maxObservationSkewMs: 30_000,
			maxTbcSpreadBps: 100,
			maxConversionSpreadBps: 50,
			maxTbcDeviationBps: 300,
			maxStablecoinPegDeviationBps: 300,
			evaluatesDepth: false,
			evaluatesRecentTrades: false,
		},
		strictEstimate: { status: 'available', tbcUsdt: price, tbcUsd: price, reason: 'All sources accepted.' },
		indicativeEstimate: { tbcUsdt: price, tbcUsd: price, coverageWeight: 1, reason: 'All sources accepted.' },
		sources: MARKET_SOURCE_SPECS.map((source) => ({
			...source,
			status: 'available' as const,
			bid: source.role === 'conversion' ? 0.9999 : price - 0.001,
			ask: source.role === 'conversion' ? 1.0001 : price + 0.001,
			midpoint: source.role === 'conversion' ? 1 : price,
			observedAt: new Date(Number(OBSERVED_AT) * 1_000).toISOString(),
			receivedAt: new Date(Number(OBSERVED_AT + 1n) * 1_000).toISOString(),
			transport: 'websocket' as const,
			streamState: 'live' as const,
			error: null,
			quality: {
				accepted: true,
				spreadBps: 1,
				sourceAgeMs: 10_000,
				receiptLagMs: 1_000,
				observationSkewMs: 0,
				deviationFromMedianBps: 0,
				stablecoinPegDeviationBps: source.role === 'conversion' ? 0 : null,
				rejectionReasons: [],
			},
		})),
		disclaimer: 'Test fixture.',
	};
}

function candidate(price = 2.754874123456) {
	const evidence = buildMarketEvidenceV1(snapshot(price));
	const report = buildMarketReportV1({
		status: 'available',
		price: evidence.evidence.strict.tbcUsd,
		roundId: ISSUED_AT / 60n,
		observedAt: evidence.oldestAcceptedObservedAtSeconds!,
		issuedAt: ISSUED_AT,
		expiresAt: ISSUED_AT + 60n,
		acceptedSourceCount: evidence.acceptedSourceCount,
		evidenceHash: evidence.evidenceHash,
	}, SIGNERS);
	return { evidence: evidence.evidence, report };
}

function suspendedCandidate() {
	const value = snapshot();
	value.strictEstimate = { status: 'suspended', tbcUsdt: null, tbcUsd: null, reason: 'No source passed.' };
	value.sources = value.sources.map((source) => ({
		...source,
		status: 'unavailable',
		bid: null,
		ask: null,
		midpoint: null,
		observedAt: null,
		receivedAt: null,
		transport: 'none',
		streamState: 'retrying',
		error: 'Unavailable.',
		quality: {
			accepted: false,
			spreadBps: null,
			sourceAgeMs: null,
			receiptLagMs: null,
			observationSkewMs: null,
			deviationFromMedianBps: null,
			stablecoinPegDeviationBps: null,
			rejectionReasons: [{ code: 'unavailable', message: 'Unavailable.' }],
		},
	}));
	const evidence = buildMarketEvidenceV1(value);
	const report = buildMarketReportV1({
		status: 'suspended',
		price: null,
		roundId: ISSUED_AT / 60n,
		observedAt: evidence.reportObservedAtSeconds,
		issuedAt: ISSUED_AT,
		expiresAt: ISSUED_AT + 60n,
		acceptedSourceCount: evidence.acceptedSourceCount,
		evidenceHash: evidence.evidenceHash,
	}, SIGNERS);
	return { evidence: evidence.evidence, report };
}

function runtime(store: OracleSignerCommitStore = new MemoryOracleSignerCommitStore(), now = ISSUED_AT) {
	return new OracleSignerRuntime({
		context: CONTEXT,
		allowedSigners: SIGNERS,
		keyId: SIGNERS[0].keyId,
		expectedAddress: SIGNERS[0].address,
		account: ACCOUNTS[0],
		commitStore: store,
		nowSeconds: () => now,
	});
}

function wire(report: MarketReportV1Message, evidence: unknown, context = CONTEXT) {
	return {
		context,
		report: {
			...report,
			roundId: report.roundId.toString(10),
			observedAt: report.observedAt.toString(10),
			issuedAt: report.issuedAt.toString(10),
			expiresAt: report.expiresAt.toString(10),
			price: report.price.toString(10),
		},
		evidence,
	};
}

function hashUntrustedEvidence(evidence: unknown) {
	return keccak256(stringToHex(JSON.stringify(evidence)));
}

test('signs only canonical evidence bound to the configured EIP-712 domain and signer set', async () => {
	const { evidence, report } = candidate();
	const result = await runtime().sign({ context: CONTEXT, report, evidence });
	assert.equal(result.keyId, SIGNERS[0].keyId);
	assert.equal(result.address, SIGNERS[0].address);
	assert.match(result.reportId, /^0x[0-9a-f]{64}$/);
	const recovered = await recoverTypedDataAddress({
		...marketReportV1TypedData(CONTEXT, report),
		signature: result.signature,
	});
	assert.equal(getAddress(recovered), SIGNERS[0].address);

	await assert.rejects(() => runtime().sign({
		context: { ...CONTEXT, chainId: CONTEXT.chainId + 1 }, report, evidence,
	}), /domain does not match/);
	await assert.rejects(() => runtime().sign({
		context: CONTEXT, report, evidence: { ...evidence, generatedAt: new Date((Number(ISSUED_AT) + 1) * 1_000).toISOString() },
	}), /quality does not match|evidence hash does not match/);
});

test('independently rejects coordinator-tampered strict prices and derived midpoints', async () => {
	const { evidence, report } = candidate();
	const priceTampered = structuredClone(evidence);
	priceTampered.strict.tbcUsd = '9.000000000000';
	await assert.rejects(() => runtime().sign({
		context: CONTEXT,
		evidence: priceTampered,
		report: {
			...report,
			price: marketDecimalToUnits(priceTampered.strict.tbcUsd!),
			evidenceHash: hashUntrustedEvidence(priceTampered),
		},
	}), /strict result does not match the independently derived weighted price/);

	const midpointTampered = structuredClone(evidence);
	midpointTampered.sources[1].midpoint = '9.000000000000';
	await assert.rejects(() => runtime().sign({
		context: CONTEXT,
		evidence: midpointTampered,
		report: { ...report, evidenceHash: hashUntrustedEvidence(midpointTampered) },
	}), /midpoint does not match its bid\/ask derivation/);
});

test('independently rejects coordinator-tampered quality metrics and acceptance decisions', async () => {
	const { evidence, report } = candidate();
	const metricTampered = structuredClone(evidence);
	metricTampered.sources[0].quality.spreadBps = '0.000000000000';
	await assert.rejects(() => runtime().sign({
		context: CONTEXT,
		evidence: metricTampered,
		report: { ...report, evidenceHash: hashUntrustedEvidence(metricTampered) },
	}), /quality does not match the independently derived policy decision/);

	const acceptanceTampered = structuredClone(evidence);
	acceptanceTampered.sources[0].quality.accepted = false;
	acceptanceTampered.sources[0].quality.rejectionCodes = ['wide-spread'];
	acceptanceTampered.acceptedSourceCount = evidence.acceptedSourceCount - 1;
	acceptanceTampered.strict = { status: 'suspended', tbcUsdt: null, tbcUsd: null };
	await assert.rejects(() => runtime().sign({
		context: CONTEXT,
		evidence: acceptanceTampered,
		report: {
			...report,
			status: 2,
			price: 0n,
			acceptedSourceCount: acceptanceTampered.acceptedSourceCount,
			evidenceHash: hashUntrustedEvidence(acceptanceTampered),
		},
	}), /quality does not match the independently derived policy decision/);
});

test('refuses report fields that disagree with canonical evidence or signer time', async () => {
	const { evidence, report } = candidate();
	await assert.rejects(() => runtime().sign({ context: CONTEXT, report: { ...report, price: report.price + 1n }, evidence }), /price does not match/);
	await assert.rejects(() => runtime(new MemoryOracleSignerCommitStore(), report.expiresAt).sign({
		context: CONTEXT, report, evidence,
	}), /expired/);
	await assert.rejects(() => runtime(new MemoryOracleSignerCommitStore(), report.observedAt + 91n).sign({
		context: CONTEXT, report, evidence,
	}), /observation is stale/);
	await assert.rejects(() => runtime(new MemoryOracleSignerCommitStore(), report.issuedAt - 11n).sign({
		context: CONTEXT, report, evidence,
	}), /too far in the future/);
});

test('signs a suspended zero-coverage round using the deterministic generated-at observation fallback', async () => {
	const { evidence, report } = suspendedCandidate();
	assert.equal(report.observedAt, ISSUED_AT);
	assert.equal(report.acceptedSourceCount, 0);
	assert.equal(report.price, 0n);
	const result = await runtime().sign({ context: CONTEXT, report, evidence });
	assert.equal(result.keyId, SIGNERS[0].keyId);
});

test('durable round commits allow an idempotent retry and reject equivocation after restart', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'oracle-signer-store-'));
	try {
		const first = candidate();
		const second = candidate(2.8);
		await runtime(new FileOracleSignerCommitStore(directory)).sign({ context: CONTEXT, report: first.report, evidence: first.evidence });
		await runtime(new FileOracleSignerCommitStore(directory)).sign({ context: CONTEXT, report: first.report, evidence: first.evidence });
		await assert.rejects(() => runtime(new FileOracleSignerCommitStore(directory)).sign({
			context: CONTEXT, report: second.report, evidence: second.evidence,
		}), OracleSignerEquivocationError);
		assert.match(await readFile(join(directory, `round-${first.report.roundId}.commit`), 'utf8'), /^0x[0-9a-f]{64}\n$/);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test('storage readiness failure is sticky and signing fails closed without attempting a commit', async () => {
	let commitAttempts = 0;
	const signer = runtime({
		async assertReady() { throw new Error('simulated unavailable storage'); },
		async assertConsistent() { commitAttempts += 1; },
	});

	assert.equal(signer.health().status, 'initializing');
	await assert.rejects(() => signer.initialize(), OracleSignerUnavailableError);
	assert.equal(signer.health().status, 'unavailable');
	const { evidence, report } = candidate();
	await assert.rejects(
		() => signer.sign({ context: CONTEXT, report, evidence }),
		OracleSignerUnavailableError,
	);
	assert.equal(commitAttempts, 0);
});

test('a commit-store I/O failure revokes previously earned readiness', async () => {
	const signer = runtime({
		async assertReady() {},
		async assertConsistent() { throw new Error('simulated commit failure'); },
	});
	await signer.initialize();
	assert.equal(signer.health().status, 'ready');
	const { evidence, report } = candidate();
	await assert.rejects(
		() => signer.sign({ context: CONTEXT, report, evidence }),
		OracleSignerUnavailableError,
	);
	assert.equal(signer.health().status, 'unavailable');
});

test('wire parser rejects coercion and unsupported fields', () => {
	const { evidence, report } = candidate();
	const valid = wire(report, evidence);
	assert.deepEqual(parseOracleSignerWireRequest(valid).report, report);
	assert.throws(() => parseOracleSignerWireRequest({ ...valid, unexpected: true }), /missing or unsupported/);
	assert.throws(() => parseOracleSignerWireRequest({
		...valid, report: { ...valid.report, roundId: Number(report.roundId) },
	}), /base-10 integer string/);
});

test('loads exactly one key file and refuses a mismatched configured address', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'oracle-signer-config-'));
	const keyFile = join(directory, 'signer.key');
	try {
		await writeFile(keyFile, `${KEYS[0]}\n`, { mode: 0o600 });
		const base: NodeJS.ProcessEnv = {
			ORACLE_SIGNER_KEY_ID: SIGNERS[0].keyId,
			ORACLE_SIGNER_EXPECTED_ADDRESS: SIGNERS[0].address,
			ORACLE_SIGNER_PRIVATE_KEY_FILE: keyFile,
			ORACLE_SIGNER_STATE_DIR: join(directory, 'state'),
			ORACLE_SIGNER_SET_JSON: JSON.stringify(SIGNERS),
			ORACLE_REPORT_CHAIN_ID: String(CONTEXT.chainId),
			ORACLE_REPORT_VERIFYING_CONTRACT: CONTEXT.verifyingContract,
		};
		const loaded = await loadOracleSignerConfig(base);
		assert.equal(loaded.account.address, SIGNERS[0].address);
		await assert.rejects(() => loadOracleSignerConfig({
			...base, ORACLE_SIGNER_EXPECTED_ADDRESS: SIGNERS[1].address,
		}), /key does not match/);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test('HTTP boundary exposes health and strict bounded JSON signing only', async () => {
	const signer = runtime();
	await signer.initialize();
	const signerServer = createOracleSignerHttpServer(signer, 16 * 1024);
	await new Promise<void>((resolve, reject) => {
		signerServer.once('error', reject);
		signerServer.listen(0, '127.0.0.1', () => resolve());
	});
	try {
		const addressInfo = signerServer.address();
		assert.ok(addressInfo && typeof addressInfo === 'object');
		const origin = `http://127.0.0.1:${addressInfo.port}`;
		const health = await fetch(`${origin}/health`);
		assert.equal(health.status, 200);
		assert.equal(health.headers.get('access-control-allow-origin'), null);
		assert.equal((await health.json() as { status: string }).status, 'ready');
		const { evidence, report } = candidate();
		const signed = await fetch(`${origin}/sign`, {
			method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(wire(report, evidence)),
		});
		assert.equal(signed.status, 200);
		assert.equal((await signed.json() as { keyId: string }).keyId, SIGNERS[0].keyId);
		const invalidContentType = await fetch(`${origin}/sign`, { method: 'POST', body: '{}' });
		assert.equal(invalidContentType.status, 422);
		const oversized = await fetch(`${origin}/sign`, {
			method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ padding: 'x'.repeat(17_000) }),
		});
		assert.equal(oversized.status, 413);
	} finally {
		await new Promise<void>((resolve) => signerServer.close(() => resolve()));
	}
});

test('HTTP readiness is 503 after the durable storage probe fails', async () => {
	const signer = runtime({
		async assertReady() { throw new Error('simulated unavailable storage'); },
		async assertConsistent() { assert.fail('commit must not be attempted'); },
	});
	await assert.rejects(() => signer.initialize(), OracleSignerUnavailableError);
	const signerServer = createOracleSignerHttpServer(signer, 16 * 1024);
	await new Promise<void>((resolve, reject) => {
		signerServer.once('error', reject);
		signerServer.listen(0, '127.0.0.1', () => resolve());
	});
	try {
		const addressInfo = signerServer.address();
		assert.ok(addressInfo && typeof addressInfo === 'object');
		const origin = `http://127.0.0.1:${addressInfo.port}`;
		const health = await fetch(`${origin}/health`);
		assert.equal(health.status, 503);
		assert.deepEqual(await health.json(), {
			status: 'unavailable',
			keyId: SIGNERS[0].keyId,
			address: SIGNERS[0].address,
			signerSetId: signer.health().signerSetId,
		});
		const { evidence, report } = candidate();
		const signing = await fetch(`${origin}/sign`, {
			method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(wire(report, evidence)),
		});
		assert.equal(signing.status, 503);
		assert.deepEqual(await signing.json(), {
			code: 'ORACLE_SIGNER_UNAVAILABLE',
			message: 'Oracle signer durable state storage is unavailable.',
		});
	} finally {
		await new Promise<void>((resolve) => signerServer.close(() => resolve()));
	}
});
