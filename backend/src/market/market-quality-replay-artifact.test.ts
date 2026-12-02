import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
	MARKET_QUALITY_REPLAY_ARTIFACT_MANIFEST_SCHEMA_VERSION,
	MARKET_QUALITY_REPLAY_MANIFEST_V1_EVALUATOR,
	buildMarketQualityReplayArtifactManifest,
	serializeMarketQualityReplayArtifactManifest,
	verifyMarketQualityReplayArtifact,
} from './market-quality-replay-artifact';

const SOURCE_KEYS = [
	'hyperliquid-tbc-usdc',
	'lbank-tbc-usdt',
	'mexc-tbc-usdt',
	'kraken-usdc-usdt',
	'kraken-usdt-usd',
] as const;

const METRICS_BY_SOURCE = {
	'hyperliquid-tbc-usdc': [
		'sourceAgeMs', 'receiptLagMs', 'observationSkewMs', 'spreadBps', 'deviationFromMedianBps',
	],
	'lbank-tbc-usdt': [
		'sourceAgeMs', 'receiptLagMs', 'observationSkewMs', 'spreadBps', 'deviationFromMedianBps',
	],
	'mexc-tbc-usdt': [
		'sourceAgeMs', 'receiptLagMs', 'observationSkewMs', 'spreadBps', 'deviationFromMedianBps',
	],
	'kraken-usdc-usdt': ['sourceAgeMs', 'receiptLagMs', 'spreadBps', 'stablecoinPegDeviationBps'],
	'kraken-usdt-usd': ['sourceAgeMs', 'receiptLagMs', 'spreadBps', 'stablecoinPegDeviationBps'],
} as const;

function acceptedSourceDecisions() {
	return SOURCE_KEYS.map((key) => ({
		key,
		v1Accepted: true,
		v1RejectionCodes: [],
		v2Accepted: true,
		v2RejectionCodes: [],
	}));
}

function transitionFixtures(evaluatedRounds: number) {
	if (evaluatedRounds === 0) return [];
	return acceptedSourceDecisions().map((decision) => ({ ...decision, count: evaluatedRounds }));
}

function metricExpectation(key: typeof SOURCE_KEYS[number], metric: string) {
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
		const maximum = key.startsWith('kraken-') ? '50.000000000000' : '100.000000000000';
		return {
			unit: 'basis-points', scaleDecimals: 12,
			minimumInclusive: '0.000000000000', maximumInclusive: maximum,
		} as const;
	}
	return {
		unit: 'basis-points', scaleDecimals: 12,
		minimumInclusive: '0.000000000000', maximumInclusive: '300.000000000000',
	} as const;
}

function metricFixtures(inputRounds: number, evaluatedRounds: number) {
	return SOURCE_KEYS.flatMap((key) => METRICS_BY_SOURCE[key].map((metric) => {
		const expectation = metricExpectation(key, metric);
		const value = expectation.scaleDecimals === 0 ? '1' : '1.000000000000';
		return {
			key,
			metric,
			unit: expectation.unit,
			scaleDecimals: expectation.scaleDecimals,
			replayPolicyThreshold: {
				minimumInclusive: expectation.minimumInclusive,
				maximumInclusive: expectation.maximumInclusive,
			},
			inputRoundCount: inputRounds,
			evaluatedRoundCount: evaluatedRounds,
			replayUnavailableRoundCount: inputRounds - evaluatedRounds,
			sampleCount: evaluatedRounds,
			missingSampleCount: 0,
			belowMinimumCount: 0,
			aboveMaximumCount: 0,
			nearestRank: {
				p50: evaluatedRounds === 0 ? null : value,
				p95: evaluatedRounds === 0 ? null : value,
				p99: evaluatedRounds === 0 ? null : value,
				max: evaluatedRounds === 0 ? null : value,
			},
		};
	}));
}

function evaluatedRoundDetail(roundId: string, generatedAt: string) {
	return {
		roundId,
		generatedAt,
		status: 'evaluated',
		matches: true,
		sources: acceptedSourceDecisions(),
	};
}

function replayArtifactObject() {
	return {
		schemaVersion: 'market-quality-replay-cli-v2',
		purpose: 'historical-replay-evidence',
		activation: {
			activePolicyVersion: 'learning-v1',
			activePolicyChanged: false,
			replayOnly: true,
			automaticThresholdSelection: false,
		},
		coverage: {
			retainedInput: 'complete-boundary',
			evaluation: 'complete',
		},
		scan: {
			source: {
				storage: 'market_learning_rounds',
				pair: 'TBC/USD',
				snapshotSchemaVersion: 'learning-round-v1',
				formulaVersion: 'weighted-midpoint-50-40-10-v1',
				qualityPolicyVersion: 'learning-v1',
			},
			order: 'roundId-ascending',
			consistency: 'postgres-repeatable-read-read-only-snapshot',
			deterministicScope: 'transaction-snapshot-and-observed-input-only',
			batchLimit: 500,
			maxRounds: 100,
			boundary: {
				mode: 'explicit-eligible-round',
				requestedRoundId: '12' as string | null,
				firstRoundIdAtStart: '10' as string | null,
				throughRoundId: '12' as string | null,
				inclusive: true,
				eligibleRoundCountAtStart: 2,
				roundIdsAboveBoundaryExcluded: true,
				retentionPruneIsolation: true,
			},
			scannedRounds: 2,
			firstRoundId: '10' as string | null,
			lastRoundId: '12' as string | null,
			truncated: false,
			inputFingerprint: {
				algorithm: 'sha256',
				canonicalization: 'recursive-key-sorted-json-lines-v1',
				scope: 'evaluator-source-boundary-and-ordered-scanned-records',
				value: 'a'.repeat(64),
			},
		},
		replay: {
			schemaVersion: 'market-quality-replay-v2',
			mode: 'read-only-shadow',
			activePolicyVersion: 'learning-v1',
			replayPolicyVersion: 'learning-fixed-point-v2',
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
			totals: {
				inputRounds: 2,
				evaluatedRounds: 2,
				matchedRounds: 2,
				mismatchedRounds: 0,
				acceptanceMismatchRounds: 0,
				rejectionCodeOnlyMismatchRounds: 0,
				adapterUnavailableRounds: 0,
				storedV1IntegrityUnavailableRounds: 0,
				otherUnavailableRounds: 0,
			},
			unavailableRounds: [] as unknown[],
			transitions: transitionFixtures(2),
			metrics: metricFixtures(2, 2),
			rounds: [] as unknown[],
		},
	};
}

function emptyReplayArtifactObject() {
	const document = replayArtifactObject();
	document.coverage.retainedInput = 'no-input';
	document.coverage.evaluation = 'no-input';
	document.scan.boundary.mode = 'captured-latest-eligible';
	document.scan.boundary.requestedRoundId = null;
	document.scan.boundary.firstRoundIdAtStart = null;
	document.scan.boundary.throughRoundId = null;
	document.scan.boundary.eligibleRoundCountAtStart = 0;
	document.scan.scannedRounds = 0;
	document.scan.firstRoundId = null;
	document.scan.lastRoundId = null;
	document.replay.totals.inputRounds = 0;
	document.replay.totals.evaluatedRounds = 0;
	document.replay.totals.matchedRounds = 0;
	document.replay.unavailableRounds = [];
	document.replay.transitions = transitionFixtures(0);
	document.replay.metrics = metricFixtures(0, 0);
	document.replay.rounds = [];
	return document;
}

function serialize(value: unknown) {
	return `${JSON.stringify(value, null, 2)}\n`;
}

function clone<T>(value: T): T {
	return structuredClone(value);
}

test('builds a deterministic path-independent unsigned manifest over exact UTF-8 bytes', () => {
	const document = replayArtifactObject();
	const artifact = serialize(document);
	const fromString = buildMarketQualityReplayArtifactManifest(artifact);
	const fromBytes = buildMarketQualityReplayArtifactManifest(Buffer.from(artifact, 'utf8'));
	const fromDocumentAndBytes = buildMarketQualityReplayArtifactManifest(document, Buffer.from(artifact, 'utf8'));

	assert.deepEqual(fromBytes, fromString);
	assert.deepEqual(fromDocumentAndBytes, fromString);
	assert.equal(fromString.schemaVersion, MARKET_QUALITY_REPLAY_ARTIFACT_MANIFEST_SCHEMA_VERSION);
	assert.deepEqual(fromString.authenticity, {
		status: 'unsigned',
		provides: 'artifact-integrity',
		doesNotProvide: 'origin-authentication-or-external-commitment',
	});
	assert.equal(fromString.artifact.byteLength, Buffer.byteLength(artifact, 'utf8'));
	assert.equal(
		fromString.artifact.hash.value,
		createHash('sha256').update(Buffer.from(artifact, 'utf8')).digest('hex'),
	);
	assert.equal(fromString.artifact.serialization, 'json-utf8-2-space-trailing-lf-v1');
	assert.equal(fromString.evaluator.coreSchemaVersion, 'market-quality-replay-v2');
	assert.equal(fromString.evaluator.activePolicyVersion, 'learning-v1');
	assert.equal(fromString.evaluator.replayPolicyVersion, 'learning-fixed-point-v2');
	assert.equal(fromString.inputFingerprint.value, 'a'.repeat(64));
	assert.equal(fromString.scan.boundary.throughRoundId, '12');
	assert.deepEqual(fromString.replayTotals, document.replay.totals);
	assert.equal(JSON.stringify(fromString).includes('/private/tmp/'), false, 'manifest must not contain a temporary path');
	assert.equal(JSON.stringify(fromString).includes('LearningMaterials'), false, 'manifest must not contain a repository path');
});

test('pins manifest-v1 to a frozen historical evaluator identity', () => {
	assert.equal(Object.isFrozen(MARKET_QUALITY_REPLAY_MANIFEST_V1_EVALUATOR), true);
	assert.deepEqual(MARKET_QUALITY_REPLAY_MANIFEST_V1_EVALUATOR, {
		cliSchemaVersion: 'market-quality-replay-cli-v2',
		coreSchemaVersion: 'market-quality-replay-v2',
		inputFingerprintVersion: 'market-quality-replay-input-v1',
		activePolicyVersion: 'learning-v1',
		replayPolicyVersion: 'learning-fixed-point-v2',
		sourceSnapshotSchemaVersion: 'learning-round-v1',
		formulaVersion: 'weighted-midpoint-50-40-10-v1',
		qualityPolicyVersion: 'learning-v1',
		pair: 'TBC/USD',
	});

	const manifest = buildMarketQualityReplayArtifactManifest(serialize(replayArtifactObject()));
	assert.deepEqual(manifest.evaluator, {
		cliSchemaVersion: 'market-quality-replay-cli-v2',
		coreSchemaVersion: 'market-quality-replay-v2',
		inputFingerprintVersion: 'market-quality-replay-input-v1',
		activePolicyVersion: 'learning-v1',
		replayPolicyVersion: 'learning-fixed-point-v2',
		sourceSnapshotSchemaVersion: 'learning-round-v1',
		formulaVersion: 'weighted-midpoint-50-40-10-v1',
		qualityPolicyVersion: 'learning-v1',
	});
});

test('serializes deterministically and verifies the detached manifest', () => {
	const artifact = serialize(replayArtifactObject());
	const manifest = buildMarketQualityReplayArtifactManifest(artifact);
	const manifestJson = serializeMarketQualityReplayArtifactManifest(manifest);

	assert.equal(manifestJson, serialize(manifest));
	assert.deepEqual(verifyMarketQualityReplayArtifact(manifestJson, artifact), manifest);
	assert.deepEqual(
		verifyMarketQualityReplayArtifact(Buffer.from(manifestJson), Buffer.from(artifact)),
		manifest,
	);
});

test('rejects document/bytes disagreement and a detached manifest paired with another artifact', () => {
	const originalDocument = replayArtifactObject();
	const originalArtifact = serialize(originalDocument);
	const manifestJson = serializeMarketQualityReplayArtifactManifest(
		buildMarketQualityReplayArtifactManifest(originalArtifact),
	);
	const changedDocument = replayArtifactObject();
	changedDocument.scan.inputFingerprint.value = 'b'.repeat(64);
	const changedArtifact = serialize(changedDocument);

	assert.throws(
		() => buildMarketQualityReplayArtifactManifest(originalDocument, changedArtifact),
		/does not match the supplied serialized artifact bytes/,
	);
	assert.throws(
		() => verifyMarketQualityReplayArtifact(manifestJson, changedArtifact),
		/does not match the supplied artifact bytes and critical fields/,
	);
	const oneByteChangedArtifact = originalArtifact.replace('a'.repeat(64), `b${'a'.repeat(63)}`);
	assert.equal(Buffer.byteLength(oneByteChangedArtifact), Buffer.byteLength(originalArtifact));
	assert.throws(
		() => verifyMarketQualityReplayArtifact(manifestJson, oneByteChangedArtifact),
		/does not match the supplied artifact bytes and critical fields/,
	);
});

test('rejects tampered hash, byte length and copied critical summary fields', () => {
	const artifact = serialize(replayArtifactObject());
	const base = buildMarketQualityReplayArtifactManifest(artifact);
	const mutations: Array<(manifest: typeof base) => void> = [
		(manifest) => { manifest.artifact.hash.value = 'b'.repeat(64); },
		(manifest) => { manifest.artifact.byteLength += 1; },
		(manifest) => { manifest.inputFingerprint.value = 'b'.repeat(64); },
		(manifest) => { manifest.scan.boundary.throughRoundId = '13'; },
		(manifest) => { manifest.replayTotals.matchedRounds = 1; manifest.replayTotals.mismatchedRounds = 1; manifest.replayTotals.acceptanceMismatchRounds = 1; },
	];
	for (const mutate of mutations) {
		const manifest = clone(base);
		mutate(manifest);
		assert.throws(
			() => verifyMarketQualityReplayArtifact(serialize(manifest), artifact),
			/does not match|inconsistent|outside its boundary|Explicit replay boundary/,
		);
	}
});

test('rejects extra top-level and nested critical fields in artifact or manifest', () => {
	const artifactDocument = replayArtifactObject();
	const artifact = serialize(artifactDocument);
	const manifest = buildMarketQualityReplayArtifactManifest(artifact);

	for (const changed of [
		{ ...clone(artifactDocument), unexpected: true },
		(() => {
			const value = clone(artifactDocument) as typeof artifactDocument & { scan: typeof artifactDocument.scan & { unexpected?: boolean } };
			value.scan.unexpected = true;
			return value;
		})(),
		(() => {
			const value = clone(artifactDocument) as typeof artifactDocument;
			(value.scan.boundary as typeof value.scan.boundary & { unexpected?: boolean }).unexpected = true;
			return value;
		})(),
	]) {
		assert.throws(() => buildMarketQualityReplayArtifactManifest(serialize(changed)), /invalid fields/);
	}

	const manifestTop = { ...clone(manifest), unexpected: true };
	assert.throws(() => verifyMarketQualityReplayArtifact(serialize(manifestTop), artifact), /invalid fields/);
	const manifestScan = clone(manifest) as typeof manifest & { scan: typeof manifest.scan & { unexpected?: boolean } };
	manifestScan.scan.unexpected = true;
	assert.throws(() => verifyMarketQualityReplayArtifact(serialize(manifestScan), artifact), /invalid fields/);
	const manifestBoundary = clone(manifest);
	(manifestBoundary.scan.boundary as typeof manifestBoundary.scan.boundary & { unexpected?: boolean }).unexpected = true;
	assert.throws(() => verifyMarketQualityReplayArtifact(serialize(manifestBoundary), artifact), /invalid fields/);

	const missingManifestField = clone(manifest) as Partial<typeof manifest>;
	delete missingManifestField.coverage;
	assert.throws(() => verifyMarketQualityReplayArtifact(serialize(missingManifestField), artifact), /invalid fields/);
	const missingArtifactField = clone(artifactDocument) as Partial<typeof artifactDocument>;
	delete missingArtifactField.coverage;
	assert.throws(() => buildMarketQualityReplayArtifactManifest(serialize(missingArtifactField)), /invalid fields/);
});

test('rejects malformed schemas, digests, counts and round IDs', () => {
	const artifactDocument = replayArtifactObject();
	const artifact = serialize(artifactDocument);
	const manifest = buildMarketQualityReplayArtifactManifest(artifact);

	const wrongSchema = clone(artifactDocument) as typeof artifactDocument;
	wrongSchema.schemaVersion = 'market-quality-replay-cli-v1';
	assert.throws(() => buildMarketQualityReplayArtifactManifest(serialize(wrongSchema)), /schemaVersion/);

	const unsafeCount = clone(artifactDocument);
	unsafeCount.replay.totals.inputRounds = Number.MAX_SAFE_INTEGER + 1;
	assert.throws(() => buildMarketQualityReplayArtifactManifest(serialize(unsafeCount)), /safe integer/);

	const fractionalCount = clone(artifactDocument);
	fractionalCount.scan.scannedRounds = 1.5;
	assert.throws(() => buildMarketQualityReplayArtifactManifest(serialize(fractionalCount)), /safe integer/);

	for (const batchLimit of [1, 499, 501]) {
		const changed = clone(artifactDocument);
		changed.scan.batchLimit = batchLimit;
		assert.throws(
			() => buildMarketQualityReplayArtifactManifest(serialize(changed)),
			/batchLimit must be 500 for manifest-v1/,
		);
	}
	for (const maxRounds of [0, 43_201]) {
		const changed = clone(artifactDocument);
		changed.scan.maxRounds = maxRounds;
		assert.throws(
			() => buildMarketQualityReplayArtifactManifest(serialize(changed)),
			/maxRounds must be|safe integer greater than or equal to 1/,
		);
	}

	const invalidRoundId = clone(artifactDocument);
	invalidRoundId.scan.lastRoundId = '01';
	assert.throws(() => buildMarketQualityReplayArtifactManifest(serialize(invalidRoundId)), /canonical positive decimal/);

	const oversizedRoundId = clone(artifactDocument);
	oversizedRoundId.scan.lastRoundId = '9223372036854775808';
	assert.throws(() => buildMarketQualityReplayArtifactManifest(serialize(oversizedRoundId)), /canonical positive decimal/);

	const invalidFingerprint = clone(artifactDocument);
	invalidFingerprint.scan.inputFingerprint.value = 'A'.repeat(64);
	assert.throws(() => buildMarketQualityReplayArtifactManifest(serialize(invalidFingerprint)), /lowercase SHA-256/);

	const invalidManifestHash = clone(manifest);
	invalidManifestHash.artifact.hash.value = 'not-a-digest';
	assert.throws(
		() => verifyMarketQualityReplayArtifact(serialize(invalidManifestHash), artifact),
		/lowercase SHA-256/,
	);

	const changedActivePolicy = clone(artifactDocument);
	changedActivePolicy.activation.activePolicyVersion = 'learning-v2';
	assert.throws(() => buildMarketQualityReplayArtifactManifest(serialize(changedActivePolicy)), /activePolicyVersion/);
	const activatedReplay = clone(artifactDocument);
	activatedReplay.activation.replayOnly = false;
	assert.throws(() => buildMarketQualityReplayArtifactManifest(serialize(activatedReplay)), /replayOnly/);
	const automaticThresholds = clone(artifactDocument);
	automaticThresholds.activation.automaticThresholdSelection = true;
	assert.throws(() => buildMarketQualityReplayArtifactManifest(serialize(automaticThresholds)), /automaticThresholdSelection/);
});

test('rejects non-canonical JSON serialization and invalid UTF-8', () => {
	const document = replayArtifactObject();
	const artifact = serialize(document);
	const manifest = buildMarketQualityReplayArtifactManifest(artifact);
	const manifestJson = serializeMarketQualityReplayArtifactManifest(manifest);

	assert.throws(
		() => buildMarketQualityReplayArtifactManifest(JSON.stringify(document)),
		/json-utf8-2-space-trailing-lf-v1/,
	);
	assert.throws(
		() => verifyMarketQualityReplayArtifact(JSON.stringify(manifest), artifact),
		/json-utf8-2-space-trailing-lf-v1/,
	);
	assert.throws(
		() => verifyMarketQualityReplayArtifact(manifestJson, Buffer.from([0xc3, 0x28])),
		/not valid UTF-8/,
	);
});

test('rejects internally inconsistent coverage and totals before producing a manifest', () => {
	const badTotals = replayArtifactObject();
	badTotals.replay.totals.evaluatedRounds = 1;
	assert.throws(() => buildMarketQualityReplayArtifactManifest(serialize(badTotals)), /totals are inconsistent/);

	const badCoverage = replayArtifactObject();
	badCoverage.coverage.evaluation = 'has-unavailable-rounds';
	assert.throws(() => buildMarketQualityReplayArtifactManifest(serialize(badCoverage)), /coverage is inconsistent/);

	const badBoundary = replayArtifactObject();
	badBoundary.scan.boundary.throughRoundId = '11';
	badBoundary.scan.boundary.requestedRoundId = '11';
	assert.throws(() => buildMarketQualityReplayArtifactManifest(serialize(badBoundary)), /outside its boundary/);
});

test('reconciles unavailable-round details with totals and rejects detail on an empty replay', () => {
	const document = replayArtifactObject();
	document.coverage.evaluation = 'has-unavailable-rounds';
	document.replay.totals.evaluatedRounds = 1;
	document.replay.totals.matchedRounds = 1;
	document.replay.totals.adapterUnavailableRounds = 1;
	document.replay.unavailableRounds = [{
		roundId: '12',
		generatedAt: '2026-12-02T08:01:00.000Z',
		reason: 'candidate-adaptation-failed',
		sourceKey: 'mexc-tbc-usdt',
	}];
	document.replay.transitions = transitionFixtures(1);
	document.replay.metrics = metricFixtures(2, 1);
	assert.doesNotThrow(() => buildMarketQualityReplayArtifactManifest(serialize(document)));

	const wrongCategory = clone(document);
	wrongCategory.replay.unavailableRounds = [{
		roundId: '12',
		generatedAt: '2026-12-02T08:01:00.000Z',
		reason: 'invalid-v1-result',
		sourceKey: null,
	}];
	assert.throws(
		() => buildMarketQualityReplayArtifactManifest(serialize(wrongCategory)),
		/unavailable reasons do not match replay total categories/,
	);

	const empty = emptyReplayArtifactObject();
	empty.replay.unavailableRounds = [{
		roundId: '1', generatedAt: '', reason: 'invalid-evaluation-time', sourceKey: null,
	}];
	assert.throws(
		() => buildMarketQualityReplayArtifactManifest(serialize(empty)),
		/unavailable-round details do not match replay totals/,
	);
});

test('reconciles optional round details, transitions and metric counts with replay totals', () => {
	const document = replayArtifactObject();
	document.replay.rounds = [
		evaluatedRoundDetail('10', '2026-12-02T08:00:00.000Z'),
		evaluatedRoundDetail('12', '2026-12-02T08:01:00.000Z'),
	];
	assert.doesNotThrow(() => buildMarketQualityReplayArtifactManifest(serialize(document)));

	const wrongFirstEndpoint = clone(document);
	(wrongFirstEndpoint.replay.rounds[0] as ReturnType<typeof evaluatedRoundDetail>).roundId = '11';
	assert.throws(
		() => buildMarketQualityReplayArtifactManifest(serialize(wrongFirstEndpoint)),
		/complete round details must match the scanned first and last round IDs/,
	);

	const wrongLastEndpoint = clone(document);
	(wrongLastEndpoint.replay.rounds[1] as ReturnType<typeof evaluatedRoundDetail>).roundId = '11';
	assert.throws(
		() => buildMarketQualityReplayArtifactManifest(serialize(wrongLastEndpoint)),
		/complete round details must match the scanned first and last round IDs/,
	);

	const wrongFlag = clone(document);
	const firstRound = wrongFlag.replay.rounds[0] as ReturnType<typeof evaluatedRoundDetail>;
	firstRound.matches = false;
	assert.throws(
		() => buildMarketQualityReplayArtifactManifest(serialize(wrongFlag)),
		/matches flag is inconsistent/,
	);

	const wrongSummary = clone(document);
	wrongSummary.replay.totals.matchedRounds = 1;
	wrongSummary.replay.totals.mismatchedRounds = 1;
	wrongSummary.replay.totals.acceptanceMismatchRounds = 1;
	assert.throws(
		() => buildMarketQualityReplayArtifactManifest(serialize(wrongSummary)),
		/round details do not reconcile/,
	);

	const wrongTransition = clone(document);
	wrongTransition.replay.transitions[0]!.count = 1;
	assert.throws(
		() => buildMarketQualityReplayArtifactManifest(serialize(wrongTransition)),
		/transition count.*does not match evaluated rounds/,
	);

	const wrongMetric = clone(document);
	wrongMetric.replay.metrics[0]!.inputRoundCount = 1;
	assert.throws(
		() => buildMarketQualityReplayArtifactManifest(serialize(wrongMetric)),
		/counts do not reconcile with replay totals/,
	);
});
