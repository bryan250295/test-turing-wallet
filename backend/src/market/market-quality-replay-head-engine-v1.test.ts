import assert from 'node:assert/strict';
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
} from './market-quality-replay-checkpoint-v1';
import {
	canonicalizeMarketQualityReplayHeadScopeConfigurationV1,
	executeMarketQualityReplayHeadCasV1,
	parseMarketQualityReplayHeadCasInvocationV1,
	type MarketQualityReplayHeadStoredEntryV1,
} from './market-quality-replay-head-engine-v1';
import { deriveMarketQualityReplayHeadNamespaceIdV1 } from './market-quality-replay-head-receipt-v1';
import { MarketQualityReplayHeadServiceV1Error } from './market-quality-replay-head-service-contract-v1';

// Public deterministic test keys only; never deploy them.
const CHECKPOINT_ACCOUNT = privateKeyToAccount(`0x${'81'.repeat(32)}`);
const WITNESS_ACCOUNT = privateKeyToAccount(`0x${'82'.repeat(32)}`);
const CHECKPOINT_SIGNER = {
	keyId: 'head-engine-checkpoint-test',
	address: CHECKPOINT_ACCOUNT.address,
};
const ENVIRONMENT_ID = keccak256(stringToHex('head-engine-environment'));
const LEDGER_ID = keccak256(stringToHex('head-engine-ledger'));
const DEPLOYMENT_ID = keccak256(stringToHex('head-engine-deployment'));
const STORE_ID = keccak256(stringToHex('head-engine-store'));
const OTHER_STORE_ID = keccak256(stringToHex('head-engine-other-store'));
const ZERO_BYTES32 = `0x${'00'.repeat(32)}` as Hex;
const NAMESPACE_ID = deriveMarketQualityReplayHeadNamespaceIdV1({
	environmentId: ENVIRONMENT_ID,
	ledgerId: LEDGER_ID,
	deploymentId: DEPLOYMENT_ID,
	checkpointSigner: CHECKPOINT_SIGNER,
});

const SCOPE: MarketQualityReplayHeadScopeV1 = {
	storeId: STORE_ID,
	environmentId: ENVIRONMENT_ID,
	namespaceId: NAMESPACE_ID,
	ledgerId: LEDGER_ID,
	deploymentId: DEPLOYMENT_ID,
};
const CONFIGURATION = canonicalizeMarketQualityReplayHeadScopeConfigurationV1({
	...SCOPE,
	checkpointSigner: CHECKPOINT_SIGNER,
	witnessKeyId: 'head-engine-witness-test',
	witnessAccount: WITNESS_ACCOUNT,
});

async function checkpoint(
	previous: MarketQualityReplayCheckpointV1Envelope | null,
	label: string,
) {
	return signMarketQualityReplayCheckpointV1(buildMarketQualityReplayCheckpointV1({
		ledgerId: LEDGER_ID,
		deploymentId: DEPLOYMENT_ID,
		anchorSequence: previous === null ? 20n : BigInt(previous.message.anchorSequence) + 1n,
		headRecordDigest: keccak256(stringToHex(`head-engine-${label}`)),
		signedAt: previous === null ? 1_796_256_100n : BigInt(previous.message.signedAt) + 1n,
		signer: CHECKPOINT_SIGNER,
		previousCheckpoint: previous,
	}), {
		keyId: CHECKPOINT_SIGNER.keyId,
		account: CHECKPOINT_ACCOUNT,
	});
}

function request(
	candidate: MarketQualityReplayCheckpointV1Envelope,
	current: MarketQualityReplayHeadStoredEntryV1 | null,
): MarketQualityReplayHeadCasRequestV1 {
	return {
		schemaVersion: 'market-quality-replay-latest-head-cas-request-v1',
		operation: 'compare-and-set-latest-replay-head',
		...SCOPE,
		expected: current === null ? {
			revision: '0',
			receiptId: ZERO_BYTES32,
			checkpointId: ZERO_BYTES32,
		} : {
			revision: current.receipt.message.revision,
			receiptId: current.receipt.receiptId,
			checkpointId: current.receipt.message.checkpointId,
		},
		candidate: {
			checkpointId: candidate.checkpointId,
			checkpoint: candidate,
		},
	};
}

function invocation(value: MarketQualityReplayHeadCasRequestV1) {
	return parseMarketQualityReplayHeadCasInvocationV1(
		serializeMarketQualityReplayHeadCasRequestV1(value),
		buildMarketQualityReplayHeadScopeHeadersV1(SCOPE),
	);
}

test('binds request routing headers before any CAS state-machine fast path', async () => {
	const genesis = await checkpoint(null, 'scope-binding');
	assert.throws(
		() => parseMarketQualityReplayHeadCasInvocationV1(
			serializeMarketQualityReplayHeadCasRequestV1(request(genesis, null)),
			buildMarketQualityReplayHeadScopeHeadersV1({ ...SCOPE, storeId: OTHER_STORE_ID }),
		),
		(error: unknown) => error instanceof MarketQualityReplayHeadServiceV1Error
			&& error.code === 'invalid-request',
	);
});

test('keeps current and historical idempotency ahead of expected-tuple checks and signing', async () => {
	const retained = new Map<string, MarketQualityReplayHeadStoredEntryV1>();
	let clockValue = 1_796_256_500n;
	const commit = async (entry: MarketQualityReplayHeadStoredEntryV1) => {
		retained.set(entry.receipt.message.checkpointId, entry);
	};
	const genesis = await checkpoint(null, 'idempotency-genesis');
	const genesisInvocation = invocation(request(genesis, null));
	const first = await executeMarketQualityReplayHeadCasV1({
		invocation: genesisInvocation,
		configuration: CONFIGURATION,
		current: null,
		readRetainedEntry: async (checkpointId) => retained.get(checkpointId) ?? null,
		clock: () => clockValue++,
		commit,
	});
	assert.equal(first.idempotent, false);

	const currentRetry = await executeMarketQualityReplayHeadCasV1({
		invocation: genesisInvocation,
		configuration: CONFIGURATION,
		current: first.entry,
		readRetainedEntry: async () => {
			throw new Error('current idempotency must not read retained history');
		},
		clock: () => {
			throw new Error('idempotency must not sample the clock');
		},
		commit: async () => {
			throw new Error('idempotency must not commit');
		},
	});
	assert.equal(currentRetry.idempotent, true);
	assert.equal(currentRetry.entry.receipt.receiptId, first.entry.receipt.receiptId);

	const successor = await checkpoint(genesis, 'idempotency-successor');
	const second = await executeMarketQualityReplayHeadCasV1({
		invocation: invocation(request(successor, first.entry)),
		configuration: CONFIGURATION,
		current: first.entry,
		readRetainedEntry: async (checkpointId) => retained.get(checkpointId) ?? null,
		clock: () => clockValue++,
		commit,
	});
	const historicalRetry = await executeMarketQualityReplayHeadCasV1({
		invocation: genesisInvocation,
		configuration: CONFIGURATION,
		current: second.entry,
		readRetainedEntry: async (checkpointId) => retained.get(checkpointId) ?? null,
		clock: () => {
			throw new Error('historical idempotency must not sample the clock');
		},
		commit: async () => {
			throw new Error('historical idempotency must not commit');
		},
	});
	assert.equal(historicalRetry.idempotent, true);
	assert.equal(historicalRetry.entry.receipt.receiptId, first.entry.receipt.receiptId);
});

test('rejects a stale expected tuple without sampling time or invoking persistence', async () => {
	const genesis = await checkpoint(null, 'stale-genesis');
	let current: MarketQualityReplayHeadStoredEntryV1 | null = null;
	const first = await executeMarketQualityReplayHeadCasV1({
		invocation: invocation(request(genesis, null)),
		configuration: CONFIGURATION,
		current: null,
		readRetainedEntry: async () => null,
		clock: () => 1_796_256_500n,
		commit: async (entry) => {
			current = entry;
		},
	});
	assert.ok(current);
	const successor = await checkpoint(genesis, 'stale-successor');
	await assert.rejects(
		executeMarketQualityReplayHeadCasV1({
			invocation: invocation(request(successor, null)),
			configuration: CONFIGURATION,
			current: first.entry,
			readRetainedEntry: async () => null,
			clock: () => {
				throw new Error('stale CAS must not sample the clock');
			},
			commit: async () => {
				throw new Error('stale CAS must not commit');
			},
		}),
		(error: unknown) => error instanceof MarketQualityReplayHeadServiceV1Error
			&& error.code === 'cas-rejected',
	);
});
