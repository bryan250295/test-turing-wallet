import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { MARKET_LEARNING_ROUND_POLICY, MARKET_QUALITY_POLICY } from '../../../shared/src/config/market';
import {
	buildMarketQualityReplayArtifactManifest,
	serializeMarketQualityReplayArtifactManifest,
} from './market-quality-replay-artifact';
import {
	MARKET_QUALITY_REPLAY_ANCHOR_RECORD_DIGEST_DOMAIN,
	MARKET_QUALITY_REPLAY_ANCHOR_RECORD_SCHEMA_VERSION,
	MARKET_QUALITY_REPLAY_ANCHOR_TRUST_LIMITATIONS,
	buildMarketQualityReplayAnchorRecord,
	serializeMarketQualityReplayAnchorRecord,
	verifyMarketQualityReplayAnchorRecord,
	verifyMarketQualityReplayAnchorRecordBundle,
	type MarketQualityReplayAnchorRecord,
} from './market-quality-replay-anchor';
import { replayMarketQualityV2 } from './market-quality-replay-v2';

function emptyReplayArtifact(fingerprintCharacter = '1') {
	return `${JSON.stringify({
		schemaVersion: 'market-quality-replay-cli-v2',
		purpose: 'historical-replay-evidence',
		activation: {
			activePolicyVersion: MARKET_QUALITY_POLICY.version,
			activePolicyChanged: false,
			replayOnly: true,
			automaticThresholdSelection: false,
		},
		coverage: {
			retainedInput: 'no-input',
			evaluation: 'no-input',
		},
		scan: {
			source: {
				storage: 'market_learning_rounds',
				pair: MARKET_LEARNING_ROUND_POLICY.pair,
				snapshotSchemaVersion: MARKET_LEARNING_ROUND_POLICY.schemaVersion,
				formulaVersion: MARKET_LEARNING_ROUND_POLICY.formulaVersion,
				qualityPolicyVersion: MARKET_QUALITY_POLICY.version,
			},
			order: 'roundId-ascending',
			consistency: 'postgres-repeatable-read-read-only-snapshot',
			deterministicScope: 'transaction-snapshot-and-observed-input-only',
			batchLimit: 500,
			maxRounds: 10,
			boundary: {
				mode: 'captured-latest-eligible',
				requestedRoundId: null,
				firstRoundIdAtStart: null,
				throughRoundId: null,
				inclusive: true,
				eligibleRoundCountAtStart: 0,
				roundIdsAboveBoundaryExcluded: true,
				retentionPruneIsolation: true,
			},
			scannedRounds: 0,
			firstRoundId: null,
			lastRoundId: null,
			truncated: false,
			inputFingerprint: {
				algorithm: 'sha256',
				canonicalization: 'recursive-key-sorted-json-lines-v1',
				scope: 'evaluator-source-boundary-and-ordered-scanned-records',
				value: fingerprintCharacter.repeat(64),
			},
		},
		replay: replayMarketQualityV2([]),
	}, null, 2)}\n`;
}

function replayBundle(fingerprintCharacter = '1') {
	const artifact = emptyReplayArtifact(fingerprintCharacter);
	const manifest = buildMarketQualityReplayArtifactManifest(artifact);
	const manifestJson = serializeMarketQualityReplayArtifactManifest(manifest);
	return { artifact, manifest, manifestJson };
}

function buildFirstRecord(fingerprintCharacter = '1') {
	const bundle = replayBundle(fingerprintCharacter);
	const record = buildMarketQualityReplayAnchorRecord({
		artifactInput: bundle.artifact,
		manifestInput: bundle.manifestJson,
		sequence: 1,
		previousRecordDigest: null,
		recordedAt: '2026-12-03T08:09:10.123Z',
	});
	return { ...bundle, record };
}

function canonicalJson(value: unknown): string {
	if (value === null || typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
	if (typeof value === 'number') return JSON.stringify(value);
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
	const object = value as Record<string, unknown>;
	return `{${Object.keys(object).sort().map((key) => (
		`${JSON.stringify(key)}:${canonicalJson(object[key])}`
	)).join(',')}}`;
}

function serialized(value: unknown) {
	return `${JSON.stringify(value, null, 2)}\n`;
}

function resign(record: MarketQualityReplayAnchorRecord) {
	const clone = structuredClone(record) as MarketQualityReplayAnchorRecord & Record<string, unknown>;
	const { recordDigest: _ignored, ...payload } = clone;
	clone.recordDigest.value = createHash('sha256')
		.update(MARKET_QUALITY_REPLAY_ANCHOR_RECORD_DIGEST_DOMAIN, 'utf8')
		.update(canonicalJson(payload), 'utf8')
		.digest('hex');
	return clone;
}

test('builds a deterministic domain-separated same-host record over an exact verified bundle', () => {
	const { artifact, manifest, manifestJson, record } = buildFirstRecord();
	const repeated = buildMarketQualityReplayAnchorRecord({
		artifactInput: Buffer.from(artifact),
		manifestInput: Buffer.from(manifestJson),
		sequence: 1,
		previousRecordDigest: null,
		recordedAt: '2026-12-03T08:09:10.123Z',
	});
	assert.deepEqual(repeated, record);
	assert.equal(record.schemaVersion, MARKET_QUALITY_REPLAY_ANCHOR_RECORD_SCHEMA_VERSION);
	assert.equal(record.sequence, 1);
	assert.equal(record.previousRecordDigest, null);
	assert.equal(record.recordedAt, '2026-12-03T08:09:10.123Z');
	assert.deepEqual(record.trust, {
		status: 'unsigned-same-host',
		provides: 'retained-chain-order-and-middle-tamper-evidence',
		doesNotProvide: [...MARKET_QUALITY_REPLAY_ANCHOR_TRUST_LIMITATIONS],
	});
	assert.equal(record.replayBundle.artifact.hash.value, manifest.artifact.hash.value);
	assert.equal(record.replayBundle.artifact.byteLength, Buffer.byteLength(artifact));
	assert.equal(record.replayBundle.manifest.schemaVersion, manifest.schemaVersion);
	assert.equal(
		record.replayBundle.manifest.hash.value,
		createHash('sha256').update(Buffer.from(manifestJson)).digest('hex'),
	);
	assert.equal(record.replayBundle.manifest.byteLength, Buffer.byteLength(manifestJson));
	assert.equal(record.replayBundle.inputFingerprint.value, '1'.repeat(64));
	assert.equal(record.replayBundle.throughRoundId, null);

	const { recordDigest: _ignored, ...payload } = record;
	assert.equal(
		record.recordDigest.value,
		createHash('sha256')
			.update(MARKET_QUALITY_REPLAY_ANCHOR_RECORD_DIGEST_DOMAIN, 'utf8')
			.update(canonicalJson(payload), 'utf8')
			.digest('hex'),
	);
	assert.deepEqual(Object.keys(record.replayBundle), [
		'artifact', 'manifest', 'inputFingerprint', 'throughRoundId',
	]);
	const text = JSON.stringify(record);
	for (const forbidden of ['privateKey', 'password', 'databaseUrl', 'snapshot', '/private/tmp/']) {
		assert.equal(text.includes(forbidden), false);
	}
});

test('build verifies the replay pair before validating chain metadata', () => {
	const { manifestJson } = replayBundle();
	assert.throws(() => buildMarketQualityReplayAnchorRecord({
		artifactInput: '{}\n',
		manifestInput: manifestJson,
		sequence: 0,
		previousRecordDigest: null,
		recordedAt: 'not-a-time',
	}), (error: unknown) => {
		assert.ok(error instanceof Error);
		assert.match(error.message, /^Replay artifact /);
		assert.doesNotMatch(error.message, /sequence|recordedAt/);
		return true;
	});
});

test('enforces a canonical timestamp and the genesis/previous-digest relationship', () => {
	const { artifact, manifestJson, record } = buildFirstRecord();
	for (const recordedAt of [
		'2026-12-03T08:09:10Z',
		'2026-12-03T08:09:10.123456Z',
		'2026-12-03T16:09:10.123+08:00',
		'2026-02-30T08:09:10.123Z',
	]) {
		assert.throws(() => buildMarketQualityReplayAnchorRecord({
			artifactInput: artifact,
			manifestInput: manifestJson,
			sequence: 1,
			previousRecordDigest: null,
			recordedAt,
		}), /canonical UTC timestamp/);
	}
	for (const sequence of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
		assert.throws(() => buildMarketQualityReplayAnchorRecord({
			artifactInput: artifact,
			manifestInput: manifestJson,
			sequence,
			previousRecordDigest: null,
			recordedAt: '2026-12-03T08:09:10.123Z',
		}), /sequence/);
	}
	assert.throws(() => buildMarketQualityReplayAnchorRecord({
		artifactInput: artifact,
		manifestInput: manifestJson,
		sequence: 1,
		previousRecordDigest: record.recordDigest.value,
		recordedAt: '2026-12-03T08:09:11.123Z',
	}), /Only anchor sequence 1/);
	assert.throws(() => buildMarketQualityReplayAnchorRecord({
		artifactInput: artifact,
		manifestInput: manifestJson,
		sequence: 2,
		previousRecordDigest: null,
		recordedAt: '2026-12-03T08:09:11.123Z',
	}), /Only anchor sequence 1/);

	const second = buildMarketQualityReplayAnchorRecord({
		artifactInput: artifact,
		manifestInput: manifestJson,
		sequence: 2,
		previousRecordDigest: record.recordDigest.value,
		recordedAt: '2026-12-03T08:09:11.123Z',
	});
	assert.equal(second.previousRecordDigest, record.recordDigest.value);
});

test('serializes and verifies only the strict canonical UTF-8 record form', () => {
	const { record } = buildFirstRecord();
	const canonical = serializeMarketQualityReplayAnchorRecord(record);
	assert.equal(canonical, serialized(record));
	assert.deepEqual(verifyMarketQualityReplayAnchorRecord(canonical), record);
	assert.deepEqual(verifyMarketQualityReplayAnchorRecord(Buffer.from(canonical)), record);

	assert.throws(() => verifyMarketQualityReplayAnchorRecord(JSON.stringify(record)), /serialization/);
	const { purpose, ...remaining } = record;
	assert.throws(
		() => verifyMarketQualityReplayAnchorRecord(serialized({ purpose, ...remaining })),
		/serialization/,
	);
	assert.throws(
		() => verifyMarketQualityReplayAnchorRecord(Buffer.from([0xc3, 0x28])),
		/valid UTF-8/,
	);
	assert.throws(() => verifyMarketQualityReplayAnchorRecord('{'), /valid JSON/);
});

test('rejects a changed digest and semantically invalid records even when independently re-digested', () => {
	const { record } = buildFirstRecord();
	const digestTamper = structuredClone(record);
	const originalDigest = digestTamper.recordDigest.value;
	assert.ok(originalDigest !== 'f'.repeat(64));
	digestTamper.recordDigest.value = 'f'.repeat(64);
	assert.throws(() => verifyMarketQualityReplayAnchorRecord(serialized(digestTamper)), /digest does not match/);

	const invalidRecords: Array<[MarketQualityReplayAnchorRecord, RegExp]> = [];
	const timestamp = structuredClone(record);
	timestamp.recordedAt = '2026-12-03T08:09:10Z';
	invalidRecords.push([resign(timestamp), /canonical UTC timestamp/]);
	const roundId = structuredClone(record);
	roundId.replayBundle.throughRoundId = '01';
	invalidRecords.push([resign(roundId), /throughRoundId/]);
	const previous = structuredClone(record);
	previous.previousRecordDigest = 'a'.repeat(64);
	invalidRecords.push([resign(previous), /Only anchor sequence 1/]);
	const limitations = structuredClone(record);
	limitations.trust.doesNotProvide.reverse();
	invalidRecords.push([resign(limitations), /trust limitations/]);
	const schema = structuredClone(record) as unknown as {
		replayBundle: { manifest: { schemaVersion: string } };
	};
	schema.replayBundle.manifest.schemaVersion = 'future-manifest';
	invalidRecords.push([resign(schema as unknown as MarketQualityReplayAnchorRecord), /manifest schemaVersion/]);

	for (const [invalid, expected] of invalidRecords) {
		assert.throws(() => verifyMarketQualityReplayAnchorRecord(serialized(invalid)), expected);
	}

	const extra = structuredClone(record) as MarketQualityReplayAnchorRecord & { secret?: string };
	extra.secret = 'must-not-be-accepted';
	assert.throws(() => verifyMarketQualityReplayAnchorRecord(serialized(resign(extra))), /invalid fields/);
});

test('bundle verification binds the exact artifact and exact manifest bytes', () => {
	const first = buildFirstRecord('1');
	const recordJson = serializeMarketQualityReplayAnchorRecord(first.record);
	assert.deepEqual(
		verifyMarketQualityReplayAnchorRecordBundle(recordJson, first.manifestJson, first.artifact),
		first.record,
	);

	const second = replayBundle('2');
	assert.throws(
		() => verifyMarketQualityReplayAnchorRecordBundle(recordJson, second.manifestJson, second.artifact),
		/does not match the supplied replay artifact and manifest bytes/,
	);

	const alteredRecord = structuredClone(first.record);
	alteredRecord.replayBundle.manifest.hash.value = 'e'.repeat(64);
	const independentlyValidRecord = resign(alteredRecord);
	assert.deepEqual(
		verifyMarketQualityReplayAnchorRecord(serialized(independentlyValidRecord)),
		independentlyValidRecord,
	);
	assert.throws(
		() => verifyMarketQualityReplayAnchorRecordBundle(
			serialized(independentlyValidRecord),
			first.manifestJson,
			first.artifact,
		),
		/does not match the supplied replay artifact and manifest bytes/,
	);

	assert.throws(
		() => verifyMarketQualityReplayAnchorRecordBundle(
			recordJson,
			first.manifestJson,
			`${first.artifact} `,
		),
		/Replay artifact/,
	);
});
