import assert from 'node:assert/strict';
import test from 'node:test';
import { privateKeyToAccount } from 'viem/accounts';
import { keccak256, stringToHex, type Address, type Hex } from 'viem';
import {
	marketReportV1TypedData,
	type MarketOracleSigner,
	type MarketReportV1Input,
} from './market-report-v1';
import {
	MarketReportCoordinatorService,
	type ConfiguredMarketReportSigner,
	type MarketReportCandidate,
} from './market-report-coordinator.service';
import type { MarketSignerClient, MarketSignerRequest } from './market-signer.client';

const TEST_KEYS = [11n, 12n, 13n, 14n].map((value) => `0x${value.toString(16).padStart(64, '0')}` as Hex);
const ACCOUNTS = TEST_KEYS.map((key) => privateKeyToAccount(key));
const IDENTITIES: readonly MarketOracleSigner[] = ACCOUNTS.slice(0, 3).map((account, index) => ({
	keyId: `coordinator-test-${index + 1}`,
	address: account.address,
}));
const CONTEXT = {
	chainId: 998,
	verifyingContract: '0x1111111111111111111111111111111111111111' as Address,
};
const NOW = 1_796_256_005n;
const BASE_INPUT: MarketReportV1Input = {
	status: 'available',
	price: '2.754874123456',
	roundId: NOW / 60n,
	observedAt: NOW - 10n,
	issuedAt: NOW,
	expiresAt: NOW + 45n,
	acceptedSourceCount: 5,
	evidenceHash: keccak256(stringToHex('coordinator-canonical-evidence-v1')),
};
const CANDIDATE: MarketReportCandidate<{ sample: string }> = {
	input: BASE_INPUT,
	evidence: { sample: 'canonical-evidence' },
};

type Handler = (
	request: MarketSignerRequest<{ sample: string }>,
	options: { signal: AbortSignal },
) => Promise<unknown>;

class FakeSignerClient implements MarketSignerClient<{ sample: string }> {
	calls = 0;
	readonly signals: AbortSignal[] = [];

	constructor(readonly handler: Handler) {}

	requestAttestation(
		request: MarketSignerRequest<{ sample: string }>,
		options: { signal: AbortSignal },
	) {
		this.calls += 1;
		this.signals.push(options.signal);
		return this.handler(request, options);
	}
}

function signingClient(index: number, responseKeyId = IDENTITIES[index].keyId) {
	return new FakeSignerClient(async (request) => ({
		keyId: responseKeyId,
		signature: await ACCOUNTS[index].signTypedData(marketReportV1TypedData(request.context, request.report)),
	}));
}

function config(clients: readonly FakeSignerClient[], requestTimeoutMs = 100) {
	const signers = clients.map((client, index): ConfiguredMarketReportSigner<{ sample: string }> => ({
		identity: IDENTITIES[index],
		client,
	}));
	return {
		context: CONTEXT,
		signers,
		requestTimeoutMs,
		nowSeconds: () => NOW,
	};
}

function states(result: Awaited<ReturnType<MarketReportCoordinatorService<{ sample: string }>['coordinate']>>) {
	return Object.fromEntries(result.publicStatus.signers.map((signer) => [signer.keyId, signer.state]));
}

test('reaches 2-of-3 quorum when one signer is offline and exposes only sanitized status', async () => {
	const clients = [
		signingClient(0),
		signingClient(1),
		new FakeSignerClient(async () => {
			throw new Error('private upstream detail that must not leak');
		}),
	] as const;
	const coordinator = new MarketReportCoordinatorService(config(clients));
	const result = await coordinator.coordinate(CANDIDATE);

	assert.equal(result.publicStatus.status, 'verified');
	assert.equal(result.publicStatus.quorum.valid, 2);
	assert.equal(result.attestations.length, 2);
	assert.equal(states(result)[IDENTITIES[2].keyId], 'unavailable');
	assert.deepEqual(clients.map((client) => client.calls), [1, 1, 1]);
	assert.equal(JSON.stringify(result.publicStatus).includes('signature'), false);
	assert.equal(JSON.stringify(result.publicStatus).includes('upstream'), false);
});

test('fails clearly below quorum and bounds a non-responsive signer by the configured timeout', async () => {
	const clients = [
		signingClient(0),
		new FakeSignerClient(async (request) => ({
			keyId: IDENTITIES[1].keyId,
			signature: await ACCOUNTS[3].signTypedData(marketReportV1TypedData(request.context, request.report)),
		})),
		new FakeSignerClient(() => new Promise(() => undefined)),
	] as const;
	const coordinator = new MarketReportCoordinatorService(config(clients, 25));
	const started = Date.now();
	const result = await coordinator.coordinate(CANDIDATE);
	const elapsed = Date.now() - started;

	assert.equal(result.publicStatus.status, 'failed');
	assert.equal(result.publicStatus.failure, 'quorum-not-reached');
	assert.equal(result.publicStatus.quorum.valid, 1);
	assert.equal(states(result)[IDENTITIES[1].keyId], 'invalid');
	assert.equal(states(result)[IDENTITIES[2].keyId], 'timeout');
	assert.ok(elapsed >= 15, `expected timeout wait, got ${elapsed}ms`);
	// The full market suite performs several CPU-heavy signature tests in
	// parallel, so the event loop may deliver a 25 ms timer late under load.
	// Keep a generous wall-clock guard while asserting the exact timeout state.
	assert.ok(elapsed < 1_000, `coordinator exceeded its bounded timeout: ${elapsed}ms`);
	assert.deepEqual(clients.map((client) => client.calls), [1, 1, 1]);
});

test('discards a poisoned signer response without blocking two valid signers', async () => {
	const poisoned = signingClient(0, IDENTITIES[1].keyId);
	const clients = [poisoned, signingClient(1), signingClient(2)] as const;
	const coordinator = new MarketReportCoordinatorService(config(clients));
	const result = await coordinator.coordinate(CANDIDATE);

	assert.equal(result.publicStatus.status, 'verified');
	assert.equal(result.publicStatus.quorum.valid, 2);
	assert.equal(states(result)[IDENTITIES[0].keyId], 'invalid');
	assert.deepEqual(
		result.attestations.map((attestation) => attestation.keyId).sort(),
		[IDENTITIES[1].keyId, IDENTITIES[2].keyId].sort(),
	);
});

test('calls every signer at most once, aborts an unnecessary late request and caches the frozen round', async () => {
	let releaseLate: ((value: unknown) => void) | undefined;
	const late = new FakeSignerClient((_request, _options) => new Promise((resolve) => {
		releaseLate = resolve;
	}));
	const clients = [signingClient(0), signingClient(1), late] as const;
	const coordinator = new MarketReportCoordinatorService(config(clients));
	const first = await coordinator.coordinate(CANDIDATE);

	assert.equal(first.publicStatus.status, 'verified');
	assert.equal(late.signals[0].aborted, true);
	assert.equal(states(first)[IDENTITIES[2].keyId], 'not-required');
	assert.deepEqual(clients.map((client) => client.calls), [1, 1, 1]);

	const changedSameRound: MarketReportCandidate<{ sample: string }> = {
		input: {
			...BASE_INPUT,
			price: '999',
			evidenceHash: keccak256(stringToHex('attempted-same-round-replacement')),
		},
		evidence: { sample: 'attempted replacement' },
	};
	const cached = await coordinator.coordinate(changedSameRound);
	assert.equal(cached.report?.price, first.report?.price);
	assert.equal(cached.report?.evidenceHash, first.report?.evidenceHash);
	assert.deepEqual(clients.map((client) => client.calls), [1, 1, 1]);

	releaseLate?.({ keyId: IDENTITIES[2].keyId, signature: `0x${'00'.repeat(65)}` });
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(coordinator.getPublicStatus().status, 'verified');
	assert.equal(coordinator.getPublicStatus().quorum.valid, 2);
});

test('returns a signed suspended state and never exposes a consumer price', async () => {
	const clients = [signingClient(0), signingClient(1), signingClient(2)] as const;
	const coordinator = new MarketReportCoordinatorService(config(clients));
	const result = await coordinator.coordinate({
		input: {
			...BASE_INPUT,
			status: 'suspended',
			price: null,
			acceptedSourceCount: 4,
		},
		evidence: { sample: 'suspended evidence' },
	});

	assert.equal(result.publicStatus.status, 'suspended');
	assert.equal(result.publicStatus.sourceStatus, 'suspended');
	assert.equal(result.report?.price, 0n);
	assert.equal(result.publicStatus.quorum.valid, 2);
});

test('reports not-configured and rejects an already-expired unsigned candidate without contacting a signer', async () => {
	const unconfigured = new MarketReportCoordinatorService<{ sample: string }>(null);
	const missing = await unconfigured.coordinate(CANDIDATE);
	assert.equal(missing.publicStatus.status, 'not-configured');
	assert.equal(missing.publicStatus.configured, false);

	const clients = [signingClient(0), signingClient(1), signingClient(2)] as const;
	const coordinator = new MarketReportCoordinatorService({
		...config(clients),
		nowSeconds: () => BASE_INPUT.expiresAt,
	});
	assert.equal(coordinator.getPublicStatus().status, 'not-configured');
	assert.equal(coordinator.getPublicStatus().configured, true);
	assert.equal(coordinator.getPublicStatus().signers.length, 3);
	const expired = await coordinator.coordinate(CANDIDATE);
	assert.equal(expired.publicStatus.status, 'failed');
	assert.equal(expired.publicStatus.failure, 'report-expired');
	assert.deepEqual(clients.map((client) => client.calls), [0, 0, 0]);
});

test('only a quorum-verified report transitions to expired; failed candidates preserve their failure', async () => {
	let now = NOW;
	const failedClients = [
		signingClient(0),
		new FakeSignerClient(async () => { throw new Error('offline'); }),
		new FakeSignerClient(async () => { throw new Error('offline'); }),
	] as const;
	const failedCoordinator = new MarketReportCoordinatorService({
		...config(failedClients),
		nowSeconds: () => now,
	});
	const failed = await failedCoordinator.coordinate(CANDIDATE);
	assert.equal(failed.publicStatus.status, 'failed');
	assert.equal(failed.publicStatus.failure, 'quorum-not-reached');

	now = BASE_INPUT.expiresAt;
	const stillFailed = failedCoordinator.getPublicStatus();
	assert.equal(stillFailed.status, 'failed');
	assert.equal(stillFailed.failure, 'quorum-not-reached');
	assert.ok(stillFailed.quorum.valid < 2);

	now = NOW;
	const verifiedClients = [signingClient(0), signingClient(1), signingClient(2)] as const;
	const verifiedCoordinator = new MarketReportCoordinatorService({
		...config(verifiedClients),
		nowSeconds: () => now,
	});
	const verified = await verifiedCoordinator.coordinate(CANDIDATE);
	assert.equal(verified.publicStatus.status, 'verified');
	assert.equal(verified.publicStatus.failure, null);

	now = BASE_INPUT.expiresAt;
	const expired = verifiedCoordinator.getPublicStatus();
	assert.equal(expired.status, 'expired');
	assert.equal(expired.failure, 'report-expired');
	assert.equal(expired.quorum.valid, 2);
});

test('accepts the configured future skew across an epoch-minute boundary but rejects anything beyond it', async () => {
	const nearBoundary = NOW + 50n;
	assert.equal(nearBoundary % 60n, 55n);
	const withinSkewIssuedAt = nearBoundary + 6n;
	const withinSkew: MarketReportCandidate<{ sample: string }> = {
		input: {
			...BASE_INPUT,
			roundId: withinSkewIssuedAt / 60n,
			observedAt: withinSkewIssuedAt,
			issuedAt: withinSkewIssuedAt,
			expiresAt: withinSkewIssuedAt + 45n,
		},
		evidence: { sample: 'future-skew-crosses-minute' },
	};
	const acceptedClients = [signingClient(0), signingClient(1), signingClient(2)] as const;
	const accepted = await new MarketReportCoordinatorService({
		...config(acceptedClients),
		nowSeconds: () => nearBoundary,
	}).coordinate(withinSkew);

	assert.equal(accepted.publicStatus.status, 'verified');
	assert.equal(accepted.report?.roundId, nearBoundary / 60n + 1n);
	assert.deepEqual(acceptedClients.map((client) => client.calls), [1, 1, 1]);

	const beyondSkewIssuedAt = nearBoundary + 11n;
	const rejectedClients = [signingClient(0), signingClient(1), signingClient(2)] as const;
	const rejected = await new MarketReportCoordinatorService({
		...config(rejectedClients),
		nowSeconds: () => nearBoundary,
	}).coordinate({
		input: {
			...BASE_INPUT,
			roundId: beyondSkewIssuedAt / 60n,
			observedAt: beyondSkewIssuedAt,
			issuedAt: beyondSkewIssuedAt,
			expiresAt: beyondSkewIssuedAt + 45n,
		},
		evidence: { sample: 'future-skew-too-large' },
	});

	assert.equal(rejected.publicStatus.status, 'failed');
	assert.equal(rejected.publicStatus.failure, 'candidate-invalid');
	assert.deepEqual(rejectedClients.map((client) => client.calls), [0, 0, 0]);
});
