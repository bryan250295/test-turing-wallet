import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
	chmod,
	link,
	lstat,
	mkdtemp,
	mkdir,
	readFile,
	readdir,
	rm,
	symlink,
	unlink,
	writeFile,
} from 'node:fs/promises';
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
	MAX_MARKET_QUALITY_REPLAY_ANCHOR_RECORD_BYTES,
	executeMarketQualityReplayAnchor,
	executeMarketQualityReplayAnchorVerification,
	parseMarketQualityReplayAnchorCliArgs,
	readMarketQualityReplayAnchorLedger,
	type MarketQualityReplayAnchorCliOptions,
} from './anchor-market-quality-replay-v2';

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
				value: fingerprintCharacter.repeat(64),
			},
		},
		replay: replayMarketQualityV2([]),
	}, null, 2)}\n`;
}

async function createReplayBundle(
	directory: string,
	name: string,
	fingerprintCharacter = '1',
): Promise<MarketQualityReplayAnchorCliOptions> {
	const inputPath = join(directory, `${name}.json`);
	const manifestPath = `${inputPath}.manifest.json`;
	const artifact = emptyReplayArtifact(fingerprintCharacter);
	const manifest = buildMarketQualityReplayArtifactManifest(artifact);
	await writeFile(inputPath, artifact);
	await writeFile(manifestPath, serializeMarketQualityReplayArtifactManifest(manifest));
	return { inputPath, manifestPath, ledgerDirectory: join(directory, 'ledger') };
}

function recordPath(ledgerDirectory: string, sequence: number) {
	return join(ledgerDirectory, `record-${sequence.toString().padStart(12, '0')}.json`);
}

async function withTemporaryDirectory(
	prefix: string,
	run: (directory: string) => Promise<void>,
) {
	const directory = await mkdtemp(join(tmpdir(), prefix));
	try {
		await run(directory);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}

test('anchor CLI accepts only documented paths, requires a ledger and defaults the manifest', () => {
	assert.deepEqual(parseMarketQualityReplayAnchorCliArgs([
		'--input', 'replay.json', '--ledger', 'anchor-ledger',
	]), {
		inputPath: 'replay.json',
		manifestPath: 'replay.json.manifest.json',
		ledgerDirectory: 'anchor-ledger',
	});
	assert.deepEqual(parseMarketQualityReplayAnchorCliArgs([
		'--ledger=anchor-ledger', '--manifest=custom.json', '--input=replay.json',
	]), {
		inputPath: 'replay.json',
		manifestPath: 'custom.json',
		ledgerDirectory: 'anchor-ledger',
	});

	for (const argv of [
		[], ['replay.json'], ['--unknown'], ['--input', 'replay.json'],
		['--ledger', 'ledger'], ['--input'], ['--ledger'], ['--input='], ['--ledger='],
		['--input', ' replay.json', '--ledger', 'ledger'],
		['--input', 'replay.json ', '--ledger', 'ledger'],
		['--input', 'bad\nname', '--ledger', 'ledger'],
		['--input', 'bad\u0085name', '--ledger', 'ledger'],
		['--input=a', '--input=b', '--ledger=ledger'],
		['--input=a', '--ledger=x', '--ledger=y'],
		['--input=a', '--ledger=x', '--manifest=y', '--manifest=z'],
	]) assert.throws(() => parseMarketQualityReplayAnchorCliArgs(argv));
});

test('valid append is private, durable, idempotent and exactly verifiable by inclusion', async () => {
	await withTemporaryDirectory('market-replay-anchor-good-', async (directory) => {
		const options = await createReplayBundle(directory, 'first');
		const first = await executeMarketQualityReplayAnchor(options, {
			now: () => new Date('2026-12-03T09:10:11.123Z'),
		});
		assert.equal(first.anchored, true);
		assert.equal(first.appended, true);
		assert.equal(first.sequence, 1);
		assert.equal(first.head.sequence, 1);
		assert.equal(first.head.recordDigest, first.recordDigest);
		assert.equal(first.authenticity, 'unsigned-same-host-integrity-only');
		assert.equal(first.limitations, 'not-origin-time-tail-retention-or-external-commitment');

		const ledgerMetadata = await lstat(options.ledgerDirectory);
		const recordMetadata = await lstat(recordPath(options.ledgerDirectory, 1));
		assert.equal(ledgerMetadata.mode & 0o777, 0o700);
		assert.equal(recordMetadata.mode & 0o777, 0o600);
		assert.deepEqual(await readdir(options.ledgerDirectory), ['record-000000000001.json']);

		const inclusion = await executeMarketQualityReplayAnchorVerification(options);
		assert.equal(inclusion.verified, true);
		assert.equal(inclusion.sequence, 1);
		assert.equal(inclusion.recordDigest, first.recordDigest);
		assert.deepEqual(inclusion.head, first.head);

		const second = await executeMarketQualityReplayAnchor(options, {
			now: () => new Date('2027-01-01T00:00:00.000Z'),
		});
		assert.equal(second.appended, false);
		assert.equal(second.recordDigest, first.recordDigest);
		assert.deepEqual(await readdir(options.ledgerDirectory), ['record-000000000001.json']);
		assert.equal(
			(await readdir(directory)).some((name) => name.startsWith('.ledger.anchor-')),
			false,
		);
	});
});

test('concurrent writers for the same bundle converge on exactly one record', async () => {
	await withTemporaryDirectory('market-replay-anchor-same-', async (directory) => {
		const options = await createReplayBundle(directory, 'same');
		const results = await Promise.all([
			executeMarketQualityReplayAnchor(options, {
				now: () => new Date('2026-12-03T10:00:00.000Z'),
			}),
			executeMarketQualityReplayAnchor(options, {
				now: () => new Date('2026-12-03T10:00:00.000Z'),
			}),
		]);
		assert.deepEqual(results.map((result) => result.appended).sort(), [false, true]);
		assert.equal(results[0]!.recordDigest, results[1]!.recordDigest);
		assert.equal(results[0]!.sequence, 1);
		assert.equal(results[1]!.sequence, 1);
		const state = await readMarketQualityReplayAnchorLedger(options.ledgerDirectory);
		assert.equal(state.records.length, 1);
		assert.equal(state.head?.recordDigest.value, results[0]!.recordDigest);
	});
});

test('concurrent writers for different bundles produce one contiguous verified chain', async () => {
	await withTemporaryDirectory('market-replay-anchor-different-', async (directory) => {
		const firstOptions = await createReplayBundle(directory, 'first', '1');
		const secondOptions = await createReplayBundle(directory, 'second', '2');
		const results = await Promise.all([
			executeMarketQualityReplayAnchor(firstOptions, {
				now: () => new Date('2026-12-03T10:01:00.000Z'),
			}),
			executeMarketQualityReplayAnchor(secondOptions, {
				now: () => new Date('2026-12-03T10:01:01.000Z'),
			}),
		]);
		assert.deepEqual(results.map((result) => result.appended), [true, true]);
		assert.deepEqual(results.map((result) => result.sequence).sort(), [1, 2]);

		const state = await readMarketQualityReplayAnchorLedger(firstOptions.ledgerDirectory);
		assert.equal(state.records.length, 2);
		assert.equal(state.records[0]!.sequence, 1);
		assert.equal(state.records[0]!.previousRecordDigest, null);
		assert.equal(state.records[1]!.sequence, 2);
		assert.equal(
			state.records[1]!.previousRecordDigest,
			state.records[0]!.recordDigest.value,
		);
		for (const options of [firstOptions, secondOptions]) {
			const inclusion = await executeMarketQualityReplayAnchorVerification(options);
			assert.equal(inclusion.verified, true);
			assert.equal(inclusion.head.sequence, 2);
		}
	});
});

test('strict ledger verification rejects record tamper, gaps and unexpected entries', async (t) => {
	await t.test('tampered record', async () => {
		await withTemporaryDirectory('market-replay-anchor-tamper-', async (directory) => {
			const options = await createReplayBundle(directory, 'first');
			await executeMarketQualityReplayAnchor(options);
			const path = recordPath(options.ledgerDirectory, 1);
			const record = JSON.parse(await readFile(path, 'utf8')) as { recordedAt: string };
			record.recordedAt = '2026-12-03T23:59:59.999Z';
			await writeFile(path, `${JSON.stringify(record, null, 2)}\n`);
			await assert.rejects(
				readMarketQualityReplayAnchorLedger(options.ledgerDirectory),
				/digest does not match/,
			);
		});
	});

	await t.test('missing sequence', async () => {
		await withTemporaryDirectory('market-replay-anchor-gap-', async (directory) => {
			const firstOptions = await createReplayBundle(directory, 'first', '1');
			const secondOptions = await createReplayBundle(directory, 'second', '2');
			await executeMarketQualityReplayAnchor(firstOptions);
			await executeMarketQualityReplayAnchor(secondOptions);
			await unlink(recordPath(firstOptions.ledgerDirectory, 1));
			await assert.rejects(
				readMarketQualityReplayAnchorLedger(firstOptions.ledgerDirectory),
				/gap, duplicate or non-canonical sequence/,
			);
		});
	});

	await t.test('unexpected entry', async () => {
		await withTemporaryDirectory('market-replay-anchor-unexpected-', async (directory) => {
			const options = await createReplayBundle(directory, 'first');
			await executeMarketQualityReplayAnchor(options);
			await writeFile(join(options.ledgerDirectory, 'notes.txt'), 'not a record\n', { mode: 0o600 });
			await assert.rejects(
				readMarketQualityReplayAnchorLedger(options.ledgerDirectory),
				/unexpected entry/,
			);
		});
	});
});

test('strict ledger verification rejects links, oversized records and unsafe permissions', async (t) => {
	await t.test('record symlink', async () => {
		await withTemporaryDirectory('market-replay-anchor-symlink-', async (directory) => {
			const ledgerDirectory = join(directory, 'ledger');
			const outside = join(directory, 'outside.json');
			await mkdir(ledgerDirectory, { mode: 0o700 });
			await writeFile(outside, '{}\n', { mode: 0o600 });
			await symlink(outside, recordPath(ledgerDirectory, 1));
			await assert.rejects(
				readMarketQualityReplayAnchorLedger(ledgerDirectory),
				/unexpected entry/,
			);
		});
	});

	await t.test('oversized record', async () => {
		await withTemporaryDirectory('market-replay-anchor-oversize-', async (directory) => {
			const ledgerDirectory = join(directory, 'ledger');
			await mkdir(ledgerDirectory, { mode: 0o700 });
			await writeFile(
				recordPath(ledgerDirectory, 1),
				Buffer.alloc(MAX_MARKET_QUALITY_REPLAY_ANCHOR_RECORD_BYTES + 1, 0x20),
				{ mode: 0o600 },
			);
			await assert.rejects(
				readMarketQualityReplayAnchorLedger(ledgerDirectory),
				/maximum allowed size/,
			);
		});
	});

	await t.test('additional hard-link alias', async () => {
		await withTemporaryDirectory('market-replay-anchor-hardlink-', async (directory) => {
			const options = await createReplayBundle(directory, 'first');
			await executeMarketQualityReplayAnchor(options);
			await link(recordPath(options.ledgerDirectory, 1), join(directory, 'record-alias.json'));
			await assert.rejects(
				readMarketQualityReplayAnchorLedger(options.ledgerDirectory),
				/additional hard-link aliases/,
			);
		});
	});

	await t.test('group-readable record and ledger', async () => {
		await withTemporaryDirectory('market-replay-anchor-permissions-', async (directory) => {
			const options = await createReplayBundle(directory, 'first');
			await executeMarketQualityReplayAnchor(options);
			await chmod(recordPath(options.ledgerDirectory, 1), 0o640);
			await assert.rejects(
				readMarketQualityReplayAnchorLedger(options.ledgerDirectory),
				/record must not be accessible by group or other users/,
			);
			await chmod(recordPath(options.ledgerDirectory, 1), 0o600);
			await chmod(options.ledgerDirectory, 0o750);
			await assert.rejects(
				readMarketQualityReplayAnchorLedger(options.ledgerDirectory),
				/directory must not be accessible by group or other users/,
			);
		});
	});
});

test('hard-link failure leaves neither a published record nor a sibling temporary file', async () => {
	await withTemporaryDirectory('market-replay-anchor-link-failure-', async (directory) => {
		const options = await createReplayBundle(directory, 'first');
		const injected = Object.assign(new Error('injected hard-link failure'), { code: 'EIO' });
		await assert.rejects(
			executeMarketQualityReplayAnchor(options, {
				publishOperations: { hardLink: async () => { throw injected; } },
			}),
			/injected hard-link failure/,
		);
		assert.deepEqual(await readdir(options.ledgerDirectory), []);
		assert.equal(
			(await readdir(directory)).some((name) => name.startsWith('.ledger.anchor-')),
			false,
		);
	});
});

test('directory-sync failure preserves a valid record that a normal retry recovers idempotently', async () => {
	await withTemporaryDirectory('market-replay-anchor-sync-failure-', async (directory) => {
		const options = await createReplayBundle(directory, 'first');
		await assert.rejects(
			executeMarketQualityReplayAnchor(options, {
				publishOperations: {
					syncDirectory: async () => { throw new Error('injected directory sync failure'); },
				},
			}),
			/injected directory sync failure/,
		);
		assert.deepEqual(await readdir(options.ledgerDirectory), ['record-000000000001.json']);
		assert.equal(
			(await readdir(directory)).some((name) => name.startsWith('.ledger.anchor-')),
			false,
		);

		const recovered = await executeMarketQualityReplayAnchor(options);
		assert.equal(recovered.anchored, true);
		assert.equal(recovered.appended, false);
		assert.equal(recovered.sequence, 1);
		assert.equal((await executeMarketQualityReplayAnchorVerification(options)).verified, true);
	});
});

test('retained-chain verification cannot detect contiguous tail truncation without an external head', async () => {
	await withTemporaryDirectory('market-replay-anchor-tail-', async (directory) => {
		const firstOptions = await createReplayBundle(directory, 'first', '1');
		const secondOptions = await createReplayBundle(directory, 'second', '2');
		const first = await executeMarketQualityReplayAnchor(firstOptions);
		await executeMarketQualityReplayAnchor(secondOptions);
		await unlink(recordPath(firstOptions.ledgerDirectory, 2));

		const retained = await readMarketQualityReplayAnchorLedger(firstOptions.ledgerDirectory);
		assert.equal(retained.records.length, 1);
		assert.equal(retained.head?.recordDigest.value, first.recordDigest);
		assert.equal((await executeMarketQualityReplayAnchorVerification(firstOptions)).verified, true);
		await assert.rejects(
			executeMarketQualityReplayAnchorVerification(secondOptions),
			/not included in the retained local anchor chain/,
		);
	});
});

test('direct verification rejects a valid but unanchored replay pair', async () => {
	await withTemporaryDirectory('market-replay-anchor-unanchored-', async (directory) => {
		const anchored = await createReplayBundle(directory, 'anchored', '1');
		const unanchored = await createReplayBundle(directory, 'unanchored', '2');
		await executeMarketQualityReplayAnchor(anchored);
		await assert.rejects(
			executeMarketQualityReplayAnchorVerification(unanchored),
			/not included in the retained local anchor chain/,
		);
	});
});

test('anchor and inclusion CLI mains emit concise success and sanitized failure output', async () => {
	await withTemporaryDirectory('market-replay-anchor-main-', async (directory) => {
		const options = await createReplayBundle(directory, 'first');
		const anchorScript = join(__dirname, 'anchor-market-quality-replay-v2.ts');
		const verifyScript = join(__dirname, 'verify-market-quality-replay-anchor-v2.ts');
		const commonArgs = [
			'--input', options.inputPath,
			'--manifest', options.manifestPath,
			'--ledger', options.ledgerDirectory,
		];
		const anchor = spawnSync(process.execPath, [
			'--import', 'tsx', anchorScript, ...commonArgs,
		], { cwd: join(__dirname, '..'), encoding: 'utf8' });
		assert.equal(anchor.status, 0, anchor.stderr);
		assert.equal(anchor.stderr, '');
		assert.equal(anchor.stdout.trim().split('\n').length, 1);
		const anchorOutput = JSON.parse(anchor.stdout) as Record<string, unknown>;
		assert.equal(anchorOutput.anchored, true);
		assert.equal(anchorOutput.appended, true);
		assert.equal(anchorOutput.authenticity, 'unsigned-same-host-integrity-only');

		const verification = spawnSync(process.execPath, [
			'--import', 'tsx', verifyScript, ...commonArgs,
		], { cwd: join(__dirname, '..'), encoding: 'utf8' });
		assert.equal(verification.status, 0, verification.stderr);
		assert.equal(verification.stderr, '');
		assert.equal(verification.stdout.trim().split('\n').length, 1);
		const verifyOutput = JSON.parse(verification.stdout) as Record<string, unknown>;
		assert.equal(verifyOutput.verified, true);
		assert.equal(verifyOutput.inclusion, 'exact-replay-bundle-found-in-local-hash-chain');

		const sensitiveMissingPath = join(directory, 'sensitive-name-that-must-not-leak.json');
		const anchorFailure = spawnSync(process.execPath, [
			'--import', 'tsx', anchorScript,
			'--input', sensitiveMissingPath,
			'--ledger', options.ledgerDirectory,
		], { cwd: join(__dirname, '..'), encoding: 'utf8' });
		assert.equal(anchorFailure.status, 1);
		assert.equal(anchorFailure.stdout, '');
		assert.equal(anchorFailure.stderr.trim().split('\n').length, 1);
		assert.equal(anchorFailure.stderr.includes(sensitiveMissingPath), false);
		assert.match(anchorFailure.stderr, /^Market quality replay anchoring failed:/);

		const verifyFailure = spawnSync(process.execPath, [
			'--import', 'tsx', verifyScript,
			'--input', sensitiveMissingPath,
			'--ledger', options.ledgerDirectory,
		], { cwd: join(__dirname, '..'), encoding: 'utf8' });
		assert.equal(verifyFailure.status, 1);
		assert.equal(verifyFailure.stdout, '');
		assert.equal(verifyFailure.stderr.trim().split('\n').length, 1);
		assert.equal(verifyFailure.stderr.includes(sensitiveMissingPath), false);
		assert.match(verifyFailure.stderr, /^Market quality replay anchor verification failed:/);
	});
});
