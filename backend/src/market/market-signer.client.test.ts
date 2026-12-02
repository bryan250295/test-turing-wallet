import assert from 'node:assert/strict';
import test from 'node:test';
import { privateKeyToAccount } from 'viem/accounts';
import { keccak256, stringToHex, type Address, type Hex } from 'viem';
import {
	buildMarketReportV1,
	marketReportV1TypedData,
	type MarketOracleSigner,
} from './market-report-v1';
import {
	HttpMarketSignerClient,
	marketReportV1FromWire,
	marketReportV1ToWire,
	marketSignerRequestFromWire,
	parseMarketSignerAttestation,
} from './market-signer.client';

const KEYS = [21n, 22n, 23n].map((value) => `0x${value.toString(16).padStart(64, '0')}` as Hex);
const ACCOUNTS = KEYS.map((key) => privateKeyToAccount(key));
const SIGNERS: readonly MarketOracleSigner[] = ACCOUNTS.map((account, index) => ({
	keyId: `wire-test-${index + 1}`,
	address: account.address,
}));
const CONTEXT = {
	chainId: 998,
	verifyingContract: '0x1111111111111111111111111111111111111111' as Address,
};
const REPORT = buildMarketReportV1({
	status: 'available',
	price: '2.75',
	roundId: 29_937_600n,
	observedAt: 1_796_255_995n,
	issuedAt: 1_796_256_005n,
	expiresAt: 1_796_256_050n,
	acceptedSourceCount: 5,
	evidenceHash: keccak256(stringToHex('wire-test-evidence')),
}, SIGNERS);

test('round-trips a report through a JSON-safe exact-integer wire shape', () => {
	const wire = marketReportV1ToWire(REPORT);
	assert.equal(wire.price, '2750000000000');
	assert.equal(wire.roundId, '29937600');
	assert.deepEqual(marketReportV1FromWire(JSON.parse(JSON.stringify(wire))), REPORT);

	assert.throws(() => marketReportV1FromWire({ ...wire, price: '2.75e12' }), /base-10 integer/);
	assert.throws(() => marketReportV1FromWire({ ...wire, roundId: '-1' }), /base-10 integer/);
	assert.throws(() => marketReportV1FromWire({ ...wire, evidenceHash: '0x12' }), /exactly 32 bytes/);
});

test('decodes the signer request context strictly and preserves canonical evidence', () => {
	const evidence = { schemaVersion: 'market-evidence-v1', values: ['2.750000000000'] };
	const decoded = marketSignerRequestFromWire({
		context: CONTEXT,
		report: marketReportV1ToWire(REPORT),
		evidence,
	});
	assert.deepEqual(decoded.report, REPORT);
	assert.deepEqual(decoded.evidence, evidence);
	assert.equal(decoded.context.verifyingContract, CONTEXT.verifyingContract);
	assert.throws(() => marketSignerRequestFromWire({
		context: { ...CONTEXT, chainId: 0 },
		report: marketReportV1ToWire(REPORT),
		evidence,
	}), /chainId is invalid/);
});

test('HTTP signer client sends one bounded JSON request and accepts runtime response extras', async () => {
	const signature = await ACCOUNTS[0].signTypedData(marketReportV1TypedData(CONTEXT, REPORT));
	let calls = 0;
	let body: unknown;
	const fetcher = (async (_input: string | URL | Request, init?: RequestInit) => {
		calls += 1;
		body = JSON.parse(String(init?.body));
		return new Response(JSON.stringify({
			keyId: SIGNERS[0].keyId,
			address: SIGNERS[0].address,
			reportId: keccak256(stringToHex('response-extra')),
			signature,
		}), { status: 200, headers: { 'content-type': 'application/json' } });
	}) as typeof fetch;
	const client = new HttpMarketSignerClient<{ sample: string }>('http://oracle-signer-1:8091/sign', fetcher);
	const response = await client.requestAttestation({
		context: CONTEXT,
		report: REPORT,
		evidence: { sample: 'evidence' },
	}, { signal: new AbortController().signal });

	assert.equal(calls, 1);
	assert.equal((body as { report: { price: string } }).report.price, '2750000000000');
	assert.deepEqual(parseMarketSignerAttestation(response, SIGNERS[0].keyId), {
		keyId: SIGNERS[0].keyId,
		signature,
	});
});

test('HTTP signer client cancels an oversized response while it is still streaming', async () => {
	const chunk = new Uint8Array(4_097).fill(0x78);
	let pulls = 0;
	let cancelled = false;
	const stream = new ReadableStream<Uint8Array>({
		pull(controller) {
			pulls += 1;
			if (pulls > 2) throw new Error('Signer client read beyond the response size limit.');
			controller.enqueue(chunk);
		},
		cancel() {
			cancelled = true;
		},
	}, { highWaterMark: 0 });
	const fetcher = (async () => new Response(stream, {
		status: 200,
		headers: { 'content-type': 'application/json' },
	})) as typeof fetch;
	const client = new HttpMarketSignerClient('http://oracle-signer-1:8091/sign', fetcher);

	await assert.rejects(() => client.requestAttestation({
		context: CONTEXT,
		report: REPORT,
		evidence: {},
	}, { signal: new AbortController().signal }), /response is too large/);
	assert.equal(pulls, 2);
	assert.equal(cancelled, true);
});

test('HTTP signer client preserves the size error when stream cancellation fails', async () => {
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(new Uint8Array(8 * 1024 + 1));
		},
		cancel() {
			throw new Error('transport cancellation failed');
		},
	});
	const fetcher = (async () => new Response(stream, { status: 200 })) as typeof fetch;
	const client = new HttpMarketSignerClient('http://oracle-signer-1:8091/sign', fetcher);

	await assert.rejects(() => client.requestAttestation({
		context: CONTEXT,
		report: REPORT,
		evidence: {},
	}, { signal: new AbortController().signal }), /response is too large/);
});

test('attestation parser rejects key substitution and malformed signatures', () => {
	assert.throws(() => parseMarketSignerAttestation({
		keyId: SIGNERS[1].keyId,
		signature: `0x${'00'.repeat(65)}`,
	}, SIGNERS[0].keyId), /key ID does not match/);
	assert.throws(() => parseMarketSignerAttestation({
		keyId: SIGNERS[0].keyId,
		signature: '0x1234',
	}, SIGNERS[0].keyId), /exactly 65 bytes/);
});
