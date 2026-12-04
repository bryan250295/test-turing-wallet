import assert from 'node:assert/strict';
import test from 'node:test';
import { hashTypedData, keccak256, stringToHex, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
	MARKET_QUALITY_REPLAY_CHECKPOINT_V1_DOMAIN,
	buildMarketQualityReplayCheckpointV1,
	marketQualityReplayCheckpointV1TypedData,
	signMarketQualityReplayCheckpointV1,
	type MarketQualityReplayCheckpointV1Envelope,
	type MarketQualityReplayCheckpointV1Signer,
} from './market-quality-replay-checkpoint-v1';
import {
	MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_DOMAIN,
	MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_SCHEMA_VERSION,
	MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_TRUST_LIMITATIONS,
	MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_TYPES,
	MAX_MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_BYTES,
	buildMarketQualityReplayHeadReceiptV1,
	deriveMarketQualityReplayHeadNamespaceIdV1,
	deriveMarketQualityReplayHeadReceiptV1WitnessSetId,
	hashMarketQualityReplayHeadReceiptV1,
	marketQualityReplayHeadReceiptV1TypedData,
	parseMarketQualityReplayHeadReceiptV1,
	serializeMarketQualityReplayHeadReceiptV1,
	signMarketQualityReplayHeadReceiptV1,
	verifyMarketQualityReplayHeadReceiptAuthenticityV1,
	verifyMarketQualityReplayHeadReceiptV1,
	type MarketQualityReplayHeadReceiptV1Envelope,
	type MarketQualityReplayHeadReceiptV1Message,
	type MarketQualityReplayHeadReceiptV1Witness,
} from './market-quality-replay-head-receipt-v1';

// Public, deterministic test keys only. They must never be used by a deployed signer or witness.
const CHECKPOINT_ACCOUNT = privateKeyToAccount(`0x${'11'.repeat(32)}`);
const OTHER_CHECKPOINT_ACCOUNT = privateKeyToAccount(`0x${'22'.repeat(32)}`);
const WITNESS_ACCOUNT = privateKeyToAccount(`0x${'33'.repeat(32)}`);
const OTHER_WITNESS_ACCOUNT = privateKeyToAccount(`0x${'44'.repeat(32)}`);
const CHECKPOINT_SIGNER: MarketQualityReplayCheckpointV1Signer = {
	keyId: 'checkpoint-test-1',
	address: CHECKPOINT_ACCOUNT.address,
};
const OTHER_CHECKPOINT_SIGNER: MarketQualityReplayCheckpointV1Signer = {
	keyId: 'checkpoint-test-2',
	address: OTHER_CHECKPOINT_ACCOUNT.address,
};
const WITNESS: MarketQualityReplayHeadReceiptV1Witness = {
	keyId: 'head-witness-test-1',
	address: WITNESS_ACCOUNT.address,
};
const OTHER_WITNESS: MarketQualityReplayHeadReceiptV1Witness = {
	keyId: 'head-witness-test-2',
	address: OTHER_WITNESS_ACCOUNT.address,
};
const STORE_ID = keccak256(stringToHex('independent-head-store-test-v1'));
const ENVIRONMENT_ID = keccak256(stringToHex('test-environment-v1'));
const LEDGER_ID = keccak256(stringToHex('replay-ledger-test-v1'));
const DEPLOYMENT_ID = keccak256(stringToHex('replay-deployment-test-v1'));
const OTHER_STORE_ID = keccak256(stringToHex('other-store'));
const OTHER_ENVIRONMENT_ID = keccak256(stringToHex('other-environment'));
const OTHER_LEDGER_ID = keccak256(stringToHex('other-ledger'));
const OTHER_DEPLOYMENT_ID = keccak256(stringToHex('other-deployment'));
const ZERO_BYTES32 = `0x${'00'.repeat(32)}` as Hex;
const HEAD_1 = keccak256(stringToHex('head-record-1'));
const HEAD_2 = keccak256(stringToHex('head-record-2'));
const HEAD_2_FORK = keccak256(stringToHex('head-record-2-fork'));
const HEAD_3 = keccak256(stringToHex('head-record-3'));
const UINT64_MAX = (1n << 64n) - 1n;
const SECP256K1_N = BigInt('0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141');

const NAMESPACE_ID = deriveMarketQualityReplayHeadNamespaceIdV1({
	environmentId: ENVIRONMENT_ID,
	ledgerId: LEDGER_ID,
	deploymentId: DEPLOYMENT_ID,
	checkpointSigner: CHECKPOINT_SIGNER,
});

async function checkpointGenesis(overrides: {
	anchorSequence?: bigint;
	headRecordDigest?: Hex;
	signedAt?: bigint;
} = {}) {
	const message = buildMarketQualityReplayCheckpointV1({
		ledgerId: LEDGER_ID,
		deploymentId: DEPLOYMENT_ID,
		anchorSequence: overrides.anchorSequence ?? 7n,
		headRecordDigest: overrides.headRecordDigest ?? HEAD_1,
		signedAt: overrides.signedAt ?? 1_796_256_100n,
		signer: CHECKPOINT_SIGNER,
		previousCheckpoint: null,
	});
	return signMarketQualityReplayCheckpointV1(message, {
		keyId: CHECKPOINT_SIGNER.keyId,
		account: CHECKPOINT_ACCOUNT,
	});
}

async function checkpointSuccessor(
	previousCheckpoint: MarketQualityReplayCheckpointV1Envelope,
	overrides: {
		anchorSequence?: bigint;
		headRecordDigest?: Hex;
		signedAt?: bigint;
	} = {},
) {
	const message = buildMarketQualityReplayCheckpointV1({
		ledgerId: LEDGER_ID,
		deploymentId: DEPLOYMENT_ID,
		anchorSequence: overrides.anchorSequence ?? BigInt(previousCheckpoint.message.anchorSequence) + 2n,
		headRecordDigest: overrides.headRecordDigest ?? HEAD_2,
		signedAt: overrides.signedAt ?? BigInt(previousCheckpoint.message.signedAt) + 100n,
		signer: CHECKPOINT_SIGNER,
		previousCheckpoint,
	});
	return signMarketQualityReplayCheckpointV1(message, {
		keyId: CHECKPOINT_SIGNER.keyId,
		account: CHECKPOINT_ACCOUNT,
	});
}

async function receiptMessage(
	checkpoint: MarketQualityReplayCheckpointV1Envelope,
	previousReceipt: MarketQualityReplayHeadReceiptV1Envelope | null,
	overrides: Partial<Parameters<typeof buildMarketQualityReplayHeadReceiptV1>[0]> = {},
) {
	return buildMarketQualityReplayHeadReceiptV1({
		storeId: STORE_ID,
		environmentId: ENVIRONMENT_ID,
		ledgerId: LEDGER_ID,
		deploymentId: DEPLOYMENT_ID,
		committedAt: previousReceipt === null ? 1_796_256_500n : 1_796_256_600n,
		checkpoint,
		checkpointSigner: CHECKPOINT_SIGNER,
		witness: WITNESS,
		previousReceipt,
		...overrides,
	});
}

async function signedReceipt(
	checkpoint: MarketQualityReplayCheckpointV1Envelope,
	previousReceipt: MarketQualityReplayHeadReceiptV1Envelope | null,
	overrides: Partial<Parameters<typeof buildMarketQualityReplayHeadReceiptV1>[0]> = {},
) {
	return signMarketQualityReplayHeadReceiptV1(
		await receiptMessage(checkpoint, previousReceipt, overrides),
		{
			keyId: WITNESS.keyId,
			account: WITNESS_ACCOUNT,
			checkpointSigner: CHECKPOINT_SIGNER,
		},
	);
}

function expectations(
	checkpoint: MarketQualityReplayCheckpointV1Envelope,
	previousReceipt: MarketQualityReplayHeadReceiptV1Envelope | null,
) {
	return {
		storeId: STORE_ID,
		environmentId: ENVIRONMENT_ID,
		namespaceId: NAMESPACE_ID,
		ledgerId: LEDGER_ID,
		deploymentId: DEPLOYMENT_ID,
		checkpointSigner: CHECKPOINT_SIGNER,
		witness: WITNESS,
		checkpoint,
		previousReceipt,
	};
}

function authenticityExpectations() {
	return {
		storeId: STORE_ID,
		environmentId: ENVIRONMENT_ID,
		namespaceId: NAMESPACE_ID,
		ledgerId: LEDGER_ID,
		deploymentId: DEPLOYMENT_ID,
		checkpointSigner: CHECKPOINT_SIGNER,
		witness: WITNESS,
	};
}

function canonicalJson(value: unknown) {
	return `${JSON.stringify(value, null, 2)}\n`;
}

test('uses deterministic domain-separated schema, witness set and namespace identities', async () => {
	const checkpoint = await checkpointGenesis();
	const message = await receiptMessage(checkpoint, null);
	assert.equal(
		MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_SCHEMA_VERSION,
		'market-quality-replay-head-receipt-v1',
	);
	assert.equal(MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_DOMAIN.version, '1');
	assert.notDeepEqual(MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_DOMAIN, MARKET_QUALITY_REPLAY_CHECKPOINT_V1_DOMAIN);
	assert.equal(
		deriveMarketQualityReplayHeadNamespaceIdV1({
			environmentId: ENVIRONMENT_ID,
			ledgerId: LEDGER_ID,
			deploymentId: DEPLOYMENT_ID,
			checkpointSigner: CHECKPOINT_SIGNER,
		}),
		NAMESPACE_ID,
	);
	assert.notEqual(
		NAMESPACE_ID,
		deriveMarketQualityReplayHeadNamespaceIdV1({
			environmentId: OTHER_ENVIRONMENT_ID,
			ledgerId: LEDGER_ID,
			deploymentId: DEPLOYMENT_ID,
			checkpointSigner: CHECKPOINT_SIGNER,
		}),
	);
	assert.notEqual(
		deriveMarketQualityReplayHeadReceiptV1WitnessSetId(WITNESS),
		deriveMarketQualityReplayHeadReceiptV1WitnessSetId(OTHER_WITNESS),
	);
	assert.notEqual(
		hashMarketQualityReplayHeadReceiptV1(message),
		hashTypedData({
			domain: MARKET_QUALITY_REPLAY_CHECKPOINT_V1_DOMAIN,
			types: MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_TYPES,
			primaryType: 'ReplayCheckpointHeadReceipt',
			message,
		}),
	);
	assert.deepEqual(
		marketQualityReplayHeadReceiptV1TypedData(message).domain,
		MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_DOMAIN,
	);
});

test('round-trips exact canonical JSON and states only configured-witness trust', async () => {
	const checkpoint = await checkpointGenesis();
	const receipt = await signedReceipt(checkpoint, null);
	const serialized = serializeMarketQualityReplayHeadReceiptV1(receipt);
	const parsed = parseMarketQualityReplayHeadReceiptV1(Buffer.from(serialized));
	const verified = await verifyMarketQualityReplayHeadReceiptV1(serialized, expectations(checkpoint, null));

	assert.deepEqual(parsed, receipt);
	assert.deepEqual(verified, receipt);
	assert.equal(serialized, canonicalJson(receipt));
	assert.ok(serialized.endsWith('\n'));
	assert.deepEqual(Object.keys(receipt), [
		'schemaVersion', 'purpose', 'trust', 'domain', 'message', 'witness', 'receiptId', 'signature',
	]);
	assert.deepEqual(Object.keys(receipt.message), [
		'schemaId', 'storeId', 'environmentId', 'namespaceId', 'ledgerId', 'deploymentId',
		'checkpointSignerSetId', 'witnessSetId', 'revision', 'previousReceiptId',
		'previousCheckpointId', 'checkpointId', 'checkpointIndex', 'anchorSequence',
		'headRecordDigest', 'committedAt',
	]);
	assert.deepEqual(
		receipt.trust.doesNotProvide,
		[...MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_TRUST_LIMITATIONS],
	);
	assert.deepEqual(MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_TRUST_LIMITATIONS, [
		'separate-witness-deployment',
		'monotonic-storage-enforcement',
		'current-latest-head-proof',
		'write-once-retention',
		'multi-witness-quorum',
		'trusted-timestamp',
		'source-data-authenticity',
	]);
});

test('revision one can bootstrap any valid signed checkpoint and uses zero prior IDs', async () => {
	const firstCheckpoint = await checkpointGenesis();
	const secondCheckpoint = await checkpointSuccessor(firstCheckpoint);
	const receipt = await signedReceipt(secondCheckpoint, null);

	assert.equal(receipt.message.revision, '1');
	assert.equal(receipt.message.checkpointIndex, '2');
	assert.equal(receipt.message.previousReceiptId, ZERO_BYTES32);
	assert.equal(receipt.message.previousCheckpointId, ZERO_BYTES32);
	await assert.doesNotReject(() => verifyMarketQualityReplayHeadReceiptV1(
		serializeMarketQualityReplayHeadReceiptV1(receipt),
		expectations(secondCheckpoint, null),
	));
});

test('successor increments exactly and couples the checkpoint predecessor to the prior receipt', async () => {
	const checkpoint1 = await checkpointGenesis();
	const checkpoint2 = await checkpointSuccessor(checkpoint1);
	const receipt1 = await signedReceipt(checkpoint1, null);
	const receipt2 = await signedReceipt(checkpoint2, receipt1);

	assert.equal(receipt2.message.revision, '2');
	assert.equal(receipt2.message.previousReceiptId, receipt1.receiptId);
	assert.equal(receipt2.message.previousCheckpointId, receipt1.message.checkpointId);
	assert.equal(receipt2.message.checkpointIndex, '2');
	await assert.doesNotReject(() => verifyMarketQualityReplayHeadReceiptAuthenticityV1(
		serializeMarketQualityReplayHeadReceiptV1(receipt1),
		authenticityExpectations(),
	));
	await assert.doesNotReject(() => verifyMarketQualityReplayHeadReceiptV1(
		serializeMarketQualityReplayHeadReceiptV1(receipt2),
		expectations(checkpoint2, receipt1),
	));
});

test('requires nondecreasing committedAt across the authenticated receipt chain', async () => {
	const checkpoint1 = await checkpointGenesis();
	const checkpoint2 = await checkpointSuccessor(checkpoint1);
	const receipt1 = await signedReceipt(checkpoint1, null);
	const previousCommittedAt = BigInt(receipt1.message.committedAt);

	await assert.rejects(
		() => receiptMessage(checkpoint2, receipt1, {
			committedAt: previousCommittedAt - 1n,
		}),
		/committedAt must not precede its predecessor/,
	);

	const equalTimeReceipt = await signedReceipt(checkpoint2, receipt1, {
		committedAt: previousCommittedAt,
	});
	await assert.doesNotReject(() => verifyMarketQualityReplayHeadReceiptV1(
		serializeMarketQualityReplayHeadReceiptV1(equalTimeReceipt),
		expectations(checkpoint2, receipt1),
	));

	const rollbackMessage = {
		...(await receiptMessage(checkpoint2, receipt1)),
		committedAt: previousCommittedAt - 1n,
	};
	const signedRollback = await signMarketQualityReplayHeadReceiptV1(rollbackMessage, {
		keyId: WITNESS.keyId,
		account: WITNESS_ACCOUNT,
		checkpointSigner: CHECKPOINT_SIGNER,
	});
	await assert.rejects(
		() => verifyMarketQualityReplayHeadReceiptV1(
			serializeMarketQualityReplayHeadReceiptV1(signedRollback),
			expectations(checkpoint2, receipt1),
		),
		/committedAt must not precede its predecessor/,
	);
});

test('requires pinned store, environment, namespace, ledger, deployment and exact receipt ID', async () => {
	const checkpoint = await checkpointGenesis();
	const receipt = await signedReceipt(checkpoint, null);
	const serialized = serializeMarketQualityReplayHeadReceiptV1(receipt);
	for (const changed of [
		{ storeId: OTHER_STORE_ID },
		{ environmentId: OTHER_ENVIRONMENT_ID },
		{ ledgerId: OTHER_LEDGER_ID },
		{ deploymentId: OTHER_DEPLOYMENT_ID },
		{ namespaceId: keccak256(stringToHex('wrong-namespace')) },
	]) {
		await assert.rejects(
			() => verifyMarketQualityReplayHeadReceiptV1(serialized, {
				...expectations(checkpoint, null),
				...changed,
			}),
			/identity|namespace|ledger|deployment/i,
		);
	}
	await assert.rejects(
		() => verifyMarketQualityReplayHeadReceiptV1(serialized, {
			...expectations(checkpoint, null),
			expectedReceiptId: keccak256(stringToHex('wrong-receipt')),
		}),
		/exact expected receipt ID/,
	);
});

test('verifies both externally supplied keys and rejects checkpoint/witness key reuse', async () => {
	const checkpoint = await checkpointGenesis();
	const receipt = await signedReceipt(checkpoint, null);
	const serialized = serializeMarketQualityReplayHeadReceiptV1(receipt);
	const validMessage = await receiptMessage(checkpoint, null);
	await assert.rejects(
		() => verifyMarketQualityReplayHeadReceiptV1(serialized, {
			...expectations(checkpoint, null),
			checkpointSigner: OTHER_CHECKPOINT_SIGNER,
		}),
		/identity|checkpoint|signer/i,
	);
	await assert.rejects(
		() => verifyMarketQualityReplayHeadReceiptV1(serialized, {
			...expectations(checkpoint, null),
			witness: OTHER_WITNESS,
		}),
		/witness|identity/i,
	);
	await assert.rejects(
		() => verifyMarketQualityReplayHeadReceiptV1(serialized, {
			...expectations(checkpoint, null),
			witness: {
				keyId: 'reused-checkpoint-key',
				address: CHECKPOINT_SIGNER.address,
			},
		}),
		/different address/,
	);
	await assert.rejects(
		() => signMarketQualityReplayHeadReceiptV1(
			validMessage,
			{
				keyId: 'reused-checkpoint-key',
				account: CHECKPOINT_ACCOUNT,
				checkpointSigner: CHECKPOINT_SIGNER,
			},
		),
		/different address/,
	);
	await assert.rejects(
		() => signMarketQualityReplayHeadReceiptV1({
			...validMessage,
			namespaceId: keccak256(stringToHex('internally-inconsistent-namespace')),
		}, {
			keyId: WITNESS.keyId,
			account: WITNESS_ACCOUNT,
			checkpointSigner: CHECKPOINT_SIGNER,
		}),
		/namespace does not match/,
	);
});

test('rejects the wrong prior receipt, revision skip and checkpoint fork/skip', async () => {
	const checkpoint1 = await checkpointGenesis();
	const checkpoint2 = await checkpointSuccessor(checkpoint1);
	const checkpoint2Fork = await checkpointSuccessor(checkpoint1, {
		headRecordDigest: HEAD_2_FORK,
		signedAt: 1_796_256_250n,
	});
	const checkpoint3 = await checkpointSuccessor(checkpoint2, {
		headRecordDigest: HEAD_3,
		signedAt: 1_796_256_300n,
	});
	const receipt1 = await signedReceipt(checkpoint1, null);
	const otherReceipt1 = await signedReceipt(checkpoint1, null, { committedAt: 1_796_256_501n });
	const receipt2 = await signedReceipt(checkpoint2, receipt1);

	await assert.rejects(
		() => verifyMarketQualityReplayHeadReceiptV1(
			serializeMarketQualityReplayHeadReceiptV1(receipt2),
			expectations(checkpoint2, otherReceipt1),
		),
		/predecessor IDs/,
	);
	const skippedRevisionMessage: MarketQualityReplayHeadReceiptV1Message = {
		...(await receiptMessage(checkpoint2, receipt1)),
		revision: 3n,
	};
	const skippedRevision = await signMarketQualityReplayHeadReceiptV1(skippedRevisionMessage, {
		keyId: WITNESS.keyId,
		account: WITNESS_ACCOUNT,
		checkpointSigner: CHECKPOINT_SIGNER,
	});
	await assert.rejects(
		() => verifyMarketQualityReplayHeadReceiptV1(
			serializeMarketQualityReplayHeadReceiptV1(skippedRevision),
			expectations(checkpoint2, receipt1),
		),
		/revision must increment/,
	);
	await assert.rejects(
		() => receiptMessage(checkpoint2Fork, receipt2),
		/checkpoint index must increment/,
	);
	await assert.rejects(
		() => receiptMessage(checkpoint3, receipt1),
		/checkpoint index must increment|predecessor fields/,
	);

	const falseHighSequenceReceipt1 = await signMarketQualityReplayHeadReceiptV1({
		...(await receiptMessage(checkpoint1, null)),
		anchorSequence: BigInt(checkpoint2.message.anchorSequence) + 1n,
	}, {
		keyId: WITNESS.keyId,
		account: WITNESS_ACCOUNT,
		checkpointSigner: CHECKPOINT_SIGNER,
	});
	await assert.rejects(
		() => receiptMessage(checkpoint2, falseHighSequenceReceipt1),
		/anchor sequence must strictly increase/,
	);
});

test('rejects a checkpoint whose exact predecessor fields do not match the prior witnessed head', async () => {
	const checkpoint1 = await checkpointGenesis();
	const checkpoint1Fork = await checkpointGenesis({
		anchorSequence: 8n,
		headRecordDigest: HEAD_2_FORK,
		signedAt: 1_796_256_150n,
	});
	const checkpoint2FromFork = await checkpointSuccessor(checkpoint1Fork, {
		anchorSequence: 10n,
		headRecordDigest: HEAD_2,
		signedAt: 1_796_256_250n,
	});
	const receipt1 = await signedReceipt(checkpoint1, null);
	await assert.rejects(
		() => receiptMessage(checkpoint2FromFork, receipt1),
		/predecessor fields do not exactly match/,
	);
});

test('rejects checkpoint and receipt tampering even when one layer is freshly signed', async () => {
	const checkpoint = await checkpointGenesis();
	const receipt = await signedReceipt(checkpoint, null);
	const tamperedCheckpoint = structuredClone(checkpoint);
	tamperedCheckpoint.message.headRecordDigest = HEAD_2;
	await assert.rejects(
		() => verifyMarketQualityReplayHeadReceiptV1(
			serializeMarketQualityReplayHeadReceiptV1(receipt),
			expectations(tamperedCheckpoint, null),
		),
		/checkpoint ID does not match/i,
	);

	const message = await receiptMessage(checkpoint, null);
	const rebound = await signMarketQualityReplayHeadReceiptV1({
		...message,
		headRecordDigest: HEAD_2,
	}, {
		keyId: WITNESS.keyId,
		account: WITNESS_ACCOUNT,
		checkpointSigner: CHECKPOINT_SIGNER,
	});
	await assert.rejects(
		() => verifyMarketQualityReplayHeadReceiptV1(
			serializeMarketQualityReplayHeadReceiptV1(rebound),
			expectations(checkpoint, null),
		),
		/does not exactly bind/,
	);

	const checkpointMessage = buildMarketQualityReplayCheckpointV1({
		ledgerId: LEDGER_ID,
		deploymentId: DEPLOYMENT_ID,
		anchorSequence: 7n,
		headRecordDigest: HEAD_1,
		signedAt: 1_796_256_100n,
		signer: CHECKPOINT_SIGNER,
		previousCheckpoint: null,
	});
	const wrongCheckpointSignature = structuredClone(checkpoint);
	wrongCheckpointSignature.signature = await OTHER_CHECKPOINT_ACCOUNT.signTypedData(
		marketQualityReplayCheckpointV1TypedData(checkpointMessage),
	);
	await assert.rejects(
		() => verifyMarketQualityReplayHeadReceiptV1(
			serializeMarketQualityReplayHeadReceiptV1(receipt),
			expectations(wrongCheckpointSignature, null),
		),
		/checkpoint signature does not match/i,
	);

	const wrongWitnessSignature = structuredClone(receipt);
	wrongWitnessSignature.signature = await OTHER_WITNESS_ACCOUNT.signTypedData(
		marketQualityReplayHeadReceiptV1TypedData(message),
	);
	await assert.rejects(
		() => verifyMarketQualityReplayHeadReceiptV1(
			serializeMarketQualityReplayHeadReceiptV1(wrongWitnessSignature),
			expectations(checkpoint, null),
		),
		/receipt signature does not match/i,
	);
});

test('rejects alternate recovery-byte and high-s encodings', async () => {
	const receipt = await signedReceipt(await checkpointGenesis(), null);
	const nonCanonicalRecovery = structuredClone(receipt);
	nonCanonicalRecovery.signature = `${receipt.signature.slice(0, -2)}00` as Hex;
	assert.throws(
		() => parseMarketQualityReplayHeadReceiptV1(canonicalJson(nonCanonicalRecovery)),
		/canonical Ethereum recovery byte/,
	);

	const r = receipt.signature.slice(2, 66);
	const s = BigInt(`0x${receipt.signature.slice(66, 130)}`);
	const highS = (SECP256K1_N - s).toString(16).padStart(64, '0');
	const flippedRecovery = receipt.signature.endsWith('1b') ? '1c' : '1b';
	const malleated = structuredClone(receipt);
	malleated.signature = `0x${r}${highS}${flippedRecovery}` as Hex;
	assert.throws(
		() => parseMarketQualityReplayHeadReceiptV1(canonicalJson(malleated)),
		/canonical secp256k1 r and low-s/,
	);
});

test('rejects malformed, extra-field, non-canonical, oversized and invalid UTF-8 inputs', async () => {
	const receipt = await signedReceipt(await checkpointGenesis(), null);
	const extraRoot = { ...structuredClone(receipt), unexpected: true };
	assert.throws(() => parseMarketQualityReplayHeadReceiptV1(canonicalJson(extraRoot)), /invalid fields/);

	const extraMessage = structuredClone(receipt) as unknown as Record<string, unknown>;
	(extraMessage.message as Record<string, unknown>).unexpected = true;
	assert.throws(() => parseMarketQualityReplayHeadReceiptV1(canonicalJson(extraMessage)), /invalid fields/);

	const numericRevision = structuredClone(receipt) as unknown as Record<string, unknown>;
	(numericRevision.message as Record<string, unknown>).revision = 1;
	assert.throws(() => parseMarketQualityReplayHeadReceiptV1(canonicalJson(numericRevision)), /canonical unsigned decimal/);

	assert.throws(
		() => parseMarketQualityReplayHeadReceiptV1(JSON.stringify(receipt)),
		/does not use json-utf8-2-space-trailing-lf-v1/,
	);
	assert.throws(
		() => parseMarketQualityReplayHeadReceiptV1(Buffer.from([0xff])),
		/not valid UTF-8/,
	);
	assert.throws(
		() => parseMarketQualityReplayHeadReceiptV1(Buffer.alloc(
			MAX_MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_BYTES + 1,
			0x20,
		)),
		/exceeds/,
	);
});

test('accepts uint64 maximum fields and rejects overflow in fields and successor revision', async () => {
	const checkpoint = await checkpointGenesis({
		anchorSequence: UINT64_MAX,
		signedAt: UINT64_MAX,
	});
	const message = await receiptMessage(checkpoint, null, { committedAt: UINT64_MAX });
	const receipt = await signMarketQualityReplayHeadReceiptV1(message, {
		keyId: WITNESS.keyId,
		account: WITNESS_ACCOUNT,
		checkpointSigner: CHECKPOINT_SIGNER,
	});
	assert.equal(receipt.message.anchorSequence, UINT64_MAX.toString());
	assert.equal(receipt.message.committedAt, UINT64_MAX.toString());
	await assert.doesNotReject(() => verifyMarketQualityReplayHeadReceiptV1(
		serializeMarketQualityReplayHeadReceiptV1(receipt),
		expectations(checkpoint, null),
	));
	await assert.rejects(
		() => receiptMessage(checkpoint, null, { committedAt: UINT64_MAX + 1n }),
		/outside uint64/,
	);

	const checkpoint1 = await checkpointGenesis();
	const checkpoint2 = await checkpointSuccessor(checkpoint1);
	const checkpoint3 = await checkpointSuccessor(checkpoint2, {
		headRecordDigest: HEAD_3,
		signedAt: 1_796_256_300n,
	});
	const receipt1 = await signedReceipt(checkpoint1, null);
	const maxRevisionMessage = {
		...(await receiptMessage(checkpoint2, receipt1)),
		revision: UINT64_MAX,
	};
	const maxRevisionReceipt = await signMarketQualityReplayHeadReceiptV1(maxRevisionMessage, {
		keyId: WITNESS.keyId,
		account: WITNESS_ACCOUNT,
		checkpointSigner: CHECKPOINT_SIGNER,
	});
	await assert.rejects(
		() => receiptMessage(checkpoint3, maxRevisionReceipt),
		/outside uint64/,
	);
});
