import {
	encodeAbiParameters,
	getAddress,
	hashTypedData,
	isAddress,
	isAddressEqual,
	keccak256,
	recoverTypedDataAddress,
	stringToHex,
	zeroAddress,
	type Address,
	type Hex,
} from 'viem';
import type { PrivateKeyAccount } from 'viem/accounts';
import {
	deriveMarketQualityReplayCheckpointV1SignerSetId,
	serializeMarketQualityReplayCheckpointV1,
	verifyMarketQualityReplayCheckpointV1,
	type MarketQualityReplayCheckpointV1Envelope,
	type MarketQualityReplayCheckpointV1Signer,
} from './market-quality-replay-checkpoint-v1';

const UINT64_MAX = (1n << 64n) - 1n;
const ZERO_BYTES32 = `0x${'00'.repeat(32)}` as Hex;
const SECP256K1_N = BigInt('0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141');
const SECP256K1_HALF_N = BigInt('0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0');
const PRIMARY_TYPE = 'ReplayCheckpointHeadReceipt' as const;
const PURPOSE = 'replay-checkpoint-head-witnessing' as const;
const SIGNATURE_ALGORITHM = 'secp256k1-eip712-keccak256-v1' as const;
const WITNESS_SET_VERSION = 'replay-head-receipt-witness-set-v1' as const;
const NAMESPACE_VERSION = 'replay-head-receipt-namespace-v1' as const;

export const MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_SCHEMA_VERSION =
	'market-quality-replay-head-receipt-v1' as const;
export const MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_SERIALIZATION =
	'json-utf8-2-space-trailing-lf-v1' as const;
export const MAX_MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_BYTES = 32 * 1024;

export const MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_DOMAIN = Object.freeze({
	name: 'LearningMaterials Replay Head Witness',
	version: '1',
	salt: keccak256(stringToHex(MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_SCHEMA_VERSION)),
} as const);

export const MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_TYPES = {
	ReplayCheckpointHeadReceipt: [
		{ name: 'schemaId', type: 'bytes32' },
		{ name: 'storeId', type: 'bytes32' },
		{ name: 'environmentId', type: 'bytes32' },
		{ name: 'namespaceId', type: 'bytes32' },
		{ name: 'ledgerId', type: 'bytes32' },
		{ name: 'deploymentId', type: 'bytes32' },
		{ name: 'checkpointSignerSetId', type: 'bytes32' },
		{ name: 'witnessSetId', type: 'bytes32' },
		{ name: 'revision', type: 'uint64' },
		{ name: 'previousReceiptId', type: 'bytes32' },
		{ name: 'previousCheckpointId', type: 'bytes32' },
		{ name: 'checkpointId', type: 'bytes32' },
		{ name: 'checkpointIndex', type: 'uint64' },
		{ name: 'anchorSequence', type: 'uint64' },
		{ name: 'headRecordDigest', type: 'bytes32' },
		{ name: 'committedAt', type: 'uint64' },
	],
} as const;

export const MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_TRUST_LIMITATIONS = Object.freeze([
	'separate-witness-deployment',
	'monotonic-storage-enforcement',
	'current-latest-head-proof',
	'write-once-retention',
	'multi-witness-quorum',
	'trusted-timestamp',
	'source-data-authenticity',
] as const);

const RECEIPT_SCHEMA_ID = keccak256(stringToHex(MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_SCHEMA_VERSION));

export interface MarketQualityReplayHeadReceiptV1Witness {
	keyId: string;
	address: Address;
}

/** @deprecated Use MarketQualityReplayHeadReceiptV1Witness. */
export type MarketQualityReplayHeadReceiptV1Signer = MarketQualityReplayHeadReceiptV1Witness;

export interface MarketQualityReplayHeadReceiptV1Message {
	schemaId: Hex;
	storeId: Hex;
	environmentId: Hex;
	namespaceId: Hex;
	ledgerId: Hex;
	deploymentId: Hex;
	checkpointSignerSetId: Hex;
	witnessSetId: Hex;
	revision: bigint;
	previousReceiptId: Hex;
	previousCheckpointId: Hex;
	checkpointId: Hex;
	checkpointIndex: bigint;
	anchorSequence: bigint;
	headRecordDigest: Hex;
	committedAt: bigint;
}

interface MarketQualityReplayHeadReceiptV1WireMessage {
	schemaId: Hex;
	storeId: Hex;
	environmentId: Hex;
	namespaceId: Hex;
	ledgerId: Hex;
	deploymentId: Hex;
	checkpointSignerSetId: Hex;
	witnessSetId: Hex;
	revision: string;
	previousReceiptId: Hex;
	previousCheckpointId: Hex;
	checkpointId: Hex;
	checkpointIndex: string;
	anchorSequence: string;
	headRecordDigest: Hex;
	committedAt: string;
}

export interface MarketQualityReplayHeadReceiptV1Envelope {
	schemaVersion: typeof MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_SCHEMA_VERSION;
	purpose: typeof PURPOSE;
	trust: {
		status: 'single-configured-witness';
		provides: 'configured-witness-authentication-of-declared-checkpoint-head';
		doesNotProvide: [...typeof MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_TRUST_LIMITATIONS];
	};
	domain: {
		name: typeof MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_DOMAIN.name;
		version: typeof MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_DOMAIN.version;
		salt: typeof MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_DOMAIN.salt;
	};
	message: MarketQualityReplayHeadReceiptV1WireMessage;
	witness: {
		keyId: string;
		address: Address;
		algorithm: typeof SIGNATURE_ALGORITHM;
	};
	receiptId: Hex;
	signature: Hex;
}

export interface DeriveMarketQualityReplayHeadReceiptV1NamespaceIdOptions {
	environmentId: Hex;
	ledgerId: Hex;
	deploymentId: Hex;
	checkpointSigner: MarketQualityReplayCheckpointV1Signer;
}

export interface BuildMarketQualityReplayHeadReceiptV1Options {
	storeId: Hex;
	environmentId: Hex;
	ledgerId: Hex;
	deploymentId: Hex;
	committedAt: bigint;
	checkpoint: MarketQualityReplayCheckpointV1Envelope;
	checkpointSigner: MarketQualityReplayCheckpointV1Signer;
	witness: MarketQualityReplayHeadReceiptV1Witness;
	previousReceipt: MarketQualityReplayHeadReceiptV1Envelope | null;
}

export interface SignMarketQualityReplayHeadReceiptV1Options {
	keyId: string;
	account: PrivateKeyAccount;
	checkpointSigner: MarketQualityReplayCheckpointV1Signer;
}

export interface MarketQualityReplayHeadReceiptV1Expectations {
	storeId: Hex;
	environmentId: Hex;
	ledgerId: Hex;
	deploymentId: Hex;
	namespaceId: Hex;
	checkpointSigner: MarketQualityReplayCheckpointV1Signer;
	witness: MarketQualityReplayHeadReceiptV1Witness;
	checkpoint: MarketQualityReplayCheckpointV1Envelope;
	/** null requires bootstrap; an envelope requires its exact successor. */
	previousReceipt: MarketQualityReplayHeadReceiptV1Envelope | null;
	/** Optional exact out-of-band receipt ID. Supplying it still does not establish that it is the latest ID. */
	expectedReceiptId?: Hex;
}

export interface MarketQualityReplayHeadReceiptV1AuthenticityExpectations {
	storeId: Hex;
	environmentId: Hex;
	namespaceId: Hex;
	ledgerId: Hex;
	deploymentId: Hex;
	checkpointSigner: MarketQualityReplayCheckpointV1Signer;
	witness: MarketQualityReplayHeadReceiptV1Witness;
	/** Optional exact out-of-band receipt ID. Supplying it still does not establish that it is the latest ID. */
	expectedReceiptId?: Hex;
}

export type MarketQualityReplayHeadReceiptV1Input = string | Uint8Array;

type JsonObject = Record<string, unknown>;

interface CheckedCheckpointFields {
	checkpointId: Hex;
	ledgerId: Hex;
	deploymentId: Hex;
	signerSetId: Hex;
	checkpointIndex: bigint;
	anchorSequence: bigint;
	headRecordDigest: Hex;
	previousCheckpointId: Hex;
	previousAnchorSequence: bigint;
	previousHeadRecordDigest: Hex;
}

function jsonObject(value: unknown, label: string): JsonObject {
	if (value === null || typeof value !== 'object' || Array.isArray(value)) {
		throw new Error(`${label} must be a JSON object.`);
	}
	return value as JsonObject;
}

function exactKeys(value: JsonObject, expected: readonly string[], label: string) {
	const expectedSet = new Set(expected);
	const missing = expected.filter((key) => !Object.hasOwn(value, key));
	const extra = Object.keys(value).filter((key) => !expectedSet.has(key));
	if (missing.length > 0 || extra.length > 0) {
		throw new Error(`${label} has invalid fields (missing: ${missing.join(',') || 'none'}; extra: ${extra.join(',') || 'none'}).`);
	}
}

function literal<T extends string>(value: unknown, expected: T, label: string): T {
	if (value !== expected) throw new Error(`${label} must be ${JSON.stringify(expected)}.`);
	return expected;
}

function canonicalKeyId(value: unknown, label: string) {
	if (typeof value !== 'string') throw new Error(`${label} must be a string.`);
	const keyId = value.trim();
	if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/.test(keyId)) {
		throw new Error(`${label} is invalid.`);
	}
	return keyId;
}

function canonicalAddress(value: unknown, label: string) {
	if (typeof value !== 'string'
		|| !isAddress(value, { strict: true })
		|| isAddressEqual(value, zeroAddress)) {
		throw new Error(`${label} is invalid.`);
	}
	return getAddress(value);
}

function bytes32(value: unknown, field: string, allowZero = false) {
	if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(value)) {
		throw new Error(`${field} must be exactly 32 bytes.`);
	}
	const normalized = value.toLowerCase() as Hex;
	if (!allowZero && normalized === ZERO_BYTES32) throw new Error(`${field} must not be zero.`);
	return normalized;
}

function signature65(value: unknown) {
	if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(value)) {
		throw new Error('Replay head receipt signature must be exactly 65 bytes.');
	}
	const normalized = value.toLowerCase();
	const r = BigInt(`0x${normalized.slice(2, 66)}`);
	const s = BigInt(`0x${normalized.slice(66, 130)}`);
	const recovery = normalized.slice(130, 132);
	if (r === 0n || r >= SECP256K1_N || s === 0n || s > SECP256K1_HALF_N) {
		throw new Error('Replay head receipt signature must use canonical secp256k1 r and low-s values.');
	}
	if (recovery !== '1b' && recovery !== '1c') {
		throw new Error('Replay head receipt signature must use canonical Ethereum recovery byte 27 or 28.');
	}
	return normalized as Hex;
}

function uint64(value: bigint, field: string) {
	if (value < 0n || value > UINT64_MAX) throw new Error(`${field} is outside uint64.`);
	return value;
}

function positiveUint64(value: bigint, field: string) {
	uint64(value, field);
	if (value === 0n) throw new Error(`${field} must be positive.`);
	return value;
}

function decimalUint64(value: unknown, field: string) {
	if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value)) {
		throw new Error(`${field} must be a canonical unsigned decimal string.`);
	}
	return uint64(BigInt(value), field);
}

function canonicalWitness(witness: MarketQualityReplayHeadReceiptV1Witness) {
	return {
		keyId: canonicalKeyId(witness.keyId, 'Replay head witness key ID'),
		address: canonicalAddress(witness.address, 'Replay head witness address'),
	};
}

function canonicalCheckpointSigner(signer: MarketQualityReplayCheckpointV1Signer) {
	return {
		keyId: canonicalKeyId(signer.keyId, 'Replay checkpoint signer key ID'),
		address: canonicalAddress(signer.address, 'Replay checkpoint signer address'),
	};
}

function assertSeparateSigners(
	checkpointSigner: MarketQualityReplayCheckpointV1Signer,
	witness: MarketQualityReplayHeadReceiptV1Witness,
) {
	if (isAddressEqual(checkpointSigner.address, witness.address)) {
		throw new Error('Replay head witness must use a different address from the replay checkpoint signer.');
	}
}

export function deriveMarketQualityReplayHeadReceiptV1WitnessSetId(
	witness: MarketQualityReplayHeadReceiptV1Witness,
) {
	const canonical = canonicalWitness(witness);
	return keccak256(encodeAbiParameters(
		[
			{ name: 'version', type: 'string' },
			{ name: 'quorum', type: 'uint8' },
			{ name: 'keyIds', type: 'string[]' },
			{ name: 'addresses', type: 'address[]' },
		],
		[WITNESS_SET_VERSION, 1, [canonical.keyId], [canonical.address]],
	));
}

export function deriveMarketQualityReplayHeadNamespaceIdV1(
	options: DeriveMarketQualityReplayHeadReceiptV1NamespaceIdOptions,
) {
	const checkpointSigner = canonicalCheckpointSigner(options.checkpointSigner);
	return keccak256(encodeAbiParameters(
		[
			{ name: 'version', type: 'string' },
			{ name: 'environmentId', type: 'bytes32' },
			{ name: 'ledgerId', type: 'bytes32' },
			{ name: 'deploymentId', type: 'bytes32' },
			{ name: 'checkpointSignerSetId', type: 'bytes32' },
		],
		[
			NAMESPACE_VERSION,
			bytes32(options.environmentId, 'environmentId'),
			bytes32(options.ledgerId, 'ledgerId'),
			bytes32(options.deploymentId, 'deploymentId'),
			deriveMarketQualityReplayCheckpointV1SignerSetId(checkpointSigner),
		],
	));
}

/** @deprecated Use deriveMarketQualityReplayHeadNamespaceIdV1. */
export const deriveMarketQualityReplayHeadReceiptV1NamespaceId =
	deriveMarketQualityReplayHeadNamespaceIdV1;

function validateMessage(message: MarketQualityReplayHeadReceiptV1Message) {
	const normalized: MarketQualityReplayHeadReceiptV1Message = {
		schemaId: bytes32(message.schemaId, 'schemaId'),
		storeId: bytes32(message.storeId, 'storeId'),
		environmentId: bytes32(message.environmentId, 'environmentId'),
		namespaceId: bytes32(message.namespaceId, 'namespaceId'),
		ledgerId: bytes32(message.ledgerId, 'ledgerId'),
		deploymentId: bytes32(message.deploymentId, 'deploymentId'),
		checkpointSignerSetId: bytes32(message.checkpointSignerSetId, 'checkpointSignerSetId'),
		witnessSetId: bytes32(message.witnessSetId, 'witnessSetId'),
		revision: positiveUint64(message.revision, 'revision'),
		previousReceiptId: bytes32(message.previousReceiptId, 'previousReceiptId', true),
		previousCheckpointId: bytes32(message.previousCheckpointId, 'previousCheckpointId', true),
		checkpointId: bytes32(message.checkpointId, 'checkpointId'),
		checkpointIndex: positiveUint64(message.checkpointIndex, 'checkpointIndex'),
		anchorSequence: positiveUint64(message.anchorSequence, 'anchorSequence'),
		headRecordDigest: bytes32(message.headRecordDigest, 'headRecordDigest'),
		committedAt: positiveUint64(message.committedAt, 'committedAt'),
	};
	if (normalized.schemaId !== RECEIPT_SCHEMA_ID) {
		throw new Error('Replay head receipt schema identity is invalid.');
	}
	if (normalized.revision === 1n) {
		if (normalized.previousReceiptId !== ZERO_BYTES32
			|| normalized.previousCheckpointId !== ZERO_BYTES32) {
			throw new Error('First replay head receipt must use zero predecessor IDs.');
		}
	} else if (normalized.previousReceiptId === ZERO_BYTES32
		|| normalized.previousCheckpointId === ZERO_BYTES32) {
		throw new Error('A successor replay head receipt requires non-zero predecessor IDs.');
	}
	return normalized;
}

function messageToWire(message: MarketQualityReplayHeadReceiptV1Message): MarketQualityReplayHeadReceiptV1WireMessage {
	const normalized = validateMessage(message);
	return {
		schemaId: normalized.schemaId,
		storeId: normalized.storeId,
		environmentId: normalized.environmentId,
		namespaceId: normalized.namespaceId,
		ledgerId: normalized.ledgerId,
		deploymentId: normalized.deploymentId,
		checkpointSignerSetId: normalized.checkpointSignerSetId,
		witnessSetId: normalized.witnessSetId,
		revision: normalized.revision.toString(),
		previousReceiptId: normalized.previousReceiptId,
		previousCheckpointId: normalized.previousCheckpointId,
		checkpointId: normalized.checkpointId,
		checkpointIndex: normalized.checkpointIndex.toString(),
		anchorSequence: normalized.anchorSequence.toString(),
		headRecordDigest: normalized.headRecordDigest,
		committedAt: normalized.committedAt.toString(),
	};
}

function wireToMessage(wire: MarketQualityReplayHeadReceiptV1WireMessage): MarketQualityReplayHeadReceiptV1Message {
	return validateMessage({
		schemaId: wire.schemaId,
		storeId: wire.storeId,
		environmentId: wire.environmentId,
		namespaceId: wire.namespaceId,
		ledgerId: wire.ledgerId,
		deploymentId: wire.deploymentId,
		checkpointSignerSetId: wire.checkpointSignerSetId,
		witnessSetId: wire.witnessSetId,
		revision: decimalUint64(wire.revision, 'revision'),
		previousReceiptId: wire.previousReceiptId,
		previousCheckpointId: wire.previousCheckpointId,
		checkpointId: wire.checkpointId,
		checkpointIndex: decimalUint64(wire.checkpointIndex, 'checkpointIndex'),
		anchorSequence: decimalUint64(wire.anchorSequence, 'anchorSequence'),
		headRecordDigest: wire.headRecordDigest,
		committedAt: decimalUint64(wire.committedAt, 'committedAt'),
	});
}

function checkedWireMessage(value: unknown) {
	const wire = jsonObject(value, 'Replay head receipt message');
	exactKeys(wire, [
		'schemaId', 'storeId', 'environmentId', 'namespaceId', 'ledgerId', 'deploymentId',
		'checkpointSignerSetId', 'witnessSetId', 'revision', 'previousReceiptId',
		'previousCheckpointId', 'checkpointId', 'checkpointIndex', 'anchorSequence',
		'headRecordDigest', 'committedAt',
	], 'Replay head receipt message');
	return messageToWire(wireToMessage({
		schemaId: bytes32(wire.schemaId, 'schemaId'),
		storeId: bytes32(wire.storeId, 'storeId'),
		environmentId: bytes32(wire.environmentId, 'environmentId'),
		namespaceId: bytes32(wire.namespaceId, 'namespaceId'),
		ledgerId: bytes32(wire.ledgerId, 'ledgerId'),
		deploymentId: bytes32(wire.deploymentId, 'deploymentId'),
		checkpointSignerSetId: bytes32(wire.checkpointSignerSetId, 'checkpointSignerSetId'),
		witnessSetId: bytes32(wire.witnessSetId, 'witnessSetId'),
		revision: typeof wire.revision === 'string' ? wire.revision : '',
		previousReceiptId: bytes32(wire.previousReceiptId, 'previousReceiptId', true),
		previousCheckpointId: bytes32(wire.previousCheckpointId, 'previousCheckpointId', true),
		checkpointId: bytes32(wire.checkpointId, 'checkpointId'),
		checkpointIndex: typeof wire.checkpointIndex === 'string' ? wire.checkpointIndex : '',
		anchorSequence: typeof wire.anchorSequence === 'string' ? wire.anchorSequence : '',
		headRecordDigest: bytes32(wire.headRecordDigest, 'headRecordDigest'),
		committedAt: typeof wire.committedAt === 'string' ? wire.committedAt : '',
	}));
}

function fixedTrust(value: unknown): MarketQualityReplayHeadReceiptV1Envelope['trust'] {
	const trust = jsonObject(value, 'Replay head receipt trust');
	exactKeys(trust, ['status', 'provides', 'doesNotProvide'], 'Replay head receipt trust');
	if (!Array.isArray(trust.doesNotProvide)
		|| trust.doesNotProvide.length !== MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_TRUST_LIMITATIONS.length
		|| trust.doesNotProvide.some((entry, index) => entry !== MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_TRUST_LIMITATIONS[index])) {
		throw new Error('Replay head receipt trust limitations are invalid.');
	}
	return {
		status: literal(trust.status, 'single-configured-witness', 'Replay head receipt trust status'),
		provides: literal(
			trust.provides,
			'configured-witness-authentication-of-declared-checkpoint-head',
			'Replay head receipt trust provides',
		),
		doesNotProvide: [...MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_TRUST_LIMITATIONS],
	};
}

function fixedDomain(value: unknown): MarketQualityReplayHeadReceiptV1Envelope['domain'] {
	const domain = jsonObject(value, 'Replay head receipt domain');
	exactKeys(domain, ['name', 'version', 'salt'], 'Replay head receipt domain');
	return {
		name: literal(domain.name, MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_DOMAIN.name, 'Replay head receipt domain name'),
		version: literal(
			domain.version,
			MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_DOMAIN.version,
			'Replay head receipt domain version',
		),
		salt: literal(
			domain.salt,
			MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_DOMAIN.salt,
			'Replay head receipt domain salt',
		),
	};
}

function checkedEnvelope(value: unknown): MarketQualityReplayHeadReceiptV1Envelope {
	const root = jsonObject(value, 'Replay head receipt envelope');
	exactKeys(root, [
		'schemaVersion', 'purpose', 'trust', 'domain', 'message', 'witness', 'receiptId', 'signature',
	], 'Replay head receipt envelope');
	const witness = jsonObject(root.witness, 'Replay head receipt witness');
	exactKeys(witness, ['keyId', 'address', 'algorithm'], 'Replay head receipt witness');
	const envelope: MarketQualityReplayHeadReceiptV1Envelope = {
		schemaVersion: literal(
			root.schemaVersion,
			MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_SCHEMA_VERSION,
			'Replay head receipt schemaVersion',
		),
		purpose: literal(root.purpose, PURPOSE, 'Replay head receipt purpose'),
		trust: fixedTrust(root.trust),
		domain: fixedDomain(root.domain),
		message: checkedWireMessage(root.message),
		witness: {
			keyId: canonicalKeyId(witness.keyId, 'Replay head witness key ID'),
			address: canonicalAddress(witness.address, 'Replay head witness address'),
			algorithm: literal(witness.algorithm, SIGNATURE_ALGORITHM, 'Replay head receipt signature algorithm'),
		},
		receiptId: bytes32(root.receiptId, 'receiptId'),
		signature: signature65(root.signature),
	};
	if (hashMarketQualityReplayHeadReceiptV1(wireToMessage(envelope.message)) !== envelope.receiptId) {
		throw new Error('Replay head receipt ID does not match its EIP-712 message digest.');
	}
	return envelope;
}

function checkpointFields(checkpoint: MarketQualityReplayCheckpointV1Envelope): CheckedCheckpointFields {
	return {
		checkpointId: bytes32(checkpoint.checkpointId, 'checkpoint checkpointId'),
		ledgerId: bytes32(checkpoint.message.ledgerId, 'checkpoint ledgerId'),
		deploymentId: bytes32(checkpoint.message.deploymentId, 'checkpoint deploymentId'),
		signerSetId: bytes32(checkpoint.message.signerSetId, 'checkpoint signerSetId'),
		checkpointIndex: decimalUint64(checkpoint.message.checkpointIndex, 'checkpoint checkpointIndex'),
		anchorSequence: decimalUint64(checkpoint.message.anchorSequence, 'checkpoint anchorSequence'),
		headRecordDigest: bytes32(checkpoint.message.headRecordDigest, 'checkpoint headRecordDigest'),
		previousCheckpointId: bytes32(
			checkpoint.message.previousCheckpointId,
			'checkpoint previousCheckpointId',
			true,
		),
		previousAnchorSequence: decimalUint64(
			checkpoint.message.previousAnchorSequence,
			'checkpoint previousAnchorSequence',
		),
		previousHeadRecordDigest: bytes32(
			checkpoint.message.previousHeadRecordDigest,
			'checkpoint previousHeadRecordDigest',
			true,
		),
	};
}

async function verifiedCheckpointFields(
	checkpoint: MarketQualityReplayCheckpointV1Envelope,
	checkpointSigner: MarketQualityReplayCheckpointV1Signer,
	ledgerId: Hex,
	deploymentId: Hex,
) {
	const verified = await verifyMarketQualityReplayCheckpointV1(
		serializeMarketQualityReplayCheckpointV1(checkpoint),
		{
			keyId: checkpointSigner.keyId,
			address: checkpointSigner.address,
			ledgerId,
			deploymentId,
		},
	);
	return checkpointFields(verified);
}

function assertMessageIdentity(
	message: MarketQualityReplayHeadReceiptV1Message,
	expected: {
		storeId: Hex;
		environmentId: Hex;
		namespaceId: Hex;
		ledgerId: Hex;
		deploymentId: Hex;
		checkpointSigner: MarketQualityReplayCheckpointV1Signer;
		witness: MarketQualityReplayHeadReceiptV1Witness;
	},
) {
	const checkpointSigner = canonicalCheckpointSigner(expected.checkpointSigner);
	const witness = canonicalWitness(expected.witness);
	assertSeparateSigners(checkpointSigner, witness);
	const storeId = bytes32(expected.storeId, 'Expected storeId');
	const environmentId = bytes32(expected.environmentId, 'Expected environmentId');
	const ledgerId = bytes32(expected.ledgerId, 'Expected ledgerId');
	const deploymentId = bytes32(expected.deploymentId, 'Expected deploymentId');
	const derivedNamespaceId = deriveMarketQualityReplayHeadNamespaceIdV1({
		environmentId,
		ledgerId,
		deploymentId,
		checkpointSigner,
	});
	const namespaceId = bytes32(expected.namespaceId, 'Expected namespaceId');
	if (namespaceId !== derivedNamespaceId) {
		throw new Error('Expected replay head namespace ID does not match its deterministic identity derivation.');
	}
	if (message.storeId !== storeId
		|| message.environmentId !== environmentId
		|| message.namespaceId !== namespaceId
		|| message.ledgerId !== ledgerId
		|| message.deploymentId !== deploymentId
		|| message.checkpointSignerSetId !== deriveMarketQualityReplayCheckpointV1SignerSetId(checkpointSigner)
		|| message.witnessSetId !== deriveMarketQualityReplayHeadReceiptV1WitnessSetId(witness)) {
		throw new Error('Replay head receipt identity does not match the externally supplied store, environment, namespace, deployment, or signer identities.');
	}
}

function assertCheckpointBinding(
	message: MarketQualityReplayHeadReceiptV1Message,
	checkpoint: CheckedCheckpointFields,
) {
	if (message.ledgerId !== checkpoint.ledgerId
		|| message.deploymentId !== checkpoint.deploymentId
		|| message.checkpointSignerSetId !== checkpoint.signerSetId
		|| message.checkpointId !== checkpoint.checkpointId
		|| message.checkpointIndex !== checkpoint.checkpointIndex
		|| message.anchorSequence !== checkpoint.anchorSequence
		|| message.headRecordDigest !== checkpoint.headRecordDigest) {
		throw new Error('Replay head receipt does not exactly bind the supplied verified replay checkpoint.');
	}
}

function assertSameReceiptIdentity(
	message: MarketQualityReplayHeadReceiptV1Message,
	previous: MarketQualityReplayHeadReceiptV1Message,
) {
	if (message.storeId !== previous.storeId
		|| message.environmentId !== previous.environmentId
		|| message.namespaceId !== previous.namespaceId
		|| message.ledgerId !== previous.ledgerId
		|| message.deploymentId !== previous.deploymentId
		|| message.checkpointSignerSetId !== previous.checkpointSignerSetId
		|| message.witnessSetId !== previous.witnessSetId) {
		throw new Error('Replay head receipt successor identity does not match its predecessor.');
	}
}

function assertExactSuccessor(
	message: MarketQualityReplayHeadReceiptV1Message,
	previousEnvelope: MarketQualityReplayHeadReceiptV1Envelope,
	checkpoint: CheckedCheckpointFields,
) {
	const previous = wireToMessage(previousEnvelope.message);
	assertSameReceiptIdentity(message, previous);
	if (message.revision !== previous.revision + 1n) {
		throw new Error('Replay head receipt revision must increment its predecessor by one.');
	}
	if (message.committedAt < previous.committedAt) {
		throw new Error('Replay head receipt committedAt must not precede its predecessor.');
	}
	if (message.previousReceiptId !== previousEnvelope.receiptId
		|| message.previousCheckpointId !== previous.checkpointId) {
		throw new Error('Replay head receipt predecessor IDs do not exactly match the supplied predecessor.');
	}
	if (message.checkpointIndex !== previous.checkpointIndex + 1n) {
		throw new Error('Replay head receipt checkpoint index must increment its predecessor by one.');
	}
	if (message.anchorSequence <= previous.anchorSequence) {
		throw new Error('Replay head receipt anchor sequence must strictly increase.');
	}
	if (checkpoint.previousCheckpointId !== previous.checkpointId
		|| checkpoint.previousAnchorSequence !== previous.anchorSequence
		|| checkpoint.previousHeadRecordDigest !== previous.headRecordDigest) {
		throw new Error('Replay checkpoint predecessor fields do not exactly match the prior witnessed receipt.');
	}
}

async function verifyEnvelopeSignature(
	envelope: MarketQualityReplayHeadReceiptV1Envelope,
	expectedWitness: MarketQualityReplayHeadReceiptV1Witness,
) {
	const witness = canonicalWitness(expectedWitness);
	if (envelope.witness.keyId !== witness.keyId
		|| !isAddressEqual(envelope.witness.address, witness.address)) {
		throw new Error('Replay head receipt embedded witness does not match the expected witness.');
	}
	const message = wireToMessage(envelope.message);
	if (message.witnessSetId !== deriveMarketQualityReplayHeadReceiptV1WitnessSetId(witness)) {
		throw new Error('Replay head receipt witness set ID does not match the expected witness.');
	}
	const recovered = getAddress(await recoverTypedDataAddress({
		...marketQualityReplayHeadReceiptV1TypedData(message),
		signature: envelope.signature,
	}));
	if (!isAddressEqual(recovered, witness.address)) {
		throw new Error('Replay head receipt signature does not match the expected witness.');
	}
	return message;
}

export async function buildMarketQualityReplayHeadReceiptV1(
	options: BuildMarketQualityReplayHeadReceiptV1Options,
): Promise<MarketQualityReplayHeadReceiptV1Message> {
	const checkpointSigner = canonicalCheckpointSigner(options.checkpointSigner);
	const witness = canonicalWitness(options.witness);
	assertSeparateSigners(checkpointSigner, witness);
	const storeId = bytes32(options.storeId, 'storeId');
	const environmentId = bytes32(options.environmentId, 'environmentId');
	const ledgerId = bytes32(options.ledgerId, 'ledgerId');
	const deploymentId = bytes32(options.deploymentId, 'deploymentId');
	const namespaceId = deriveMarketQualityReplayHeadNamespaceIdV1({
		environmentId,
		ledgerId,
		deploymentId,
		checkpointSigner,
	});
	const checkpoint = await verifiedCheckpointFields(
		options.checkpoint,
		checkpointSigner,
		ledgerId,
		deploymentId,
	);
	const previousEnvelope = options.previousReceipt === null
		? null
		: checkedEnvelope(options.previousReceipt);
	const previousMessage = previousEnvelope === null
		? null
		: await verifyEnvelopeSignature(previousEnvelope, witness);
	if (previousMessage !== null) {
		assertMessageIdentity(previousMessage, {
			storeId,
			environmentId,
			namespaceId,
			ledgerId,
			deploymentId,
			checkpointSigner,
			witness,
		});
	}
	const message = validateMessage({
		schemaId: RECEIPT_SCHEMA_ID,
		storeId,
		environmentId,
		namespaceId,
		ledgerId,
		deploymentId,
		checkpointSignerSetId: deriveMarketQualityReplayCheckpointV1SignerSetId(checkpointSigner),
		witnessSetId: deriveMarketQualityReplayHeadReceiptV1WitnessSetId(witness),
		revision: previousMessage === null ? 1n : previousMessage.revision + 1n,
		previousReceiptId: previousEnvelope?.receiptId ?? ZERO_BYTES32,
		previousCheckpointId: previousMessage?.checkpointId ?? ZERO_BYTES32,
		checkpointId: checkpoint.checkpointId,
		checkpointIndex: checkpoint.checkpointIndex,
		anchorSequence: checkpoint.anchorSequence,
		headRecordDigest: checkpoint.headRecordDigest,
		committedAt: positiveUint64(options.committedAt, 'committedAt'),
	});
	assertMessageIdentity(message, {
		storeId,
		environmentId,
		namespaceId,
		ledgerId,
		deploymentId,
		checkpointSigner,
		witness,
	});
	assertCheckpointBinding(message, checkpoint);
	if (previousEnvelope !== null) assertExactSuccessor(message, previousEnvelope, checkpoint);
	return message;
}

export function marketQualityReplayHeadReceiptV1TypedData(
	message: MarketQualityReplayHeadReceiptV1Message,
) {
	return {
		domain: MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_DOMAIN,
		types: MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_TYPES,
		primaryType: PRIMARY_TYPE,
		message: validateMessage(message),
	};
}

export function hashMarketQualityReplayHeadReceiptV1(
	message: MarketQualityReplayHeadReceiptV1Message,
) {
	return hashTypedData(marketQualityReplayHeadReceiptV1TypedData(message));
}

export async function signMarketQualityReplayHeadReceiptV1(
	message: MarketQualityReplayHeadReceiptV1Message,
	options: SignMarketQualityReplayHeadReceiptV1Options,
): Promise<MarketQualityReplayHeadReceiptV1Envelope> {
	const witness = canonicalWitness({ keyId: options.keyId, address: options.account.address });
	const checkpointSigner = canonicalCheckpointSigner(options.checkpointSigner);
	assertSeparateSigners(checkpointSigner, witness);
	const normalized = validateMessage(message);
	if (normalized.checkpointSignerSetId !== deriveMarketQualityReplayCheckpointV1SignerSetId(checkpointSigner)) {
		throw new Error('Replay head receipt message is not bound to the supplied replay checkpoint signer.');
	}
	const expectedNamespaceId = deriveMarketQualityReplayHeadNamespaceIdV1({
		environmentId: normalized.environmentId,
		ledgerId: normalized.ledgerId,
		deploymentId: normalized.deploymentId,
		checkpointSigner,
	});
	if (normalized.namespaceId !== expectedNamespaceId) {
		throw new Error('Replay head receipt message namespace does not match its deterministic identity derivation.');
	}
	if (normalized.witnessSetId !== deriveMarketQualityReplayHeadReceiptV1WitnessSetId(witness)) {
		throw new Error('Replay head receipt message is not bound to the supplied dedicated witness.');
	}
	const signature = signature65(await options.account.signTypedData(
		marketQualityReplayHeadReceiptV1TypedData(normalized),
	));
	const envelope: MarketQualityReplayHeadReceiptV1Envelope = {
		schemaVersion: MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_SCHEMA_VERSION,
		purpose: PURPOSE,
		trust: {
			status: 'single-configured-witness',
			provides: 'configured-witness-authentication-of-declared-checkpoint-head',
			doesNotProvide: [...MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_TRUST_LIMITATIONS],
		},
		domain: { ...MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_DOMAIN },
		message: messageToWire(normalized),
		witness: {
			...witness,
			algorithm: SIGNATURE_ALGORITHM,
		},
		receiptId: hashMarketQualityReplayHeadReceiptV1(normalized),
		signature,
	};
	return checkedEnvelope(envelope);
}

export function serializeMarketQualityReplayHeadReceiptV1(
	envelope: MarketQualityReplayHeadReceiptV1Envelope,
) {
	return `${JSON.stringify(checkedEnvelope(envelope), null, 2)}\n`;
}

function exactUtf8(input: MarketQualityReplayHeadReceiptV1Input) {
	if (typeof input === 'string') {
		const bytes = Buffer.from(input, 'utf8');
		if (bytes.byteLength > MAX_MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_BYTES) {
			throw new Error(`Replay head receipt exceeds ${MAX_MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_BYTES} bytes.`);
		}
		if (bytes.toString('utf8') !== input) throw new Error('Replay head receipt is not valid UTF-8 text.');
		return input;
	}
	const bytes = Buffer.from(input);
	if (bytes.byteLength > MAX_MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_BYTES) {
		throw new Error(`Replay head receipt exceeds ${MAX_MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_BYTES} bytes.`);
	}
	const text = bytes.toString('utf8');
	if (!Buffer.from(text, 'utf8').equals(bytes)) {
		throw new Error('Replay head receipt is not valid UTF-8 text.');
	}
	return text;
}

async function authenticateEnvelope(
	envelope: MarketQualityReplayHeadReceiptV1Envelope,
	expectations: MarketQualityReplayHeadReceiptV1AuthenticityExpectations,
) {
	const checkpointSigner = canonicalCheckpointSigner(expectations.checkpointSigner);
	const witness = canonicalWitness(expectations.witness);
	assertSeparateSigners(checkpointSigner, witness);
	const message = await verifyEnvelopeSignature(envelope, witness);
	assertMessageIdentity(message, {
		storeId: expectations.storeId,
		environmentId: expectations.environmentId,
		namespaceId: expectations.namespaceId,
		ledgerId: expectations.ledgerId,
		deploymentId: expectations.deploymentId,
		checkpointSigner,
		witness,
	});
	if (expectations.expectedReceiptId !== undefined
		&& envelope.receiptId !== bytes32(expectations.expectedReceiptId, 'Expected receiptId')) {
		throw new Error('Replay head receipt ID does not match the exact expected receipt ID.');
	}
	return { envelope, message, checkpointSigner, witness };
}

export async function verifyMarketQualityReplayHeadReceiptAuthenticityV1(
	input: MarketQualityReplayHeadReceiptV1Input,
	expectations: MarketQualityReplayHeadReceiptV1AuthenticityExpectations,
) {
	const envelope = parseMarketQualityReplayHeadReceiptV1(input);
	await authenticateEnvelope(envelope, expectations);
	return envelope;
}

export function parseMarketQualityReplayHeadReceiptV1(
	input: MarketQualityReplayHeadReceiptV1Input,
) {
	const text = exactUtf8(input);
	let parsed: unknown;
	try {
		parsed = JSON.parse(text) as unknown;
	} catch {
		throw new Error('Replay head receipt is not valid JSON.');
	}
	const envelope = checkedEnvelope(parsed);
	if (`${JSON.stringify(envelope, null, 2)}\n` !== text) {
		throw new Error(`Replay head receipt does not use ${MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_SERIALIZATION} serialization.`);
	}
	return envelope;
}

export async function verifyMarketQualityReplayHeadReceiptV1(
	input: MarketQualityReplayHeadReceiptV1Input,
	expectations: MarketQualityReplayHeadReceiptV1Expectations,
) {
	const envelope = parseMarketQualityReplayHeadReceiptV1(input);
	const { message, checkpointSigner, witness } = await authenticateEnvelope(envelope, expectations);
	const checkpoint = await verifiedCheckpointFields(
		expectations.checkpoint,
		checkpointSigner,
		bytes32(expectations.ledgerId, 'Expected ledgerId'),
		bytes32(expectations.deploymentId, 'Expected deploymentId'),
	);
	assertCheckpointBinding(message, checkpoint);

	if (expectations.previousReceipt === null) {
		if (message.revision !== 1n
			|| message.previousReceiptId !== ZERO_BYTES32
			|| message.previousCheckpointId !== ZERO_BYTES32) {
			throw new Error('Replay head receipt is not the required bootstrap receipt.');
		}
	} else {
		const previousEnvelope = checkedEnvelope(expectations.previousReceipt);
		await authenticateEnvelope(previousEnvelope, {
			storeId: expectations.storeId,
			environmentId: expectations.environmentId,
			namespaceId: expectations.namespaceId,
			ledgerId: expectations.ledgerId,
			deploymentId: expectations.deploymentId,
			checkpointSigner,
			witness,
		});
		assertExactSuccessor(message, previousEnvelope, checkpoint);
	}
	return envelope;
}
