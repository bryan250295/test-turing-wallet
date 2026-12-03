import assert from 'node:assert/strict';
import { chmod, lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { keccak256, stringToHex, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
	buildMarketQualityReplayCheckpointV1,
	marketQualityReplayCheckpointV1TypedData,
	serializeMarketQualityReplayCheckpointV1,
	signMarketQualityReplayCheckpointV1,
	type MarketQualityReplayCheckpointV1Envelope,
} from '../src/market/market-quality-replay-checkpoint-v1';
import {
	MAX_MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_BYTES,
	buildMarketQualityReplayHeadReceiptV1,
	deriveMarketQualityReplayHeadNamespaceIdV1,
	serializeMarketQualityReplayHeadReceiptV1,
	signMarketQualityReplayHeadReceiptV1,
	type MarketQualityReplayHeadReceiptV1Envelope,
	type MarketQualityReplayHeadReceiptV1Witness,
} from '../src/market/market-quality-replay-head-receipt-v1';
import {
	MARKET_QUALITY_REPLAY_HEAD_SCOPE_HEADER_NAMES_V1,
	MAX_MARKET_QUALITY_REPLAY_HEAD_CAS_REQUEST_V1_BYTES,
	buildMarketQualityReplayHeadScopeHeadersV1,
	executeMarketQualityReplayHeadPublication,
	parseMarketQualityReplayHeadCasRequestV1,
	parseMarketQualityReplayHeadScopeHeadersV1,
	parsePublishMarketQualityReplayHeadCliArgs,
	serializeMarketQualityReplayHeadCasRequestV1,
	validateMarketQualityReplayHeadCasRequestForServiceV1,
	validateMarketQualityReplayHeadEndpoint,
	type MarketQualityReplayHeadCasRequestV1,
	type MarketQualityReplayHeadScopeV1,
	type PublishMarketQualityReplayHeadCliOptions,
} from './publish-market-quality-replay-head-v1';

// Public deterministic fixture keys only. Never use them for deployment.
const CHECKPOINT_KEY = `0x${'51'.repeat(32)}` as Hex;
const WITNESS_KEY = `0x${'52'.repeat(32)}` as Hex;
const OTHER_WITNESS_KEY = `0x${'53'.repeat(32)}` as Hex;
const OTHER_CHECKPOINT_KEY = `0x${'54'.repeat(32)}` as Hex;
const CHECKPOINT_ACCOUNT = privateKeyToAccount(CHECKPOINT_KEY);
const WITNESS_ACCOUNT = privateKeyToAccount(WITNESS_KEY);
const OTHER_WITNESS_ACCOUNT = privateKeyToAccount(OTHER_WITNESS_KEY);
const OTHER_CHECKPOINT_ACCOUNT = privateKeyToAccount(OTHER_CHECKPOINT_KEY);
const CHECKPOINT_SIGNER = { keyId: 'checkpoint-test-v1', address: CHECKPOINT_ACCOUNT.address };
const OTHER_CHECKPOINT_SIGNER = {
	keyId: 'other-checkpoint-test-v1',
	address: OTHER_CHECKPOINT_ACCOUNT.address,
};
const WITNESS = { keyId: 'head-witness-test-v1', address: WITNESS_ACCOUNT.address };
const OTHER_WITNESS = { keyId: 'other-head-witness-test-v1', address: OTHER_WITNESS_ACCOUNT.address };
const STORE_ID = keccak256(stringToHex('publisher-store'));
const OTHER_STORE_ID = keccak256(stringToHex('publisher-other-store'));
const ENVIRONMENT_ID = keccak256(stringToHex('publisher-environment'));
const LEDGER_ID = keccak256(stringToHex('publisher-ledger'));
const DEPLOYMENT_ID = keccak256(stringToHex('publisher-deployment'));
const HEAD_1 = keccak256(stringToHex('publisher-head-1'));
const HEAD_2 = keccak256(stringToHex('publisher-head-2'));
const NAMESPACE_ID = deriveMarketQualityReplayHeadNamespaceIdV1({
	environmentId: ENVIRONMENT_ID,
	ledgerId: LEDGER_ID,
	deploymentId: DEPLOYMENT_ID,
	checkpointSigner: CHECKPOINT_SIGNER,
});
const ZERO_BYTES32 = `0x${'00'.repeat(32)}` as Hex;
const NEVER_ABORT = new AbortController().signal;

interface Fixture {
	directory: string;
	checkpoint: MarketQualityReplayCheckpointV1Envelope;
	previousReceipt: MarketQualityReplayHeadReceiptV1Envelope | null;
	receipt: MarketQualityReplayHeadReceiptV1Envelope;
	options: PublishMarketQualityReplayHeadCliOptions;
}

async function withTemporaryDirectory(run: (directory: string) => Promise<void>) {
	const directory = await mkdtemp(join(tmpdir(), 'replay-head-publisher-'));
	try {
		await run(directory);
	} finally {
		await chmod(join(directory, 'receipt.json'), 0o600).catch(() => undefined);
		await rm(directory, { recursive: true, force: true });
	}
}

async function signedCheckpoint(
	previous: MarketQualityReplayCheckpointV1Envelope | null,
	headRecordDigest: Hex,
) {
	const previousIndex = previous === null ? 0n : BigInt(previous.message.checkpointIndex);
	const message = buildMarketQualityReplayCheckpointV1({
		ledgerId: LEDGER_ID,
		deploymentId: DEPLOYMENT_ID,
		anchorSequence: previous === null ? 1n : BigInt(previous.message.anchorSequence) + 1n,
		headRecordDigest,
		signedAt: 1_796_300_000n + previousIndex,
		signer: CHECKPOINT_SIGNER,
		previousCheckpoint: previous,
	});
	return signMarketQualityReplayCheckpointV1(message, {
		keyId: CHECKPOINT_SIGNER.keyId,
		account: CHECKPOINT_ACCOUNT,
	});
}

async function signedReceipt(
	checkpoint: MarketQualityReplayCheckpointV1Envelope,
	previousReceipt: MarketQualityReplayHeadReceiptV1Envelope | null,
	witness: MarketQualityReplayHeadReceiptV1Witness = WITNESS,
	witnessAccount = WITNESS_ACCOUNT,
) {
	const message = await buildMarketQualityReplayHeadReceiptV1({
		storeId: STORE_ID,
		environmentId: ENVIRONMENT_ID,
		ledgerId: LEDGER_ID,
		deploymentId: DEPLOYMENT_ID,
		committedAt: 1_796_300_100n + BigInt(previousReceipt?.message.revision ?? '0'),
		checkpoint,
		checkpointSigner: CHECKPOINT_SIGNER,
		witness,
		previousReceipt,
	});
	return signMarketQualityReplayHeadReceiptV1(message, {
		keyId: witness.keyId,
		account: witnessAccount,
		checkpointSigner: CHECKPOINT_SIGNER,
	});
}

async function fixture(directory: string, successor = false): Promise<Fixture> {
	const firstCheckpoint = await signedCheckpoint(null, HEAD_1);
	const firstReceipt = await signedReceipt(firstCheckpoint, null);
	const checkpoint = successor
		? await signedCheckpoint(firstCheckpoint, HEAD_2)
		: firstCheckpoint;
	const previousReceipt = successor ? firstReceipt : null;
	const receipt = successor
		? await signedReceipt(checkpoint, firstReceipt)
		: firstReceipt;
	const checkpointPath = join(directory, 'checkpoint.json');
	await writeFile(checkpointPath, serializeMarketQualityReplayCheckpointV1(checkpoint), { mode: 0o644 });
	let previousReceiptPath: string | null = null;
	if (previousReceipt !== null) {
		previousReceiptPath = join(directory, 'previous-receipt.json');
		await writeFile(
			previousReceiptPath,
			serializeMarketQualityReplayHeadReceiptV1(previousReceipt),
			{ mode: 0o644 },
		);
	}
	return {
		directory,
		checkpoint,
		previousReceipt,
		receipt,
		options: {
			checkpointPath,
			previousReceiptPath,
			expectedPreviousReceiptId: previousReceipt?.receiptId ?? null,
			endpoint: 'https://witness.example.test/v1/replay-head',
			storeId: STORE_ID,
			environmentId: ENVIRONMENT_ID,
			namespaceId: NAMESPACE_ID,
			ledgerId: LEDGER_ID,
			deploymentId: DEPLOYMENT_ID,
			expectedCheckpointKeyId: CHECKPOINT_SIGNER.keyId,
			expectedCheckpointSignerAddress: CHECKPOINT_SIGNER.address,
			expectedWitnessKeyId: WITNESS.keyId,
			expectedWitnessAddress: WITNESS.address,
			outputPath: join(directory, 'receipt.json'),
			authTokenPath: null,
			allowHttpLoopback: false,
		},
	};
}

function scope(storeId: Hex = STORE_ID, namespaceId: Hex = NAMESPACE_ID): MarketQualityReplayHeadScopeV1 {
	return {
		storeId,
		environmentId: ENVIRONMENT_ID,
		namespaceId,
		ledgerId: LEDGER_ID,
		deploymentId: DEPLOYMENT_ID,
	};
}

function casRequest(
	checkpoint: MarketQualityReplayCheckpointV1Envelope,
	currentReceipt: MarketQualityReplayHeadReceiptV1Envelope | null,
	requestScope: MarketQualityReplayHeadScopeV1 = scope(),
): MarketQualityReplayHeadCasRequestV1 {
	return {
		schemaVersion: 'market-quality-replay-latest-head-cas-request-v1',
		operation: 'compare-and-set-latest-replay-head',
		...requestScope,
		expected: currentReceipt === null
			? { revision: '0', receiptId: ZERO_BYTES32, checkpointId: ZERO_BYTES32 }
			: {
				revision: currentReceipt.message.revision,
				receiptId: currentReceipt.receiptId,
				checkpointId: currentReceipt.message.checkpointId,
			},
		candidate: { checkpointId: checkpoint.checkpointId, checkpoint },
	};
}

function serviceValidationOptions(
	currentReceipt: MarketQualityReplayHeadReceiptV1Envelope | null,
	pinnedScope: MarketQualityReplayHeadScopeV1 = scope(),
	headerScope: MarketQualityReplayHeadScopeV1 = pinnedScope,
) {
	return {
		...pinnedScope,
		scopeHeaders: buildMarketQualityReplayHeadScopeHeadersV1(headerScope),
		checkpointSigner: CHECKPOINT_SIGNER,
		witness: WITNESS,
		currentReceipt,
		committedAt: 1_796_300_500n,
	};
}

async function signedInvalidSuccessor(
	previous: MarketQualityReplayCheckpointV1Envelope,
	overrides: {
		checkpointIndex?: bigint;
		anchorSequence?: bigint;
		previousAnchorSequence?: bigint;
		previousHeadRecordDigest?: Hex;
	},
) {
	const message = buildMarketQualityReplayCheckpointV1({
		ledgerId: LEDGER_ID,
		deploymentId: DEPLOYMENT_ID,
		anchorSequence: overrides.anchorSequence
			?? BigInt(previous.message.anchorSequence) + 1n,
		headRecordDigest: HEAD_2,
		signedAt: 1_796_300_010n,
		signer: CHECKPOINT_SIGNER,
		previousCheckpoint: previous,
	});
	return signMarketQualityReplayCheckpointV1({ ...message, ...overrides }, {
		keyId: CHECKPOINT_SIGNER.keyId,
		account: CHECKPOINT_ACCOUNT,
	});
}

function receiptResponse(receipt: MarketQualityReplayHeadReceiptV1Envelope, init: ResponseInit = {}) {
	return new Response(serializeMarketQualityReplayHeadReceiptV1(receipt), {
		status: 200,
		headers: { 'content-type': 'application/json' },
		...init,
	});
}

function scriptedFetch(sequence: readonly (Response | Error)[]) {
	const calls: Array<{ input: string | URL | Request; init?: RequestInit }> = [];
	let index = 0;
	const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
		calls.push({ input, init });
		const selected = sequence[index++];
		if (!selected) throw new Error('Unexpected fetch call.');
		if (selected instanceof Error) throw selected;
		return selected;
	}) as typeof fetch;
	return { calls, fetcher };
}

const execution = (fetcher: typeof fetch) => ({
	fetch: fetcher,
	timeoutSignal: () => NEVER_ABORT,
});

test('CLI parsing pins every identity and endpoint policy rejects unsafe URLs', () => {
	const argv = [
		'--checkpoint', 'checkpoint.json', '--previous-receipt', 'none',
		'--expected-previous-receipt-id', 'none', '--endpoint', 'https://witness.example/v1/head',
		'--store-id', STORE_ID, '--environment-id', ENVIRONMENT_ID,
		'--namespace-id', NAMESPACE_ID, '--ledger-id', LEDGER_ID,
		'--deployment-id', DEPLOYMENT_ID,
		'--expected-checkpoint-key-id', CHECKPOINT_SIGNER.keyId,
		'--expected-checkpoint-signer-address', CHECKPOINT_SIGNER.address,
		'--expected-witness-key-id', WITNESS.keyId,
		'--expected-witness-address', WITNESS.address,
		'--output', 'receipt.json',
	];
	const parsed = parsePublishMarketQualityReplayHeadCliArgs(argv);
	assert.equal(parsed.previousReceiptPath, null);
	assert.equal(parsed.expectedPreviousReceiptId, null);
	assert.equal(parsed.endpoint, 'https://witness.example/v1/head');
	assert.equal(parsed.allowHttpLoopback, false);

	assert.throws(() => validateMarketQualityReplayHeadEndpoint('http://example.test/head', true));
	assert.throws(() => validateMarketQualityReplayHeadEndpoint('http://127.0.0.1/head', false));
	assert.throws(() => validateMarketQualityReplayHeadEndpoint('http://localhost/head', true));
	assert.equal(
		validateMarketQualityReplayHeadEndpoint('http://127.0.0.1:8080/head', true).href,
		'http://127.0.0.1:8080/head',
	);
	for (const endpoint of [
		'https://user:secret@example.test/head',
		'https://example.test/head?',
		'https://example.test/head?revision=1',
		'https://example.test/head#',
		'https://example.test/head#latest',
	]) assert.throws(() => validateMarketQualityReplayHeadEndpoint(endpoint, false));
	assert.throws(() => parsePublishMarketQualityReplayHeadCliArgs([
		...argv.slice(0, 2), '--previous-receipt', 'previous.json', ...argv.slice(4),
	]));
});

test('canonical CAS request parser rejects noncanonical and inconsistent requests', async () => {
	await withTemporaryDirectory(async (directory) => {
		const item = await fixture(directory);
		const request = {
			schemaVersion: 'market-quality-replay-latest-head-cas-request-v1' as const,
			operation: 'compare-and-set-latest-replay-head' as const,
			storeId: STORE_ID,
			environmentId: ENVIRONMENT_ID,
			namespaceId: NAMESPACE_ID,
			ledgerId: LEDGER_ID,
			deploymentId: DEPLOYMENT_ID,
			expected: { revision: '0', receiptId: `0x${'00'.repeat(32)}` as Hex, checkpointId: `0x${'00'.repeat(32)}` as Hex },
			candidate: { checkpointId: item.checkpoint.checkpointId, checkpoint: item.checkpoint },
		};
		const serialized = serializeMarketQualityReplayHeadCasRequestV1(request);
		assert.deepEqual(parseMarketQualityReplayHeadCasRequestV1(serialized), request);
		assert.throws(() => parseMarketQualityReplayHeadCasRequestV1(serialized.trim()));
		assert.throws(() => parseMarketQualityReplayHeadCasRequestV1(
			'x'.repeat(MAX_MARKET_QUALITY_REPLAY_HEAD_CAS_REQUEST_V1_BYTES + 1),
		));
		assert.throws(() => serializeMarketQualityReplayHeadCasRequestV1({
			...request,
			candidate: { ...request.candidate, checkpointId: STORE_ID },
		}));
		assert.throws(() => serializeMarketQualityReplayHeadCasRequestV1({
			...request,
			expected: { ...request.expected, revision: '1' },
		}));
		assert.throws(() => serializeMarketQualityReplayHeadCasRequestV1({
			...request,
			namespaceId: STORE_ID,
		}));
	});
});

test('service validator authenticates genesis and exact successor before returning a witness message', async () => {
	const checkpoint1 = await signedCheckpoint(null, HEAD_1);
	const genesis = await validateMarketQualityReplayHeadCasRequestForServiceV1(
		serializeMarketQualityReplayHeadCasRequestV1(casRequest(checkpoint1, null)),
		serviceValidationOptions(null),
	);
	assert.equal(genesis.receiptMessage.revision, 1n);
	assert.equal(genesis.receiptMessage.checkpointId, checkpoint1.checkpointId);
	assert.equal(genesis.currentReceipt, null);

	const receipt1 = await signedReceipt(checkpoint1, null);
	const checkpoint2 = await signedCheckpoint(checkpoint1, HEAD_2);
	const successor = await validateMarketQualityReplayHeadCasRequestForServiceV1(
		serializeMarketQualityReplayHeadCasRequestV1(casRequest(checkpoint2, receipt1)),
		serviceValidationOptions(receipt1),
	);
	assert.equal(successor.receiptMessage.revision, 2n);
	assert.equal(successor.receiptMessage.previousReceiptId, receipt1.receiptId);
	assert.equal(successor.receiptMessage.previousCheckpointId, checkpoint1.checkpointId);
});

test('service validator rejects wrong checkpoint signer and forged checkpoint signature', async () => {
	const otherMessage = buildMarketQualityReplayCheckpointV1({
		ledgerId: LEDGER_ID,
		deploymentId: DEPLOYMENT_ID,
		anchorSequence: 1n,
		headRecordDigest: HEAD_1,
		signedAt: 1_796_300_000n,
		signer: OTHER_CHECKPOINT_SIGNER,
		previousCheckpoint: null,
	});
	const otherCheckpoint = await signMarketQualityReplayCheckpointV1(otherMessage, {
		keyId: OTHER_CHECKPOINT_SIGNER.keyId,
		account: OTHER_CHECKPOINT_ACCOUNT,
	});
	const otherNamespace = deriveMarketQualityReplayHeadNamespaceIdV1({
		environmentId: ENVIRONMENT_ID,
		ledgerId: LEDGER_ID,
		deploymentId: DEPLOYMENT_ID,
		checkpointSigner: OTHER_CHECKPOINT_SIGNER,
	});
	await assert.rejects(
		() => validateMarketQualityReplayHeadCasRequestForServiceV1(
			serializeMarketQualityReplayHeadCasRequestV1(
				casRequest(otherCheckpoint, null, scope(STORE_ID, otherNamespace)),
			),
			serviceValidationOptions(null),
		),
		/scope|namespace|signer/i,
	);

	const validMessage = buildMarketQualityReplayCheckpointV1({
		ledgerId: LEDGER_ID,
		deploymentId: DEPLOYMENT_ID,
		anchorSequence: 1n,
		headRecordDigest: HEAD_1,
		signedAt: 1_796_300_000n,
		signer: CHECKPOINT_SIGNER,
		previousCheckpoint: null,
	});
	const validCheckpoint = await signMarketQualityReplayCheckpointV1(validMessage, {
		keyId: CHECKPOINT_SIGNER.keyId,
		account: CHECKPOINT_ACCOUNT,
	});
	const forgedCheckpoint = {
		...validCheckpoint,
		signature: await OTHER_CHECKPOINT_ACCOUNT.signTypedData(
			marketQualityReplayCheckpointV1TypedData(validMessage),
		),
	};
	await assert.rejects(
		() => validateMarketQualityReplayHeadCasRequestForServiceV1(
			serializeMarketQualityReplayHeadCasRequestV1(casRequest(forgedCheckpoint, null)),
			serviceValidationOptions(null),
		),
		/signature.*signer|signer/i,
	);
});

test('service validator rejects index skip and both checkpoint predecessor state mismatches', async (context) => {
	const checkpoint1 = await signedCheckpoint(null, HEAD_1);
	const receipt1 = await signedReceipt(checkpoint1, null);
	for (const [name, checkpoint, expectedError] of [
		[
			'checkpoint index skip',
			await signedInvalidSuccessor(checkpoint1, { checkpointIndex: 3n }),
			/checkpoint index/i,
		],
		[
			'previous anchor mismatch',
			await signedInvalidSuccessor(checkpoint1, {
				anchorSequence: 3n,
				previousAnchorSequence: 2n,
			}),
			/predecessor fields/i,
		],
		[
			'previous head digest mismatch',
			await signedInvalidSuccessor(checkpoint1, { previousHeadRecordDigest: HEAD_2 }),
			/predecessor fields/i,
		],
	] as const) {
		await context.test(name, async () => {
			await assert.rejects(
				() => validateMarketQualityReplayHeadCasRequestForServiceV1(
					serializeMarketQualityReplayHeadCasRequestV1(casRequest(checkpoint, receipt1)),
					serviceValidationOptions(receipt1),
				),
				expectedError,
			);
		});
	}
});

test('fixed scope headers isolate same-namespace stores for PUT and GET routing', async () => {
	const firstScope = scope(STORE_ID);
	const secondScope = scope(OTHER_STORE_ID);
	const firstHeaders = buildMarketQualityReplayHeadScopeHeadersV1(firstScope);
	const secondHeaders = buildMarketQualityReplayHeadScopeHeadersV1(secondScope);
	assert.deepEqual(Object.keys(firstHeaders), Object.values(MARKET_QUALITY_REPLAY_HEAD_SCOPE_HEADER_NAMES_V1));
	assert.equal(firstHeaders['x-replay-head-store-id'], STORE_ID);
	assert.equal(secondHeaders['x-replay-head-store-id'], OTHER_STORE_ID);
	assert.equal(firstHeaders['x-replay-head-namespace-id'], secondHeaders['x-replay-head-namespace-id']);
	assert.deepEqual(parseMarketQualityReplayHeadScopeHeadersV1(firstHeaders), firstScope);

	const checkpoint = await signedCheckpoint(null, HEAD_1);
	const first = await validateMarketQualityReplayHeadCasRequestForServiceV1(
		serializeMarketQualityReplayHeadCasRequestV1(casRequest(checkpoint, null, firstScope)),
		serviceValidationOptions(null, firstScope),
	);
	const second = await validateMarketQualityReplayHeadCasRequestForServiceV1(
		serializeMarketQualityReplayHeadCasRequestV1(casRequest(checkpoint, null, secondScope)),
		serviceValidationOptions(null, secondScope),
	);
	assert.equal(first.receiptMessage.storeId, STORE_ID);
	assert.equal(second.receiptMessage.storeId, OTHER_STORE_ID);
	assert.notEqual(first.receiptMessage.storeId, second.receiptMessage.storeId);

	await assert.rejects(
		() => validateMarketQualityReplayHeadCasRequestForServiceV1(
			serializeMarketQualityReplayHeadCasRequestV1(casRequest(checkpoint, null, firstScope)),
			serviceValidationOptions(null, firstScope, secondScope),
		),
		/scope headers/i,
	);
	assert.throws(() => parseMarketQualityReplayHeadScopeHeadersV1({
		...firstHeaders,
		'X-Replay-Head-Store-Id': STORE_ID,
	}), /exactly once/);
});

test('direct publication sends one canonical conditional PUT and writes an immutable idempotent receipt', async () => {
	await withTemporaryDirectory(async (directory) => {
		const item = await fixture(directory);
		const first = scriptedFetch([receiptResponse(item.receipt)]);
		const result = await executeMarketQualityReplayHeadPublication(item.options, execution(first.fetcher));
		assert.equal(result.responseMode, 'direct');
		assert.equal(result.publicationEvidence, 'service-signed-receipt-accepted');
		assert.equal(result.externalPersistenceProof, false);
		assert.equal(result.localOutputProtection, 'read-only-permissions-not-write-once-storage');
		assert.equal(result.outputPublished, true);
		assert.equal(result.receiptId, item.receipt.receiptId);
		assert.equal(first.calls.length, 1);
		const call = first.calls[0]!;
		assert.equal(call.init?.method, 'PUT');
		assert.equal(call.init?.redirect, 'error');
		assert.equal(call.init?.cache, 'no-store');
		const headers = new Headers(call.init?.headers);
		assert.equal(headers.get('idempotency-key'), item.checkpoint.checkpointId);
		assert.equal(headers.get('if-none-match'), '*');
		assert.equal(headers.get('authorization'), null);
			for (const [name, value] of Object.entries(
				buildMarketQualityReplayHeadScopeHeadersV1(scope()),
			)) assert.equal(headers.get(name), value);
		const request = parseMarketQualityReplayHeadCasRequestV1(String(call.init?.body));
		assert.equal(request.candidate.checkpointId, item.checkpoint.checkpointId);
		assert.equal(request.expected.revision, '0');
		assert.equal(
			await readFile(item.options.outputPath, 'utf8'),
			serializeMarketQualityReplayHeadReceiptV1(item.receipt),
		);
		assert.equal(Number((await lstat(item.options.outputPath)).mode & 0o777), 0o444);

		const second = scriptedFetch([receiptResponse(item.receipt)]);
		const repeated = await executeMarketQualityReplayHeadPublication(item.options, execution(second.fetcher));
		assert.equal(repeated.outputPublished, false);
	});
});

test('successor publication authenticates its pinned predecessor and sends exact If-Match state', async () => {
	await withTemporaryDirectory(async (directory) => {
		const item = await fixture(directory, true);
		const mock = scriptedFetch([receiptResponse(item.receipt)]);
		await executeMarketQualityReplayHeadPublication(item.options, execution(mock.fetcher));
		const request = parseMarketQualityReplayHeadCasRequestV1(String(mock.calls[0]!.init?.body));
		assert.equal(request.expected.revision, item.previousReceipt!.message.revision);
		assert.equal(request.expected.receiptId, item.previousReceipt!.receiptId);
		assert.equal(request.expected.checkpointId, item.previousReceipt!.message.checkpointId);
		assert.equal(
			new Headers(mock.calls[0]!.init?.headers).get('if-match'),
			`"${item.previousReceipt!.receiptId}"`,
		);
	});
});

test('CAS conflicts, server failures and one transport failure each perform exactly one GET reconciliation', async (context) => {
	for (const [name, first] of [
		['409 conflict', new Response(null, { status: 409 })],
		['412 precondition', new Response(null, { status: 412 })],
		['500 possible post-commit failure', new Response(null, { status: 500 })],
		['503 possible post-commit failure', new Response(null, { status: 503 })],
		['transport timeout', new Error('timed out')],
		['response body reset', new Response(new ReadableStream({
			pull(controller) { controller.error(new Error('connection reset')); },
		}), { headers: { 'content-type': 'application/json' } })],
	] as const) {
		await context.test(name, async () => {
			await withTemporaryDirectory(async (directory) => {
				const item = await fixture(directory);
				const mock = scriptedFetch([first, receiptResponse(item.receipt)]);
				const result = await executeMarketQualityReplayHeadPublication(item.options, execution(mock.fetcher));
				assert.equal(mock.calls.length, 2);
				assert.equal(mock.calls[0]!.init?.method, 'PUT');
				assert.equal(mock.calls[1]!.init?.method, 'GET');
				assert.equal(mock.calls[1]!.init?.redirect, 'error');
					const getHeaders = new Headers(mock.calls[1]!.init?.headers);
					for (const [headerName, value] of Object.entries(
						buildMarketQualityReplayHeadScopeHeadersV1(scope()),
					)) assert.equal(getHeaders.get(headerName), value);
				assert.match(result.responseMode, /^reconciled-after-/);
			});
		});
	}
});

test('response parser rejects malformed, oversized, wrong-content-type and wrong-witness receipts', async (context) => {
	await context.test('malformed JSON', async () => {
		await withTemporaryDirectory(async (directory) => {
			const item = await fixture(directory);
			const mock = scriptedFetch([new Response('{', { headers: { 'content-type': 'application/json' } })]);
			await assert.rejects(executeMarketQualityReplayHeadPublication(item.options, execution(mock.fetcher)));
		});
	});
	await context.test('oversized body', async () => {
		await withTemporaryDirectory(async (directory) => {
			const item = await fixture(directory);
			const body = 'x'.repeat(MAX_MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_BYTES + 1);
			const mock = scriptedFetch([new Response(body, { headers: { 'content-type': 'application/json' } })]);
			await assert.rejects(executeMarketQualityReplayHeadPublication(item.options, execution(mock.fetcher)));
		});
	});
	await context.test('declared length mismatch', async () => {
		await withTemporaryDirectory(async (directory) => {
			const item = await fixture(directory);
			const mock = scriptedFetch([new Response(
				serializeMarketQualityReplayHeadReceiptV1(item.receipt),
				{ headers: { 'content-type': 'application/json', 'content-length': '1' } },
			)]);
			await assert.rejects(executeMarketQualityReplayHeadPublication(item.options, execution(mock.fetcher)));
		});
	});
	await context.test('wrong content type', async () => {
		await withTemporaryDirectory(async (directory) => {
			const item = await fixture(directory);
			const mock = scriptedFetch([new Response(
				serializeMarketQualityReplayHeadReceiptV1(item.receipt),
				{ headers: { 'content-type': 'text/plain' } },
			)]);
			await assert.rejects(executeMarketQualityReplayHeadPublication(item.options, execution(mock.fetcher)));
		});
	});
	await context.test('UTF-8 JSON content type', async () => {
		await withTemporaryDirectory(async (directory) => {
			const item = await fixture(directory);
			const mock = scriptedFetch([new Response(
				serializeMarketQualityReplayHeadReceiptV1(item.receipt),
				{ headers: { 'content-type': 'application/json; charset=UTF-8' } },
			)]);
			const result = await executeMarketQualityReplayHeadPublication(item.options, execution(mock.fetcher));
			assert.equal(result.receiptId, item.receipt.receiptId);
		});
	});
	await context.test('wrong witness signature', async () => {
		await withTemporaryDirectory(async (directory) => {
			const item = await fixture(directory);
			const wrong = await signedReceipt(item.checkpoint, null, OTHER_WITNESS, OTHER_WITNESS_ACCOUNT);
			const mock = scriptedFetch([receiptResponse(wrong)]);
			await assert.rejects(executeMarketQualityReplayHeadPublication(item.options, execution(mock.fetcher)));
		});
	});
	await context.test('tampered signature', async () => {
		await withTemporaryDirectory(async (directory) => {
			const item = await fixture(directory);
			const recovery = item.receipt.signature.endsWith('1b') ? '1c' : '1b';
			const tampered = {
				...item.receipt,
				signature: `${item.receipt.signature.slice(0, -2)}${recovery}` as Hex,
			};
			const mock = scriptedFetch([receiptResponse(tampered)]);
			await assert.rejects(executeMarketQualityReplayHeadPublication(item.options, execution(mock.fetcher)));
		});
	});
});

test('reconciliation rejects a valid witness receipt for a different candidate fork', async () => {
	await withTemporaryDirectory(async (directory) => {
		const item = await fixture(directory);
		const forkCheckpoint = await signedCheckpoint(null, HEAD_2);
		const forkReceipt = await signedReceipt(forkCheckpoint, null);
		const mock = scriptedFetch([
			new Response(null, { status: 409 }),
			receiptResponse(forkReceipt),
		]);
		await assert.rejects(executeMarketQualityReplayHeadPublication(item.options, execution(mock.fetcher)));
		assert.equal(mock.calls.length, 2);
	});
});

test('redirect responses fail closed and are never followed by the client', async () => {
	await withTemporaryDirectory(async (directory) => {
		const item = await fixture(directory);
		const mock = scriptedFetch([new Response(null, {
			status: 302,
			headers: { location: 'https://attacker.example/head' },
		})]);
		await assert.rejects(executeMarketQualityReplayHeadPublication(item.options, execution(mock.fetcher)));
		assert.equal(mock.calls.length, 1);
		assert.equal(mock.calls[0]!.init?.redirect, 'error');
	});
});

test('auth token file must be private and is sent only as an Authorization header', async () => {
	await withTemporaryDirectory(async (directory) => {
		const item = await fixture(directory);
		const tokenPath = join(directory, 'auth-token');
		await writeFile(tokenPath, 'test-token-value', { mode: 0o644 });
		const unsafe = scriptedFetch([receiptResponse(item.receipt)]);
		await assert.rejects(executeMarketQualityReplayHeadPublication(
			{ ...item.options, authTokenPath: tokenPath },
			execution(unsafe.fetcher),
		));
		assert.equal(unsafe.calls.length, 0);

		await chmod(tokenPath, 0o600);
		const safe = scriptedFetch([receiptResponse(item.receipt)]);
		await executeMarketQualityReplayHeadPublication(
			{ ...item.options, authTokenPath: tokenPath },
			execution(safe.fetcher),
		);
		assert.equal(
			new Headers(safe.calls[0]!.init?.headers).get('authorization'),
			'Bearer test-token-value',
		);
		assert.doesNotMatch(String(safe.calls[0]!.init?.body), /test-token-value/);
	});
});

test('unsafe or mutable output collision is rejected before any remote mutation', async () => {
	await withTemporaryDirectory(async (directory) => {
		const item = await fixture(directory);
		await writeFile(item.options.outputPath, 'collision', { mode: 0o644 });
		const mock = scriptedFetch([receiptResponse(item.receipt)]);
		await assert.rejects(executeMarketQualityReplayHeadPublication(item.options, execution(mock.fetcher)));
		assert.equal(mock.calls.length, 0);
	});
});

test('different immutable output collision is rejected before any remote mutation', async () => {
	await withTemporaryDirectory(async (directory) => {
		const item = await fixture(directory);
		const otherCheckpoint = await signedCheckpoint(null, HEAD_2);
		const otherReceipt = await signedReceipt(otherCheckpoint, null);
		await writeFile(
			item.options.outputPath,
			serializeMarketQualityReplayHeadReceiptV1(otherReceipt),
			{ mode: 0o444 },
		);
		const mock = scriptedFetch([receiptResponse(item.receipt)]);
		await assert.rejects(executeMarketQualityReplayHeadPublication(item.options, execution(mock.fetcher)));
		assert.equal(mock.calls.length, 0);
	});
});

test('candidate that does not exactly extend the pinned predecessor fails before network', async () => {
	await withTemporaryDirectory(async (directory) => {
		const item = await fixture(directory, true);
		const fork = await signedCheckpoint(null, HEAD_2);
		await writeFile(
			item.options.checkpointPath,
			serializeMarketQualityReplayCheckpointV1(fork),
		);
		const mock = scriptedFetch([receiptResponse(item.receipt)]);
		await assert.rejects(executeMarketQualityReplayHeadPublication(item.options, execution(mock.fetcher)));
		assert.equal(mock.calls.length, 0);
	});
});
