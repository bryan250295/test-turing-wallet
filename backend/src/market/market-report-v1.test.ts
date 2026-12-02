import assert from 'node:assert/strict';
import test from 'node:test';
import { privateKeyToAccount } from 'viem/accounts';
import { keccak256, stringToHex, type Address, type Hex } from 'viem';
import {
	acceptMarketReportV1ForPrice,
	buildMarketReportV1,
	deriveMarketReportV1SignerSetId,
	hashMarketReportV1,
	marketDecimalToUnits,
	marketReportV1TypedData,
	verifyMarketReportV1Attestation,
	verifyMarketReportV1Quorum,
	type MarketOracleSigner,
	type MarketReportV1Attestation,
	type MarketReportV1Context,
	type MarketReportV1Input,
} from './market-report-v1';

// Public, deterministic test keys only. They must never be used by a deployed signer.
const TEST_KEYS = [1n, 2n, 3n, 4n].map((value) => `0x${value.toString(16).padStart(64, '0')}` as Hex);
const ACCOUNTS = TEST_KEYS.map((key) => privateKeyToAccount(key));
const SIGNERS: readonly MarketOracleSigner[] = ACCOUNTS.slice(0, 3).map((account, index) => ({
	keyId: `oracle-test-${index + 1}`,
	address: account.address,
}));
const CONTEXT: MarketReportV1Context = {
	chainId: 998,
	verifyingContract: '0x1111111111111111111111111111111111111111' as Address,
};
const BASE_INPUT: MarketReportV1Input = {
	status: 'available',
	price: '2.754874123456',
	roundId: 29_937_600n,
	observedAt: 1_796_255_995n,
	issuedAt: 1_796_256_005n,
	expiresAt: 1_796_256_050n,
	acceptedSourceCount: 5,
	evidenceHash: keccak256(stringToHex('canonical-five-source-evidence-v1')),
};

async function attest(report: ReturnType<typeof buildMarketReportV1>, indices: readonly number[]) {
	const typedData = marketReportV1TypedData(CONTEXT, report);
	return Promise.all(indices.map(async (index): Promise<MarketReportV1Attestation> => ({
		keyId: SIGNERS[index].keyId,
		signature: await ACCOUNTS[index].signTypedData(typedData),
	})));
}

test('encodes exact fixed-point prices and rejects ambiguous decimal forms', () => {
	assert.equal(marketDecimalToUnits('0.000000000001'), 1n);
	assert.equal(marketDecimalToUnits('2.754874123456'), 2_754_874_123_456n);
	assert.equal(marketDecimalToUnits('2.5'), 2_500_000_000_000n);
	assert.throws(() => marketDecimalToUnits('2.7548741234567'), /more than 12 decimal places/);
	assert.throws(() => marketDecimalToUnits('2.75e0'), /plain decimal string/);
	assert.throws(() => marketDecimalToUnits('-2.75'), /plain decimal string/);
	assert.throws(() => marketDecimalToUnits('0'), /must be positive/);
	assert.throws(() => marketDecimalToUnits(`${2n ** 192n}`), /outside uint192/);
});

test('builds a deterministic EIP-712 report digest and binds every policy field', () => {
	const report = buildMarketReportV1(BASE_INPUT, SIGNERS);
	const reordered = buildMarketReportV1({
		evidenceHash: BASE_INPUT.evidenceHash,
		acceptedSourceCount: BASE_INPUT.acceptedSourceCount,
		expiresAt: BASE_INPUT.expiresAt,
		issuedAt: BASE_INPUT.issuedAt,
		observedAt: BASE_INPUT.observedAt,
		roundId: BASE_INPUT.roundId,
		price: BASE_INPUT.price,
		status: BASE_INPUT.status,
	}, SIGNERS);
	const digest = hashMarketReportV1(CONTEXT, report);
	assert.equal(hashMarketReportV1(CONTEXT, reordered), digest);
	assert.equal(digest, '0x7b3d6c69294cfce4d93a494284548580d42bbff84b2e8543e5f3aadb97bbfb3f');
	assert.notEqual(hashMarketReportV1({ ...CONTEXT, chainId: 999 }, report), digest);
	assert.notEqual(hashMarketReportV1({ ...CONTEXT, verifyingContract: '0x2222222222222222222222222222222222222222' }, report), digest);
	assert.notEqual(hashMarketReportV1(CONTEXT, { ...report, price: report.price + 1n }), digest);
	assert.notEqual(hashMarketReportV1(CONTEXT, { ...report, evidenceHash: keccak256(stringToHex('changed evidence')) }), digest);
});

test('enforces report timing, round, availability and source-count invariants', () => {
	assert.throws(() => buildMarketReportV1({ ...BASE_INPUT, roundId: BASE_INPUT.roundId + 1n }, SIGNERS), /epoch-minute bucket/);
	assert.throws(() => buildMarketReportV1({ ...BASE_INPUT, observedAt: BASE_INPUT.issuedAt + 1n }, SIGNERS), /observedAt <= issuedAt/);
	assert.doesNotThrow(() => buildMarketReportV1({
		...BASE_INPUT,
		observedAt: BASE_INPUT.issuedAt - 90n,
	}, SIGNERS));
	assert.throws(() => buildMarketReportV1({
		...BASE_INPUT,
		observedAt: BASE_INPUT.issuedAt - 91n,
	}, SIGNERS), /observation is older/);
	assert.throws(() => buildMarketReportV1({ ...BASE_INPUT, expiresAt: BASE_INPUT.issuedAt + 61n }, SIGNERS), /validity exceeds/);
	assert.throws(() => buildMarketReportV1({ ...BASE_INPUT, acceptedSourceCount: 4 }, SIGNERS), /requires every configured source/);
	assert.throws(() => buildMarketReportV1({ ...BASE_INPUT, price: null }, SIGNERS), /Only an available/);
	const suspended = buildMarketReportV1({ ...BASE_INPUT, status: 'suspended', price: null, acceptedSourceCount: 4 }, SIGNERS);
	assert.equal(suspended.status, 2);
	assert.equal(suspended.price, 0n);
	assert.throws(() => buildMarketReportV1({ ...BASE_INPUT, status: 'suspended', price: null }, SIGNERS), /identify at least one rejected source/);
});

test('derives one order-independent signer-set ID and rejects a report bound to another set', async () => {
	assert.equal(
		deriveMarketReportV1SignerSetId(SIGNERS),
		'0x65a0de969ea0fba1a480ab3e02ac7b09cf17fd3981a39515b71527a436f7851c',
	);
	assert.equal(
		deriveMarketReportV1SignerSetId([SIGNERS[2], SIGNERS[0], SIGNERS[1]]),
		deriveMarketReportV1SignerSetId(SIGNERS),
	);
	assert.notEqual(
		deriveMarketReportV1SignerSetId([
			{ ...SIGNERS[0], keyId: 'oracle-test-1-rotated' },
			SIGNERS[1],
			SIGNERS[2],
		]),
		deriveMarketReportV1SignerSetId(SIGNERS),
	);
	assert.throws(() => deriveMarketReportV1SignerSetId(SIGNERS.slice(0, 2)), /exactly three/);
	assert.throws(() => deriveMarketReportV1SignerSetId([
		...SIGNERS,
		{ keyId: 'oracle-test-4', address: ACCOUNTS[3].address },
	]), /exactly three/);
	assert.throws(() => deriveMarketReportV1SignerSetId([
		SIGNERS[0],
		{ ...SIGNERS[1], keyId: SIGNERS[0].keyId },
		SIGNERS[2],
	]), /duplicate identity/);
	assert.throws(() => deriveMarketReportV1SignerSetId([
		SIGNERS[0],
		{ ...SIGNERS[1], address: SIGNERS[0].address },
		SIGNERS[2],
	]), /duplicate identity/);

	const wrongSetReport = {
		...buildMarketReportV1(BASE_INPUT, SIGNERS),
		signerSetId: keccak256(stringToHex('wrong-oracle-signer-set')),
	};
	const signatures = await attest(wrongSetReport, [0, 1]);
	await assert.rejects(() => verifyMarketReportV1Quorum(
		CONTEXT,
		wrongSetReport,
		signatures,
		SIGNERS,
	), /signer set ID does not match/);

	const changedThirdSigner = [
		SIGNERS[0],
		SIGNERS[1],
		{ keyId: 'oracle-test-4', address: ACCOUNTS[3].address },
	] as const;
	const validReport = buildMarketReportV1(BASE_INPUT, SIGNERS);
	const validSignatures = await attest(validReport, [0, 1]);
	await assert.rejects(() => verifyMarketReportV1Quorum(
		CONTEXT,
		validReport,
		validSignatures,
		changedThirdSigner,
	), /signer set ID does not match/);
});

test('accepts two unique authorized signatures and returns them in canonical address order', async () => {
	const report = buildMarketReportV1(BASE_INPUT, SIGNERS);
	const signatures = await attest(report, [2, 0]);
	const verified = await verifyMarketReportV1Quorum(CONTEXT, report, signatures, SIGNERS);
	assert.equal(verified.reportId, hashMarketReportV1(CONTEXT, report));
	assert.deepEqual(
		verified.signers.map((signer) => signer.address),
		[SIGNERS[2].address, SIGNERS[0].address].sort((left, right) => left.toLowerCase().localeCompare(right.toLowerCase())),
	);
});

test('verifies one authorized attestation independently of quorum', async () => {
	const report = buildMarketReportV1(BASE_INPUT, SIGNERS);
	const [signature] = await attest(report, [1]);
	const signer = await verifyMarketReportV1Attestation(CONTEXT, report, signature, SIGNERS);
	assert.deepEqual(signer, SIGNERS[1]);

	await assert.rejects(() => verifyMarketReportV1Attestation(
		{ ...CONTEXT, chainId: CONTEXT.chainId + 1 },
		report,
		signature,
		SIGNERS,
	), /does not match its authorized signer/);
	await assert.rejects(() => verifyMarketReportV1Attestation(
		CONTEXT,
		report,
		{ ...signature, keyId: 'unknown-oracle' },
		SIGNERS,
	), /unauthorized signer key ID/);
	await assert.rejects(() => verifyMarketReportV1Attestation(
		CONTEXT,
		{ ...report, signerSetId: keccak256(stringToHex('wrong-set')) },
		signature,
		SIGNERS,
	), /signer set ID does not match/);
});

test('fails closed for insufficient, duplicate, unknown and mismatched signers', async () => {
	const report = buildMarketReportV1(BASE_INPUT, SIGNERS);
	const one = await attest(report, [0]);
	await assert.rejects(() => verifyMarketReportV1Quorum(CONTEXT, report, one, SIGNERS), /insufficient signatures/);

	const two = await attest(report, [0, 1]);
	await assert.rejects(() => verifyMarketReportV1Quorum(
		CONTEXT,
		report,
		[two[0], { ...two[1], keyId: two[0].keyId }],
		SIGNERS,
	), /duplicate signer key ID/);
	await assert.rejects(() => verifyMarketReportV1Quorum(
		CONTEXT,
		report,
		[two[0], { ...two[1], keyId: 'unknown-oracle' }],
		SIGNERS,
	), /unauthorized signer key ID/);
	await assert.rejects(() => verifyMarketReportV1Quorum(
		CONTEXT,
		report,
		[two[0], { ...two[1], keyId: SIGNERS[2].keyId }],
		SIGNERS,
	), /does not match its authorized signer/);

	const tampered = { ...report, price: report.price + 1n };
	await assert.rejects(() => verifyMarketReportV1Quorum(CONTEXT, tampered, two, SIGNERS), /does not match its authorized signer/);
});

test('consumer gate rejects suspended, future, expired and replayed reports', async () => {
	const report = buildMarketReportV1(BASE_INPUT, SIGNERS);
	const signatures = await attest(report, [0, 1]);
	const accepted = await acceptMarketReportV1ForPrice(CONTEXT, report, signatures, SIGNERS, {
		nowSeconds: BASE_INPUT.issuedAt + 1n,
		lastAcceptedRoundId: BASE_INPUT.roundId - 1n,
	});
	assert.equal(accepted.price, 2_754_874_123_456n);
	assert.equal(accepted.decimals, 12);

	await assert.rejects(() => acceptMarketReportV1ForPrice(CONTEXT, report, signatures, SIGNERS, {
		nowSeconds: BASE_INPUT.expiresAt,
		lastAcceptedRoundId: null,
	}), /expired/);
	await assert.rejects(() => acceptMarketReportV1ForPrice(CONTEXT, report, signatures, SIGNERS, {
		nowSeconds: BASE_INPUT.issuedAt - 11n,
		lastAcceptedRoundId: null,
	}), /too far in the future/);
	await assert.rejects(() => acceptMarketReportV1ForPrice(CONTEXT, report, signatures, SIGNERS, {
		nowSeconds: BASE_INPUT.issuedAt,
		lastAcceptedRoundId: BASE_INPUT.roundId,
	}), /replayed or out of order/);

	const suspended = buildMarketReportV1({ ...BASE_INPUT, status: 'suspended', price: null, acceptedSourceCount: 4 }, SIGNERS);
	const suspendedSignatures = await attest(suspended, [0, 1]);
	await assert.rejects(() => acceptMarketReportV1ForPrice(CONTEXT, suspended, suspendedSignatures, SIGNERS, {
		nowSeconds: BASE_INPUT.issuedAt,
		lastAcceptedRoundId: null,
	}), /cannot supply a consumer price/);
});

test('consumer gate accepts the observation-age boundary and rejects the next second', async () => {
	const report = buildMarketReportV1({
		...BASE_INPUT,
		observedAt: BASE_INPUT.issuedAt - 60n,
	}, SIGNERS);
	const signatures = await attest(report, [0, 1]);
	const atBoundary = await acceptMarketReportV1ForPrice(CONTEXT, report, signatures, SIGNERS, {
		nowSeconds: BASE_INPUT.issuedAt + 30n,
		lastAcceptedRoundId: null,
	});
	assert.equal(atBoundary.roundId, BASE_INPUT.roundId);

	await assert.rejects(() => acceptMarketReportV1ForPrice(CONTEXT, report, signatures, SIGNERS, {
		nowSeconds: BASE_INPUT.issuedAt + 31n,
		lastAcceptedRoundId: null,
	}), /observation is stale/);
});
