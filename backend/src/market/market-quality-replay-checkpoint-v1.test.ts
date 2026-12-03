import assert from 'node:assert/strict';
import test from 'node:test';
import { hashTypedData, keccak256, stringToHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { MARKET_REPORT_V1_POLICY } from '../../../shared/src/config/market';
import {
	MARKET_QUALITY_REPLAY_CHECKPOINT_V1_DOMAIN,
	MARKET_QUALITY_REPLAY_CHECKPOINT_V1_SCHEMA_VERSION,
	MARKET_QUALITY_REPLAY_CHECKPOINT_V1_TRUST_LIMITATIONS,
	MARKET_QUALITY_REPLAY_CHECKPOINT_V1_TYPES,
	buildMarketQualityReplayCheckpointV1,
	deriveMarketQualityReplayCheckpointV1SignerSetId,
	hashMarketQualityReplayCheckpointV1,
	marketQualityReplayCheckpointV1TypedData,
	parseMarketQualityReplayCheckpointV1,
	serializeMarketQualityReplayCheckpointV1,
	signMarketQualityReplayCheckpointV1,
	verifyMarketQualityReplayCheckpointV1,
	type MarketQualityReplayCheckpointV1Envelope,
	type MarketQualityReplayCheckpointV1Signer,
} from './market-quality-replay-checkpoint-v1';

// Public, deterministic test keys only. They must never be used by a deployed signer.
const ACCOUNT = privateKeyToAccount(`0x${'11'.repeat(32)}`);
const OTHER_ACCOUNT = privateKeyToAccount(`0x${'22'.repeat(32)}`);
const SIGNER: MarketQualityReplayCheckpointV1Signer = {
	keyId: 'replay-checkpoint-test-1',
	address: ACCOUNT.address,
};
const OTHER_SIGNER: MarketQualityReplayCheckpointV1Signer = {
	keyId: 'replay-checkpoint-test-2',
	address: OTHER_ACCOUNT.address,
};
const LEDGER_ID = keccak256(stringToHex('replay-ledger-test-v1'));
const DEPLOYMENT_ID = keccak256(stringToHex('replay-deployment-test-v1'));
const OTHER_LEDGER_ID = keccak256(stringToHex('other-replay-ledger'));
const OTHER_DEPLOYMENT_ID = keccak256(stringToHex('other-replay-deployment'));
const HEAD_1 = keccak256(stringToHex('anchor-head-record-1'));
const HEAD_2 = keccak256(stringToHex('anchor-head-record-2'));
const HEAD_3 = keccak256(stringToHex('anchor-head-record-3'));
const SECP256K1_N = BigInt('0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141');

function buildGenesis(overrides: Partial<Parameters<typeof buildMarketQualityReplayCheckpointV1>[0]> = {}) {
	return buildMarketQualityReplayCheckpointV1({
		ledgerId: LEDGER_ID,
		deploymentId: DEPLOYMENT_ID,
		anchorSequence: 7n,
		headRecordDigest: HEAD_1,
		signedAt: 1_796_256_100n,
		signer: SIGNER,
		previousCheckpoint: null,
		...overrides,
	});
}

async function signedGenesis(overrides: Partial<Parameters<typeof buildMarketQualityReplayCheckpointV1>[0]> = {}) {
	return signMarketQualityReplayCheckpointV1(buildGenesis(overrides), {
		keyId: SIGNER.keyId,
		account: ACCOUNT,
	});
}

function expected(previousCheckpoint?: MarketQualityReplayCheckpointV1Envelope | null) {
	return {
		keyId: SIGNER.keyId,
		address: SIGNER.address,
		ledgerId: LEDGER_ID,
		deploymentId: DEPLOYMENT_ID,
		previousCheckpoint,
	};
}

function canonicalJson(value: unknown) {
	return `${JSON.stringify(value, null, 2)}\n`;
}

test('uses a deterministic dedicated EIP-712 domain, schema and signer identity', () => {
	const message = buildGenesis();
	assert.equal(MARKET_QUALITY_REPLAY_CHECKPOINT_V1_SCHEMA_VERSION, 'market-quality-replay-anchor-checkpoint-v1');
	assert.deepEqual(MARKET_QUALITY_REPLAY_CHECKPOINT_V1_DOMAIN, {
		name: 'LearningMaterials Replay Anchor Checkpoint',
		version: '1',
		salt: '0xa079fe3f0517dfa01fceac267b1496926c5dc45342dfff900a3e907c74028e2c',
	});
	assert.equal(
		deriveMarketQualityReplayCheckpointV1SignerSetId(SIGNER),
		'0x7751bee571b63c078de4cce6e9c5cf495f640b1b662d575ac8dabe16160b0c1a',
	);
	assert.equal(
		hashMarketQualityReplayCheckpointV1(message),
		'0xd9fb6bf09fc3a63b1f31528bc6f53af6cb51fd51e2ffd0a22f566177bdd2fefa',
	);
	assert.notEqual(
		deriveMarketQualityReplayCheckpointV1SignerSetId(SIGNER),
		deriveMarketQualityReplayCheckpointV1SignerSetId(OTHER_SIGNER),
	);
	assert.notEqual(MARKET_QUALITY_REPLAY_CHECKPOINT_V1_DOMAIN.name, MARKET_REPORT_V1_POLICY.domainName);

	const marketDomainDigest = hashTypedData({
		domain: {
			name: MARKET_REPORT_V1_POLICY.domainName,
			version: MARKET_REPORT_V1_POLICY.domainVersion,
			chainId: 998,
			verifyingContract: '0x1111111111111111111111111111111111111111',
		},
		types: MARKET_QUALITY_REPLAY_CHECKPOINT_V1_TYPES,
		primaryType: 'ReplayAnchorCheckpoint',
		message,
	});
	assert.notEqual(marketDomainDigest, hashMarketQualityReplayCheckpointV1(message));
	assert.deepEqual(marketQualityReplayCheckpointV1TypedData(message).domain, MARKET_QUALITY_REPLAY_CHECKPOINT_V1_DOMAIN);
});

test('signs and round-trips the exact canonical envelope without JSON bigint ambiguity', async () => {
	const envelope = await signedGenesis();
	const serialized = serializeMarketQualityReplayCheckpointV1(envelope);
	const parsed = parseMarketQualityReplayCheckpointV1(Buffer.from(serialized));
	const verified = await verifyMarketQualityReplayCheckpointV1(serialized, expected(null));

	assert.deepEqual(parsed, envelope);
	assert.deepEqual(verified, envelope);
	assert.equal(serialized, canonicalJson(envelope));
	assert.ok(serialized.endsWith('\n'));
	assert.deepEqual(Object.keys(envelope), [
		'schemaVersion', 'purpose', 'trust', 'domain', 'message', 'signer', 'checkpointId', 'signature',
	]);
	assert.deepEqual(Object.keys(envelope.message), [
		'schemaId', 'ledgerId', 'deploymentId', 'anchorSchemaId', 'signerSetId',
		'checkpointIndex', 'anchorSequence', 'headRecordDigest', 'previousCheckpointId',
		'previousAnchorSequence', 'previousHeadRecordDigest', 'signedAt',
	]);
	assert.equal(envelope.message.checkpointIndex, '1');
	assert.equal(envelope.message.anchorSequence, '7');
	assert.equal(envelope.message.previousAnchorSequence, '0');
	assert.match(envelope.signature, /^0x[0-9a-f]{130}$/);
	assert.deepEqual(
		envelope.trust.doesNotProvide,
		[...MARKET_QUALITY_REPLAY_CHECKPOINT_V1_TRUST_LIMITATIONS],
	);
});

test('derives an exact successor and supports checked, genesis and unchecked link modes', async () => {
	const first = await signedGenesis();
	const secondMessage = buildMarketQualityReplayCheckpointV1({
		ledgerId: LEDGER_ID,
		deploymentId: DEPLOYMENT_ID,
		anchorSequence: 9n,
		headRecordDigest: HEAD_2,
		signedAt: 1_796_256_200n,
		signer: SIGNER,
		previousCheckpoint: first,
	});
	assert.equal(secondMessage.checkpointIndex, 2n);
	assert.equal(secondMessage.previousCheckpointId, first.checkpointId);
	assert.equal(secondMessage.previousAnchorSequence, 7n);
	assert.equal(secondMessage.previousHeadRecordDigest, HEAD_1);
	const second = await signMarketQualityReplayCheckpointV1(secondMessage, {
		keyId: SIGNER.keyId,
		account: ACCOUNT,
	});
	const serialized = serializeMarketQualityReplayCheckpointV1(second);

	await assert.doesNotReject(() => verifyMarketQualityReplayCheckpointV1(serialized, expected(first)));
	await assert.doesNotReject(() => verifyMarketQualityReplayCheckpointV1(serialized, expected()));
	await assert.rejects(
		() => verifyMarketQualityReplayCheckpointV1(serialized, expected(null)),
		/not the required genesis/,
	);
	assert.throws(() => buildMarketQualityReplayCheckpointV1({
		ledgerId: LEDGER_ID,
		deploymentId: DEPLOYMENT_ID,
		anchorSequence: 7n,
		headRecordDigest: HEAD_2,
		signedAt: 1_796_256_200n,
		signer: SIGNER,
		previousCheckpoint: first,
	}), /strictly increase/);

	const differentFirst = await signedGenesis({
		anchorSequence: 8n,
		headRecordDigest: HEAD_3,
		signedAt: 1_796_256_150n,
	});
	await assert.rejects(
		() => verifyMarketQualityReplayCheckpointV1(serialized, expected(differentFirst)),
		/predecessor fields do not exactly match/,
	);
});

test('rejects tampering, a stale signature and a signer not bound into the message', async () => {
	const envelope = await signedGenesis();
	const tamperedMessage = structuredClone(envelope) as unknown as Record<string, unknown>;
	(tamperedMessage.message as Record<string, unknown>).headRecordDigest = HEAD_2;
	await assert.rejects(
		() => verifyMarketQualityReplayCheckpointV1(canonicalJson(tamperedMessage), expected(null)),
		/ID does not match/,
	);

	const staleSignature = structuredClone(envelope);
	staleSignature.signature = await OTHER_ACCOUNT.signTypedData(
		marketQualityReplayCheckpointV1TypedData(buildGenesis()),
	);
	await assert.rejects(
		() => verifyMarketQualityReplayCheckpointV1(canonicalJson(staleSignature), expected(null)),
		/signature|recovery|invalid/i,
	);

	await assert.rejects(
		() => signMarketQualityReplayCheckpointV1(buildGenesis(), {
			keyId: OTHER_SIGNER.keyId,
			account: OTHER_ACCOUNT,
		}),
		/not bound to the supplied dedicated signer/,
	);
});

test('requires expected ledger, deployment, key ID and address out of band', async () => {
	const serialized = serializeMarketQualityReplayCheckpointV1(await signedGenesis());
	await assert.rejects(() => verifyMarketQualityReplayCheckpointV1(serialized, {
		...expected(null),
		ledgerId: OTHER_LEDGER_ID,
	}), /ledger ID does not match/);
	await assert.rejects(() => verifyMarketQualityReplayCheckpointV1(serialized, {
		...expected(null),
		deploymentId: OTHER_DEPLOYMENT_ID,
	}), /deployment ID does not match/);
	await assert.rejects(() => verifyMarketQualityReplayCheckpointV1(serialized, {
		...expected(null),
		keyId: OTHER_SIGNER.keyId,
	}), /embedded signer does not match/);
	await assert.rejects(() => verifyMarketQualityReplayCheckpointV1(serialized, {
		...expected(null),
		address: OTHER_SIGNER.address,
	}), /embedded signer does not match/);
});

test('rejects alternate recovery-byte and high-s encodings of a valid signature', async () => {
	const envelope = await signedGenesis();
	const nonCanonicalRecovery = structuredClone(envelope);
	nonCanonicalRecovery.signature = `${envelope.signature.slice(0, -2)}00` as typeof envelope.signature;
	assert.throws(
		() => parseMarketQualityReplayCheckpointV1(canonicalJson(nonCanonicalRecovery)),
		/canonical Ethereum recovery byte/,
	);

	const r = envelope.signature.slice(2, 66);
	const s = BigInt(`0x${envelope.signature.slice(66, 130)}`);
	const highS = (SECP256K1_N - s).toString(16).padStart(64, '0');
	const flippedRecovery = envelope.signature.endsWith('1b') ? '1c' : '1b';
	const malleated = structuredClone(envelope);
	malleated.signature = `0x${r}${highS}${flippedRecovery}` as typeof envelope.signature;
	assert.throws(
		() => parseMarketQualityReplayCheckpointV1(canonicalJson(malleated)),
		/canonical secp256k1 r and low-s/,
	);
});

test('rejects malformed, extra-field and non-canonical envelopes', async () => {
	const envelope = await signedGenesis();
	const extraRoot = { ...structuredClone(envelope), unexpected: true };
	assert.throws(() => parseMarketQualityReplayCheckpointV1(canonicalJson(extraRoot)), /invalid fields/);

	const extraMessage = structuredClone(envelope) as unknown as Record<string, unknown>;
	(extraMessage.message as Record<string, unknown>).unexpected = true;
	assert.throws(() => parseMarketQualityReplayCheckpointV1(canonicalJson(extraMessage)), /invalid fields/);

	const numericUint64 = structuredClone(envelope) as unknown as Record<string, unknown>;
	(numericUint64.message as Record<string, unknown>).checkpointIndex = 1;
	assert.throws(() => parseMarketQualityReplayCheckpointV1(canonicalJson(numericUint64)), /canonical unsigned decimal/);

	const shortSignature = { ...structuredClone(envelope), signature: '0x1234' };
	assert.throws(() => parseMarketQualityReplayCheckpointV1(canonicalJson(shortSignature)), /exactly 65 bytes/);

	assert.throws(
		() => parseMarketQualityReplayCheckpointV1(JSON.stringify(envelope)),
		/does not use json-utf8-2-space-trailing-lf-v1/,
	);
	assert.throws(
		() => parseMarketQualityReplayCheckpointV1(`${serializeMarketQualityReplayCheckpointV1(envelope)}\n`),
		/does not use json-utf8-2-space-trailing-lf-v1/,
	);

	const extraTrust = structuredClone(envelope) as unknown as Record<string, unknown>;
	((extraTrust.trust as Record<string, unknown>).doesNotProvide as unknown[]).push('invented-limitation');
	assert.throws(() => parseMarketQualityReplayCheckpointV1(canonicalJson(extraTrust)), /trust limitations are invalid/);
});
