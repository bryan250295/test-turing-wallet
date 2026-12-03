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
import { MARKET_QUALITY_REPLAY_ANCHOR_RECORD_SCHEMA_VERSION } from './market-quality-replay-anchor';

const UINT64_MAX = (1n << 64n) - 1n;
const ZERO_BYTES32 = `0x${'00'.repeat(32)}` as Hex;
const SECP256K1_N = BigInt('0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141');
const SECP256K1_HALF_N = BigInt('0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0');
const PRIMARY_TYPE = 'ReplayAnchorCheckpoint' as const;
const PURPOSE = 'external-replay-anchor-head-authentication' as const;
const SIGNATURE_ALGORITHM = 'secp256k1-eip712-keccak256-v1' as const;
const SIGNER_SET_VERSION = 'replay-checkpoint-signer-set-v1' as const;

export const MARKET_QUALITY_REPLAY_CHECKPOINT_V1_SCHEMA_VERSION =
	'market-quality-replay-anchor-checkpoint-v1' as const;
export const MARKET_QUALITY_REPLAY_CHECKPOINT_V1_SERIALIZATION =
	'json-utf8-2-space-trailing-lf-v1' as const;

export const MARKET_QUALITY_REPLAY_CHECKPOINT_V1_DOMAIN = Object.freeze({
	name: 'LearningMaterials Replay Anchor Checkpoint',
	version: '1',
	salt: keccak256(stringToHex('market-quality-replay-anchor-checkpoint-v1')),
} as const);

export const MARKET_QUALITY_REPLAY_CHECKPOINT_V1_TYPES = {
	ReplayAnchorCheckpoint: [
		{ name: 'schemaId', type: 'bytes32' },
		{ name: 'ledgerId', type: 'bytes32' },
		{ name: 'deploymentId', type: 'bytes32' },
		{ name: 'anchorSchemaId', type: 'bytes32' },
		{ name: 'signerSetId', type: 'bytes32' },
		{ name: 'checkpointIndex', type: 'uint64' },
		{ name: 'anchorSequence', type: 'uint64' },
		{ name: 'headRecordDigest', type: 'bytes32' },
		{ name: 'previousCheckpointId', type: 'bytes32' },
		{ name: 'previousAnchorSequence', type: 'uint64' },
		{ name: 'previousHeadRecordDigest', type: 'bytes32' },
		{ name: 'signedAt', type: 'uint64' },
	],
} as const;

export const MARKET_QUALITY_REPLAY_CHECKPOINT_V1_TRUST_LIMITATIONS = Object.freeze([
	'trusted-timestamp',
	'source-data-authenticity',
	'database-truth',
	'independent-witness-without-independent-operator',
	'latest-checkpoint-proof-without-external-head-retention',
] as const);

const CHECKPOINT_IDS = Object.freeze({
	schemaId: keccak256(stringToHex(MARKET_QUALITY_REPLAY_CHECKPOINT_V1_SCHEMA_VERSION)),
	anchorSchemaId: keccak256(stringToHex(MARKET_QUALITY_REPLAY_ANCHOR_RECORD_SCHEMA_VERSION)),
});

export interface MarketQualityReplayCheckpointV1Signer {
	keyId: string;
	address: Address;
}

export interface MarketQualityReplayCheckpointV1Message {
	schemaId: Hex;
	ledgerId: Hex;
	deploymentId: Hex;
	anchorSchemaId: Hex;
	signerSetId: Hex;
	checkpointIndex: bigint;
	anchorSequence: bigint;
	headRecordDigest: Hex;
	previousCheckpointId: Hex;
	previousAnchorSequence: bigint;
	previousHeadRecordDigest: Hex;
	signedAt: bigint;
}

interface MarketQualityReplayCheckpointV1WireMessage {
	schemaId: Hex;
	ledgerId: Hex;
	deploymentId: Hex;
	anchorSchemaId: Hex;
	signerSetId: Hex;
	checkpointIndex: string;
	anchorSequence: string;
	headRecordDigest: Hex;
	previousCheckpointId: Hex;
	previousAnchorSequence: string;
	previousHeadRecordDigest: Hex;
	signedAt: string;
}

export interface MarketQualityReplayCheckpointV1Envelope {
	schemaVersion: typeof MARKET_QUALITY_REPLAY_CHECKPOINT_V1_SCHEMA_VERSION;
	purpose: typeof PURPOSE;
	trust: {
		status: 'single-dedicated-signer';
		provides: 'configured-signer-authentication-and-anchor-head-integrity';
		doesNotProvide: [...typeof MARKET_QUALITY_REPLAY_CHECKPOINT_V1_TRUST_LIMITATIONS];
	};
	domain: {
		name: typeof MARKET_QUALITY_REPLAY_CHECKPOINT_V1_DOMAIN.name;
		version: typeof MARKET_QUALITY_REPLAY_CHECKPOINT_V1_DOMAIN.version;
		salt: typeof MARKET_QUALITY_REPLAY_CHECKPOINT_V1_DOMAIN.salt;
	};
	message: MarketQualityReplayCheckpointV1WireMessage;
	signer: {
		keyId: string;
		address: Address;
		algorithm: typeof SIGNATURE_ALGORITHM;
	};
	checkpointId: Hex;
	signature: Hex;
}

export interface BuildMarketQualityReplayCheckpointV1Options {
	ledgerId: Hex;
	deploymentId: Hex;
	anchorSequence: bigint;
	headRecordDigest: Hex;
	signedAt: bigint;
	signer: MarketQualityReplayCheckpointV1Signer;
	previousCheckpoint: MarketQualityReplayCheckpointV1Envelope | null;
}

export interface MarketQualityReplayCheckpointV1Expectations {
	keyId: string;
	address: Address;
	ledgerId: Hex;
	deploymentId: Hex;
	/** undefined skips link checking; null requires genesis; an envelope requires its exact successor. */
	previousCheckpoint?: MarketQualityReplayCheckpointV1Envelope | null;
}

export interface SignMarketQualityReplayCheckpointV1Options {
	keyId: string;
	account: PrivateKeyAccount;
}

export type MarketQualityReplayCheckpointV1Input = string | Uint8Array;

type JsonObject = Record<string, unknown>;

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

function canonicalKeyId(value: unknown) {
	if (typeof value !== 'string') throw new Error('Replay checkpoint signer key ID must be a string.');
	const keyId = value.trim();
	if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/.test(keyId)) {
		throw new Error('Replay checkpoint signer key ID is invalid.');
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
		throw new Error('Replay checkpoint signature must be exactly 65 bytes.');
	}
	const normalized = value.toLowerCase();
	const r = BigInt(`0x${normalized.slice(2, 66)}`);
	const s = BigInt(`0x${normalized.slice(66, 130)}`);
	const recovery = normalized.slice(130, 132);
	if (r === 0n || r >= SECP256K1_N || s === 0n || s > SECP256K1_HALF_N) {
		throw new Error('Replay checkpoint signature must use canonical secp256k1 r and low-s values.');
	}
	if (recovery !== '1b' && recovery !== '1c') {
		throw new Error('Replay checkpoint signature must use canonical Ethereum recovery byte 27 or 28.');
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

function canonicalSigner(signer: MarketQualityReplayCheckpointV1Signer) {
	return {
		keyId: canonicalKeyId(signer.keyId),
		address: canonicalAddress(signer.address, 'Replay checkpoint signer address'),
	};
}

export function deriveMarketQualityReplayCheckpointV1SignerSetId(
	signer: MarketQualityReplayCheckpointV1Signer,
) {
	const canonical = canonicalSigner(signer);
	return keccak256(encodeAbiParameters(
		[
			{ name: 'version', type: 'string' },
			{ name: 'quorum', type: 'uint8' },
			{ name: 'keyIds', type: 'string[]' },
			{ name: 'addresses', type: 'address[]' },
		],
		[SIGNER_SET_VERSION, 1, [canonical.keyId], [canonical.address]],
	));
}

function validateMessage(message: MarketQualityReplayCheckpointV1Message) {
	const normalized: MarketQualityReplayCheckpointV1Message = {
		schemaId: bytes32(message.schemaId, 'schemaId'),
		ledgerId: bytes32(message.ledgerId, 'ledgerId'),
		deploymentId: bytes32(message.deploymentId, 'deploymentId'),
		anchorSchemaId: bytes32(message.anchorSchemaId, 'anchorSchemaId'),
		signerSetId: bytes32(message.signerSetId, 'signerSetId'),
		checkpointIndex: positiveUint64(message.checkpointIndex, 'checkpointIndex'),
		anchorSequence: positiveUint64(message.anchorSequence, 'anchorSequence'),
		headRecordDigest: bytes32(message.headRecordDigest, 'headRecordDigest'),
		previousCheckpointId: bytes32(message.previousCheckpointId, 'previousCheckpointId', true),
		previousAnchorSequence: uint64(message.previousAnchorSequence, 'previousAnchorSequence'),
		previousHeadRecordDigest: bytes32(
			message.previousHeadRecordDigest,
			'previousHeadRecordDigest',
			true,
		),
		signedAt: positiveUint64(message.signedAt, 'signedAt'),
	};
	if (normalized.schemaId !== CHECKPOINT_IDS.schemaId
		|| normalized.anchorSchemaId !== CHECKPOINT_IDS.anchorSchemaId) {
		throw new Error('Replay checkpoint schema identity is invalid.');
	}
	if (normalized.checkpointIndex === 1n) {
		if (normalized.previousCheckpointId !== ZERO_BYTES32
			|| normalized.previousAnchorSequence !== 0n
			|| normalized.previousHeadRecordDigest !== ZERO_BYTES32) {
			throw new Error('First replay checkpoint must use zero predecessor fields.');
		}
	} else {
		if (normalized.previousCheckpointId === ZERO_BYTES32
			|| normalized.previousAnchorSequence === 0n
			|| normalized.previousHeadRecordDigest === ZERO_BYTES32) {
			throw new Error('A successor replay checkpoint requires non-zero predecessor fields.');
		}
		if (normalized.anchorSequence <= normalized.previousAnchorSequence) {
			throw new Error('Replay checkpoint anchor sequence must strictly increase.');
		}
	}
	return normalized;
}

function messageToWire(message: MarketQualityReplayCheckpointV1Message): MarketQualityReplayCheckpointV1WireMessage {
	const normalized = validateMessage(message);
	return {
		schemaId: normalized.schemaId,
		ledgerId: normalized.ledgerId,
		deploymentId: normalized.deploymentId,
		anchorSchemaId: normalized.anchorSchemaId,
		signerSetId: normalized.signerSetId,
		checkpointIndex: normalized.checkpointIndex.toString(),
		anchorSequence: normalized.anchorSequence.toString(),
		headRecordDigest: normalized.headRecordDigest,
		previousCheckpointId: normalized.previousCheckpointId,
		previousAnchorSequence: normalized.previousAnchorSequence.toString(),
		previousHeadRecordDigest: normalized.previousHeadRecordDigest,
		signedAt: normalized.signedAt.toString(),
	};
}

function wireToMessage(wire: MarketQualityReplayCheckpointV1WireMessage): MarketQualityReplayCheckpointV1Message {
	return validateMessage({
		schemaId: wire.schemaId,
		ledgerId: wire.ledgerId,
		deploymentId: wire.deploymentId,
		anchorSchemaId: wire.anchorSchemaId,
		signerSetId: wire.signerSetId,
		checkpointIndex: decimalUint64(wire.checkpointIndex, 'checkpointIndex'),
		anchorSequence: decimalUint64(wire.anchorSequence, 'anchorSequence'),
		headRecordDigest: wire.headRecordDigest,
		previousCheckpointId: wire.previousCheckpointId,
		previousAnchorSequence: decimalUint64(wire.previousAnchorSequence, 'previousAnchorSequence'),
		previousHeadRecordDigest: wire.previousHeadRecordDigest,
		signedAt: decimalUint64(wire.signedAt, 'signedAt'),
	});
}

function checkedWireMessage(value: unknown) {
	const wire = jsonObject(value, 'Replay checkpoint message');
	exactKeys(wire, [
		'schemaId', 'ledgerId', 'deploymentId', 'anchorSchemaId', 'signerSetId',
		'checkpointIndex', 'anchorSequence', 'headRecordDigest', 'previousCheckpointId',
		'previousAnchorSequence', 'previousHeadRecordDigest', 'signedAt',
	], 'Replay checkpoint message');
	return messageToWire(wireToMessage({
		schemaId: bytes32(wire.schemaId, 'schemaId'),
		ledgerId: bytes32(wire.ledgerId, 'ledgerId'),
		deploymentId: bytes32(wire.deploymentId, 'deploymentId'),
		anchorSchemaId: bytes32(wire.anchorSchemaId, 'anchorSchemaId'),
		signerSetId: bytes32(wire.signerSetId, 'signerSetId'),
		checkpointIndex: typeof wire.checkpointIndex === 'string' ? wire.checkpointIndex : '',
		anchorSequence: typeof wire.anchorSequence === 'string' ? wire.anchorSequence : '',
		headRecordDigest: bytes32(wire.headRecordDigest, 'headRecordDigest'),
		previousCheckpointId: bytes32(wire.previousCheckpointId, 'previousCheckpointId', true),
		previousAnchorSequence: typeof wire.previousAnchorSequence === 'string' ? wire.previousAnchorSequence : '',
		previousHeadRecordDigest: bytes32(
			wire.previousHeadRecordDigest,
			'previousHeadRecordDigest',
			true,
		),
		signedAt: typeof wire.signedAt === 'string' ? wire.signedAt : '',
	}));
}

function fixedTrust(value: unknown): MarketQualityReplayCheckpointV1Envelope['trust'] {
	const trust = jsonObject(value, 'Replay checkpoint trust');
	exactKeys(trust, ['status', 'provides', 'doesNotProvide'], 'Replay checkpoint trust');
	if (!Array.isArray(trust.doesNotProvide)
		|| trust.doesNotProvide.length !== MARKET_QUALITY_REPLAY_CHECKPOINT_V1_TRUST_LIMITATIONS.length
		|| trust.doesNotProvide.some((entry, index) => entry !== MARKET_QUALITY_REPLAY_CHECKPOINT_V1_TRUST_LIMITATIONS[index])) {
		throw new Error('Replay checkpoint trust limitations are invalid.');
	}
	return {
		status: literal(trust.status, 'single-dedicated-signer', 'Replay checkpoint trust status'),
		provides: literal(
			trust.provides,
			'configured-signer-authentication-and-anchor-head-integrity',
			'Replay checkpoint trust provides',
		),
		doesNotProvide: [...MARKET_QUALITY_REPLAY_CHECKPOINT_V1_TRUST_LIMITATIONS],
	};
}

function fixedDomain(value: unknown): MarketQualityReplayCheckpointV1Envelope['domain'] {
	const domain = jsonObject(value, 'Replay checkpoint domain');
	exactKeys(domain, ['name', 'version', 'salt'], 'Replay checkpoint domain');
	return {
		name: literal(domain.name, MARKET_QUALITY_REPLAY_CHECKPOINT_V1_DOMAIN.name, 'Replay checkpoint domain name'),
		version: literal(
			domain.version,
			MARKET_QUALITY_REPLAY_CHECKPOINT_V1_DOMAIN.version,
			'Replay checkpoint domain version',
		),
		salt: literal(domain.salt, MARKET_QUALITY_REPLAY_CHECKPOINT_V1_DOMAIN.salt, 'Replay checkpoint domain salt'),
	};
}

function checkedEnvelope(value: unknown): MarketQualityReplayCheckpointV1Envelope {
	const root = jsonObject(value, 'Replay checkpoint envelope');
	exactKeys(root, [
		'schemaVersion', 'purpose', 'trust', 'domain', 'message', 'signer', 'checkpointId', 'signature',
	], 'Replay checkpoint envelope');
	const signer = jsonObject(root.signer, 'Replay checkpoint signer');
	exactKeys(signer, ['keyId', 'address', 'algorithm'], 'Replay checkpoint signer');
	const envelope: MarketQualityReplayCheckpointV1Envelope = {
		schemaVersion: literal(
			root.schemaVersion,
			MARKET_QUALITY_REPLAY_CHECKPOINT_V1_SCHEMA_VERSION,
			'Replay checkpoint schemaVersion',
		),
		purpose: literal(root.purpose, PURPOSE, 'Replay checkpoint purpose'),
		trust: fixedTrust(root.trust),
		domain: fixedDomain(root.domain),
		message: checkedWireMessage(root.message),
		signer: {
			keyId: canonicalKeyId(signer.keyId),
			address: canonicalAddress(signer.address, 'Replay checkpoint signer address'),
			algorithm: literal(signer.algorithm, SIGNATURE_ALGORITHM, 'Replay checkpoint signature algorithm'),
		},
		checkpointId: bytes32(root.checkpointId, 'checkpointId'),
		signature: signature65(root.signature),
	};
	if (hashMarketQualityReplayCheckpointV1(wireToMessage(envelope.message)) !== envelope.checkpointId) {
		throw new Error('Replay checkpoint ID does not match its EIP-712 message digest.');
	}
	return envelope;
}

function assertExactSuccessor(
	message: MarketQualityReplayCheckpointV1Message,
	previous: MarketQualityReplayCheckpointV1Envelope,
) {
	const previousMessage = wireToMessage(previous.message);
	if (message.ledgerId !== previousMessage.ledgerId
		|| message.deploymentId !== previousMessage.deploymentId
		|| message.signerSetId !== previousMessage.signerSetId) {
		throw new Error('Replay checkpoint successor identity does not match its predecessor.');
	}
	if (message.checkpointIndex !== previousMessage.checkpointIndex + 1n) {
		throw new Error('Replay checkpoint index must increment its predecessor by one.');
	}
	if (message.anchorSequence <= previousMessage.anchorSequence) {
		throw new Error('Replay checkpoint anchor sequence must strictly increase.');
	}
	if (message.previousCheckpointId !== previous.checkpointId
		|| message.previousAnchorSequence !== previousMessage.anchorSequence
		|| message.previousHeadRecordDigest !== previousMessage.headRecordDigest) {
		throw new Error('Replay checkpoint predecessor fields do not exactly match the supplied predecessor.');
	}
}

export function buildMarketQualityReplayCheckpointV1(
	options: BuildMarketQualityReplayCheckpointV1Options,
): MarketQualityReplayCheckpointV1Message {
	const signer = canonicalSigner(options.signer);
	const ledgerId = bytes32(options.ledgerId, 'ledgerId');
	const deploymentId = bytes32(options.deploymentId, 'deploymentId');
	const anchorSequence = positiveUint64(options.anchorSequence, 'anchorSequence');
	const headRecordDigest = bytes32(options.headRecordDigest, 'headRecordDigest');
	const signedAt = positiveUint64(options.signedAt, 'signedAt');
	const previous = options.previousCheckpoint === null ? null : checkedEnvelope(options.previousCheckpoint);
	const previousMessage = previous === null ? null : wireToMessage(previous.message);
	const message = validateMessage({
		...CHECKPOINT_IDS,
		ledgerId,
		deploymentId,
		signerSetId: deriveMarketQualityReplayCheckpointV1SignerSetId(signer),
		checkpointIndex: previousMessage === null ? 1n : previousMessage.checkpointIndex + 1n,
		anchorSequence,
		headRecordDigest,
		previousCheckpointId: previous?.checkpointId ?? ZERO_BYTES32,
		previousAnchorSequence: previousMessage?.anchorSequence ?? 0n,
		previousHeadRecordDigest: previousMessage?.headRecordDigest ?? ZERO_BYTES32,
		signedAt,
	});
	if (previous !== null) assertExactSuccessor(message, previous);
	return message;
}

export function marketQualityReplayCheckpointV1TypedData(
	message: MarketQualityReplayCheckpointV1Message,
) {
	return {
		domain: MARKET_QUALITY_REPLAY_CHECKPOINT_V1_DOMAIN,
		types: MARKET_QUALITY_REPLAY_CHECKPOINT_V1_TYPES,
		primaryType: PRIMARY_TYPE,
		message: validateMessage(message),
	};
}

export function hashMarketQualityReplayCheckpointV1(
	message: MarketQualityReplayCheckpointV1Message,
) {
	return hashTypedData(marketQualityReplayCheckpointV1TypedData(message));
}

export async function signMarketQualityReplayCheckpointV1(
	message: MarketQualityReplayCheckpointV1Message,
	options: SignMarketQualityReplayCheckpointV1Options,
): Promise<MarketQualityReplayCheckpointV1Envelope> {
	const signer = canonicalSigner({ keyId: options.keyId, address: options.account.address });
	const normalized = validateMessage(message);
	if (normalized.signerSetId !== deriveMarketQualityReplayCheckpointV1SignerSetId(signer)) {
		throw new Error('Replay checkpoint message is not bound to the supplied dedicated signer.');
	}
	const typedData = marketQualityReplayCheckpointV1TypedData(normalized);
	const signature = signature65(await options.account.signTypedData(typedData));
	const envelope: MarketQualityReplayCheckpointV1Envelope = {
		schemaVersion: MARKET_QUALITY_REPLAY_CHECKPOINT_V1_SCHEMA_VERSION,
		purpose: PURPOSE,
		trust: {
			status: 'single-dedicated-signer',
			provides: 'configured-signer-authentication-and-anchor-head-integrity',
			doesNotProvide: [...MARKET_QUALITY_REPLAY_CHECKPOINT_V1_TRUST_LIMITATIONS],
		},
		domain: { ...MARKET_QUALITY_REPLAY_CHECKPOINT_V1_DOMAIN },
		message: messageToWire(normalized),
		signer: {
			...signer,
			algorithm: SIGNATURE_ALGORITHM,
		},
		checkpointId: hashMarketQualityReplayCheckpointV1(normalized),
		signature,
	};
	return checkedEnvelope(envelope);
}

export function serializeMarketQualityReplayCheckpointV1(
	envelope: MarketQualityReplayCheckpointV1Envelope,
) {
	return `${JSON.stringify(checkedEnvelope(envelope), null, 2)}\n`;
}

function exactUtf8(input: MarketQualityReplayCheckpointV1Input) {
	if (typeof input === 'string') {
		const bytes = Buffer.from(input, 'utf8');
		if (bytes.toString('utf8') !== input) throw new Error('Replay checkpoint is not valid UTF-8 text.');
		return input;
	}
	const bytes = Buffer.from(input);
	const text = bytes.toString('utf8');
	if (!Buffer.from(text, 'utf8').equals(bytes)) throw new Error('Replay checkpoint is not valid UTF-8 text.');
	return text;
}

export function parseMarketQualityReplayCheckpointV1(
	input: MarketQualityReplayCheckpointV1Input,
) {
	const text = exactUtf8(input);
	let parsed: unknown;
	try {
		parsed = JSON.parse(text) as unknown;
	} catch {
		throw new Error('Replay checkpoint is not valid JSON.');
	}
	const envelope = checkedEnvelope(parsed);
	if (`${JSON.stringify(envelope, null, 2)}\n` !== text) {
		throw new Error(`Replay checkpoint does not use ${MARKET_QUALITY_REPLAY_CHECKPOINT_V1_SERIALIZATION} serialization.`);
	}
	return envelope;
}

async function verifyEnvelopeSignature(
	envelope: MarketQualityReplayCheckpointV1Envelope,
	expected: MarketQualityReplayCheckpointV1Signer,
) {
	const signer = canonicalSigner(expected);
	if (envelope.signer.keyId !== signer.keyId || !isAddressEqual(envelope.signer.address, signer.address)) {
		throw new Error('Replay checkpoint embedded signer does not match the expected dedicated signer.');
	}
	const expectedSignerSetId = deriveMarketQualityReplayCheckpointV1SignerSetId(signer);
	const message = wireToMessage(envelope.message);
	if (message.signerSetId !== expectedSignerSetId) {
		throw new Error('Replay checkpoint signer set ID does not match the expected dedicated signer.');
	}
	const recovered = getAddress(await recoverTypedDataAddress({
		...marketQualityReplayCheckpointV1TypedData(message),
		signature: envelope.signature,
	}));
	if (!isAddressEqual(recovered, signer.address)) {
		throw new Error('Replay checkpoint signature does not match the expected dedicated signer.');
	}
	return message;
}

export async function verifyMarketQualityReplayCheckpointV1(
	input: MarketQualityReplayCheckpointV1Input,
	expectations: MarketQualityReplayCheckpointV1Expectations,
) {
	const envelope = parseMarketQualityReplayCheckpointV1(input);
	const expectedLedgerId = bytes32(expectations.ledgerId, 'Expected ledgerId');
	const expectedDeploymentId = bytes32(expectations.deploymentId, 'Expected deploymentId');
	const expectedSigner = canonicalSigner({ keyId: expectations.keyId, address: expectations.address });
	const message = await verifyEnvelopeSignature(envelope, expectedSigner);
	if (message.ledgerId !== expectedLedgerId) {
		throw new Error('Replay checkpoint ledger ID does not match the expected ledger.');
	}
	if (message.deploymentId !== expectedDeploymentId) {
		throw new Error('Replay checkpoint deployment ID does not match the expected deployment.');
	}

	if (expectations.previousCheckpoint === null) {
		if (message.checkpointIndex !== 1n
			|| message.previousCheckpointId !== ZERO_BYTES32
			|| message.previousAnchorSequence !== 0n
			|| message.previousHeadRecordDigest !== ZERO_BYTES32) {
			throw new Error('Replay checkpoint is not the required genesis checkpoint.');
		}
	} else if (expectations.previousCheckpoint !== undefined) {
		const previous = checkedEnvelope(expectations.previousCheckpoint);
		const previousMessage = await verifyEnvelopeSignature(previous, expectedSigner);
		if (previousMessage.ledgerId !== expectedLedgerId
			|| previousMessage.deploymentId !== expectedDeploymentId) {
			throw new Error('Replay checkpoint predecessor does not match the expected ledger and deployment.');
		}
		assertExactSuccessor(message, previous);
	}
	return envelope;
}
