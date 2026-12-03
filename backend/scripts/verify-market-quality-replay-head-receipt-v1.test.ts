import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
	chmod,
	mkdtemp,
	readFile,
	rm,
	symlink,
	writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { keccak256, stringToHex, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
	buildMarketQualityReplayHeadReceiptV1,
	deriveMarketQualityReplayHeadNamespaceIdV1,
	serializeMarketQualityReplayHeadReceiptV1,
	signMarketQualityReplayHeadReceiptV1,
	type MarketQualityReplayHeadReceiptV1Envelope,
} from '../src/market/market-quality-replay-head-receipt-v1';
import {
	buildMarketQualityReplayCheckpointV1,
	serializeMarketQualityReplayCheckpointV1,
	signMarketQualityReplayCheckpointV1,
	type MarketQualityReplayCheckpointV1Envelope,
} from '../src/market/market-quality-replay-checkpoint-v1';
import {
	executeMarketQualityReplayHeadReceiptVerification,
	parseVerifyMarketQualityReplayHeadReceiptCliArgs,
	type VerifyMarketQualityReplayHeadReceiptCliOptions,
} from './verify-market-quality-replay-head-receipt-v1';

// Public deterministic fixture keys only. Never use them for a deployed signer.
const CHECKPOINT_PRIVATE_KEY = `0x${'55'.repeat(32)}` as Hex;
const WITNESS_PRIVATE_KEY = `0x${'66'.repeat(32)}` as Hex;
const OTHER_PRIVATE_KEY = `0x${'77'.repeat(32)}` as Hex;
const CHECKPOINT_ACCOUNT = privateKeyToAccount(CHECKPOINT_PRIVATE_KEY);
const WITNESS_ACCOUNT = privateKeyToAccount(WITNESS_PRIVATE_KEY);
const OTHER_ACCOUNT = privateKeyToAccount(OTHER_PRIVATE_KEY);
const CHECKPOINT_KEY_ID = 'checkpoint-verifier-fixture-v1';
const WITNESS_KEY_ID = 'head-witness-verifier-fixture-v1';
const STORE_ID = keccak256(stringToHex('head-verifier-store-v1'));
const ENVIRONMENT_ID = keccak256(stringToHex('head-verifier-environment-v1'));
const LEDGER_ID = keccak256(stringToHex('head-verifier-ledger-v1'));
const DEPLOYMENT_ID = keccak256(stringToHex('head-verifier-deployment-v1'));
const OTHER_ID = keccak256(stringToHex('head-verifier-other-v1'));
const HEAD_1 = keccak256(stringToHex('head-verifier-record-1'));
const HEAD_2 = keccak256(stringToHex('head-verifier-record-2'));
const CHECKPOINT_SIGNER = {
	keyId: CHECKPOINT_KEY_ID,
	address: CHECKPOINT_ACCOUNT.address,
};
const WITNESS = {
	keyId: WITNESS_KEY_ID,
	address: WITNESS_ACCOUNT.address,
};
const NAMESPACE_ID = deriveMarketQualityReplayHeadNamespaceIdV1({
	environmentId: ENVIRONMENT_ID,
	ledgerId: LEDGER_ID,
	deploymentId: DEPLOYMENT_ID,
	checkpointSigner: CHECKPOINT_SIGNER,
});

interface VerificationFixture {
	directory: string;
	checkpoint1: MarketQualityReplayCheckpointV1Envelope;
	checkpoint2: MarketQualityReplayCheckpointV1Envelope;
	receipt1: MarketQualityReplayHeadReceiptV1Envelope;
	receipt2: MarketQualityReplayHeadReceiptV1Envelope;
	checkpoint1Path: string;
	checkpoint2Path: string;
	receipt1Path: string;
	receipt2Path: string;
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

async function signedCheckpoint(
	previousCheckpoint: MarketQualityReplayCheckpointV1Envelope | null,
	anchorSequence: bigint,
	headRecordDigest: Hex,
) {
	const message = buildMarketQualityReplayCheckpointV1({
		ledgerId: LEDGER_ID,
		deploymentId: DEPLOYMENT_ID,
		anchorSequence,
		headRecordDigest,
		signedAt: 1_796_300_000n + anchorSequence,
		signer: CHECKPOINT_SIGNER,
		previousCheckpoint,
	});
	return signMarketQualityReplayCheckpointV1(message, {
		keyId: CHECKPOINT_KEY_ID,
		account: CHECKPOINT_ACCOUNT,
	});
}

async function signedReceipt(
	checkpoint: MarketQualityReplayCheckpointV1Envelope,
	previousReceipt: MarketQualityReplayHeadReceiptV1Envelope | null,
	committedAt: bigint,
) {
	const message = await buildMarketQualityReplayHeadReceiptV1({
		storeId: STORE_ID,
		environmentId: ENVIRONMENT_ID,
		ledgerId: LEDGER_ID,
		deploymentId: DEPLOYMENT_ID,
		committedAt,
		checkpoint,
		checkpointSigner: CHECKPOINT_SIGNER,
		witness: WITNESS,
		previousReceipt,
	});
	return signMarketQualityReplayHeadReceiptV1(message, {
		keyId: WITNESS_KEY_ID,
		account: WITNESS_ACCOUNT,
		checkpointSigner: CHECKPOINT_SIGNER,
	});
}

async function createFixture(directory: string): Promise<VerificationFixture> {
	const checkpoint1 = await signedCheckpoint(null, 1n, HEAD_1);
	const receipt1 = await signedReceipt(checkpoint1, null, 1_796_300_101n);
	const checkpoint2 = await signedCheckpoint(checkpoint1, 2n, HEAD_2);
	const receipt2 = await signedReceipt(checkpoint2, receipt1, 1_796_300_202n);
	const checkpoint1Path = join(directory, 'checkpoint-1.json');
	const checkpoint2Path = join(directory, 'checkpoint-2.json');
	const receipt1Path = join(directory, 'receipt-1.json');
	const receipt2Path = join(directory, 'receipt-2.json');
	await Promise.all([
		writeFile(checkpoint1Path, serializeMarketQualityReplayCheckpointV1(checkpoint1), { mode: 0o600 }),
		writeFile(checkpoint2Path, serializeMarketQualityReplayCheckpointV1(checkpoint2), { mode: 0o600 }),
		writeFile(receipt1Path, serializeMarketQualityReplayHeadReceiptV1(receipt1), { mode: 0o600 }),
		writeFile(receipt2Path, serializeMarketQualityReplayHeadReceiptV1(receipt2), { mode: 0o600 }),
	]);
	return {
		directory,
		checkpoint1,
		checkpoint2,
		receipt1,
		receipt2,
		checkpoint1Path,
		checkpoint2Path,
		receipt1Path,
		receipt2Path,
	};
}

function options(
	fixture: VerificationFixture,
	receipt: MarketQualityReplayHeadReceiptV1Envelope,
	overrides: Partial<VerifyMarketQualityReplayHeadReceiptCliOptions> = {},
): VerifyMarketQualityReplayHeadReceiptCliOptions {
	return {
		receiptPath: fixture.receipt1Path,
		checkpointPath: fixture.checkpoint1Path,
		previousReceiptPath: null,
		expectedReceiptId: receipt.receiptId,
		storeId: STORE_ID,
		environmentId: ENVIRONMENT_ID,
		namespaceId: NAMESPACE_ID,
		ledgerId: LEDGER_ID,
		deploymentId: DEPLOYMENT_ID,
		expectedCheckpointKeyId: CHECKPOINT_KEY_ID,
		expectedCheckpointSignerAddress: CHECKPOINT_ACCOUNT.address,
		expectedWitnessKeyId: WITNESS_KEY_ID,
		expectedWitnessAddress: WITNESS_ACCOUNT.address,
		...overrides,
	};
}

function validCliArguments() {
	return [
		'--receipt', 'receipt.json',
		'--checkpoint', 'checkpoint.json',
		'--previous-receipt', 'none',
		'--expected-receipt-id', OTHER_ID,
		'--store-id', STORE_ID,
		'--environment-id', ENVIRONMENT_ID,
		'--namespace-id', NAMESPACE_ID,
		'--ledger-id', LEDGER_ID,
		'--deployment-id', DEPLOYMENT_ID,
		'--expected-checkpoint-key-id', CHECKPOINT_KEY_ID,
		'--expected-checkpoint-signer-address', CHECKPOINT_ACCOUNT.address,
		'--expected-witness-key-id', WITNESS_KEY_ID,
		'--expected-witness-address', WITNESS_ACCOUNT.address,
	];
}

test('CLI parser requires every pinned identity exactly once and strict values', () => {
	assert.deepEqual(parseVerifyMarketQualityReplayHeadReceiptCliArgs(validCliArguments()), {
		receiptPath: 'receipt.json',
		checkpointPath: 'checkpoint.json',
		previousReceiptPath: null,
		expectedReceiptId: OTHER_ID,
		storeId: STORE_ID,
		environmentId: ENVIRONMENT_ID,
		namespaceId: NAMESPACE_ID,
		ledgerId: LEDGER_ID,
		deploymentId: DEPLOYMENT_ID,
		expectedCheckpointKeyId: CHECKPOINT_KEY_ID,
		expectedCheckpointSignerAddress: CHECKPOINT_ACCOUNT.address,
		expectedWitnessKeyId: WITNESS_KEY_ID,
		expectedWitnessAddress: WITNESS_ACCOUNT.address,
	});
	assert.throws(
		() => parseVerifyMarketQualityReplayHeadReceiptCliArgs(validCliArguments().slice(2)),
		/--receipt is required/,
	);
	assert.throws(
		() => parseVerifyMarketQualityReplayHeadReceiptCliArgs([
			...validCliArguments(), '--receipt', 'second.json',
		]),
		/--receipt may be provided only once/,
	);
	const uppercaseBytes32 = `${OTHER_ID.slice(0, -1)}A`;
	assert.throws(
		() => parseVerifyMarketQualityReplayHeadReceiptCliArgs(
			validCliArguments().map((value) => value === OTHER_ID ? uppercaseBytes32 : value),
		),
		/lowercase 0x-prefixed bytes32/,
	);
	assert.throws(
		() => parseVerifyMarketQualityReplayHeadReceiptCliArgs(
			validCliArguments().map((value) => value === WITNESS_ACCOUNT.address
				? WITNESS_ACCOUNT.address.toLowerCase()
				: value),
		),
		/checksummed representation/,
	);
	assert.throws(
		() => parseVerifyMarketQualityReplayHeadReceiptCliArgs([
			...validCliArguments(), '--unknown', 'value',
		]),
		/Unknown argument/,
	);
});

test('offline verifier authenticates bootstrap and exact successor transitions without claiming latest state', async () => {
	await withTemporaryDirectory('replay-head-verifier-valid-', async (directory) => {
		const fixture = await createFixture(directory);
		const bootstrap = await executeMarketQualityReplayHeadReceiptVerification(
			options(fixture, fixture.receipt1),
		);
		assert.deepEqual(bootstrap, {
			schemaVersion: 'market-quality-replay-head-receipt-verification-result-v1',
			authenticated: true,
			verificationScope: 'historical-offline-receipt-transition',
			receiptSignatureValid: true,
			checkpointSignatureValid: true,
			expectedReceiptIdMatched: true,
			receiptTransitionValid: true,
			checkpointLinkageValid: true,
			currentExternalHeadMatched: 'not-checked',
			externalMonotonicStorage: 'not-proven-by-receipt',
			trustedTime: 'witness-asserted-only',
			receiptId: fixture.receipt1.receiptId,
			revision: '1',
			checkpointId: fixture.checkpoint1.checkpointId,
			checkpointIndex: '1',
			anchorSequence: '1',
		});

		const successor = await executeMarketQualityReplayHeadReceiptVerification(
			options(fixture, fixture.receipt2, {
				receiptPath: fixture.receipt2Path,
				checkpointPath: fixture.checkpoint2Path,
				previousReceiptPath: fixture.receipt1Path,
			}),
		);
		assert.equal(successor.receiptId, fixture.receipt2.receiptId);
		assert.equal(successor.revision, '2');
		assert.equal(successor.checkpointId, fixture.checkpoint2.checkpointId);
		assert.equal(successor.checkpointIndex, '2');
		assert.equal(successor.anchorSequence, '2');
	});
});

test('offline verifier rejects wrong expected ID, predecessor, checkpoint and pinned identities', async () => {
	await withTemporaryDirectory('replay-head-verifier-mismatch-', async (directory) => {
		const fixture = await createFixture(directory);
		const successor = options(fixture, fixture.receipt2, {
			receiptPath: fixture.receipt2Path,
			checkpointPath: fixture.checkpoint2Path,
			previousReceiptPath: fixture.receipt1Path,
		});
		await assert.rejects(
			executeMarketQualityReplayHeadReceiptVerification({
				...successor,
				expectedReceiptId: OTHER_ID,
			}),
			/exact expected receipt ID|independently expected receipt ID/,
		);

		const alternateReceipt = await signedReceipt(fixture.checkpoint1, null, 1_796_300_102n);
		const alternatePath = join(directory, 'alternate-receipt.json');
		await writeFile(
			alternatePath,
			serializeMarketQualityReplayHeadReceiptV1(alternateReceipt),
			{ mode: 0o600 },
		);
		await assert.rejects(
			executeMarketQualityReplayHeadReceiptVerification({
				...successor,
				previousReceiptPath: alternatePath,
			}),
			/predecessor|previous/i,
		);
		await assert.rejects(
			executeMarketQualityReplayHeadReceiptVerification({
				...successor,
				checkpointPath: fixture.checkpoint1Path,
			}),
			/bind|checkpoint/i,
		);
		await assert.rejects(
			executeMarketQualityReplayHeadReceiptVerification({ ...successor, storeId: OTHER_ID }),
			/identity|store/i,
		);
		await assert.rejects(
			executeMarketQualityReplayHeadReceiptVerification({ ...successor, namespaceId: OTHER_ID }),
			/namespace/i,
		);
		await assert.rejects(
			executeMarketQualityReplayHeadReceiptVerification({
				...successor,
				expectedWitnessAddress: OTHER_ACCOUNT.address,
			}),
			/witness|signature/i,
		);
		await assert.rejects(
			executeMarketQualityReplayHeadReceiptVerification({
				...successor,
				expectedCheckpointSignerAddress: OTHER_ACCOUNT.address,
			}),
			/checkpoint|signer|namespace/i,
		);
		await assert.rejects(
			executeMarketQualityReplayHeadReceiptVerification({
				...successor,
				expectedWitnessKeyId: CHECKPOINT_KEY_ID,
				expectedWitnessAddress: CHECKPOINT_ACCOUNT.address,
			}),
			/separate|distinct|witness|checkpoint/i,
		);
	});
});

test('offline verifier rejects malformed, tampered, symbolic-link and writable evidence files', async () => {
	await withTemporaryDirectory('replay-head-verifier-unsafe-', async (directory) => {
		const fixture = await createFixture(directory);
		const malformedPath = join(directory, 'malformed.json');
		await writeFile(malformedPath, '{not-json}\n', { mode: 0o600 });
		await assert.rejects(
			executeMarketQualityReplayHeadReceiptVerification(options(fixture, fixture.receipt1, {
				receiptPath: malformedPath,
			})),
			/valid JSON/,
		);

		const tamperedPath = join(directory, 'tampered.json');
		const tampered = JSON.parse(await readFile(fixture.receipt1Path, 'utf8')) as {
			message: { checkpointId: Hex };
		};
		tampered.message.checkpointId = OTHER_ID;
		await writeFile(tamperedPath, `${JSON.stringify(tampered, null, 2)}\n`, { mode: 0o600 });
		await assert.rejects(
			executeMarketQualityReplayHeadReceiptVerification(options(fixture, fixture.receipt1, {
				receiptPath: tamperedPath,
			})),
			/digest|ID|signature|bind/i,
		);

		const symlinkPath = join(directory, 'receipt-link.json');
		await symlink(fixture.receipt1Path, symlinkPath);
		await assert.rejects(
			executeMarketQualityReplayHeadReceiptVerification(options(fixture, fixture.receipt1, {
				receiptPath: symlinkPath,
			})),
			/real regular file/,
		);

		await chmod(fixture.checkpoint1Path, 0o666);
		await assert.rejects(
			executeMarketQualityReplayHeadReceiptVerification(options(fixture, fixture.receipt1)),
			/not be writable by group or other users/,
		);
	});
});

test('CLI main emits only a sanitized failure message', () => {
	const scriptPath = join(__dirname, 'verify-market-quality-replay-head-receipt-v1.ts');
	const result = spawnSync(process.execPath, ['--import', 'tsx', scriptPath, '--receipt', 'secret-path'], {
		cwd: join(__dirname, '..'),
		encoding: 'utf8',
	});
	assert.notEqual(result.status, 0);
	assert.equal(result.stdout, '');
	assert.equal(
		result.stderr,
		'Market quality replay head receipt verification failed: invalid arguments or mismatched, changed or tampered evidence.\n',
	);
	assert.doesNotMatch(result.stderr, /secret-path/);
});
