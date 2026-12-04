import assert from 'node:assert/strict';
import { chmod, link, lstat, mkdtemp, open, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { keccak256, stringToHex, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
	buildMarketQualityReplayHeadScopeHeadersV1,
	serializeMarketQualityReplayHeadCasRequestV1,
	type MarketQualityReplayHeadCasRequestV1,
	type MarketQualityReplayHeadScopeV1,
} from '../../scripts/publish-market-quality-replay-head-v1';
import {
	buildMarketQualityReplayCheckpointV1,
	signMarketQualityReplayCheckpointV1,
	type MarketQualityReplayCheckpointV1Envelope,
	type MarketQualityReplayCheckpointV1Signer,
} from './market-quality-replay-checkpoint-v1';
import { deriveMarketQualityReplayHeadNamespaceIdV1 } from './market-quality-replay-head-receipt-v1';
import {
	MarketQualityReplayHeadFileServiceV1,
	MarketQualityReplayHeadFileServiceV1Error,
	type MarketQualityReplayHeadFileServiceV1ScopeConfiguration,
} from './market-quality-replay-head-service-v1';

// Public deterministic test keys only; never deploy them.
const CHECKPOINT_ACCOUNT = privateKeyToAccount(`0x${'71'.repeat(32)}`);
const WITNESS_ACCOUNT = privateKeyToAccount(`0x${'72'.repeat(32)}`);
const CHECKPOINT_SIGNER: MarketQualityReplayCheckpointV1Signer = {
	keyId: 'head-service-checkpoint-test',
	address: CHECKPOINT_ACCOUNT.address,
};
const WITNESS_KEY_ID = 'head-service-witness-test';
const ENVIRONMENT_ID = keccak256(stringToHex('head-service-environment'));
const LEDGER_ID = keccak256(stringToHex('head-service-ledger'));
const DEPLOYMENT_ID = keccak256(stringToHex('head-service-deployment'));
const STORE_A = keccak256(stringToHex('head-service-store-a'));
const STORE_B = keccak256(stringToHex('head-service-store-b'));
const ZERO_BYTES32 = `0x${'00'.repeat(32)}` as Hex;
const NAMESPACE_ID = deriveMarketQualityReplayHeadNamespaceIdV1({
	environmentId: ENVIRONMENT_ID,
	ledgerId: LEDGER_ID,
	deploymentId: DEPLOYMENT_ID,
	checkpointSigner: CHECKPOINT_SIGNER,
});

function scope(storeId: Hex = STORE_A): MarketQualityReplayHeadScopeV1 {
	return {
		storeId,
		environmentId: ENVIRONMENT_ID,
		namespaceId: NAMESPACE_ID,
		ledgerId: LEDGER_ID,
		deploymentId: DEPLOYMENT_ID,
	};
}

function configuration(storeId: Hex = STORE_A): MarketQualityReplayHeadFileServiceV1ScopeConfiguration {
	return {
		...scope(storeId),
		checkpointSigner: CHECKPOINT_SIGNER,
		witnessKeyId: WITNESS_KEY_ID,
		witnessAccount: WITNESS_ACCOUNT,
	};
}

async function checkpoint(
	previous: MarketQualityReplayCheckpointV1Envelope | null,
	label: string,
) {
	const message = buildMarketQualityReplayCheckpointV1({
		ledgerId: LEDGER_ID,
		deploymentId: DEPLOYMENT_ID,
		anchorSequence: previous === null ? 10n : BigInt(previous.message.anchorSequence) + 1n,
		headRecordDigest: keccak256(stringToHex(`head-service-${label}`)),
		signedAt: previous === null ? 1_796_256_100n : BigInt(previous.message.signedAt) + 1n,
		signer: CHECKPOINT_SIGNER,
		previousCheckpoint: previous,
	});
	return signMarketQualityReplayCheckpointV1(message, {
		keyId: CHECKPOINT_SIGNER.keyId,
		account: CHECKPOINT_ACCOUNT,
	});
}

function request(
	requestScope: MarketQualityReplayHeadScopeV1,
	candidate: MarketQualityReplayCheckpointV1Envelope,
	current: Awaited<ReturnType<MarketQualityReplayHeadFileServiceV1['getCurrentHead']>>,
): MarketQualityReplayHeadCasRequestV1 {
	return {
		schemaVersion: 'market-quality-replay-latest-head-cas-request-v1',
		operation: 'compare-and-set-latest-replay-head',
		...requestScope,
		expected: current === null ? {
			revision: '0',
			receiptId: ZERO_BYTES32,
			checkpointId: ZERO_BYTES32,
		} : {
			revision: current.message.revision,
			receiptId: current.receiptId,
			checkpointId: current.message.checkpointId,
		},
		candidate: {
			checkpointId: candidate.checkpointId,
			checkpoint: candidate,
		},
	};
}

function clock() {
	let value = 1_796_256_500n;
	return () => value++;
}

async function fixture(scopes = [configuration()]) {
	const directory = await mkdtemp(join(tmpdir(), 'replay-head-service-v1-'));
	const service = await MarketQualityReplayHeadFileServiceV1.open({
		rootDirectory: directory,
		scopes,
		clock: clock(),
	});
	return { directory, service };
}

async function removeFixture(directory: string) {
	await rm(directory, { recursive: true, force: true });
}

test('durably retains canonical receipts, supports idempotency, GET and authenticated restart', async () => {
	const { directory, service } = await fixture();
	try {
		const genesis = await checkpoint(null, 'genesis');
		const canonicalRequest = serializeMarketQualityReplayHeadCasRequestV1(
			request(scope(), genesis, null),
		);
		const first = await service.compareAndSet(
			canonicalRequest,
			buildMarketQualityReplayHeadScopeHeadersV1(scope()),
		);
		assert.equal(first.idempotent, false);
		assert.equal(first.receipt.message.revision, '1');
		assert.deepEqual(await service.getCurrentHead(scope()), first.receipt);

		const repeated = await service.compareAndSet(
			canonicalRequest,
			buildMarketQualityReplayHeadScopeHeadersV1(scope()),
		);
		assert.equal(repeated.idempotent, true);
		assert.deepEqual(repeated.receipt, first.receipt);
		const successor = await checkpoint(genesis, 'successor');
		const successorRequest = serializeMarketQualityReplayHeadCasRequestV1(
			request(scope(), successor, first.receipt),
		);
		const second = await service.compareAndSet(
			successorRequest,
			buildMarketQualityReplayHeadScopeHeadersV1(scope()),
		);
		assert.equal(second.idempotent, false);
		assert.equal(second.receipt.message.revision, '2');
		const historicalRetry = await service.compareAndSet(
			canonicalRequest,
			buildMarketQualityReplayHeadScopeHeadersV1(scope()),
		);
		assert.equal(historicalRetry.idempotent, true);
		assert.deepEqual(historicalRetry.receipt, first.receipt);

		const restarted = await MarketQualityReplayHeadFileServiceV1.open({
			rootDirectory: directory,
			scopes: [configuration()],
			clock: clock(),
		});
		assert.deepEqual(await restarted.getCurrentHead(scope()), second.receipt);
		const scopeDirectories = await readdir(join(directory, 'scopes'));
		assert.equal(scopeDirectories.length, 1);
		const retainedRoot = join(directory, 'scopes', scopeDirectories[0]!);
		assert.deepEqual((await readdir(join(retainedRoot, 'requests'))).sort(), [
			`${genesis.checkpointId}.json`,
			`${successor.checkpointId}.json`,
		].sort());
		assert.deepEqual((await readdir(join(retainedRoot, 'receipts'))).sort(), [
			`${genesis.checkpointId}.json`,
			`${successor.checkpointId}.json`,
		].sort());
		assert.equal(
			await readFile(join(retainedRoot, 'requests', `${genesis.checkpointId}.json`), 'utf8'),
			canonicalRequest,
		);
	} finally {
		await removeFixture(directory);
	}
});

test('serializes concurrent CAS candidates so exactly one successor wins', async () => {
	const { directory, service } = await fixture();
	try {
		const genesis = await checkpoint(null, 'genesis');
		const genesisResult = await service.compareAndSet(
			serializeMarketQualityReplayHeadCasRequestV1(request(scope(), genesis, null)),
			buildMarketQualityReplayHeadScopeHeadersV1(scope()),
		);
		const successorA = await checkpoint(genesis, 'successor-a');
		const successorB = await checkpoint(genesis, 'successor-b');
		const candidates = [successorA, successorB].map((candidate) => service.compareAndSet(
			serializeMarketQualityReplayHeadCasRequestV1(request(scope(), candidate, genesisResult.receipt)),
			buildMarketQualityReplayHeadScopeHeadersV1(scope()),
		));
		const results = await Promise.allSettled(candidates);
		assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
		const rejected = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
		assert.ok(rejected?.reason instanceof MarketQualityReplayHeadFileServiceV1Error);
		assert.equal(rejected.reason.code, 'cas-rejected');
		const head = await service.getCurrentHead(scope());
		assert.equal(head?.message.revision, '2');
		assert.ok([
			successorA.checkpointId,
			successorB.checkpointId,
		].includes(head!.message.checkpointId));
	} finally {
		await removeFixture(directory);
	}
});

test('isolates identical checkpoint idempotency keys between configured five-field scopes', async () => {
	const { directory, service } = await fixture([configuration(STORE_A), configuration(STORE_B)]);
	try {
		const genesis = await checkpoint(null, 'shared-genesis');
		const [first, second] = await Promise.all([
			service.compareAndSet(
				serializeMarketQualityReplayHeadCasRequestV1(request(scope(STORE_A), genesis, null)),
				buildMarketQualityReplayHeadScopeHeadersV1(scope(STORE_A)),
			),
			service.compareAndSet(
				serializeMarketQualityReplayHeadCasRequestV1(request(scope(STORE_B), genesis, null)),
				buildMarketQualityReplayHeadScopeHeadersV1(scope(STORE_B)),
			),
		]);
		assert.notEqual(first.receipt.receiptId, second.receipt.receiptId);
		assert.equal((await service.getCurrentHead(scope(STORE_A)))?.receiptId, first.receipt.receiptId);
		assert.equal((await service.getCurrentHead(scope(STORE_B)))?.receiptId, second.receipt.receiptId);
		assert.equal((await readdir(join(directory, 'scopes'))).length, 2);
	} finally {
		await removeFixture(directory);
	}
});

test('scope lookup rejects a difference in each of the five scope fields', async () => {
	const { directory, service } = await fixture();
	try {
		const baseline = scope();
		const variants: MarketQualityReplayHeadScopeV1[] = [
			{ ...baseline, storeId: STORE_B },
			{ ...baseline, environmentId: keccak256(stringToHex('other-environment')) },
			{ ...baseline, namespaceId: keccak256(stringToHex('other-namespace')) },
			{ ...baseline, ledgerId: keccak256(stringToHex('other-ledger')) },
			{ ...baseline, deploymentId: keccak256(stringToHex('other-deployment')) },
		];
		for (const variant of variants) {
			await assert.rejects(
				service.getCurrentHead(variant),
				(error: unknown) => error instanceof MarketQualityReplayHeadFileServiceV1Error
					&& error.code === 'unknown-scope',
			);
		}
	} finally {
		await removeFixture(directory);
	}
});

test('validates scope headers before an idempotent fast path can return', async () => {
	const { directory, service } = await fixture();
	try {
		const genesis = await checkpoint(null, 'header-validation');
		const canonicalRequest = serializeMarketQualityReplayHeadCasRequestV1(
			request(scope(), genesis, null),
		);
		await service.compareAndSet(
			canonicalRequest,
			buildMarketQualityReplayHeadScopeHeadersV1(scope()),
		);
		await assert.rejects(
			service.compareAndSet(
				canonicalRequest,
				buildMarketQualityReplayHeadScopeHeadersV1(scope(STORE_B)),
			),
			(error: unknown) => error instanceof MarketQualityReplayHeadFileServiceV1Error
				&& error.code === 'invalid-request',
		);
	} finally {
		await removeFixture(directory);
	}
});

test('rejects reuse of a checkpoint id with different canonical request bytes', async () => {
	const { directory, service } = await fixture();
	try {
		const genesis = await checkpoint(null, 'genesis');
		const first = await service.compareAndSet(
			serializeMarketQualityReplayHeadCasRequestV1(request(scope(), genesis, null)),
			buildMarketQualityReplayHeadScopeHeadersV1(scope()),
		);
		const successor = await checkpoint(genesis, 'successor');
		const canonical = request(scope(), successor, first.receipt);
		await service.compareAndSet(
			serializeMarketQualityReplayHeadCasRequestV1(canonical),
			buildMarketQualityReplayHeadScopeHeadersV1(scope()),
		);
		const conflicting = {
			...canonical,
			expected: {
				...canonical.expected,
				receiptId: keccak256(stringToHex('wrong-receipt-id')),
			},
		};
		await assert.rejects(
			service.compareAndSet(
				serializeMarketQualityReplayHeadCasRequestV1(conflicting),
				buildMarketQualityReplayHeadScopeHeadersV1(scope()),
			),
			(error: unknown) => error instanceof MarketQualityReplayHeadFileServiceV1Error
				&& error.code === 'idempotency-conflict',
		);
	} finally {
		await removeFixture(directory);
	}
});

test('fails closed when the retained current head is tampered before restart', async () => {
	const { directory, service } = await fixture();
	try {
		const genesis = await checkpoint(null, 'genesis');
		await service.compareAndSet(
			serializeMarketQualityReplayHeadCasRequestV1(request(scope(), genesis, null)),
			buildMarketQualityReplayHeadScopeHeadersV1(scope()),
		);
		const [scopeDirectory] = await readdir(join(directory, 'scopes'));
		const headPath = join(directory, 'scopes', scopeDirectory!, 'head.json');
		const head = JSON.parse(await readFile(headPath, 'utf8')) as JsonHead;
		head.receipt.signature = `0x${'00'.repeat(65)}`;
		await writeFile(headPath, `${JSON.stringify(head, null, 2)}\n`, 'utf8');
		await assert.rejects(
			MarketQualityReplayHeadFileServiceV1.open({
				rootDirectory: directory,
				scopes: [configuration()],
			}),
			(error: unknown) => error instanceof MarketQualityReplayHeadFileServiceV1Error
				&& error.code === 'storage-corruption',
		);
	} finally {
		await removeFixture(directory);
	}
});

test('validates the complete retained predecessor chain during restart', async () => {
	const { directory, service } = await fixture();
	try {
		const genesis = await checkpoint(null, 'genesis');
		const first = await service.compareAndSet(
			serializeMarketQualityReplayHeadCasRequestV1(request(scope(), genesis, null)),
			buildMarketQualityReplayHeadScopeHeadersV1(scope()),
		);
		const successor = await checkpoint(genesis, 'successor');
		await service.compareAndSet(
			serializeMarketQualityReplayHeadCasRequestV1(request(scope(), successor, first.receipt)),
			buildMarketQualityReplayHeadScopeHeadersV1(scope()),
		);
		const restarted = await MarketQualityReplayHeadFileServiceV1.open({
			rootDirectory: directory,
			scopes: [configuration()],
			clock: clock(),
		});
		assert.equal((await restarted.getCurrentHead(scope()))?.message.revision, '2');

		const [scopeDirectory] = await readdir(join(directory, 'scopes'));
		await rm(join(
			directory,
			'scopes',
			scopeDirectory!,
			'receipts',
			`${genesis.checkpointId}.json`,
		));
		await assert.rejects(
			MarketQualityReplayHeadFileServiceV1.open({
				rootDirectory: directory,
				scopes: [configuration()],
			}),
			(error: unknown) => error instanceof MarketQualityReplayHeadFileServiceV1Error
				&& error.code === 'storage-corruption',
		);
	} finally {
		await removeFixture(directory);
	}
});

test('recovers an immutable install interrupted after link and before staging unlink', async () => {
	const { directory, service } = await fixture();
	try {
		const genesis = await checkpoint(null, 'interrupted-link-genesis');
		const first = await service.compareAndSet(
			serializeMarketQualityReplayHeadCasRequestV1(request(scope(), genesis, null)),
			buildMarketQualityReplayHeadScopeHeadersV1(scope()),
		);
		const successor = await checkpoint(genesis, 'interrupted-link-successor');
		await service.compareAndSet(
			serializeMarketQualityReplayHeadCasRequestV1(request(scope(), successor, first.receipt)),
			buildMarketQualityReplayHeadScopeHeadersV1(scope()),
		);

		const [scopeDirectory] = await readdir(join(directory, 'scopes'));
		const retainedRoot = join(directory, 'scopes', scopeDirectory!);
		const requestPath = join(retainedRoot, 'requests', `${genesis.checkpointId}.json`);
		const receiptPath = join(retainedRoot, 'receipts', `${genesis.checkpointId}.json`);
		const pendingRequestPath = join(
			retainedRoot,
			'requests',
			'.pending-11111111-1111-4111-8111-111111111111',
		);
		const pendingReceiptPath = join(
			retainedRoot,
			'receipts',
			'.pending-22222222-2222-4222-8222-222222222222',
		);
		await link(requestPath, pendingRequestPath);
		await link(receiptPath, pendingReceiptPath);
		assert.equal((await lstat(requestPath, { bigint: true })).nlink, 2n);
		assert.equal((await lstat(receiptPath, { bigint: true })).nlink, 2n);

		const restarted = await MarketQualityReplayHeadFileServiceV1.open({
			rootDirectory: directory,
			scopes: [configuration()],
			clock: clock(),
		});
		assert.equal((await restarted.getCurrentHead(scope()))?.message.revision, '2');
		assert.equal((await lstat(requestPath, { bigint: true })).nlink, 1n);
		assert.equal((await lstat(receiptPath, { bigint: true })).nlink, 1n);
		await assert.rejects(lstat(pendingRequestPath), { code: 'ENOENT' });
		await assert.rejects(lstat(pendingReceiptPath), { code: 'ENOENT' });
	} finally {
		await removeFixture(directory);
	}
});

test('durably cleans sibling temporary files after early head and immutable write failures', async () => {
	const { directory, service } = await fixture();
	try {
		const [scopeDirectory] = await readdir(join(directory, 'scopes'));
		const scopeRoot = join(directory, 'scopes', scopeDirectory!);
		const requestsDirectory = join(scopeRoot, 'requests');
		const receiptsDirectory = join(scopeRoot, 'receipts');
		const internal = service as unknown as {
			temporaryFileWriter: (path: string, content: string) => Promise<void>;
		};
		const normalWriter = internal.temporaryFileWriter;
		const failAfterPartialWrite = async (path: string, content: string) => {
			const handle = await open(path, 'wx', 0o600);
			try {
				await handle.writeFile(content.slice(0, 32), 'utf8');
				throw new Error('injected temporary-file write/fsync failure');
			} finally {
				await handle.close();
			}
		};

		internal.temporaryFileWriter = async (path, content) => path.includes('/.head-')
			? failAfterPartialWrite(path, content)
			: normalWriter(path, content);
		const genesis = await checkpoint(null, 'temporary-cleanup-genesis');
		const genesisRequest = serializeMarketQualityReplayHeadCasRequestV1(
			request(scope(), genesis, null),
		);
		await assert.rejects(
			service.compareAndSet(
				genesisRequest,
				buildMarketQualityReplayHeadScopeHeadersV1(scope()),
			),
			/injected temporary-file write\/fsync failure/,
		);
		assert.equal((await readdir(scopeRoot)).some((entry) => entry.startsWith('.head-')), false);
		await assert.rejects(lstat(join(scopeRoot, 'head.json')), { code: 'ENOENT' });

		internal.temporaryFileWriter = normalWriter;
		const first = await service.compareAndSet(
			genesisRequest,
			buildMarketQualityReplayHeadScopeHeadersV1(scope()),
		);
		const successor = await checkpoint(genesis, 'temporary-cleanup-successor');
		const successorRequest = serializeMarketQualityReplayHeadCasRequestV1(
			request(scope(), successor, first.receipt),
		);
		internal.temporaryFileWriter = async (path, content) => path.includes('/.pending-')
			? failAfterPartialWrite(path, content)
			: normalWriter(path, content);
		const committed = await service.compareAndSet(
			successorRequest,
			buildMarketQualityReplayHeadScopeHeadersV1(scope()),
		);
		assert.equal(committed.idempotent, false);
		assert.equal(
			(await readdir(requestsDirectory)).some((entry) => entry.startsWith('.pending-')),
			false,
		);
		assert.equal(
			(await readdir(receiptsDirectory)).some((entry) => entry.startsWith('.pending-')),
			false,
		);
		await assert.rejects(
			lstat(join(requestsDirectory, `${successor.checkpointId}.json`)),
			{ code: 'ENOENT' },
		);

		internal.temporaryFileWriter = normalWriter;
		const repaired = await service.compareAndSet(
			successorRequest,
			buildMarketQualityReplayHeadScopeHeadersV1(scope()),
		);
		assert.equal(repaired.idempotent, true);
		assert.deepEqual(repaired.receipt, committed.receipt);
		assert.equal((await lstat(
			join(requestsDirectory, `${successor.checkpointId}.json`),
		)).isFile(), true);
		assert.equal((await lstat(
			join(receiptsDirectory, `${successor.checkpointId}.json`),
		)).isFile(), true);
	} finally {
		await removeFixture(directory);
	}
});

test('canonicalizes configured identities and rejects signer/witness identity reuse', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'replay-head-service-v1-identities-'));
	try {
		const supplied = configuration();
		supplied.checkpointSigner = {
			keyId: `  ${CHECKPOINT_SIGNER.keyId}  `,
			address: CHECKPOINT_SIGNER.address.toLowerCase() as typeof CHECKPOINT_SIGNER.address,
		};
		supplied.witnessKeyId = `  ${WITNESS_KEY_ID}  `;
		await MarketQualityReplayHeadFileServiceV1.open({
			rootDirectory: directory,
			scopes: [supplied],
		});
		const [scopeDirectory] = await readdir(join(directory, 'scopes'));
		const persisted = JSON.parse(await readFile(
			join(directory, 'scopes', scopeDirectory!, 'scope.json'),
			'utf8',
		)) as {
			checkpointSigner: { keyId: string; address: string };
			witness: { keyId: string; address: string };
		};
		assert.deepEqual(persisted.checkpointSigner, CHECKPOINT_SIGNER);
		assert.deepEqual(persisted.witness, {
			keyId: WITNESS_KEY_ID,
			address: WITNESS_ACCOUNT.address,
		});
	} finally {
		await removeFixture(directory);
	}

	for (const [label, unsafe] of [
		['key ID', { ...configuration(), witnessKeyId: ` ${CHECKPOINT_SIGNER.keyId} ` }],
		['address', { ...configuration(), witnessAccount: CHECKPOINT_ACCOUNT }],
	] as const) {
		const unsafeDirectory = await mkdtemp(join(tmpdir(), 'replay-head-service-v1-identities-'));
		try {
			await assert.rejects(
				MarketQualityReplayHeadFileServiceV1.open({
					rootDirectory: unsafeDirectory,
					scopes: [unsafe],
				}),
				new RegExp(`separate identities`),
				label,
			);
		} finally {
			await removeFixture(unsafeDirectory);
		}
	}

	const invalidDirectory = await mkdtemp(join(tmpdir(), 'replay-head-service-v1-identities-'));
	try {
		await assert.rejects(
			MarketQualityReplayHeadFileServiceV1.open({
				rootDirectory: invalidDirectory,
				scopes: [{ ...configuration(), witnessKeyId: 'invalid key id' }],
			}),
			/Replay head witness key ID is invalid/,
		);
	} finally {
		await removeFixture(invalidDirectory);
	}
});

test('returns a committed receipt when post-commit retention is interrupted and repairs later', async () => {
	const { directory, service } = await fixture();
	let receiptsDirectory: string | null = null;
	try {
		const [scopeDirectory] = await readdir(join(directory, 'scopes'));
		receiptsDirectory = join(directory, 'scopes', scopeDirectory!, 'receipts');
		await chmod(receiptsDirectory, 0o500);
		const genesis = await checkpoint(null, 'post-commit-repair');
		const canonicalRequest = serializeMarketQualityReplayHeadCasRequestV1(
			request(scope(), genesis, null),
		);
		const committed = await service.compareAndSet(
			canonicalRequest,
			buildMarketQualityReplayHeadScopeHeadersV1(scope()),
		);
		assert.equal(committed.idempotent, false);
		assert.equal((await service.getCurrentHead(scope()))?.receiptId, committed.receipt.receiptId);
		await assert.rejects(
			readFile(join(receiptsDirectory, `${genesis.checkpointId}.json`), 'utf8'),
			{ code: 'ENOENT' },
		);

		await chmod(receiptsDirectory, 0o700);
		const repaired = await service.compareAndSet(
			canonicalRequest,
			buildMarketQualityReplayHeadScopeHeadersV1(scope()),
		);
		assert.equal(repaired.idempotent, true);
		assert.deepEqual(repaired.receipt, committed.receipt);
		assert.equal(
			await readFile(join(receiptsDirectory, `${genesis.checkpointId}.json`), 'utf8'),
			JSON.stringify(committed.receipt, null, 2) + '\n',
		);
	} finally {
		if (receiptsDirectory !== null) await chmod(receiptsDirectory, 0o700).catch(() => undefined);
		await removeFixture(directory);
	}
});

test('refuses a successor before exceeding the authenticated recovery-chain bound', async () => {
	const { directory, service } = await fixture();
	try {
		const genesis = await checkpoint(null, 'capacity-genesis');
		const first = await service.compareAndSet(
			serializeMarketQualityReplayHeadCasRequestV1(request(scope(), genesis, null)),
			buildMarketQualityReplayHeadScopeHeadersV1(scope()),
		);
		const internal = service as unknown as {
			states: Map<string, { head: null | { receipt: { message: { revision: string } } } }>;
		};
		const [state] = internal.states.values();
		assert.ok(state?.head);
		state.head.receipt.message.revision = '100000';

		const successor = await checkpoint(genesis, 'capacity-successor');
		const successorRequest = request(scope(), successor, first.receipt);
		successorRequest.expected.revision = '100000';
		await assert.rejects(
			service.compareAndSet(
				serializeMarketQualityReplayHeadCasRequestV1(successorRequest),
				buildMarketQualityReplayHeadScopeHeadersV1(scope()),
			),
			(error: unknown) => error instanceof MarketQualityReplayHeadFileServiceV1Error
				&& error.code === 'invalid-request'
				&& /capacity is exhausted/.test(error.message),
		);
		assert.equal((await service.getCurrentHead(scope()))?.message.revision, '1');
	} finally {
		await removeFixture(directory);
	}
});

test('fail-stops instead of serving stale state when head rename succeeds but directory sync fails', async () => {
	const { directory, service } = await fixture();
	try {
		const internal = service as unknown as {
			headDirectorySync: (path: string) => Promise<void>;
		};
		internal.headDirectorySync = async () => {
			throw new Error('injected directory sync failure');
		};
		const genesis = await checkpoint(null, 'uncertain-head-durability');
		const canonicalRequest = serializeMarketQualityReplayHeadCasRequestV1(
			request(scope(), genesis, null),
		);
		await assert.rejects(
			service.compareAndSet(
				canonicalRequest,
				buildMarketQualityReplayHeadScopeHeadersV1(scope()),
			),
			(error: unknown) => error instanceof MarketQualityReplayHeadFileServiceV1Error
				&& error.code === 'storage-corruption'
				&& /restart is required/.test(error.message),
		);
		await assert.rejects(
			service.getCurrentHead(scope()),
			(error: unknown) => error instanceof MarketQualityReplayHeadFileServiceV1Error
				&& error.code === 'storage-corruption'
				&& /restart is required/.test(error.message),
		);
		await assert.rejects(
			service.compareAndSet(
				canonicalRequest,
				buildMarketQualityReplayHeadScopeHeadersV1(scope()),
			),
			(error: unknown) => error instanceof MarketQualityReplayHeadFileServiceV1Error
				&& error.code === 'storage-corruption',
		);

		const restarted = await MarketQualityReplayHeadFileServiceV1.open({
			rootDirectory: directory,
			scopes: [configuration()],
			clock: clock(),
		});
		const recovered = await restarted.getCurrentHead(scope());
		assert.equal(recovered?.message.checkpointId, genesis.checkpointId);
		assert.equal(recovered?.message.revision, '1');
	} finally {
		await removeFixture(directory);
	}
});

test('rejects a successor when the service clock rolls back and preserves the authenticated head', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'replay-head-service-v1-clock-rollback-'));
	try {
		const committedAtValues = [1_796_256_500n, 1_796_256_499n];
		const service = await MarketQualityReplayHeadFileServiceV1.open({
			rootDirectory: directory,
			scopes: [configuration()],
			clock: () => committedAtValues.shift()!,
		});
		const genesis = await checkpoint(null, 'clock-rollback-genesis');
		const first = await service.compareAndSet(
			serializeMarketQualityReplayHeadCasRequestV1(request(scope(), genesis, null)),
			buildMarketQualityReplayHeadScopeHeadersV1(scope()),
		);
		const successor = await checkpoint(genesis, 'clock-rollback-successor');
		await assert.rejects(
			service.compareAndSet(
				serializeMarketQualityReplayHeadCasRequestV1(
					request(scope(), successor, first.receipt),
				),
				buildMarketQualityReplayHeadScopeHeadersV1(scope()),
			),
			(error: unknown) => error instanceof MarketQualityReplayHeadFileServiceV1Error
				&& error.code === 'invalid-request',
		);
		assert.deepEqual(await service.getCurrentHead(scope()), first.receipt);

		const restarted = await MarketQualityReplayHeadFileServiceV1.open({
			rootDirectory: directory,
			scopes: [configuration()],
			clock: clock(),
		});
		assert.deepEqual(await restarted.getCurrentHead(scope()), first.receipt);
	} finally {
		await removeFixture(directory);
	}
});

test('treats an invalid service clock as a server failure rather than an invalid CAS request', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'replay-head-service-v1-clock-'));
	try {
		const service = await MarketQualityReplayHeadFileServiceV1.open({
			rootDirectory: directory,
			scopes: [configuration()],
			clock: () => 0n,
		});
		const genesis = await checkpoint(null, 'invalid-clock');
		await assert.rejects(
			service.compareAndSet(
				serializeMarketQualityReplayHeadCasRequestV1(request(scope(), genesis, null)),
				buildMarketQualityReplayHeadScopeHeadersV1(scope()),
			),
			(error: unknown) => error instanceof Error
				&& !(error instanceof MarketQualityReplayHeadFileServiceV1Error)
				&& /clock must return/.test(error.message),
		);
		assert.equal(await service.getCurrentHead(scope()), null);
	} finally {
		await removeFixture(directory);
	}
});

test('refuses an existing state directory that is accessible by other users', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'replay-head-service-v1-unsafe-'));
	try {
		await chmod(directory, 0o755);
		await assert.rejects(
			MarketQualityReplayHeadFileServiceV1.open({
				rootDirectory: directory,
				scopes: [configuration()],
			}),
			(error: unknown) => error instanceof MarketQualityReplayHeadFileServiceV1Error
				&& error.code === 'storage-corruption',
		);
	} finally {
		await chmod(directory, 0o700);
		await removeFixture(directory);
	}
});

interface JsonHead {
	receipt: { signature: Hex };
}
