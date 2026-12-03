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
import { keccak256, stringToHex, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { MARKET_LEARNING_ROUND_POLICY, MARKET_QUALITY_POLICY } from '../../shared/src/config/market';
import { MARKET_LEARNING_REPLAY_BATCH_LIMIT } from '../src/market/market-rounds.repository';
import {
	buildMarketQualityReplayArtifactManifest,
	serializeMarketQualityReplayArtifactManifest,
} from '../src/market/market-quality-replay-artifact';
import { replayMarketQualityV2 } from '../src/market/market-quality-replay-v2';
import {
	executeMarketQualityReplayAnchor,
	type MarketQualityReplayAnchorCliOptions,
} from './anchor-market-quality-replay-v2';
import {
	executeMarketQualityReplayCheckpoint,
	parseMarketQualityReplayCheckpointCliArgs,
	readMarketQualityReplayCheckpointState,
	type MarketQualityReplayCheckpointCliOptions,
} from './checkpoint-market-quality-replay-anchor-v1';
import {
	executeMarketQualityReplayCheckpointVerification,
	parseVerifyMarketQualityReplayCheckpointCliArgs,
	type VerifyMarketQualityReplayCheckpointCliOptions,
} from './verify-market-quality-replay-checkpoint-v1';

// Public deterministic fixture keys only. Never use them for a deployed signer.
const PRIVATE_KEY = `0x${'33'.repeat(32)}` as Hex;
const OTHER_PRIVATE_KEY = `0x${'44'.repeat(32)}` as Hex;
const ACCOUNT = privateKeyToAccount(PRIVATE_KEY);
const OTHER_ACCOUNT = privateKeyToAccount(OTHER_PRIVATE_KEY);
const LEDGER_ID = keccak256(stringToHex('checkpoint-cli-test-ledger-v1'));
const DEPLOYMENT_ID = keccak256(stringToHex('checkpoint-cli-test-deployment-v1'));
const OTHER_LEDGER_ID = keccak256(stringToHex('checkpoint-cli-test-other-ledger'));
const OTHER_DEPLOYMENT_ID = keccak256(stringToHex('checkpoint-cli-test-other-deployment'));
const KEY_ID = 'replay-checkpoint-cli-test-1';
const GENESIS_TIME = 1_796_256_100n;

interface CheckpointFixture {
	directory: string;
	anchor: MarketQualityReplayAnchorCliOptions;
	options: MarketQualityReplayCheckpointCliOptions;
}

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

function checkpointRecordPath(stateDirectory: string, index: number) {
	return join(stateDirectory, `checkpoint-${index.toString().padStart(12, '0')}.json`);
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

async function createCheckpointFixture(directory: string): Promise<CheckpointFixture> {
	const anchor = await createReplayBundle(directory, 'first', '1');
	await executeMarketQualityReplayAnchor(anchor, {
		now: () => new Date('2026-12-03T09:10:11.123Z'),
	});
	const privateKeyPath = join(directory, 'checkpoint-signer.key');
	const outputDirectory = join(directory, 'exports');
	await writeFile(privateKeyPath, `${PRIVATE_KEY}\n`, { mode: 0o600 });
	await mkdir(outputDirectory, { mode: 0o700 });
	return {
		directory,
		anchor,
		options: {
			ledgerDirectory: anchor.ledgerDirectory,
			stateDirectory: join(directory, 'checkpoint-state'),
			outputPath: join(outputDirectory, 'checkpoint-1.json'),
			privateKeyPath,
			ledgerId: LEDGER_ID,
			deploymentId: DEPLOYMENT_ID,
			keyId: KEY_ID,
			expectedSignerAddress: ACCOUNT.address,
			expectedStateHead: null,
		},
	};
}

function verifierOptions(
	fixture: CheckpointFixture,
	expectedCheckpointId: Hex,
	checkpointPath = fixture.options.outputPath,
	overrides: Partial<VerifyMarketQualityReplayCheckpointCliOptions> = {},
): VerifyMarketQualityReplayCheckpointCliOptions {
	return {
		checkpointPath,
		ledgerDirectory: fixture.options.ledgerDirectory,
		ledgerId: LEDGER_ID,
		deploymentId: DEPLOYMENT_ID,
		expectedKeyId: KEY_ID,
		expectedSignerAddress: ACCOUNT.address,
		expectedCheckpointId,
		minimumSequence: null,
		requireCurrentHead: false,
		allowHistorical: true,
		...overrides,
	};
}

async function appendSecondAnchor(fixture: CheckpointFixture) {
	const second = await createReplayBundle(fixture.directory, 'second', '2');
	await executeMarketQualityReplayAnchor(second, {
		now: () => new Date('2026-12-03T09:11:12.123Z'),
	});
	return second;
}

async function createTwoCheckpointFixture(directory: string) {
	const fixture = await createCheckpointFixture(directory);
	const first = await executeMarketQualityReplayCheckpoint(fixture.options, {
		nowSeconds: () => GENESIS_TIME,
	});
	await appendSecondAnchor(fixture);
	const secondOutputPath = join(directory, 'exports', 'checkpoint-2.json');
	const second = await executeMarketQualityReplayCheckpoint({
		...fixture.options,
		outputPath: secondOutputPath,
		expectedStateHead: first.checkpointId,
	}, {
		nowSeconds: () => GENESIS_TIME + 60n,
	});
	return { fixture, first, second, secondOutputPath };
}

test('checkpoint and verifier CLI parsers pin all identities and strict policies', () => {
	const checkpoint = parseMarketQualityReplayCheckpointCliArgs([
		'--ledger=ledger', '--state=state', '--output=checkpoint.json',
		'--private-key=signer.key', `--ledger-id=${LEDGER_ID}`,
		`--deployment-id=${DEPLOYMENT_ID}`, `--key-id=${KEY_ID}`,
		`--expected-signer-address=${ACCOUNT.address}`,
		'--expected-state-head=none',
	]);
	assert.deepEqual(checkpoint, {
		ledgerDirectory: 'ledger',
		stateDirectory: 'state',
		outputPath: 'checkpoint.json',
		privateKeyPath: 'signer.key',
		ledgerId: LEDGER_ID,
		deploymentId: DEPLOYMENT_ID,
		keyId: KEY_ID,
		expectedSignerAddress: ACCOUNT.address,
		expectedStateHead: null,
	});

	const verifier = parseVerifyMarketQualityReplayCheckpointCliArgs([
		'--checkpoint', 'checkpoint.json', '--ledger', 'ledger',
		'--ledger-id', LEDGER_ID, '--deployment-id', DEPLOYMENT_ID,
		'--expected-key-id', KEY_ID,
		'--expected-signer-address', ACCOUNT.address,
		'--expected-checkpoint-id', LEDGER_ID,
		'--minimum-sequence', '2', '--require-current-head',
	]);
	assert.deepEqual(verifier, {
		checkpointPath: 'checkpoint.json',
		ledgerDirectory: 'ledger',
		ledgerId: LEDGER_ID,
		deploymentId: DEPLOYMENT_ID,
		expectedKeyId: KEY_ID,
		expectedSignerAddress: ACCOUNT.address,
		expectedCheckpointId: LEDGER_ID,
		minimumSequence: 2,
		requireCurrentHead: true,
		allowHistorical: false,
	});

	assert.throws(() => parseMarketQualityReplayCheckpointCliArgs([
		'--ledger', 'ledger', '--unknown', 'value',
	]));
	assert.throws(() => parseVerifyMarketQualityReplayCheckpointCliArgs([
		'--checkpoint', 'checkpoint.json', '--minimum-sequence', '02',
	]));
	const verifierBase = [
		'--checkpoint', 'checkpoint.json', '--ledger', 'ledger',
		'--ledger-id', LEDGER_ID, '--deployment-id', DEPLOYMENT_ID,
		'--expected-key-id', KEY_ID, '--expected-signer-address', ACCOUNT.address,
		'--expected-checkpoint-id', LEDGER_ID,
	];
	assert.throws(
		() => parseVerifyMarketQualityReplayCheckpointCliArgs(verifierBase),
		/Exactly one of --require-current-head or --allow-historical/,
	);
	assert.throws(
		() => parseVerifyMarketQualityReplayCheckpointCliArgs([
			...verifierBase, '--require-current-head', '--allow-historical',
		]),
		/Exactly one of --require-current-head or --allow-historical/,
	);
});

test('genesis checkpoint is signed, persisted with safe modes and locally verifiable', async () => {
	await withTemporaryDirectory('market-replay-checkpoint-genesis-', async (directory) => {
		const fixture = await createCheckpointFixture(directory);
		const result = await executeMarketQualityReplayCheckpoint(fixture.options, {
			nowSeconds: () => GENESIS_TIME,
		});
		assert.equal(result.checkpointed, true);
		assert.equal(result.stateAppended, true);
		assert.equal(result.outputPublished, true);
		assert.equal(result.authenticity, 'single-dedicated-eip712-signer');
		assert.equal(result.coverage, 'signed-anchor-prefix');
		assert.equal(result.limitations, 'not-quorum-trusted-time-external-retention-or-latest-selection');
		assert.equal(result.checkpointIndex, 1);
		assert.equal(result.anchorSequence, 1);
		assert.equal(result.currentHeadSequence, 1);
		assert.equal(result.unsignedTailRecords, 0);

		const statePath = checkpointRecordPath(fixture.options.stateDirectory, 1);
		assert.equal((await lstat(fixture.options.stateDirectory)).mode & 0o777, 0o700);
		assert.equal((await lstat(statePath)).mode & 0o777, 0o600);
		assert.equal((await lstat(fixture.options.outputPath)).mode & 0o777, 0o644);
		assert.equal(await readFile(statePath, 'utf8'), await readFile(fixture.options.outputPath, 'utf8'));

		const envelope = JSON.parse(await readFile(fixture.options.outputPath, 'utf8')) as {
			checkpointId: Hex;
			message: Record<string, string>;
			signer: { keyId: string; address: Address };
			signature: Hex;
		};
		assert.equal(envelope.checkpointId, result.checkpointId);
		assert.equal(envelope.message.checkpointIndex, '1');
		assert.equal(envelope.message.anchorSequence, '1');
		assert.equal(envelope.message.signedAt, GENESIS_TIME.toString());
		assert.equal(envelope.signer.keyId, KEY_ID);
		assert.equal(envelope.signer.address, ACCOUNT.address);
		assert.match(envelope.signature, /^0x[0-9a-f]{130}$/);

		const verification = await executeMarketQualityReplayCheckpointVerification(
			verifierOptions(fixture, result.checkpointId, fixture.options.outputPath, {
				requireCurrentHead: true,
				allowHistorical: false,
			}),
		);
		assert.equal(verification.authenticated, true);
		assert.equal(verification.verificationScope, 'current-local-head');
		assert.equal(verification.signatureValid, true);
		assert.equal(verification.expectedIdentityMatched, true);
		assert.equal(verification.localChainValid, true);
		assert.equal(verification.checkpointIncluded, true);
		assert.equal(verification.currentHeadMatched, true);
		assert.equal(verification.unsignedTailRecords, 0);
	});
});

test('an exact rerun is idempotent for signer state and public output', async () => {
	await withTemporaryDirectory('market-replay-checkpoint-idempotent-', async (directory) => {
		const fixture = await createCheckpointFixture(directory);
		const first = await executeMarketQualityReplayCheckpoint(fixture.options, {
			nowSeconds: () => GENESIS_TIME,
		});
		const original = await readFile(fixture.options.outputPath, 'utf8');
		const second = await executeMarketQualityReplayCheckpoint({
			...fixture.options,
			expectedStateHead: first.checkpointId,
		}, {
			// The caller pins the retained state head out of band on every rerun.
			nowSeconds: () => GENESIS_TIME + 99n,
		});
		assert.equal(second.stateAppended, false);
		assert.equal(second.outputPublished, false);
		assert.equal(second.checkpointId, first.checkpointId);
		assert.equal(second.checkpointIndex, 1);
		assert.equal(await readFile(fixture.options.outputPath, 'utf8'), original);
		assert.deepEqual(await readdir(fixture.options.stateDirectory), [
			'checkpoint-000000000001.json',
		]);
	});
});

test('an out-of-band state-head pin rejects reset, rollback and a missing state path', async () => {
	await withTemporaryDirectory('market-replay-checkpoint-state-pin-', async (directory) => {
		const fixture = await createCheckpointFixture(directory);
		const first = await executeMarketQualityReplayCheckpoint(fixture.options, {
			nowSeconds: () => GENESIS_TIME,
		});
		await assert.rejects(
			executeMarketQualityReplayCheckpoint({
				...fixture.options,
				outputPath: join(directory, 'exports', 'reset.json'),
				expectedStateHead: null,
			}),
			/does not match the independently expected state head/,
		);
		const stateAlias = join(directory, 'state-alias');
		await symlink(fixture.options.stateDirectory, stateAlias);
		await assert.rejects(
			executeMarketQualityReplayCheckpoint({
				...fixture.options,
				outputPath: join(stateAlias, 'aliased-output.json'),
				expectedStateHead: first.checkpointId,
			}),
			/outside the anchor ledger and signer state directories/,
		);

		await unlink(checkpointRecordPath(fixture.options.stateDirectory, 1));
		await assert.rejects(
			executeMarketQualityReplayCheckpoint({
				...fixture.options,
				outputPath: join(directory, 'exports', 'rollback.json'),
				expectedStateHead: first.checkpointId,
			}),
			/does not match the independently expected state head/,
		);
		await assert.rejects(
			executeMarketQualityReplayCheckpoint({
				...fixture.options,
				stateDirectory: join(directory, 'missing-state'),
				outputPath: join(directory, 'exports', 'missing-state.json'),
				expectedStateHead: first.checkpointId,
			}),
			/no such file|ENOENT/i,
		);
	});
});

test('genesis containment fails before creating state inside the anchor ledger', async (t) => {
	await t.test('direct ledger child', async () => {
		await withTemporaryDirectory('market-replay-checkpoint-state-in-ledger-', async (directory) => {
			const fixture = await createCheckpointFixture(directory);
			const stateDirectory = join(fixture.options.ledgerDirectory, 'checkpoint-state');
			const ledgerEntries = await readdir(fixture.options.ledgerDirectory);

			await assert.rejects(
				executeMarketQualityReplayCheckpoint({
					...fixture.options,
					stateDirectory,
				}),
				/ledger and checkpoint signer state must be separate directories/,
			);

			assert.deepEqual(await readdir(fixture.options.ledgerDirectory), ledgerEntries);
			await assert.rejects(lstat(stateDirectory), /ENOENT/);
			await assert.rejects(lstat(fixture.options.outputPath), /ENOENT/);
		});
	});

	await t.test('symlinked parent resolving to the ledger', async () => {
		await withTemporaryDirectory('market-replay-checkpoint-state-ledger-alias-', async (directory) => {
			const fixture = await createCheckpointFixture(directory);
			const ledgerAlias = join(directory, 'ledger-alias');
			const stateDirectory = join(ledgerAlias, 'checkpoint-state');
			const realStateDirectory = join(fixture.options.ledgerDirectory, 'checkpoint-state');
			const ledgerEntries = await readdir(fixture.options.ledgerDirectory);
			await symlink(fixture.options.ledgerDirectory, ledgerAlias, 'dir');

			await assert.rejects(
				executeMarketQualityReplayCheckpoint({
					...fixture.options,
					stateDirectory,
				}),
				/ledger and checkpoint signer state must be separate directories/,
			);

			assert.deepEqual(await readdir(fixture.options.ledgerDirectory), ledgerEntries);
			await assert.rejects(lstat(realStateDirectory), /ENOENT/);
			await assert.rejects(lstat(fixture.options.outputPath), /ENOENT/);
		});
	});
});

test('dot-dot-prefixed names cannot evade output containment', async (t) => {
	await t.test('state child named ..checkpoint.json', async () => {
		await withTemporaryDirectory('market-replay-checkpoint-state-dotdot-', async (directory) => {
			const fixture = await createCheckpointFixture(directory);
			const outputPath = join(fixture.options.stateDirectory, '..checkpoint.json');
			await assert.rejects(
				executeMarketQualityReplayCheckpoint({ ...fixture.options, outputPath }),
				/outside the anchor ledger and signer state directories/,
			);
			assert.deepEqual(await readdir(fixture.options.stateDirectory), []);
			await assert.rejects(lstat(outputPath), /ENOENT/);
		});
	});

	await t.test('ledger child named ..checkpoint.json', async () => {
		await withTemporaryDirectory('market-replay-checkpoint-ledger-dotdot-', async (directory) => {
			const fixture = await createCheckpointFixture(directory);
			const outputPath = join(fixture.options.ledgerDirectory, '..checkpoint.json');
			await assert.rejects(
				executeMarketQualityReplayCheckpoint({ ...fixture.options, outputPath }),
				/outside the anchor ledger and signer state directories/,
			);
			assert.deepEqual(await readdir(fixture.options.ledgerDirectory), [
				'record-000000000001.json',
			]);
			assert.deepEqual(await readdir(fixture.options.stateDirectory), []);
			await assert.rejects(lstat(outputPath), /ENOENT/);
		});
	});

	await t.test('state directory itself may be a ..state sibling without weakening containment', async () => {
		await withTemporaryDirectory('market-replay-checkpoint-hidden-state-', async (directory) => {
			const fixture = await createCheckpointFixture(directory);
			const stateDirectory = join(directory, '..state');
			const outputPath = join(stateDirectory, '..checkpoint.json');
			await assert.rejects(
				executeMarketQualityReplayCheckpoint({
					...fixture.options,
					stateDirectory,
					outputPath,
				}),
				/outside the anchor ledger and signer state directories/,
			);
			assert.deepEqual(await readdir(stateDirectory), []);
			await assert.rejects(lstat(outputPath), /ENOENT/);
		});
	});
});

test('a successor signs the new head while the old file proves only its prefix', async () => {
	await withTemporaryDirectory('market-replay-checkpoint-successor-', async (directory) => {
		const { fixture, first, second, secondOutputPath } = await createTwoCheckpointFixture(directory);
		assert.equal(second.stateAppended, true);
		assert.equal(second.outputPublished, true);
		assert.equal(second.checkpointIndex, 2);
		assert.equal(second.anchorSequence, 2);
		assert.notEqual(second.checkpointId, first.checkpointId);

		const state = await readMarketQualityReplayCheckpointState(fixture.options.stateDirectory, {
			ledgerId: LEDGER_ID,
			deploymentId: DEPLOYMENT_ID,
			signer: { keyId: KEY_ID, address: ACCOUNT.address },
		});
		assert.equal(state.checkpoints.length, 2);
		assert.equal(state.head?.checkpointId, second.checkpointId);
		assert.equal(state.checkpoints[1]!.message.previousCheckpointId, first.checkpointId);

		const old = await executeMarketQualityReplayCheckpointVerification(
			verifierOptions(fixture, first.checkpointId, fixture.options.outputPath),
		);
		assert.equal(old.checkpointSequence, 1);
		assert.equal(old.currentHeadSequence, 2);
		assert.equal(old.currentHeadMatched, false);
		assert.equal(old.unsignedTailRecords, 1);

		const current = await executeMarketQualityReplayCheckpointVerification(
			verifierOptions(fixture, second.checkpointId, secondOutputPath, {
				minimumSequence: 2,
				requireCurrentHead: true,
				allowHistorical: false,
			}),
		);
		assert.equal(current.checkpointIndex, 2);
		assert.equal(current.checkpointSequence, 2);
		assert.equal(current.currentHeadMatched, true);
		assert.equal(current.unsignedTailRecords, 0);

		await assert.rejects(
			executeMarketQualityReplayCheckpointVerification(
				verifierOptions(fixture, first.checkpointId, fixture.options.outputPath, {
					requireCurrentHead: true,
					allowHistorical: false,
				}),
			),
			/newer than the supplied checkpoint/,
		);
		await assert.rejects(
			executeMarketQualityReplayCheckpointVerification(
				verifierOptions(fixture, first.checkpointId, fixture.options.outputPath, {
					minimumSequence: 2,
				}),
			),
			/older than the independently required minimum sequence/,
		);
	});
});

test('exported verifier executor fail-closes invalid runtime policies', async (t) => {
	await withTemporaryDirectory('market-replay-checkpoint-runtime-policy-', async (directory) => {
		const { fixture, first } = await createTwoCheckpointFixture(directory);
		const historical = await executeMarketQualityReplayCheckpointVerification(
			verifierOptions(fixture, first.checkpointId, fixture.options.outputPath),
		);
		assert.equal(historical.currentHeadMatched, false);
		assert.equal(historical.verificationScope, 'historical-signed-prefix');

		for (const policy of [
			{ name: 'neither mode', requireCurrentHead: false, allowHistorical: false },
			{ name: 'both modes', requireCurrentHead: true, allowHistorical: true },
		]) {
			await t.test(policy.name, async () => {
				await assert.rejects(
					executeMarketQualityReplayCheckpointVerification(
						verifierOptions(fixture, first.checkpointId, fixture.options.outputPath, policy),
					),
					/Exactly one of requireCurrentHead or allowHistorical must be true/,
				);
			});
		}

		await t.test('invalid minimumSequence values', async () => {
			for (const minimumSequence of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
				await assert.rejects(
					executeMarketQualityReplayCheckpointVerification(
						verifierOptions(fixture, first.checkpointId, fixture.options.outputPath, {
							minimumSequence,
						}),
					),
					/minimumSequence must be null or a positive safe integer/,
				);
			}
		});
	});
});

test('verification rejects the wrong ledger, deployment, key ID and signer address', async (t) => {
	await withTemporaryDirectory('market-replay-checkpoint-identities-', async (directory) => {
		const fixture = await createCheckpointFixture(directory);
		const checkpoint = await executeMarketQualityReplayCheckpoint(fixture.options, {
			nowSeconds: () => GENESIS_TIME,
		});
		const cases: Array<{
			name: string;
			overrides: Partial<VerifyMarketQualityReplayCheckpointCliOptions>;
			error: RegExp;
		}> = [
			{ name: 'ledger ID', overrides: { ledgerId: OTHER_LEDGER_ID }, error: /ledger ID does not match/ },
			{ name: 'deployment ID', overrides: { deploymentId: OTHER_DEPLOYMENT_ID }, error: /deployment ID does not match/ },
			{ name: 'key ID', overrides: { expectedKeyId: 'wrong-checkpoint-key' }, error: /embedded signer does not match/ },
			{ name: 'signer address', overrides: { expectedSignerAddress: OTHER_ACCOUNT.address }, error: /embedded signer does not match/ },
			{ name: 'checkpoint ID', overrides: { expectedCheckpointId: OTHER_LEDGER_ID }, error: /independently expected checkpoint ID/ },
		];
		for (const entry of cases) {
			await t.test(entry.name, async () => {
				await assert.rejects(
					executeMarketQualityReplayCheckpointVerification(
						verifierOptions(fixture, checkpoint.checkpointId, fixture.options.outputPath, entry.overrides),
					),
					entry.error,
				);
			});
		}

		await t.test('exporter address does not match the key', async () => {
			await assert.rejects(
				executeMarketQualityReplayCheckpoint({
					...fixture.options,
					stateDirectory: join(directory, 'wrong-address-state'),
					outputPath: join(directory, 'exports', 'wrong-address.json'),
					expectedSignerAddress: OTHER_ACCOUNT.address,
				}),
				/private key does not match the expected dedicated signer/,
			);
		});
	});
});

test('exporter rejects symlinked, hard-linked and over-permissive key files', async (t) => {
	await withTemporaryDirectory('market-replay-checkpoint-key-safety-', async (directory) => {
		const fixture = await createCheckpointFixture(directory);

		await t.test('symbolic link', async () => {
			const target = join(directory, 'symlink-target.key');
			const keyPath = join(directory, 'symlink.key');
			await writeFile(target, `${PRIVATE_KEY}\n`, { mode: 0o600 });
			await symlink(target, keyPath);
			await assert.rejects(
				executeMarketQualityReplayCheckpoint({
					...fixture.options,
					privateKeyPath: keyPath,
					stateDirectory: join(directory, 'symlink-state'),
					outputPath: join(directory, 'exports', 'symlink.json'),
				}),
				/real regular file/,
			);
		});

		await t.test('additional hard-link alias', async () => {
			const keyPath = join(directory, 'hardlink.key');
			await writeFile(keyPath, `${PRIVATE_KEY}\n`, { mode: 0o600 });
			await link(keyPath, join(directory, 'hardlink-alias.key'));
			await assert.rejects(
				executeMarketQualityReplayCheckpoint({
					...fixture.options,
					privateKeyPath: keyPath,
					stateDirectory: join(directory, 'hardlink-state'),
					outputPath: join(directory, 'exports', 'hardlink.json'),
				}),
				/additional hard-link aliases/,
			);
		});

		await t.test('group-readable mode', async () => {
			const keyPath = join(directory, 'mode.key');
			await writeFile(keyPath, `${PRIVATE_KEY}\n`, { mode: 0o600 });
			await chmod(keyPath, 0o640);
			await assert.rejects(
				executeMarketQualityReplayCheckpoint({
					...fixture.options,
					privateKeyPath: keyPath,
					stateDirectory: join(directory, 'mode-state'),
					outputPath: join(directory, 'exports', 'mode.json'),
				}),
				/must not be accessible by group or other users/,
			);
		});
	});
});

test('retained checkpoint state rejects signed-record tamper and index gaps', async (t) => {
	await t.test('tampered state record', async () => {
		await withTemporaryDirectory('market-replay-checkpoint-state-tamper-', async (directory) => {
			const { fixture } = await createTwoCheckpointFixture(directory);
			const path = checkpointRecordPath(fixture.options.stateDirectory, 1);
			const envelope = JSON.parse(await readFile(path, 'utf8')) as {
				message: { signedAt: string };
			};
			envelope.message.signedAt = (GENESIS_TIME + 1n).toString();
			await writeFile(path, `${JSON.stringify(envelope, null, 2)}\n`);
			await assert.rejects(
				readMarketQualityReplayCheckpointState(fixture.options.stateDirectory, {
					ledgerId: LEDGER_ID,
					deploymentId: DEPLOYMENT_ID,
					signer: { keyId: KEY_ID, address: ACCOUNT.address },
				}),
				/ID does not match/,
			);
		});
	});

	await t.test('missing first index', async () => {
		await withTemporaryDirectory('market-replay-checkpoint-state-gap-', async (directory) => {
			const { fixture } = await createTwoCheckpointFixture(directory);
			await unlink(checkpointRecordPath(fixture.options.stateDirectory, 1));
			await assert.rejects(
				readMarketQualityReplayCheckpointState(fixture.options.stateDirectory, {
					ledgerId: LEDGER_ID,
					deploymentId: DEPLOYMENT_ID,
					signer: { keyId: KEY_ID, address: ACCOUNT.address },
				}),
				/gap, duplicate or non-canonical index/,
			);
		});
	});
});

test('count and byte ceilings fail before checkpoint state or output publication', async (t) => {
	await withTemporaryDirectory('market-replay-checkpoint-capacity-', async (directory) => {
		const fixture = await createCheckpointFixture(directory);
		const first = await executeMarketQualityReplayCheckpoint(fixture.options, {
			nowSeconds: () => GENESIS_TIME,
		});
		await appendSecondAnchor(fixture);
		const stateBefore = await readMarketQualityReplayCheckpointState(
			fixture.options.stateDirectory,
			{
				ledgerId: LEDGER_ID,
				deploymentId: DEPLOYMENT_ID,
				signer: { keyId: KEY_ID, address: ACCOUNT.address },
			},
		);
		const stateRecordPath = checkpointRecordPath(fixture.options.stateDirectory, 1);
		const stateRecordBefore = await readFile(stateRecordPath, 'utf8');

		const cases = [
			{
				name: 'record count is already at its ceiling',
				outputPath: join(directory, 'exports', 'count-limit.json'),
				capacityLimits: { maximumCheckpoints: 1 },
				error: /would exceed its maximum record count/,
			},
			{
				name: 'candidate would cross the serialized byte ceiling',
				outputPath: join(directory, 'exports', 'byte-limit.json'),
				capacityLimits: { maximumStateBytes: stateBefore.totalBytes },
				error: /would exceed its maximum total size/,
			},
		];
		for (const entry of cases) {
			await t.test(entry.name, async () => {
				let hardLinkCalls = 0;
				await assert.rejects(
					executeMarketQualityReplayCheckpoint({
						...fixture.options,
						outputPath: entry.outputPath,
						expectedStateHead: first.checkpointId,
					}, {
						nowSeconds: () => GENESIS_TIME + 60n,
						capacityLimits: entry.capacityLimits,
						publishOperations: {
							hardLink: async () => {
								hardLinkCalls += 1;
								throw new Error('capacity preflight was bypassed');
							},
						},
					}),
					entry.error,
				);
				assert.equal(hardLinkCalls, 0);
				assert.deepEqual(await readdir(fixture.options.stateDirectory), [
					'checkpoint-000000000001.json',
				]);
				assert.equal(await readFile(stateRecordPath, 'utf8'), stateRecordBefore);
				await assert.rejects(lstat(entry.outputPath), /ENOENT/);
			});
		}
	});
});

test('a conflicting pre-existing output is never overwritten', async () => {
	await withTemporaryDirectory('market-replay-checkpoint-output-conflict-', async (directory) => {
		const fixture = await createCheckpointFixture(directory);
		const first = await executeMarketQualityReplayCheckpoint(fixture.options, {
			nowSeconds: () => GENESIS_TIME,
		});
		await appendSecondAnchor(fixture);
		const conflictPath = join(directory, 'exports', 'conflict.json');
		const conflictBytes = 'existing independent checkpoint\n';
		await writeFile(conflictPath, conflictBytes, { mode: 0o644 });
		await assert.rejects(
			executeMarketQualityReplayCheckpoint({
				...fixture.options,
				outputPath: conflictPath,
				expectedStateHead: first.checkpointId,
			}, {
				nowSeconds: () => GENESIS_TIME + 60n,
			}),
			/already exists with different contents/,
		);
		assert.equal(await readFile(conflictPath, 'utf8'), conflictBytes);
		assert.deepEqual(await readdir(fixture.options.stateDirectory), [
			'checkpoint-000000000001.json',
		]);
		const state = await readMarketQualityReplayCheckpointState(fixture.options.stateDirectory, {
			ledgerId: LEDGER_ID,
			deploymentId: DEPLOYMENT_ID,
			signer: { keyId: KEY_ID, address: ACCOUNT.address },
		});
		assert.equal(state.head?.checkpointId, first.checkpointId);
	});
});

test('an output publication failure is recoverable from the committed signer-state head', async () => {
	await withTemporaryDirectory('market-replay-checkpoint-output-recovery-', async (directory) => {
		const fixture = await createCheckpointFixture(directory);
		let hardLinkCalls = 0;
		await assert.rejects(
			executeMarketQualityReplayCheckpoint(fixture.options, {
				nowSeconds: () => GENESIS_TIME,
				publishOperations: {
					hardLink: async (existingPath, newPath) => {
						hardLinkCalls += 1;
						if (hardLinkCalls === 2) {
							throw Object.assign(new Error('injected output publication failure'), { code: 'EIO' });
						}
						await link(existingPath, newPath);
					},
				},
			}),
			/injected output publication failure/,
		);
		const committed = await readMarketQualityReplayCheckpointState(fixture.options.stateDirectory, {
			ledgerId: LEDGER_ID,
			deploymentId: DEPLOYMENT_ID,
			signer: { keyId: KEY_ID, address: ACCOUNT.address },
		});
		assert.equal(committed.checkpoints.length, 1);
		assert.ok(committed.head);

		const recovered = await executeMarketQualityReplayCheckpoint({
			...fixture.options,
			expectedStateHead: committed.head.checkpointId,
		}, {
			nowSeconds: () => GENESIS_TIME + 60n,
		});
		assert.equal(recovered.stateAppended, false);
		assert.equal(recovered.outputPublished, true);
		assert.equal(recovered.checkpointId, committed.head.checkpointId);
	});
});

test('checkpoint and verifier CLI failures are one-line sanitized messages', async () => {
	await withTemporaryDirectory('market-replay-checkpoint-sanitized-', async (directory) => {
		const fixture = await createCheckpointFixture(directory);
		const checkpointScript = join(__dirname, 'checkpoint-market-quality-replay-anchor-v1.ts');
		const verifierScript = join(__dirname, 'verify-market-quality-replay-checkpoint-v1.ts');
		const sensitiveMissingKey = join(directory, 'private-checkpoint-key-must-not-leak.key');
		const checkpointFailure = spawnSync(process.execPath, [
			'--import', 'tsx', checkpointScript,
			'--ledger', fixture.options.ledgerDirectory,
			'--state', join(directory, 'cli-state'),
			'--output', join(directory, 'exports', 'cli-checkpoint.json'),
			'--private-key', sensitiveMissingKey,
			'--ledger-id', LEDGER_ID,
			'--deployment-id', DEPLOYMENT_ID,
			'--key-id', KEY_ID,
			'--expected-signer-address', ACCOUNT.address,
			'--expected-state-head', 'none',
		], { cwd: join(__dirname, '..'), encoding: 'utf8' });
		assert.equal(checkpointFailure.status, 1);
		assert.equal(checkpointFailure.stdout, '');
		assert.equal(checkpointFailure.stderr.trim().split('\n').length, 1);
		assert.equal(checkpointFailure.stderr.includes(sensitiveMissingKey), false);
		assert.equal(
			checkpointFailure.stderr.trim(),
			'Market quality replay checkpoint failed: invalid arguments, unsafe key/state storage, or changed/tampered evidence.',
		);

		const sensitiveMissingCheckpoint = join(directory, 'private-checkpoint-name-must-not-leak.json');
		const verifierFailure = spawnSync(process.execPath, [
			'--import', 'tsx', verifierScript,
			'--checkpoint', sensitiveMissingCheckpoint,
			'--ledger', fixture.options.ledgerDirectory,
			'--ledger-id', LEDGER_ID,
			'--deployment-id', DEPLOYMENT_ID,
			'--expected-key-id', KEY_ID,
			'--expected-signer-address', ACCOUNT.address,
			'--expected-checkpoint-id', LEDGER_ID,
			'--allow-historical',
		], { cwd: join(__dirname, '..'), encoding: 'utf8' });
		assert.equal(verifierFailure.status, 1);
		assert.equal(verifierFailure.stdout, '');
		assert.equal(verifierFailure.stderr.trim().split('\n').length, 1);
		assert.equal(verifierFailure.stderr.includes(sensitiveMissingCheckpoint), false);
		assert.equal(
			verifierFailure.stderr.trim(),
			'Market quality replay checkpoint verification failed: invalid arguments or mismatched, changed or tampered evidence.',
		);
	});
});
