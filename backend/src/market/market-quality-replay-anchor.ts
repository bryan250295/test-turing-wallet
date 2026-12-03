import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
	MARKET_QUALITY_REPLAY_ARTIFACT_MANIFEST_SCHEMA_VERSION,
	type MarketQualityReplayArtifactInput,
	type MarketQualityReplayArtifactManifest,
	verifyMarketQualityReplayArtifact,
} from './market-quality-replay-artifact';

export const MARKET_QUALITY_REPLAY_ANCHOR_RECORD_SCHEMA_VERSION =
	'market-quality-replay-local-anchor-record-v1' as const;
export const MARKET_QUALITY_REPLAY_ANCHOR_RECORD_SERIALIZATION =
	'json-utf8-2-space-trailing-lf-v1' as const;
export const MARKET_QUALITY_REPLAY_ANCHOR_RECORD_DIGEST_CANONICALIZATION =
	'domain-separated-recursive-key-sorted-json-v1' as const;
export const MARKET_QUALITY_REPLAY_ANCHOR_RECORD_DIGEST_DOMAIN =
	`${MARKET_QUALITY_REPLAY_ANCHOR_RECORD_SCHEMA_VERSION}\0` as const;

export const MARKET_QUALITY_REPLAY_ANCHOR_TRUST_LIMITATIONS = Object.freeze([
	'origin-authentication',
	'independent-witness',
	'trusted-timestamp',
	'tail-truncation-detection-without-external-head',
	'same-authority-full-replacement-resistance',
] as const);

const SHA256_HEX = /^[0-9a-f]{64}$/;
const POSITIVE_DECIMAL = /^[1-9]\d*$/;
const CANONICAL_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const MAX_POSTGRES_BIGINT = 9_223_372_036_854_775_807n;

export type MarketQualityReplayAnchorRecordInput = string | Uint8Array;

export interface MarketQualityReplayAnchorBundle {
	artifact: {
		hash: {
			algorithm: 'sha256';
			value: string;
		};
		byteLength: number;
	};
	manifest: {
		schemaVersion: typeof MARKET_QUALITY_REPLAY_ARTIFACT_MANIFEST_SCHEMA_VERSION;
		hash: {
			algorithm: 'sha256';
			value: string;
		};
		byteLength: number;
	};
	inputFingerprint: {
		algorithm: 'sha256';
		value: string;
	};
	throughRoundId: string | null;
}

export interface MarketQualityReplayAnchorRecordPayload {
	schemaVersion: typeof MARKET_QUALITY_REPLAY_ANCHOR_RECORD_SCHEMA_VERSION;
	purpose: 'local-append-only-replay-evidence-anchor';
	trust: {
		status: 'unsigned-same-host';
		provides: 'retained-chain-order-and-middle-tamper-evidence';
		doesNotProvide: [...typeof MARKET_QUALITY_REPLAY_ANCHOR_TRUST_LIMITATIONS];
	};
	sequence: number;
	previousRecordDigest: string | null;
	recordedAt: string;
	replayBundle: MarketQualityReplayAnchorBundle;
}

export interface MarketQualityReplayAnchorRecord extends MarketQualityReplayAnchorRecordPayload {
	recordDigest: {
		algorithm: 'sha256';
		canonicalization: typeof MARKET_QUALITY_REPLAY_ANCHOR_RECORD_DIGEST_CANONICALIZATION;
		value: string;
	};
}

export interface BuildMarketQualityReplayAnchorRecordOptions {
	artifactInput: MarketQualityReplayArtifactInput;
	manifestInput: MarketQualityReplayArtifactInput;
	sequence: number;
	previousRecordDigest: string | null;
	recordedAt: string;
}

type JsonObject = Record<string, unknown>;

function exactUtf8(input: MarketQualityReplayAnchorRecordInput, label: string) {
	if (typeof input === 'string') {
		const bytes = Buffer.from(input, 'utf8');
		if (bytes.toString('utf8') !== input) throw new Error(`${label} is not valid UTF-8 text.`);
		return { bytes, text: input };
	}
	const bytes = Buffer.from(input);
	const text = bytes.toString('utf8');
	if (!Buffer.from(text, 'utf8').equals(bytes)) throw new Error(`${label} is not valid UTF-8 text.`);
	return { bytes, text };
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

function safeInteger(value: unknown, minimum: number, label: string) {
	if (!Number.isSafeInteger(value) || (value as number) < minimum || Object.is(value, -0)) {
		throw new Error(`${label} must be a canonical safe integer greater than or equal to ${minimum}.`);
	}
	return value as number;
}

function sha256Hex(value: unknown, label: string) {
	if (typeof value !== 'string' || !SHA256_HEX.test(value)) {
		throw new Error(`${label} must be a lowercase SHA-256 hex digest.`);
	}
	return value;
}

function canonicalRoundId(value: unknown, label: string) {
	if (value === null) return null;
	if (typeof value !== 'string' || value.length > 19 || !POSITIVE_DECIMAL.test(value)
		|| BigInt(value) > MAX_POSTGRES_BIGINT) {
		throw new Error(`${label} must be null or a canonical positive PostgreSQL BIGINT decimal string.`);
	}
	return value;
}

function canonicalTimestamp(value: unknown, label: string) {
	if (typeof value !== 'string' || !CANONICAL_TIMESTAMP.test(value)) {
		throw new Error(`${label} must be a canonical UTC timestamp with millisecond precision.`);
	}
	const milliseconds = Date.parse(value);
	if (!Number.isSafeInteger(milliseconds) || milliseconds < 0 || new Date(milliseconds).toISOString() !== value) {
		throw new Error(`${label} must be a canonical UTC timestamp with millisecond precision.`);
	}
	return value;
}

function canonicalJson(value: unknown): string {
	if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
	if (typeof value === 'number') {
		if (!Number.isFinite(value) || !Number.isSafeInteger(value) || Object.is(value, -0)) {
			throw new Error('Anchor digest input contains a non-canonical number.');
		}
		return JSON.stringify(value);
	}
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
	if (typeof value === 'object') {
		return `{${Object.keys(value as JsonObject).sort().map((key) => {
			const nested = (value as JsonObject)[key];
			if (nested === undefined) throw new Error('Anchor digest input contains an undefined value.');
			return `${JSON.stringify(key)}:${canonicalJson(nested)}`;
		}).join(',')}}`;
	}
	throw new Error('Anchor digest input contains an unsupported value.');
}

function digestPayload(payload: MarketQualityReplayAnchorRecordPayload) {
	return createHash('sha256')
		.update(MARKET_QUALITY_REPLAY_ANCHOR_RECORD_DIGEST_DOMAIN, 'utf8')
		.update(canonicalJson(payload), 'utf8')
		.digest('hex');
}

function checkedTrust(value: unknown): MarketQualityReplayAnchorRecordPayload['trust'] {
	const trust = jsonObject(value, 'Anchor record trust');
	exactKeys(trust, ['status', 'provides', 'doesNotProvide'], 'Anchor record trust');
	const limitations = trust.doesNotProvide;
	if (!Array.isArray(limitations)
		|| !isDeepStrictEqual(limitations, [...MARKET_QUALITY_REPLAY_ANCHOR_TRUST_LIMITATIONS])) {
		throw new Error('Anchor record trust limitations are invalid.');
	}
	return {
		status: literal(trust.status, 'unsigned-same-host', 'Anchor record trust status'),
		provides: literal(
			trust.provides,
			'retained-chain-order-and-middle-tamper-evidence',
			'Anchor record trust provides',
		),
		doesNotProvide: [...MARKET_QUALITY_REPLAY_ANCHOR_TRUST_LIMITATIONS],
	};
}

function checkedReplayBundle(value: unknown): MarketQualityReplayAnchorBundle {
	const replayBundle = jsonObject(value, 'Anchor record replayBundle');
	exactKeys(
		replayBundle,
		['artifact', 'manifest', 'inputFingerprint', 'throughRoundId'],
		'Anchor record replayBundle',
	);

	const artifact = jsonObject(replayBundle.artifact, 'Anchor record artifact evidence');
	exactKeys(artifact, ['hash', 'byteLength'], 'Anchor record artifact evidence');
	const artifactHash = jsonObject(artifact.hash, 'Anchor record artifact hash');
	exactKeys(artifactHash, ['algorithm', 'value'], 'Anchor record artifact hash');
	const manifest = jsonObject(replayBundle.manifest, 'Anchor record manifest evidence');
	exactKeys(
		manifest,
		['schemaVersion', 'hash', 'byteLength'],
		'Anchor record manifest evidence',
	);
	const manifestHash = jsonObject(manifest.hash, 'Anchor record manifest hash');
	exactKeys(manifestHash, ['algorithm', 'value'], 'Anchor record manifest hash');
	const inputFingerprint = jsonObject(
		replayBundle.inputFingerprint,
		'Anchor record input fingerprint',
	);
	exactKeys(inputFingerprint, ['algorithm', 'value'], 'Anchor record input fingerprint');

	return {
		artifact: {
			hash: {
				algorithm: literal(artifactHash.algorithm, 'sha256', 'Anchor record artifact algorithm'),
				value: sha256Hex(artifactHash.value, 'Anchor record artifact digest'),
			},
			byteLength: safeInteger(artifact.byteLength, 1, 'Anchor record artifact byteLength'),
		},
		manifest: {
			schemaVersion: literal(
				manifest.schemaVersion,
				MARKET_QUALITY_REPLAY_ARTIFACT_MANIFEST_SCHEMA_VERSION,
				'Anchor record manifest schemaVersion',
			),
			hash: {
				algorithm: literal(manifestHash.algorithm, 'sha256', 'Anchor record manifest algorithm'),
				value: sha256Hex(manifestHash.value, 'Anchor record manifest digest'),
			},
			byteLength: safeInteger(manifest.byteLength, 1, 'Anchor record manifest byteLength'),
		},
		inputFingerprint: {
			algorithm: literal(
				inputFingerprint.algorithm,
				'sha256',
				'Anchor record input fingerprint algorithm',
			),
			value: sha256Hex(inputFingerprint.value, 'Anchor record input fingerprint digest'),
		},
		throughRoundId: canonicalRoundId(replayBundle.throughRoundId, 'Anchor record throughRoundId'),
	};
}

function checkedPayload(value: JsonObject): MarketQualityReplayAnchorRecordPayload {
	const sequence = safeInteger(value.sequence, 1, 'Anchor record sequence');
	const previousValue = value.previousRecordDigest === null
		? null
		: sha256Hex(value.previousRecordDigest, 'Anchor record previous digest');
	if ((sequence === 1) !== (previousValue === null)) {
		throw new Error('Only anchor sequence 1 may have a null previous digest.');
	}

	return {
		schemaVersion: literal(
			value.schemaVersion,
			MARKET_QUALITY_REPLAY_ANCHOR_RECORD_SCHEMA_VERSION,
			'Anchor record schemaVersion',
		),
		purpose: literal(
			value.purpose,
			'local-append-only-replay-evidence-anchor',
			'Anchor record purpose',
		),
		trust: checkedTrust(value.trust),
		sequence,
		previousRecordDigest: previousValue,
		recordedAt: canonicalTimestamp(value.recordedAt, 'Anchor record recordedAt'),
		replayBundle: checkedReplayBundle(value.replayBundle),
	};
}

function checkedRecord(value: unknown): MarketQualityReplayAnchorRecord {
	const root = jsonObject(value, 'Anchor record');
	exactKeys(root, [
		'schemaVersion', 'purpose', 'trust', 'sequence', 'previousRecordDigest',
		'recordedAt', 'replayBundle', 'recordDigest',
	], 'Anchor record');
	const payload = checkedPayload(root);
	const recordDigest = jsonObject(root.recordDigest, 'Anchor record recordDigest');
	exactKeys(recordDigest, ['algorithm', 'canonicalization', 'value'], 'Anchor record recordDigest');
	const digest = sha256Hex(recordDigest.value, 'Anchor record digest');
	if (digest !== digestPayload(payload)) throw new Error('Anchor record digest does not match its payload.');
	return {
		...payload,
		recordDigest: {
			algorithm: literal(recordDigest.algorithm, 'sha256', 'Anchor record digest algorithm'),
			canonicalization: literal(
				recordDigest.canonicalization,
				MARKET_QUALITY_REPLAY_ANCHOR_RECORD_DIGEST_CANONICALIZATION,
				'Anchor record digest canonicalization',
			),
			value: digest,
		},
	};
}

function canonicalRecordJson(record: MarketQualityReplayAnchorRecord) {
	return `${JSON.stringify(record, null, 2)}\n`;
}

function replayBundleFromVerifiedInputs(
	manifest: MarketQualityReplayArtifactManifest,
	manifestInput: MarketQualityReplayArtifactInput,
): MarketQualityReplayAnchorBundle {
	const manifestBytes = exactUtf8(manifestInput, 'Replay artifact manifest').bytes;
	return {
		artifact: {
			hash: {
				algorithm: manifest.artifact.hash.algorithm,
				value: manifest.artifact.hash.value,
			},
			byteLength: manifest.artifact.byteLength,
		},
		manifest: {
			schemaVersion: manifest.schemaVersion,
			hash: {
				algorithm: 'sha256',
				value: createHash('sha256').update(manifestBytes).digest('hex'),
			},
			byteLength: manifestBytes.byteLength,
		},
		inputFingerprint: {
			algorithm: manifest.inputFingerprint.algorithm,
			value: manifest.inputFingerprint.value,
		},
		throughRoundId: manifest.scan.boundary.throughRoundId,
	};
}

/**
 * Build one unsigned same-host chain record after verifying the exact replay
 * artifact / detached-manifest pair. No path, raw snapshot or secret is copied.
 */
export function buildMarketQualityReplayAnchorRecord(
	options: BuildMarketQualityReplayAnchorRecordOptions,
): MarketQualityReplayAnchorRecord {
	// Bundle verification is deliberately first: invalid evidence must fail before
	// sequence or timestamp handling can make an anchor-like object.
	const manifest = verifyMarketQualityReplayArtifact(options.manifestInput, options.artifactInput);
	const payload = checkedPayload({
		schemaVersion: MARKET_QUALITY_REPLAY_ANCHOR_RECORD_SCHEMA_VERSION,
		purpose: 'local-append-only-replay-evidence-anchor',
		trust: {
			status: 'unsigned-same-host',
			provides: 'retained-chain-order-and-middle-tamper-evidence',
			doesNotProvide: [...MARKET_QUALITY_REPLAY_ANCHOR_TRUST_LIMITATIONS],
		},
		sequence: options.sequence,
		previousRecordDigest: options.previousRecordDigest,
		recordedAt: options.recordedAt,
		replayBundle: replayBundleFromVerifiedInputs(manifest, options.manifestInput),
	});
	return {
		...payload,
		recordDigest: {
			algorithm: 'sha256',
			canonicalization: MARKET_QUALITY_REPLAY_ANCHOR_RECORD_DIGEST_CANONICALIZATION,
			value: digestPayload(payload),
		},
	};
}

/** Serialize one strictly validated record with the repository JSON convention. */
export function serializeMarketQualityReplayAnchorRecord(record: MarketQualityReplayAnchorRecord) {
	return canonicalRecordJson(checkedRecord(record));
}

/** Verify canonical UTF-8 JSON, the exact schema and the domain-separated digest. */
export function verifyMarketQualityReplayAnchorRecord(
	recordInput: MarketQualityReplayAnchorRecordInput,
) {
	const input = exactUtf8(recordInput, 'Anchor record');
	let parsed: unknown;
	try {
		parsed = JSON.parse(input.text) as unknown;
	} catch {
		throw new Error('Anchor record is not valid JSON.');
	}
	const record = checkedRecord(parsed);
	if (canonicalRecordJson(record) !== input.text) {
		throw new Error(`Anchor record does not use ${MARKET_QUALITY_REPLAY_ANCHOR_RECORD_SERIALIZATION} serialization.`);
	}
	return record;
}

/**
 * Verify both the record and the supplied replay bundle, then require the
 * record's evidence summary to match those exact bytes.
 */
export function verifyMarketQualityReplayAnchorRecordBundle(
	recordInput: MarketQualityReplayAnchorRecordInput,
	manifestInput: MarketQualityReplayArtifactInput,
	artifactInput: MarketQualityReplayArtifactInput,
) {
	const manifest = verifyMarketQualityReplayArtifact(manifestInput, artifactInput);
	const record = verifyMarketQualityReplayAnchorRecord(recordInput);
	const expectedReplayBundle = replayBundleFromVerifiedInputs(manifest, manifestInput);
	if (!isDeepStrictEqual(record.replayBundle, expectedReplayBundle)) {
		throw new Error('Anchor record does not match the supplied replay artifact and manifest bytes.');
	}
	return record;
}
