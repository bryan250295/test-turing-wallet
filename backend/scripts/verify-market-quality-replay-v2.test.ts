import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { MARKET_LEARNING_ROUND_POLICY, MARKET_QUALITY_POLICY } from '../../shared/src/config/market';
import { MARKET_LEARNING_REPLAY_BATCH_LIMIT } from '../src/market/market-rounds.repository';
import {
	buildMarketQualityReplayArtifactManifest,
	serializeMarketQualityReplayArtifactManifest,
} from '../src/market/market-quality-replay-artifact';
import { replayMarketQualityV2 } from '../src/market/market-quality-replay-v2';
import {
	MAX_MARKET_QUALITY_REPLAY_ARTIFACT_BYTES,
	MAX_MARKET_QUALITY_REPLAY_MANIFEST_BYTES,
	executeMarketQualityReplayVerification,
	hasSameFileIdentityAndType,
	parseVerifyMarketQualityReplayCliArgs,
	readBoundedStableRegularFile,
} from './verify-market-quality-replay-v2';

function emptyReplayArtifact() {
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
			batchLimit: MARKET_LEARNING_REPLAY_BATCH_LIMIT,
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
				value: '1'.repeat(64),
			},
		},
		replay: replayMarketQualityV2([]),
	}, null, 2)}\n`;
}

async function createReplayBundle(directory: string) {
	const inputPath = join(directory, 'replay.json');
	const manifestPath = `${inputPath}.manifest.json`;
	const artifact = emptyReplayArtifact();
	const manifest = buildMarketQualityReplayArtifactManifest(artifact);
	await writeFile(inputPath, artifact);
	await writeFile(manifestPath, serializeMarketQualityReplayArtifactManifest(manifest));
	return { artifact, inputPath, manifestPath };
}

test('verifier CLI accepts only documented paths and defaults the detached manifest', () => {
	assert.deepEqual(parseVerifyMarketQualityReplayCliArgs(['--input', 'replay.json']), {
		inputPath: 'replay.json',
		manifestPath: 'replay.json.manifest.json',
	});
	assert.deepEqual(parseVerifyMarketQualityReplayCliArgs([
		'--manifest=custom.json', '--input=replay.json',
	]), {
		inputPath: 'replay.json',
		manifestPath: 'custom.json',
	});

	for (const argv of [
		[], ['replay.json'], ['--unknown'], ['--input'], ['--input='],
		['--input', ' replay.json'], ['--input', 'replay.json '], ['--input', 'bad\nname'],
		['--input', 'bad\u0085name'],
		['--input=a', '--input=b'], ['--manifest'], ['--manifest='],
		['--input=a', '--manifest=x', '--manifest=y'],
	]) assert.throws(() => parseVerifyMarketQualityReplayCliArgs(argv));
});

test('bounded reader rejects symlinks, directories and oversized regular files', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'market-replay-verify-reader-'));
	try {
		const regular = join(directory, 'regular.json');
		const linked = join(directory, 'linked.json');
		const oversized = join(directory, 'oversized.json');
		await writeFile(regular, '{}\n');
		await symlink(regular, linked);
		await writeFile(oversized, Buffer.alloc(17, 0x20));

		await assert.rejects(readBoundedStableRegularFile(linked, 100, 'Test input'));
		await assert.rejects(readBoundedStableRegularFile(linked, 100, 'Test input', { forceNoFollowUnavailable: true }));
		assert.deepEqual(
			await readBoundedStableRegularFile(regular, 100, 'Test input', { forceNoFollowUnavailable: true }),
			Buffer.from('{}\n'),
		);
		await assert.rejects(
			readBoundedStableRegularFile(directory, 100, 'Test input'),
			/regular file/,
		);
		await assert.rejects(
			readBoundedStableRegularFile(oversized, 16, 'Test input'),
			/maximum allowed size/,
		);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test('O_NOFOLLOW fallback binds the opened descriptor to pre-open device, inode and type', () => {
	const regularMode = 0o100600n;
	const directoryMode = 0o040700n;
	const baseline = { dev: 1n, ino: 2n, mode: regularMode };
	assert.equal(hasSameFileIdentityAndType(baseline, { ...baseline }), true);
	assert.equal(hasSameFileIdentityAndType(baseline, { ...baseline, dev: 3n }), false);
	assert.equal(hasSameFileIdentityAndType(baseline, { ...baseline, ino: 3n }), false);
	assert.equal(hasSameFileIdentityAndType(baseline, { ...baseline, mode: directoryMode }), false);
});

test('offline verifier accepts a matching default manifest and performs no writes', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'market-replay-verify-good-'));
	try {
		const { inputPath } = await createReplayBundle(directory);
		const before = await readdir(directory);
		const summary = await executeMarketQualityReplayVerification(
			parseVerifyMarketQualityReplayCliArgs(['--input', inputPath]),
		);
		assert.deepEqual(await readdir(directory), before);
		assert.equal(summary.verified, true);
		assert.equal(summary.integrity, 'exact-bytes-and-critical-summary-verified');
		assert.equal(summary.authenticity, 'unsigned-integrity-only');
		assert.equal(summary.artifact.algorithm, 'sha256');
		assert.match(summary.artifact.digest, /^[0-9a-f]{64}$/);
		assert.equal(summary.artifact.byteLength, Buffer.byteLength(emptyReplayArtifact()));
		assert.equal(summary.inputFingerprint, '1'.repeat(64));
		assert.equal(summary.throughRoundId, null);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test('offline verifier rejects artifact tampering and a missing input without writing files', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'market-replay-verify-bad-'));
	try {
		const { inputPath, manifestPath } = await createReplayBundle(directory);
		await writeFile(inputPath, `${emptyReplayArtifact()} `);
		const beforeTamperCheck = await readdir(directory);
		await assert.rejects(executeMarketQualityReplayVerification({ inputPath, manifestPath }));
		assert.deepEqual(await readdir(directory), beforeTamperCheck);

		const missingPath = join(directory, 'missing.json');
		const beforeMissingCheck = await readdir(directory);
		await assert.rejects(executeMarketQualityReplayVerification({
			inputPath: missingPath,
			manifestPath: `${missingPath}.manifest.json`,
		}));
		assert.deepEqual(await readdir(directory), beforeMissingCheck);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test('offline verifier rejects an oversized artifact or detached manifest before parsing it', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'market-replay-verify-size-'));
	try {
		const { inputPath, manifestPath } = await createReplayBundle(directory);
		await writeFile(manifestPath, Buffer.alloc(MAX_MARKET_QUALITY_REPLAY_MANIFEST_BYTES + 1, 0x20));
		await assert.rejects(
			executeMarketQualityReplayVerification({ inputPath, manifestPath }),
			/maximum allowed size/,
		);

		await createReplayBundle(directory);
		await truncate(inputPath, MAX_MARKET_QUALITY_REPLAY_ARTIFACT_BYTES + 1);
		await assert.rejects(
			executeMarketQualityReplayVerification({ inputPath, manifestPath }),
			/maximum allowed size/,
		);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test('CLI main emits one concise success object and one sanitized failure line with nonzero exit', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'market-replay-verify-main-'));
	try {
		const { inputPath } = await createReplayBundle(directory);
		const script = join(__dirname, 'verify-market-quality-replay-v2.ts');
		const success = spawnSync(process.execPath, [
			'--import', 'tsx', script, '--input', inputPath,
		], { cwd: join(__dirname, '..'), encoding: 'utf8' });
		assert.equal(success.status, 0, success.stderr);
		assert.equal(success.stderr, '');
		assert.equal(success.stdout.trim().split('\n').length, 1);
		const output = JSON.parse(success.stdout) as Record<string, unknown>;
		assert.equal(output.verified, true);
		assert.equal(output.authenticity, 'unsigned-integrity-only');
		assert.equal(output.integrity, 'exact-bytes-and-critical-summary-verified');

		const missingPath = join(directory, 'sensitive-name-that-must-not-leak.json');
		const failure = spawnSync(process.execPath, [
			'--import', 'tsx', script, '--input', missingPath,
		], { cwd: join(__dirname, '..'), encoding: 'utf8' });
		assert.equal(failure.status, 1);
		assert.equal(failure.stdout, '');
		assert.equal(failure.stderr.trim().split('\n').length, 1);
		assert.equal(failure.stderr.includes(missingPath), false);
		assert.match(failure.stderr, /^Market quality replay verification failed:/);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
