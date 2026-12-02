import assert from 'node:assert/strict';
import test from 'node:test';
import { type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { MARKET_QUALITY_POLICY, MARKET_SOURCE_SPECS } from '../../../shared/src/config/market';
import { MarketOracleRuntimeService } from './market-oracle-runtime.service';
import { marketReportV1TypedData } from './market-report-v1';
import { marketSignerRequestFromWire } from './market-signer.client';
import type { MarketService, TbcMarketSnapshot } from './market.service';

// Public deterministic test keys only. Never deploy them.
const TEST_KEYS = [21n, 22n, 23n].map((value) => `0x${value.toString(16).padStart(64, '0')}` as Hex);
const ACCOUNTS = TEST_KEYS.map((key) => privateKeyToAccount(key));
const NOW = 1_796_256_055n;
const FUTURE_OBSERVATION = NOW + 6n;
const ORACLE_ENV_KEYS = [
	'ORACLE_REPORT_CHAIN_ID',
	'ORACLE_REPORT_VERIFYING_CONTRACT',
	'ORACLE_SIGNER_TIMEOUT_MS',
	...([1, 2, 3] as const).flatMap((index) => [
		`ORACLE_SIGNER_${index}_KEY_ID`,
		`ORACLE_SIGNER_${index}_ADDRESS`,
		`ORACLE_SIGNER_${index}_URL`,
	]),
] as const;
const MANAGED_ENV_KEYS = ['DATABASE_URL', 'APP_ORIGIN', 'NODE_ENV', ...ORACLE_ENV_KEYS] as const;

function snapshot(price: number, observedAt = FUTURE_OBSERVATION): TbcMarketSnapshot {
	const observed = new Date(Number(observedAt) * 1_000).toISOString();
	return {
		mode: 'websocket-aggregator',
		generatedAt: observed,
		cacheSeconds: 20,
		fallbackPollSeconds: 20,
		sourceStaleSeconds: 90,
		qualityPolicy: MARKET_QUALITY_POLICY,
		strictEstimate: {
			status: 'available',
			tbcUsdt: price,
			tbcUsd: price,
			reason: 'Every configured source passed the test quality gate.',
		},
		indicativeEstimate: {
			tbcUsdt: price,
			tbcUsd: price,
			coverageWeight: 1,
			reason: 'Matches the strict test estimate.',
		},
		sources: MARKET_SOURCE_SPECS.map((source) => ({
			...source,
			status: 'available' as const,
			bid: source.role === 'conversion' ? 0.9999 : price - 0.001,
			ask: source.role === 'conversion' ? 1.0001 : price + 0.001,
			midpoint: source.role === 'conversion' ? 1 : price,
			observedAt: observed,
			receivedAt: observed,
			transport: 'websocket' as const,
			streamState: 'live' as const,
			error: null,
			quality: {
				accepted: true,
				spreadBps: 1,
				sourceAgeMs: 0,
				receiptLagMs: 0,
				observationSkewMs: 0,
				deviationFromMedianBps: source.role === 'tbc-market' ? 0 : null,
				stablecoinPegDeviationBps: source.role === 'conversion' ? 0 : null,
				rejectionReasons: [],
			},
		})),
		disclaimer: 'Test fixture only.',
	};
}

class FakeMarketService {
	current = snapshot(2.754874123456);

	async getTbcUsd() {
		return this.current;
	}

	subscribe(_listener: (value: TbcMarketSnapshot) => void) {
		return () => undefined;
	}
}

function configureEnvironment() {
	process.env.DATABASE_URL = 'postgresql://oracle-runtime-test:oracle-runtime-test@127.0.0.1:5432/oracle-runtime-test';
	process.env.APP_ORIGIN = 'http://localhost:5173';
	process.env.NODE_ENV = 'test';
	process.env.ORACLE_REPORT_CHAIN_ID = '11155111';
	process.env.ORACLE_REPORT_VERIFYING_CONTRACT = '0x4444444444444444444444444444444444444444';
	process.env.ORACLE_SIGNER_TIMEOUT_MS = '5000';
	for (const [index, account] of ACCOUNTS.entries()) {
		const number = index + 1;
		process.env[`ORACLE_SIGNER_${number}_KEY_ID`] = `oracle-runtime-test-${number}`;
		process.env[`ORACLE_SIGNER_${number}_ADDRESS`] = account.address;
		process.env[`ORACLE_SIGNER_${number}_URL`] = `http://oracle-runtime-signer-${number}:401${number}`;
	}
}

function signerRequest(input: RequestInfo | URL, init?: RequestInit) {
	const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
	const match = /oracle-runtime-signer-(\d)/.exec(url.hostname);
	if (!match || typeof init?.body !== 'string') throw new Error('Unexpected Oracle signer test request.');
	return {
		accountIndex: Number(match[1]) - 1,
		request: marketSignerRequestFromWire(JSON.parse(init.body)),
	};
}

async function signedResponse(accountIndex: number, request: ReturnType<typeof marketSignerRequestFromWire>) {
	const signature = await ACCOUNTS[accountIndex].signTypedData(
		marketReportV1TypedData(request.context, request.report),
	);
	return new Response(JSON.stringify({
		keyId: `oracle-runtime-test-${accountIndex + 1}`,
		signature,
	}), { status: 200, headers: { 'content-type': 'application/json' } });
}

function deferred() {
	let resolve: () => void = () => undefined;
	const promise = new Promise<void>((done) => { resolve = done; });
	return { promise, resolve };
}

async function waitFor(check: () => boolean, message: string) {
	for (let attempt = 0; attempt < 100; attempt += 1) {
		if (check()) return;
		await new Promise((resolve) => setImmediate(resolve));
	}
	throw new Error(message);
}

function restoreEnvironment(originalEnvironment: ReadonlyMap<string, string | undefined>) {
	for (const [key, value] of originalEnvironment) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
}

test('runtime signs a permitted next-minute observation once and exposes only sanitized quorum state', async () => {
	const originalEnvironment = new Map(MANAGED_ENV_KEYS.map((key) => [key, process.env[key]] as const));
	const originalFetch = globalThis.fetch;
	const originalDateNow = Date.now;
	let fetchCalls = 0;
	configureEnvironment();
	Date.now = () => Number(NOW) * 1_000;
	globalThis.fetch = (async (input, init) => {
		fetchCalls += 1;
		const { accountIndex, request } = signerRequest(input, init);
		return signedResponse(accountIndex, request);
	}) as typeof fetch;

	const market = new FakeMarketService();
	const runtime = new MarketOracleRuntimeService(market as unknown as MarketService);
	try {
		const first = await runtime.refresh();
		assert.equal(first.coordination.configured, true);
		assert.equal(first.coordination.status, 'verified');
		assert.equal(first.coordination.quorum.valid, 2);
		assert.equal(first.report?.roundId, (FUTURE_OBSERVATION / 60n).toString(10));
		assert.equal(first.report?.price, '2.754874123456');
		assert.equal(first.trustBoundary.cryptographicQuorum, true);
		assert.equal(first.trustBoundary.operationalIndependence, false);
		assert.equal(fetchCalls, 3);

		const publicJson = JSON.stringify(first);
		assert.equal(publicJson.includes('signature'), false);
		assert.equal(publicJson.includes('oracle-runtime-signer-'), false);
		assert.equal(publicJson.includes('/sign'), false);

		market.current = snapshot(999, FUTURE_OBSERVATION);
		const cached = await runtime.refresh();
		assert.equal(fetchCalls, 3, 'the same epoch-minute must never trigger a second signer request');
		assert.equal(cached.report?.price, first.report?.price);
		assert.equal(cached.report?.evidenceHash, first.report?.evidenceHash);
	} finally {
		runtime.onModuleDestroy();
		Date.now = originalDateNow;
		globalThis.fetch = originalFetch;
		restoreEnvironment(originalEnvironment);
	}
});

test('starting the next round clears the previous report while the new quorum is collecting', async () => {
	const originalEnvironment = new Map(MANAGED_ENV_KEYS.map((key) => [key, process.env[key]] as const));
	const originalFetch = globalThis.fetch;
	const originalDateNow = Date.now;
	let now = NOW;
	const nextObservation = FUTURE_OBSERVATION + 60n;
	const nextRound = nextObservation / 60n;
	const nextGate = deferred();
	let nextCalls = 0;
	configureEnvironment();
	Date.now = () => Number(now) * 1_000;
	globalThis.fetch = (async (input, init) => {
		const { accountIndex, request } = signerRequest(input, init);
		if (request.report.roundId === nextRound) {
			nextCalls += 1;
			await nextGate.promise;
		}
		return signedResponse(accountIndex, request);
	}) as typeof fetch;

	const market = new FakeMarketService();
	const runtime = new MarketOracleRuntimeService(market as unknown as MarketService);
	try {
		const first = await runtime.refresh();
		assert.equal(first.coordination.status, 'verified');
		assert.ok(first.report);

		now += 60n;
		market.current = snapshot(2.8, nextObservation);
		const next = runtime.refresh();
		await waitFor(() => nextCalls === 3, 'next Oracle round did not contact all signers');
		const collecting = runtime.getStatus();
		assert.equal(collecting.coordination.status, 'collecting');
		assert.equal(collecting.coordination.roundId, nextRound.toString(10));
		assert.equal(collecting.report, null, 'a collecting round must not be paired with the previous signed report');

		nextGate.resolve();
		const completed = await next;
		assert.equal(completed.coordination.status, 'verified');
		assert.equal(completed.report?.roundId, nextRound.toString(10));
		assert.equal(completed.report?.price, '2.8');
	} finally {
		runtime.onModuleDestroy();
		Date.now = originalDateNow;
		globalThis.fetch = originalFetch;
		restoreEnvironment(originalEnvironment);
	}
});

test('an older overlapping round cannot overwrite or publish after a newer round completes', async () => {
	const originalEnvironment = new Map(MANAGED_ENV_KEYS.map((key) => [key, process.env[key]] as const));
	const originalFetch = globalThis.fetch;
	const originalDateNow = Date.now;
	let now = NOW;
	const oldRound = FUTURE_OBSERVATION / 60n;
	const newObservation = FUTURE_OBSERVATION + 60n;
	const newRound = newObservation / 60n;
	const oldGate = deferred();
	const newGate = deferred();
	const calls = new Map<bigint, number>();
	configureEnvironment();
	Date.now = () => Number(now) * 1_000;
	globalThis.fetch = (async (input, init) => {
		const { accountIndex, request } = signerRequest(input, init);
		const roundId = request.report.roundId;
		calls.set(roundId, (calls.get(roundId) ?? 0) + 1);
		await (roundId === oldRound ? oldGate.promise : newGate.promise);
		return signedResponse(accountIndex, request);
	}) as typeof fetch;

	const market = new FakeMarketService();
	const runtime = new MarketOracleRuntimeService(market as unknown as MarketService);
	const updates: Array<ReturnType<MarketOracleRuntimeService['getStatus']>> = [];
	const unsubscribe = runtime.subscribe((status) => updates.push(status));
	try {
		const oldRefresh = runtime.refresh();
		await waitFor(() => calls.get(oldRound) === 3, 'older Oracle round did not start');

		now += 60n;
		market.current = snapshot(3.25, newObservation);
		const newRefresh = runtime.refresh();
		await waitFor(() => calls.get(newRound) === 3, 'newer Oracle round did not start');
		newGate.resolve();
		const newer = await newRefresh;
		assert.equal(newer.report?.roundId, newRound.toString(10));
		assert.equal(newer.report?.price, '3.25');
		const updatesAfterNewer = updates.length;

		oldGate.resolve();
		await oldRefresh;
		const final = runtime.getStatus();
		assert.equal(final.coordination.roundId, newRound.toString(10));
		assert.equal(final.report?.roundId, newRound.toString(10));
		assert.equal(final.report?.price, '3.25');
		assert.equal(updates.length, updatesAfterNewer, 'stale completion must not publish a regressive update');
	} finally {
		unsubscribe();
		runtime.onModuleDestroy();
		Date.now = originalDateNow;
		globalThis.fetch = originalFetch;
		restoreEnvironment(originalEnvironment);
	}
});

test('a below-quorum candidate fails without being exposed as a signed report summary', async () => {
	const originalEnvironment = new Map(MANAGED_ENV_KEYS.map((key) => [key, process.env[key]] as const));
	const originalFetch = globalThis.fetch;
	const originalDateNow = Date.now;
	configureEnvironment();
	Date.now = () => Number(NOW) * 1_000;
	globalThis.fetch = (async (input, init) => {
		const { accountIndex, request } = signerRequest(input, init);
		return accountIndex === 0
			? signedResponse(accountIndex, request)
			: new Response(JSON.stringify({ message: 'unavailable' }), { status: 503 });
	}) as typeof fetch;

	const runtime = new MarketOracleRuntimeService(new FakeMarketService() as unknown as MarketService);
	try {
		const failed = await runtime.refresh();
		assert.equal(failed.coordination.status, 'failed');
		assert.equal(failed.coordination.failure, 'quorum-not-reached');
		assert.ok(failed.coordination.quorum.valid < 2);
		assert.ok(failed.coordination.reportId, 'the failed candidate may retain its deterministic candidate ID');
		assert.equal(failed.report, null, 'a failed candidate is not a signed report');
		assert.equal(failed.trustBoundary.cryptographicQuorum, false);
		assert.match(failed.trustBoundary.message, /same coordinator-supplied evidence/);
		assert.match(failed.trustBoundary.message, /do not independently collect exchange data/);
	} finally {
		runtime.onModuleDestroy();
		Date.now = originalDateNow;
		globalThis.fetch = originalFetch;
		restoreEnvironment(originalEnvironment);
	}
});
