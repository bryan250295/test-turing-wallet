import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

export const MARKET_QUALITY_REPLAY_ARTIFACT_MANIFEST_SCHEMA_VERSION =
	'market-quality-replay-artifact-manifest-v1' as const;
export const MARKET_QUALITY_REPLAY_CLI_ARTIFACT_SCHEMA_VERSION =
	'market-quality-replay-cli-v2' as const;
export const MARKET_QUALITY_REPLAY_INPUT_FINGERPRINT_VERSION =
	'market-quality-replay-input-v1' as const;

/**
 * Historical identity of manifest-v1's evaluator.
 *
 * These literals intentionally do not import the application's mutable current
 * policy. A future learning-v3 or active-policy change must introduce a new
 * manifest schema instead of making archived v1 artifact pairs unverifiable.
 */
export const MARKET_QUALITY_REPLAY_MANIFEST_V1_EVALUATOR = Object.freeze({
	cliSchemaVersion: MARKET_QUALITY_REPLAY_CLI_ARTIFACT_SCHEMA_VERSION,
	coreSchemaVersion: 'market-quality-replay-v2',
	inputFingerprintVersion: MARKET_QUALITY_REPLAY_INPUT_FINGERPRINT_VERSION,
	activePolicyVersion: 'learning-v1',
	replayPolicyVersion: 'learning-fixed-point-v2',
	sourceSnapshotSchemaVersion: 'learning-round-v1',
	formulaVersion: 'weighted-midpoint-50-40-10-v1',
	qualityPolicyVersion: 'learning-v1',
	pair: 'TBC/USD',
} as const);

const MANIFEST_V1_SOURCE_KEYS = Object.freeze([
	'hyperliquid-tbc-usdc',
	'lbank-tbc-usdt',
	'mexc-tbc-usdt',
	'kraken-usdc-usdt',
	'kraken-usdt-usd',
] as const);
const MANIFEST_V1_REJECTION_CODES = Object.freeze([
	'unavailable',
	'stale-source',
	'future-timestamp',
	'receipt-lag',
	'observation-skew',
	'wide-spread',
	'tbc-deviation',
	'stablecoin-depeg',
] as const);
const MANIFEST_V1_UNAVAILABLE_REASONS = Object.freeze([
	'invalid-evaluation-time',
	'invalid-source-catalog',
	'candidate-adaptation-failed',
	'fixed-point-assessment-failed',
	'invalid-v1-result',
	'stored-v1-integrity-mismatch',
] as const);
const MANIFEST_V1_METRICS = Object.freeze({
	'hyperliquid-tbc-usdc': Object.freeze([
		'sourceAgeMs', 'receiptLagMs', 'observationSkewMs', 'spreadBps', 'deviationFromMedianBps',
	] as const),
	'lbank-tbc-usdt': Object.freeze([
		'sourceAgeMs', 'receiptLagMs', 'observationSkewMs', 'spreadBps', 'deviationFromMedianBps',
	] as const),
	'mexc-tbc-usdt': Object.freeze([
		'sourceAgeMs', 'receiptLagMs', 'observationSkewMs', 'spreadBps', 'deviationFromMedianBps',
	] as const),
	'kraken-usdc-usdt': Object.freeze([
		'sourceAgeMs', 'receiptLagMs', 'spreadBps', 'stablecoinPegDeviationBps',
	] as const),
	'kraken-usdt-usd': Object.freeze([
		'sourceAgeMs', 'receiptLagMs', 'spreadBps', 'stablecoinPegDeviationBps',
	] as const),
} as const);

/** Historical scan limits encoded by manifest-v1; do not import mutable CLI defaults here. */
const MANIFEST_V1_SCAN_LIMITS = Object.freeze({
	batchLimit: 500,
	minimumMaxRounds: 1,
	maximumMaxRounds: 43_200,
} as const);

const REPLAY_ARTIFACT_SERIALIZATION = 'json-utf8-2-space-trailing-lf-v1' as const;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const POSITIVE_DECIMAL = /^[1-9]\d*$/;
const MAX_POSTGRES_BIGINT = 9_223_372_036_854_775_807n;
const CANONICAL_INTEGER = /^-?(?:0|[1-9]\d*)$/;
const CANONICAL_FIXED_12 = /^(?:0|[1-9]\d*)\.\d{12}$/;

type ManifestV1SourceKey = typeof MANIFEST_V1_SOURCE_KEYS[number];
type ManifestV1RejectionCode = typeof MANIFEST_V1_REJECTION_CODES[number];
type ManifestV1UnavailableReason = typeof MANIFEST_V1_UNAVAILABLE_REASONS[number];

export type MarketQualityReplayArtifactInput = string | Uint8Array;

export interface MarketQualityReplayArtifactManifest {
	schemaVersion: typeof MARKET_QUALITY_REPLAY_ARTIFACT_MANIFEST_SCHEMA_VERSION;
	purpose: 'detached-replay-artifact-integrity-manifest';
	authenticity: {
		status: 'unsigned';
		provides: 'artifact-integrity';
		doesNotProvide: 'origin-authentication-or-external-commitment';
	};
	artifact: {
		mediaType: 'application/json';
		encoding: 'utf-8';
		serialization: typeof REPLAY_ARTIFACT_SERIALIZATION;
		hash: {
			algorithm: 'sha256';
			value: string;
		};
		byteLength: number;
	};
	evaluator: {
		cliSchemaVersion: typeof MARKET_QUALITY_REPLAY_MANIFEST_V1_EVALUATOR.cliSchemaVersion;
		coreSchemaVersion: typeof MARKET_QUALITY_REPLAY_MANIFEST_V1_EVALUATOR.coreSchemaVersion;
		inputFingerprintVersion: typeof MARKET_QUALITY_REPLAY_MANIFEST_V1_EVALUATOR.inputFingerprintVersion;
		activePolicyVersion: typeof MARKET_QUALITY_REPLAY_MANIFEST_V1_EVALUATOR.activePolicyVersion;
		replayPolicyVersion: typeof MARKET_QUALITY_REPLAY_MANIFEST_V1_EVALUATOR.replayPolicyVersion;
		sourceSnapshotSchemaVersion: typeof MARKET_QUALITY_REPLAY_MANIFEST_V1_EVALUATOR.sourceSnapshotSchemaVersion;
		formulaVersion: typeof MARKET_QUALITY_REPLAY_MANIFEST_V1_EVALUATOR.formulaVersion;
		qualityPolicyVersion: typeof MARKET_QUALITY_REPLAY_MANIFEST_V1_EVALUATOR.qualityPolicyVersion;
	};
	inputFingerprint: {
		algorithm: 'sha256';
		canonicalization: 'recursive-key-sorted-json-lines-v1';
		scope: 'evaluator-source-boundary-and-ordered-scanned-records';
		value: string;
	};
	activation: {
		activePolicyVersion: typeof MARKET_QUALITY_REPLAY_MANIFEST_V1_EVALUATOR.activePolicyVersion;
		activePolicyChanged: false;
		replayOnly: true;
		automaticThresholdSelection: false;
	};
	coverage: {
		retainedInput: 'no-input' | 'complete-boundary' | 'truncated-prefix';
		evaluation: 'no-input' | 'complete' | 'has-unavailable-rounds';
	};
	scan: {
		sourceStorage: 'market_learning_rounds';
		pair: typeof MARKET_QUALITY_REPLAY_MANIFEST_V1_EVALUATOR.pair;
		order: 'roundId-ascending';
		consistency:
			| 'fixed-upper-bound-best-effort-live-read'
			| 'postgres-repeatable-read-read-only-snapshot';
		deterministicScope:
			| 'fixed-boundary-and-observed-input-only'
			| 'transaction-snapshot-and-observed-input-only';
		batchLimit: number;
		maxRounds: number;
		boundary: {
			mode: 'captured-latest-eligible' | 'explicit-eligible-round';
			requestedRoundId: string | null;
			firstRoundIdAtStart: string | null;
			throughRoundId: string | null;
			inclusive: true;
			eligibleRoundCountAtStart: number;
			roundIdsAboveBoundaryExcluded: true;
			retentionPruneIsolation: boolean;
		};
		scannedRounds: number;
		firstRoundId: string | null;
		lastRoundId: string | null;
		truncated: boolean;
	};
	replayTotals: {
		inputRounds: number;
		evaluatedRounds: number;
		matchedRounds: number;
		mismatchedRounds: number;
		acceptanceMismatchRounds: number;
		rejectionCodeOnlyMismatchRounds: number;
		adapterUnavailableRounds: number;
		storedV1IntegrityUnavailableRounds: number;
		otherUnavailableRounds: number;
	};
}

type JsonObject = Record<string, unknown>;

function exactUtf8(input: MarketQualityReplayArtifactInput, label: string) {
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

function literal<T extends string | boolean>(value: unknown, expected: T, label: string): T {
	if (value !== expected) throw new Error(`${label} must be ${JSON.stringify(expected)}.`);
	return expected;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], label: string): T {
	if (typeof value !== 'string' || !allowed.includes(value as T)) {
		throw new Error(`${label} has an unsupported value.`);
	}
	return value as T;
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

function roundId(value: unknown, nullable: boolean, label: string) {
	if (nullable && value === null) return null;
	if (typeof value !== 'string' || value.length > 19 || !POSITIVE_DECIMAL.test(value)
		|| BigInt(value) > MAX_POSTGRES_BIGINT) {
		throw new Error(`${label} must be ${nullable ? 'null or ' : ''}a canonical positive decimal string.`);
	}
	return value;
}

function sourceKey(value: unknown, nullable: boolean, label: string): ManifestV1SourceKey | null {
	if (nullable && value === null) return null;
	if (typeof value !== 'string' || !MANIFEST_V1_SOURCE_KEYS.includes(value as ManifestV1SourceKey)) {
		throw new Error(`${label} must identify a manifest-v1 source${nullable ? ' or be null' : ''}.`);
	}
	return value as ManifestV1SourceKey;
}

function canonicalTimestamp(value: unknown, allowInvalid: boolean, label: string) {
	if (typeof value !== 'string' || value.length > (allowInvalid ? 1_024 : 40)) {
		throw new Error(`${label} must be a bounded timestamp string.`);
	}
	if (allowInvalid) return value;
	if (value.length === 0) throw new Error(`${label} must be a canonical timestamp.`);
	const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})\.(\d{3,9})Z$/.exec(value);
	if (!match) throw new Error(`${label} must be a canonical timestamp.`);
	const normalized = `${match[1]}.${match[2]!.slice(0, 3)}Z`;
	const milliseconds = Date.parse(normalized);
	if (!Number.isSafeInteger(milliseconds) || milliseconds < 0 || new Date(milliseconds).toISOString() !== normalized) {
		throw new Error(`${label} must be a canonical timestamp.`);
	}
	return value;
}

function rejectionCodes(value: unknown, label: string): ManifestV1RejectionCode[] {
	if (!Array.isArray(value)) throw new Error(`${label} must be an array.`);
	const result: ManifestV1RejectionCode[] = [];
	let previousIndex = -1;
	for (const code of value) {
		const index = MANIFEST_V1_REJECTION_CODES.indexOf(code as ManifestV1RejectionCode);
		if (index < 0 || index <= previousIndex) {
			throw new Error(`${label} must contain unique manifest-v1 codes in canonical order.`);
		}
		result.push(code as ManifestV1RejectionCode);
		previousIndex = index;
	}
	return result;
}

function roundWithinScan(id: string, scan: MarketQualityReplayArtifactManifest['scan'], label: string) {
	if (scan.firstRoundId === null || scan.lastRoundId === null
		|| BigInt(id) < BigInt(scan.firstRoundId) || BigInt(id) > BigInt(scan.lastRoundId)) {
		throw new Error(`${label} is outside the scanned replay interval.`);
	}
}

function strictlyAscendingRoundIds(ids: readonly string[], label: string) {
	for (let index = 1; index < ids.length; index += 1) {
		if (BigInt(ids[index]!) <= BigInt(ids[index - 1]!)) {
			throw new Error(`${label} round IDs must be unique and strictly ascending.`);
		}
	}
}

function unavailableReason(value: unknown, label: string): ManifestV1UnavailableReason {
	if (typeof value !== 'string'
		|| !MANIFEST_V1_UNAVAILABLE_REASONS.includes(value as ManifestV1UnavailableReason)) {
		throw new Error(`${label} has an unsupported value.`);
	}
	return value as ManifestV1UnavailableReason;
}

function parseJson(text: string, label: string) {
	try {
		return JSON.parse(text) as unknown;
	} catch {
		throw new Error(`${label} is not valid JSON.`);
	}
}

function validateCanonicalJson(text: string, parsed: unknown, label: string) {
	if (`${JSON.stringify(parsed, null, 2)}\n` !== text) {
		throw new Error(`${label} does not use ${REPLAY_ARTIFACT_SERIALIZATION} serialization.`);
	}
}

interface ParsedReplayArtifact {
	activation: MarketQualityReplayArtifactManifest['activation'];
	coverage: MarketQualityReplayArtifactManifest['coverage'];
	scan: MarketQualityReplayArtifactManifest['scan'];
	inputFingerprint: MarketQualityReplayArtifactManifest['inputFingerprint'];
	evaluator: MarketQualityReplayArtifactManifest['evaluator'];
	replayTotals: MarketQualityReplayArtifactManifest['replayTotals'];
}

function parseReplayArtifact(text: string, validatePayload = true): ParsedReplayArtifact {
	const parsed = parseJson(text, 'Replay artifact');
	validateCanonicalJson(text, parsed, 'Replay artifact');
	const root = jsonObject(parsed, 'Replay artifact');
	exactKeys(root, ['schemaVersion', 'purpose', 'activation', 'coverage', 'scan', 'replay'], 'Replay artifact');
	literal(root.schemaVersion, MARKET_QUALITY_REPLAY_CLI_ARTIFACT_SCHEMA_VERSION, 'Replay artifact schemaVersion');
	literal(root.purpose, 'historical-replay-evidence', 'Replay artifact purpose');

	const activationObject = jsonObject(root.activation, 'Replay artifact activation');
	exactKeys(
		activationObject,
		['activePolicyVersion', 'activePolicyChanged', 'replayOnly', 'automaticThresholdSelection'],
		'Replay artifact activation',
	);
	const activation: MarketQualityReplayArtifactManifest['activation'] = {
		activePolicyVersion: literal(
			activationObject.activePolicyVersion,
			MARKET_QUALITY_REPLAY_MANIFEST_V1_EVALUATOR.activePolicyVersion,
			'Replay artifact activation activePolicyVersion',
		),
		activePolicyChanged: literal(
			activationObject.activePolicyChanged,
			false,
			'Replay artifact activation activePolicyChanged',
		),
		replayOnly: literal(activationObject.replayOnly, true, 'Replay artifact activation replayOnly'),
		automaticThresholdSelection: literal(
			activationObject.automaticThresholdSelection,
			false,
			'Replay artifact activation automaticThresholdSelection',
		),
	};

	const coverageObject = jsonObject(root.coverage, 'Replay artifact coverage');
	exactKeys(coverageObject, ['retainedInput', 'evaluation'], 'Replay artifact coverage');
	const coverage: MarketQualityReplayArtifactManifest['coverage'] = {
		retainedInput: oneOf(
			coverageObject.retainedInput,
			['no-input', 'complete-boundary', 'truncated-prefix'] as const,
			'Replay artifact retained-input coverage',
		),
		evaluation: oneOf(
			coverageObject.evaluation,
			['no-input', 'complete', 'has-unavailable-rounds'] as const,
			'Replay artifact evaluation coverage',
		),
	};

	const scanObject = jsonObject(root.scan, 'Replay artifact scan');
	exactKeys(scanObject, [
		'source', 'order', 'consistency', 'deterministicScope', 'batchLimit', 'maxRounds', 'boundary',
		'scannedRounds', 'firstRoundId', 'lastRoundId', 'truncated', 'inputFingerprint',
	], 'Replay artifact scan');
	const sourceObject = jsonObject(scanObject.source, 'Replay artifact scan source');
	exactKeys(
		sourceObject,
		['storage', 'pair', 'snapshotSchemaVersion', 'formulaVersion', 'qualityPolicyVersion'],
		'Replay artifact scan source',
	);
	const sourceStorage = literal(sourceObject.storage, 'market_learning_rounds', 'Replay artifact source storage');
	const pair = literal(sourceObject.pair, MARKET_QUALITY_REPLAY_MANIFEST_V1_EVALUATOR.pair, 'Replay artifact pair');
	const sourceSnapshotSchemaVersion = literal(
		sourceObject.snapshotSchemaVersion,
		MARKET_QUALITY_REPLAY_MANIFEST_V1_EVALUATOR.sourceSnapshotSchemaVersion,
		'Replay artifact source snapshotSchemaVersion',
	);
	const formulaVersion = literal(
		sourceObject.formulaVersion,
		MARKET_QUALITY_REPLAY_MANIFEST_V1_EVALUATOR.formulaVersion,
		'Replay artifact source formulaVersion',
	);
	const qualityPolicyVersion = literal(
		sourceObject.qualityPolicyVersion,
		MARKET_QUALITY_REPLAY_MANIFEST_V1_EVALUATOR.qualityPolicyVersion,
		'Replay artifact source qualityPolicyVersion',
	);

	const consistency = oneOf(scanObject.consistency, [
		'fixed-upper-bound-best-effort-live-read',
		'postgres-repeatable-read-read-only-snapshot',
	] as const, 'Replay artifact scan consistency');
	const deterministicScope = oneOf(scanObject.deterministicScope, [
		'fixed-boundary-and-observed-input-only',
		'transaction-snapshot-and-observed-input-only',
	] as const, 'Replay artifact deterministic scope');
	const expectedScope = consistency === 'postgres-repeatable-read-read-only-snapshot'
		? 'transaction-snapshot-and-observed-input-only'
		: 'fixed-boundary-and-observed-input-only';
	if (deterministicScope !== expectedScope) {
		throw new Error('Replay artifact consistency and deterministic scope do not match.');
	}

	const boundaryObject = jsonObject(scanObject.boundary, 'Replay artifact scan boundary');
	exactKeys(boundaryObject, [
		'mode', 'requestedRoundId', 'firstRoundIdAtStart', 'throughRoundId', 'inclusive',
		'eligibleRoundCountAtStart', 'roundIdsAboveBoundaryExcluded', 'retentionPruneIsolation',
	], 'Replay artifact scan boundary');
	const mode = oneOf(
		boundaryObject.mode,
		['captured-latest-eligible', 'explicit-eligible-round'] as const,
		'Replay artifact boundary mode',
	);
	const requestedRoundId = roundId(boundaryObject.requestedRoundId, true, 'Replay artifact requested round ID');
	const firstRoundIdAtStart = roundId(boundaryObject.firstRoundIdAtStart, true, 'Replay artifact first boundary round ID');
	const throughRoundId = roundId(boundaryObject.throughRoundId, true, 'Replay artifact through round ID');
	const eligibleRoundCountAtStart = safeInteger(
		boundaryObject.eligibleRoundCountAtStart,
		0,
		'Replay artifact eligible boundary count',
	);
	const retentionPruneIsolation = boundaryObject.retentionPruneIsolation;
	if (typeof retentionPruneIsolation !== 'boolean') {
		throw new Error('Replay artifact retentionPruneIsolation must be boolean.');
	}
	if (retentionPruneIsolation !== (consistency === 'postgres-repeatable-read-read-only-snapshot')) {
		throw new Error('Replay artifact consistency and retention isolation do not match.');
	}
	if (mode === 'captured-latest-eligible' && requestedRoundId !== null) {
		throw new Error('Captured replay boundary must not contain a requested round ID.');
	}
	if (mode === 'explicit-eligible-round' && (requestedRoundId === null || requestedRoundId !== throughRoundId)) {
		throw new Error('Explicit replay boundary must identify its through round ID.');
	}
	const boundary: MarketQualityReplayArtifactManifest['scan']['boundary'] = {
		mode,
		requestedRoundId,
		firstRoundIdAtStart,
		throughRoundId,
		inclusive: literal(boundaryObject.inclusive, true, 'Replay artifact boundary inclusive flag'),
		eligibleRoundCountAtStart,
		roundIdsAboveBoundaryExcluded: literal(
			boundaryObject.roundIdsAboveBoundaryExcluded,
			true,
			'Replay artifact boundary exclusion flag',
		),
		retentionPruneIsolation,
	};

	const inputFingerprintObject = jsonObject(scanObject.inputFingerprint, 'Replay artifact input fingerprint');
	exactKeys(
		inputFingerprintObject,
		['algorithm', 'canonicalization', 'scope', 'value'],
		'Replay artifact input fingerprint',
	);
	const inputFingerprint: MarketQualityReplayArtifactManifest['inputFingerprint'] = {
		algorithm: literal(inputFingerprintObject.algorithm, 'sha256', 'Replay artifact input fingerprint algorithm'),
		canonicalization: literal(
			inputFingerprintObject.canonicalization,
			'recursive-key-sorted-json-lines-v1',
			'Replay artifact input fingerprint canonicalization',
		),
		scope: literal(
			inputFingerprintObject.scope,
			'evaluator-source-boundary-and-ordered-scanned-records',
			'Replay artifact input fingerprint scope',
		),
		value: sha256Hex(inputFingerprintObject.value, 'Replay artifact input fingerprint value'),
	};

	const batchLimit = safeInteger(scanObject.batchLimit, 1, 'Replay artifact batchLimit');
	if (batchLimit !== MANIFEST_V1_SCAN_LIMITS.batchLimit) {
		throw new Error(`Replay artifact batchLimit must be ${MANIFEST_V1_SCAN_LIMITS.batchLimit} for manifest-v1.`);
	}
	const maxRounds = safeInteger(scanObject.maxRounds, 1, 'Replay artifact maxRounds');
	if (maxRounds < MANIFEST_V1_SCAN_LIMITS.minimumMaxRounds
		|| maxRounds > MANIFEST_V1_SCAN_LIMITS.maximumMaxRounds) {
		throw new Error(
			`Replay artifact maxRounds must be between ${MANIFEST_V1_SCAN_LIMITS.minimumMaxRounds} and ${MANIFEST_V1_SCAN_LIMITS.maximumMaxRounds} for manifest-v1.`,
		);
	}

	const scan: MarketQualityReplayArtifactManifest['scan'] = {
		sourceStorage,
		pair,
		order: literal(scanObject.order, 'roundId-ascending', 'Replay artifact scan order'),
		consistency,
		deterministicScope,
		batchLimit,
		maxRounds,
		boundary,
		scannedRounds: safeInteger(scanObject.scannedRounds, 0, 'Replay artifact scannedRounds'),
		firstRoundId: roundId(scanObject.firstRoundId, true, 'Replay artifact first scanned round ID'),
		lastRoundId: roundId(scanObject.lastRoundId, true, 'Replay artifact last scanned round ID'),
		truncated: typeof scanObject.truncated === 'boolean'
			? scanObject.truncated
			: (() => { throw new Error('Replay artifact truncated must be boolean.'); })(),
	};

	const replayObject = jsonObject(root.replay, 'Replay artifact replay');
	exactKeys(replayObject, [
		'schemaVersion', 'mode', 'activePolicyVersion', 'replayPolicyVersion', 'evaluationTimeBasis',
		'comparisonBasis', 'thresholdSelection', 'metricEvidence', 'totals', 'unavailableRounds',
		'transitions', 'metrics', 'rounds',
	], 'Replay artifact replay');
	const coreSchemaVersion = literal(
		replayObject.schemaVersion,
		MARKET_QUALITY_REPLAY_MANIFEST_V1_EVALUATOR.coreSchemaVersion,
		'Replay artifact replay schemaVersion',
	);
	literal(replayObject.mode, 'read-only-shadow', 'Replay artifact replay mode');
	const activePolicyVersion = literal(
		replayObject.activePolicyVersion,
		MARKET_QUALITY_REPLAY_MANIFEST_V1_EVALUATOR.activePolicyVersion,
		'Replay artifact replay activePolicyVersion',
	);
	const replayPolicyVersion = literal(
		replayObject.replayPolicyVersion,
		MARKET_QUALITY_REPLAY_MANIFEST_V1_EVALUATOR.replayPolicyVersion,
		'Replay artifact replay replayPolicyVersion',
	);
	literal(replayObject.evaluationTimeBasis, 'snapshot.generatedAt', 'Replay artifact evaluationTimeBasis');
	literal(
		replayObject.comparisonBasis,
		'recomputed-v1-vs-recomputed-v2-after-stored-v1-integrity-check',
		'Replay artifact comparisonBasis',
	);
	literal(replayObject.thresholdSelection, 'none', 'Replay artifact thresholdSelection');
	const metricEvidence = jsonObject(replayObject.metricEvidence, 'Replay artifact metric evidence');
	exactKeys(metricEvidence, ['basis', 'interpretation', 'limitations'], 'Replay artifact metric evidence');
	literal(metricEvidence.basis, 'recomputed-v2-post-gate', 'Replay artifact metric evidence basis');
	literal(metricEvidence.interpretation, 'descriptive-replay-evidence', 'Replay artifact metric evidence interpretation');
	const limitations = metricEvidence.limitations;
	const expectedLimitations = [
		'unavailable-source-values-are-censored',
		'derived-metrics-are-conditionally-observed',
		'future-lead-distribution-is-not-summarized',
		'replay-unavailable-rounds-are-separated-from-source-missing-values',
	];
	if (!Array.isArray(limitations) || !isDeepStrictEqual(limitations, expectedLimitations)) {
		throw new Error('Replay artifact metric evidence limitations are invalid.');
	}
	for (const field of ['unavailableRounds', 'transitions', 'metrics', 'rounds'] as const) {
		if (!Array.isArray(replayObject[field])) throw new Error(`Replay artifact ${field} must be an array.`);
	}

	const totalsObject = jsonObject(replayObject.totals, 'Replay artifact replay totals');
	const totalKeys = [
		'inputRounds', 'evaluatedRounds', 'matchedRounds', 'mismatchedRounds',
		'acceptanceMismatchRounds', 'rejectionCodeOnlyMismatchRounds', 'adapterUnavailableRounds',
		'storedV1IntegrityUnavailableRounds', 'otherUnavailableRounds',
	] as const;
	exactKeys(totalsObject, totalKeys, 'Replay artifact replay totals');
	const replayTotals = Object.fromEntries(totalKeys.map((key) => [
		key,
		safeInteger(totalsObject[key], 0, `Replay artifact total ${key}`),
	])) as unknown as MarketQualityReplayArtifactManifest['replayTotals'];

	validateReplaySummary(scan, coverage, replayTotals);
	if (validatePayload) validateReplayPayload(replayObject, scan, replayTotals);
	return {
		activation,
		coverage,
		scan,
		inputFingerprint,
		evaluator: {
			cliSchemaVersion: MARKET_QUALITY_REPLAY_CLI_ARTIFACT_SCHEMA_VERSION,
			coreSchemaVersion,
			inputFingerprintVersion: MARKET_QUALITY_REPLAY_INPUT_FINGERPRINT_VERSION,
			activePolicyVersion,
			replayPolicyVersion,
			sourceSnapshotSchemaVersion,
			formulaVersion,
			qualityPolicyVersion,
		},
		replayTotals,
	};
}

function validateReplaySummary(
	scan: MarketQualityReplayArtifactManifest['scan'],
	coverage: MarketQualityReplayArtifactManifest['coverage'],
	totals: MarketQualityReplayArtifactManifest['replayTotals'],
) {
	const unavailable = totals.adapterUnavailableRounds
		+ totals.storedV1IntegrityUnavailableRounds
		+ totals.otherUnavailableRounds;
	if (totals.inputRounds !== scan.scannedRounds
		|| totals.inputRounds !== totals.evaluatedRounds + unavailable
		|| totals.evaluatedRounds !== totals.matchedRounds + totals.mismatchedRounds
		|| totals.mismatchedRounds !== totals.acceptanceMismatchRounds + totals.rejectionCodeOnlyMismatchRounds) {
		throw new Error('Replay artifact scan and replay totals are inconsistent.');
	}
	if (scan.scannedRounds > scan.maxRounds) throw new Error('Replay artifact scan exceeds maxRounds.');

	const noInput = totals.inputRounds === 0;
	if (noInput !== (scan.firstRoundId === null && scan.lastRoundId === null)) {
		throw new Error('Replay artifact scanned endpoints are inconsistent with its input count.');
	}
	if (noInput) {
		if (scan.boundary.eligibleRoundCountAtStart !== 0
			|| scan.boundary.firstRoundIdAtStart !== null
			|| scan.boundary.throughRoundId !== null
			|| scan.truncated
			|| coverage.retainedInput !== 'no-input'
			|| coverage.evaluation !== 'no-input') {
			throw new Error('Replay artifact empty coverage is inconsistent.');
		}
		return;
	}
	if (scan.firstRoundId === null || scan.lastRoundId === null
		|| scan.boundary.firstRoundIdAtStart === null || scan.boundary.throughRoundId === null) {
		throw new Error('Replay artifact non-empty scan is missing an endpoint.');
	}
	if (scan.firstRoundId !== scan.boundary.firstRoundIdAtStart
		|| BigInt(scan.firstRoundId) > BigInt(scan.lastRoundId)
		|| BigInt(scan.lastRoundId) > BigInt(scan.boundary.throughRoundId)) {
		throw new Error('Replay artifact scanned endpoints are outside its boundary.');
	}
	if (scan.truncated) {
		if (scan.scannedRounds !== scan.maxRounds
			|| scan.boundary.eligibleRoundCountAtStart <= scan.scannedRounds
			|| BigInt(scan.lastRoundId) >= BigInt(scan.boundary.throughRoundId)
			|| coverage.retainedInput !== 'truncated-prefix') {
			throw new Error('Replay artifact truncated coverage is inconsistent.');
		}
	} else if (scan.scannedRounds !== scan.boundary.eligibleRoundCountAtStart
		|| scan.lastRoundId !== scan.boundary.throughRoundId
		|| coverage.retainedInput !== 'complete-boundary') {
		throw new Error('Replay artifact complete coverage is inconsistent.');
	}
	const expectedEvaluation = unavailable > 0 ? 'has-unavailable-rounds' : 'complete';
	if (coverage.evaluation !== expectedEvaluation) {
		throw new Error('Replay artifact evaluation coverage is inconsistent.');
	}
}

interface NormalizedUnavailableRound {
	roundId: string;
	generatedAt: string;
	reason: ManifestV1UnavailableReason;
	sourceKey: ManifestV1SourceKey | null;
}

interface NormalizedSourceDecision {
	key: ManifestV1SourceKey;
	v1Accepted: boolean;
	v1RejectionCodes: ManifestV1RejectionCode[];
	v2Accepted: boolean;
	v2RejectionCodes: ManifestV1RejectionCode[];
}

function parseUnavailableRound(
	value: unknown,
	label: string,
	detail: boolean,
): NormalizedUnavailableRound {
	const entry = jsonObject(value, label);
	exactKeys(
		entry,
		detail
			? ['roundId', 'generatedAt', 'status', 'reason', 'sourceKey']
			: ['roundId', 'generatedAt', 'reason', 'sourceKey'],
		label,
	);
	if (detail) literal(entry.status, 'unavailable', `${label} status`);
	const reason = unavailableReason(entry.reason, `${label} reason`);
	const parsedSourceKey = sourceKey(entry.sourceKey, true, `${label} sourceKey`);
	const sourceRequired = reason === 'candidate-adaptation-failed' || reason === 'stored-v1-integrity-mismatch';
	if (sourceRequired !== (parsedSourceKey !== null)) {
		throw new Error(`${label} sourceKey is inconsistent with its unavailable reason.`);
	}
	return {
		roundId: roundId(entry.roundId, false, `${label} roundId`)!,
		generatedAt: canonicalTimestamp(
			entry.generatedAt,
			reason === 'invalid-evaluation-time',
			`${label} generatedAt`,
		),
		reason,
		sourceKey: parsedSourceKey,
	};
}

function parseSourceDecision(value: unknown, label: string): NormalizedSourceDecision {
	const decision = jsonObject(value, label);
	exactKeys(decision, [
		'key', 'v1Accepted', 'v1RejectionCodes', 'v2Accepted', 'v2RejectionCodes',
	], label);
	if (typeof decision.v1Accepted !== 'boolean' || typeof decision.v2Accepted !== 'boolean') {
		throw new Error(`${label} acceptance fields must be boolean.`);
	}
	const v1RejectionCodes = rejectionCodes(decision.v1RejectionCodes, `${label} v1RejectionCodes`);
	const v2RejectionCodes = rejectionCodes(decision.v2RejectionCodes, `${label} v2RejectionCodes`);
	if (decision.v1Accepted !== (v1RejectionCodes.length === 0)
		|| decision.v2Accepted !== (v2RejectionCodes.length === 0)) {
		throw new Error(`${label} acceptance and rejection codes are inconsistent.`);
	}
	return {
		key: sourceKey(decision.key, false, `${label} key`)!,
		v1Accepted: decision.v1Accepted,
		v1RejectionCodes,
		v2Accepted: decision.v2Accepted,
		v2RejectionCodes,
	};
}

function decisionIdentity(decision: NormalizedSourceDecision) {
	return JSON.stringify(decision);
}

function validateUnavailableRounds(
	values: unknown[],
	scan: MarketQualityReplayArtifactManifest['scan'],
	totals: MarketQualityReplayArtifactManifest['replayTotals'],
) {
	const parsed = values.map((value, index) => parseUnavailableRound(
		value,
		`Replay artifact unavailableRounds[${index}]`,
		false,
	));
	const expectedUnavailable = totals.adapterUnavailableRounds
		+ totals.storedV1IntegrityUnavailableRounds
		+ totals.otherUnavailableRounds;
	if (parsed.length !== expectedUnavailable) {
		throw new Error('Replay artifact unavailable-round details do not match replay totals.');
	}
	strictlyAscendingRoundIds(parsed.map((entry) => entry.roundId), 'Replay artifact unavailable-round');
	for (const entry of parsed) roundWithinScan(entry.roundId, scan, 'Replay artifact unavailable round');
	const adapterCount = parsed.filter((entry) => entry.reason === 'candidate-adaptation-failed').length;
	const storedIntegrityCount = parsed.filter((entry) => entry.reason === 'stored-v1-integrity-mismatch').length;
	if (adapterCount !== totals.adapterUnavailableRounds
		|| storedIntegrityCount !== totals.storedV1IntegrityUnavailableRounds
		|| parsed.length - adapterCount - storedIntegrityCount !== totals.otherUnavailableRounds) {
		throw new Error('Replay artifact unavailable reasons do not match replay total categories.');
	}
	return parsed;
}

function validateTransitions(values: unknown[], totals: MarketQualityReplayArtifactManifest['replayTotals']) {
	const perSource = new Map<ManifestV1SourceKey, number>(MANIFEST_V1_SOURCE_KEYS.map((key) => [key, 0]));
	const identities = new Set<string>();
	const normalized = new Map<string, number>();
	for (let index = 0; index < values.length; index += 1) {
		const transition = jsonObject(values[index], `Replay artifact transitions[${index}]`);
		exactKeys(transition, [
			'key', 'v1Accepted', 'v1RejectionCodes', 'v2Accepted', 'v2RejectionCodes', 'count',
		], `Replay artifact transitions[${index}]`);
		const decision = parseSourceDecision({
			key: transition.key,
			v1Accepted: transition.v1Accepted,
			v1RejectionCodes: transition.v1RejectionCodes,
			v2Accepted: transition.v2Accepted,
			v2RejectionCodes: transition.v2RejectionCodes,
		}, `Replay artifact transitions[${index}]`);
		const count = safeInteger(transition.count, 1, `Replay artifact transitions[${index}] count`);
		const identity = decisionIdentity(decision);
		if (identities.has(identity)) throw new Error('Replay artifact contains duplicate transition identities.');
		identities.add(identity);
		normalized.set(identity, count);
		perSource.set(decision.key, perSource.get(decision.key)! + count);
	}
	for (const [key, count] of perSource) {
		if (count !== totals.evaluatedRounds) {
			throw new Error(`Replay artifact transition count for ${key} does not match evaluated rounds.`);
		}
	}
	return normalized;
}

function metricExpectation(key: ManifestV1SourceKey, metric: string) {
	const metrics = MANIFEST_V1_METRICS[key] as readonly string[];
	if (!metrics.includes(metric)) throw new Error(`Replay artifact metric ${key}:${metric} is unsupported.`);
	const fixed = (value: number) => `${value}.000000000000`;
	if (metric === 'sourceAgeMs') {
		return { unit: 'milliseconds', scaleDecimals: 0, minimumInclusive: '0', maximumInclusive: '90000' } as const;
	}
	if (metric === 'receiptLagMs') {
		return { unit: 'milliseconds', scaleDecimals: 0, minimumInclusive: '-10000', maximumInclusive: '30000' } as const;
	}
	if (metric === 'observationSkewMs') {
		return { unit: 'milliseconds', scaleDecimals: 0, minimumInclusive: '0', maximumInclusive: '30000' } as const;
	}
	if (metric === 'spreadBps') {
		const conversion = key === 'kraken-usdc-usdt' || key === 'kraken-usdt-usd';
		return {
			unit: 'basis-points', scaleDecimals: 12,
			minimumInclusive: fixed(0), maximumInclusive: fixed(conversion ? 50 : 100),
		} as const;
	}
	if (metric === 'deviationFromMedianBps' || metric === 'stablecoinPegDeviationBps') {
		return {
			unit: 'basis-points', scaleDecimals: 12,
			minimumInclusive: fixed(0), maximumInclusive: fixed(300),
		} as const;
	}
	throw new Error(`Replay artifact metric ${key}:${metric} is unsupported.`);
}

function canonicalMetricValue(value: unknown, scaleDecimals: 0 | 12, nullable: boolean, label: string) {
	if (nullable && value === null) return null;
	const pattern = scaleDecimals === 0 ? CANONICAL_INTEGER : CANONICAL_FIXED_12;
	if (typeof value !== 'string' || !pattern.test(value)) {
		throw new Error(`${label} is not a canonical ${scaleDecimals}-decimal metric value.`);
	}
	return value;
}

function validateMetrics(values: unknown[], totals: MarketQualityReplayArtifactManifest['replayTotals']) {
	const expectedIdentities = new Set<string>();
	for (const key of MANIFEST_V1_SOURCE_KEYS) {
		for (const metric of MANIFEST_V1_METRICS[key]) expectedIdentities.add(`${key}:${metric}`);
	}
	const seen = new Set<string>();
	const unavailable = totals.inputRounds - totals.evaluatedRounds;
	for (let index = 0; index < values.length; index += 1) {
		const metric = jsonObject(values[index], `Replay artifact metrics[${index}]`);
		exactKeys(metric, [
			'key', 'metric', 'unit', 'scaleDecimals', 'replayPolicyThreshold', 'inputRoundCount',
			'evaluatedRoundCount', 'replayUnavailableRoundCount', 'sampleCount', 'missingSampleCount',
			'belowMinimumCount', 'aboveMaximumCount', 'nearestRank',
		], `Replay artifact metrics[${index}]`);
		const key = sourceKey(metric.key, false, `Replay artifact metrics[${index}] key`)!;
		if (typeof metric.metric !== 'string') throw new Error(`Replay artifact metrics[${index}] metric must be a string.`);
		const expectation = metricExpectation(key, metric.metric);
		const identity = `${key}:${metric.metric}`;
		if (seen.has(identity)) throw new Error(`Replay artifact contains duplicate metric ${identity}.`);
		seen.add(identity);
		literal(metric.unit, expectation.unit, `Replay artifact ${identity} unit`);
		if (metric.scaleDecimals !== expectation.scaleDecimals) {
			throw new Error(`Replay artifact ${identity} scaleDecimals is invalid.`);
		}
		const threshold = jsonObject(metric.replayPolicyThreshold, `Replay artifact ${identity} threshold`);
		exactKeys(threshold, ['minimumInclusive', 'maximumInclusive'], `Replay artifact ${identity} threshold`);
		if (threshold.minimumInclusive !== expectation.minimumInclusive
			|| threshold.maximumInclusive !== expectation.maximumInclusive) {
			throw new Error(`Replay artifact ${identity} threshold does not match manifest-v1 policy.`);
		}
		const inputRoundCount = safeInteger(metric.inputRoundCount, 0, `Replay artifact ${identity} inputRoundCount`);
		const evaluatedRoundCount = safeInteger(metric.evaluatedRoundCount, 0, `Replay artifact ${identity} evaluatedRoundCount`);
		const replayUnavailableRoundCount = safeInteger(
			metric.replayUnavailableRoundCount,
			0,
			`Replay artifact ${identity} replayUnavailableRoundCount`,
		);
		const sampleCount = safeInteger(metric.sampleCount, 0, `Replay artifact ${identity} sampleCount`);
		const missingSampleCount = safeInteger(metric.missingSampleCount, 0, `Replay artifact ${identity} missingSampleCount`);
		const belowMinimumCount = safeInteger(metric.belowMinimumCount, 0, `Replay artifact ${identity} belowMinimumCount`);
		const aboveMaximumCount = safeInteger(metric.aboveMaximumCount, 0, `Replay artifact ${identity} aboveMaximumCount`);
		if (inputRoundCount !== totals.inputRounds || evaluatedRoundCount !== totals.evaluatedRounds
			|| replayUnavailableRoundCount !== unavailable
			|| sampleCount + missingSampleCount !== totals.evaluatedRounds
			|| belowMinimumCount + aboveMaximumCount > sampleCount) {
			throw new Error(`Replay artifact ${identity} counts do not reconcile with replay totals.`);
		}
		const nearestRank = jsonObject(metric.nearestRank, `Replay artifact ${identity} nearestRank`);
		exactKeys(nearestRank, ['p50', 'p95', 'p99', 'max'], `Replay artifact ${identity} nearestRank`);
		for (const rank of ['p50', 'p95', 'p99', 'max'] as const) {
			const parsed = canonicalMetricValue(
				nearestRank[rank],
				expectation.scaleDecimals,
				true,
				`Replay artifact ${identity} ${rank}`,
			);
			if ((sampleCount === 0) !== (parsed === null)) {
				throw new Error(`Replay artifact ${identity} rank availability does not match sampleCount.`);
			}
		}
	}
	if (!isDeepStrictEqual(seen, expectedIdentities)) {
		throw new Error('Replay artifact metric catalog is incomplete or unsupported.');
	}
}

function validateRoundDetails(
	values: unknown[],
	scan: MarketQualityReplayArtifactManifest['scan'],
	totals: MarketQualityReplayArtifactManifest['replayTotals'],
	unavailableRounds: readonly NormalizedUnavailableRound[],
	transitions: ReadonlyMap<string, number>,
) {
	if (values.length === 0) return;
	if (values.length !== totals.inputRounds) {
		throw new Error('Replay artifact round details must be absent or cover every input round.');
	}
	const ids: string[] = [];
	const unavailableDetails: NormalizedUnavailableRound[] = [];
	const transitionCounts = new Map<string, number>();
	let matched = 0;
	let acceptanceMismatch = 0;
	let rejectionOnlyMismatch = 0;
	for (let index = 0; index < values.length; index += 1) {
		const detail = jsonObject(values[index], `Replay artifact rounds[${index}]`);
		const status = oneOf(detail.status, ['evaluated', 'unavailable'] as const, `Replay artifact rounds[${index}] status`);
		if (status === 'unavailable') {
			const parsed = parseUnavailableRound(detail, `Replay artifact rounds[${index}]`, true);
			ids.push(parsed.roundId);
			unavailableDetails.push(parsed);
			continue;
		}
		exactKeys(detail, ['roundId', 'generatedAt', 'status', 'matches', 'sources'], `Replay artifact rounds[${index}]`);
		const id = roundId(detail.roundId, false, `Replay artifact rounds[${index}] roundId`)!;
		ids.push(id);
		canonicalTimestamp(detail.generatedAt, false, `Replay artifact rounds[${index}] generatedAt`);
		if (typeof detail.matches !== 'boolean' || !Array.isArray(detail.sources)) {
			throw new Error(`Replay artifact rounds[${index}] evaluated detail is malformed.`);
		}
		const decisions = detail.sources.map((decision, decisionIndex) => parseSourceDecision(
			decision,
			`Replay artifact rounds[${index}] sources[${decisionIndex}]`,
		));
		if (decisions.length !== MANIFEST_V1_SOURCE_KEYS.length
			|| !isDeepStrictEqual(decisions.map((decision) => decision.key), [...MANIFEST_V1_SOURCE_KEYS])) {
			throw new Error(`Replay artifact rounds[${index}] does not contain the canonical source catalog.`);
		}
		const acceptanceMatches = decisions.every((decision) => decision.v1Accepted === decision.v2Accepted);
		const rejectionCodesMatch = decisions.every((decision) => (
			isDeepStrictEqual(decision.v1RejectionCodes, decision.v2RejectionCodes)
		));
		const matches = acceptanceMatches && rejectionCodesMatch;
		if (detail.matches !== matches) throw new Error(`Replay artifact rounds[${index}] matches flag is inconsistent.`);
		if (matches) matched += 1;
		else if (!acceptanceMatches) acceptanceMismatch += 1;
		else rejectionOnlyMismatch += 1;
		for (const decision of decisions) {
			const identity = decisionIdentity(decision);
			transitionCounts.set(identity, (transitionCounts.get(identity) ?? 0) + 1);
		}
	}
	strictlyAscendingRoundIds(ids, 'Replay artifact detailed');
	if (ids[0] !== scan.firstRoundId || ids[ids.length - 1] !== scan.lastRoundId) {
		throw new Error('Replay artifact complete round details must match the scanned first and last round IDs.');
	}
	for (const id of ids) roundWithinScan(id, scan, 'Replay artifact detailed round');
	if (!isDeepStrictEqual(unavailableDetails, unavailableRounds)
		|| values.length - unavailableDetails.length !== totals.evaluatedRounds
		|| matched !== totals.matchedRounds
		|| acceptanceMismatch !== totals.acceptanceMismatchRounds
		|| rejectionOnlyMismatch !== totals.rejectionCodeOnlyMismatchRounds
		|| !isDeepStrictEqual(transitionCounts, transitions)) {
		throw new Error('Replay artifact round details do not reconcile with unavailable details, transitions and totals.');
	}
}

function validateReplayPayload(
	replay: JsonObject,
	scan: MarketQualityReplayArtifactManifest['scan'],
	totals: MarketQualityReplayArtifactManifest['replayTotals'],
) {
	const unavailableRounds = validateUnavailableRounds(replay.unavailableRounds as unknown[], scan, totals);
	const transitions = validateTransitions(replay.transitions as unknown[], totals);
	validateMetrics(replay.metrics as unknown[], totals);
	validateRoundDetails(replay.rounds as unknown[], scan, totals, unavailableRounds, transitions);
}

function parseManifest(text: string): MarketQualityReplayArtifactManifest {
	const parsed = parseJson(text, 'Replay artifact manifest');
	validateCanonicalJson(text, parsed, 'Replay artifact manifest');
	const root = jsonObject(parsed, 'Replay artifact manifest');
	exactKeys(root, [
		'schemaVersion', 'purpose', 'authenticity', 'artifact', 'evaluator', 'inputFingerprint',
		'activation', 'coverage', 'scan', 'replayTotals',
	], 'Replay artifact manifest');
	literal(root.schemaVersion, MARKET_QUALITY_REPLAY_ARTIFACT_MANIFEST_SCHEMA_VERSION, 'Manifest schemaVersion');
	literal(root.purpose, 'detached-replay-artifact-integrity-manifest', 'Manifest purpose');

	const authenticity = jsonObject(root.authenticity, 'Manifest authenticity');
	exactKeys(authenticity, ['status', 'provides', 'doesNotProvide'], 'Manifest authenticity');
	literal(authenticity.status, 'unsigned', 'Manifest authenticity status');
	literal(authenticity.provides, 'artifact-integrity', 'Manifest authenticity provides');
	literal(
		authenticity.doesNotProvide,
		'origin-authentication-or-external-commitment',
		'Manifest authenticity limitation',
	);

	const artifact = jsonObject(root.artifact, 'Manifest artifact');
	exactKeys(artifact, ['mediaType', 'encoding', 'serialization', 'hash', 'byteLength'], 'Manifest artifact');
	literal(artifact.mediaType, 'application/json', 'Manifest artifact mediaType');
	literal(artifact.encoding, 'utf-8', 'Manifest artifact encoding');
	literal(artifact.serialization, REPLAY_ARTIFACT_SERIALIZATION, 'Manifest artifact serialization');
	const hash = jsonObject(artifact.hash, 'Manifest artifact hash');
	exactKeys(hash, ['algorithm', 'value'], 'Manifest artifact hash');
	literal(hash.algorithm, 'sha256', 'Manifest artifact hash algorithm');
	sha256Hex(hash.value, 'Manifest artifact hash value');
	safeInteger(artifact.byteLength, 1, 'Manifest artifact byteLength');

	const evaluator = jsonObject(root.evaluator, 'Manifest evaluator');
	exactKeys(evaluator, [
		'cliSchemaVersion', 'coreSchemaVersion', 'inputFingerprintVersion', 'activePolicyVersion',
		'replayPolicyVersion', 'sourceSnapshotSchemaVersion', 'formulaVersion', 'qualityPolicyVersion',
	], 'Manifest evaluator');
	literal(evaluator.cliSchemaVersion, MARKET_QUALITY_REPLAY_CLI_ARTIFACT_SCHEMA_VERSION, 'Manifest CLI schema version');
	literal(
		evaluator.coreSchemaVersion,
		MARKET_QUALITY_REPLAY_MANIFEST_V1_EVALUATOR.coreSchemaVersion,
		'Manifest core schema version',
	);
	literal(
		evaluator.inputFingerprintVersion,
		MARKET_QUALITY_REPLAY_INPUT_FINGERPRINT_VERSION,
		'Manifest input fingerprint version',
	);
	literal(
		evaluator.activePolicyVersion,
		MARKET_QUALITY_REPLAY_MANIFEST_V1_EVALUATOR.activePolicyVersion,
		'Manifest active policy version',
	);
	literal(
		evaluator.replayPolicyVersion,
		MARKET_QUALITY_REPLAY_MANIFEST_V1_EVALUATOR.replayPolicyVersion,
		'Manifest replay policy version',
	);
	literal(
		evaluator.sourceSnapshotSchemaVersion,
		MARKET_QUALITY_REPLAY_MANIFEST_V1_EVALUATOR.sourceSnapshotSchemaVersion,
		'Manifest source snapshot schema version',
	);
	literal(
		evaluator.formulaVersion,
		MARKET_QUALITY_REPLAY_MANIFEST_V1_EVALUATOR.formulaVersion,
		'Manifest formula version',
	);
	literal(
		evaluator.qualityPolicyVersion,
		MARKET_QUALITY_REPLAY_MANIFEST_V1_EVALUATOR.qualityPolicyVersion,
		'Manifest quality policy version',
	);

	const inputFingerprint = jsonObject(root.inputFingerprint, 'Manifest input fingerprint');
	exactKeys(inputFingerprint, ['algorithm', 'canonicalization', 'scope', 'value'], 'Manifest input fingerprint');
	literal(inputFingerprint.algorithm, 'sha256', 'Manifest input fingerprint algorithm');
	literal(
		inputFingerprint.canonicalization,
		'recursive-key-sorted-json-lines-v1',
		'Manifest input fingerprint canonicalization',
	);
	literal(
		inputFingerprint.scope,
		'evaluator-source-boundary-and-ordered-scanned-records',
		'Manifest input fingerprint scope',
	);
	sha256Hex(inputFingerprint.value, 'Manifest input fingerprint value');
	const scan = jsonObject(root.scan, 'Manifest scan');
	exactKeys(scan, [
		'sourceStorage', 'pair', 'order', 'consistency', 'deterministicScope', 'batchLimit', 'maxRounds',
		'boundary', 'scannedRounds', 'firstRoundId', 'lastRoundId', 'truncated',
	], 'Manifest scan');
	const boundary = jsonObject(scan.boundary, 'Manifest scan boundary');
	exactKeys(boundary, [
		'mode', 'requestedRoundId', 'firstRoundIdAtStart', 'throughRoundId', 'inclusive',
		'eligibleRoundCountAtStart', 'roundIdsAboveBoundaryExcluded', 'retentionPruneIsolation',
	], 'Manifest scan boundary');

	// Reuse the replay-artifact parser's strict validators by projecting the
	// remaining manifest fields into one synthetic canonical replay document.
	const syntheticReplay = manifestSummaryAsReplayArtifact(root);
	parseReplayArtifact(`${JSON.stringify(syntheticReplay, null, 2)}\n`, false);
	return parsed as MarketQualityReplayArtifactManifest;
}

function manifestSummaryAsReplayArtifact(root: JsonObject) {
	const evaluator = root.evaluator as JsonObject;
	const scan = root.scan as JsonObject;
	const boundary = (scan.boundary ?? {}) as JsonObject;
	return {
		schemaVersion: evaluator.cliSchemaVersion,
		purpose: 'historical-replay-evidence',
		activation: root.activation,
		coverage: root.coverage,
		scan: {
			source: {
				storage: scan.sourceStorage,
				pair: scan.pair,
				snapshotSchemaVersion: evaluator.sourceSnapshotSchemaVersion,
				formulaVersion: evaluator.formulaVersion,
				qualityPolicyVersion: evaluator.qualityPolicyVersion,
			},
			order: scan.order,
			consistency: scan.consistency,
			deterministicScope: scan.deterministicScope,
			batchLimit: scan.batchLimit,
			maxRounds: scan.maxRounds,
			boundary: {
				mode: boundary.mode,
				requestedRoundId: boundary.requestedRoundId,
				firstRoundIdAtStart: boundary.firstRoundIdAtStart,
				throughRoundId: boundary.throughRoundId,
				inclusive: boundary.inclusive,
				eligibleRoundCountAtStart: boundary.eligibleRoundCountAtStart,
				roundIdsAboveBoundaryExcluded: boundary.roundIdsAboveBoundaryExcluded,
				retentionPruneIsolation: boundary.retentionPruneIsolation,
			},
			scannedRounds: scan.scannedRounds,
			firstRoundId: scan.firstRoundId,
			lastRoundId: scan.lastRoundId,
			truncated: scan.truncated,
			inputFingerprint: root.inputFingerprint,
		},
		replay: {
			schemaVersion: evaluator.coreSchemaVersion,
			mode: 'read-only-shadow',
			activePolicyVersion: evaluator.activePolicyVersion,
			replayPolicyVersion: evaluator.replayPolicyVersion,
			evaluationTimeBasis: 'snapshot.generatedAt',
			comparisonBasis: 'recomputed-v1-vs-recomputed-v2-after-stored-v1-integrity-check',
			thresholdSelection: 'none',
			metricEvidence: {
				basis: 'recomputed-v2-post-gate',
				interpretation: 'descriptive-replay-evidence',
				limitations: [
					'unavailable-source-values-are-censored',
					'derived-metrics-are-conditionally-observed',
					'future-lead-distribution-is-not-summarized',
					'replay-unavailable-rounds-are-separated-from-source-missing-values',
				],
			},
			totals: root.replayTotals,
			unavailableRounds: [],
			transitions: [],
			metrics: [],
			rounds: [],
		},
	};
}

/** Build one deterministic, path-independent manifest over the exact artifact bytes. */
export function buildMarketQualityReplayArtifactManifest(
	artifactInput: MarketQualityReplayArtifactInput,
): MarketQualityReplayArtifactManifest;
export function buildMarketQualityReplayArtifactManifest(
	document: unknown,
	artifactInput: MarketQualityReplayArtifactInput,
): MarketQualityReplayArtifactManifest;
export function buildMarketQualityReplayArtifactManifest(
	documentOrArtifact: unknown,
	maybeArtifact?: MarketQualityReplayArtifactInput,
): MarketQualityReplayArtifactManifest {
	const artifactInput = maybeArtifact ?? documentOrArtifact as MarketQualityReplayArtifactInput;
	const artifact = exactUtf8(artifactInput, 'Replay artifact');
	if (maybeArtifact !== undefined) {
		const parsedDocument = parseJson(artifact.text, 'Replay artifact');
		if (!isDeepStrictEqual(documentOrArtifact, parsedDocument)) {
			throw new Error('Replay document does not match the supplied serialized artifact bytes.');
		}
	}
	const summary = parseReplayArtifact(artifact.text);
	return {
		schemaVersion: MARKET_QUALITY_REPLAY_ARTIFACT_MANIFEST_SCHEMA_VERSION,
		purpose: 'detached-replay-artifact-integrity-manifest',
		authenticity: {
			status: 'unsigned',
			provides: 'artifact-integrity',
			doesNotProvide: 'origin-authentication-or-external-commitment',
		},
		artifact: {
			mediaType: 'application/json',
			encoding: 'utf-8',
			serialization: REPLAY_ARTIFACT_SERIALIZATION,
			hash: {
				algorithm: 'sha256',
				value: createHash('sha256').update(artifact.bytes).digest('hex'),
			},
			byteLength: artifact.bytes.byteLength,
		},
		evaluator: summary.evaluator,
		inputFingerprint: summary.inputFingerprint,
		activation: summary.activation,
		coverage: summary.coverage,
		scan: summary.scan,
		replayTotals: summary.replayTotals,
	};
}

/** Serialize a validated manifest deterministically with the repository JSON convention. */
export function serializeMarketQualityReplayArtifactManifest(
	manifest: MarketQualityReplayArtifactManifest,
) {
	parseManifest(`${JSON.stringify(manifest, null, 2)}\n`);
	return `${JSON.stringify(manifest, null, 2)}\n`;
}

/**
 * Verify byte integrity and every copied critical summary field.
 *
 * This is deliberately not signature verification: an unsigned manifest can
 * detect an accidental or mismatched artifact but cannot establish who made it.
 */
export function verifyMarketQualityReplayArtifact(
	manifestInput: MarketQualityReplayArtifactInput,
	artifactInput: MarketQualityReplayArtifactInput,
) {
	const manifestText = exactUtf8(manifestInput, 'Replay artifact manifest');
	const manifest = parseManifest(manifestText.text);
	const expected = buildMarketQualityReplayArtifactManifest(artifactInput);
	if (!isDeepStrictEqual(manifest, expected)) {
		throw new Error('Replay artifact manifest does not match the supplied artifact bytes and critical fields.');
	}
	return manifest;
}

export const verifyMarketQualityReplayArtifactManifest = verifyMarketQualityReplayArtifact;
