import { getAddress, isAddress, isAddressEqual, zeroAddress } from 'viem';
import type { PrivateKeyAccount } from 'viem/accounts';
import {
	buildMarketQualityReplayHeadScopeHeadersV1,
	parseMarketQualityReplayHeadCasRequestV1,
	parseMarketQualityReplayHeadScopeHeadersV1,
	serializeMarketQualityReplayHeadCasRequestV1,
	validateMarketQualityReplayHeadCasRequestForServiceV1,
	type MarketQualityReplayHeadCasRequestV1,
	type MarketQualityReplayHeadScopeHeaderSourceV1,
	type MarketQualityReplayHeadScopeV1,
} from '../../scripts/publish-market-quality-replay-head-v1';
import type { MarketQualityReplayCheckpointV1Signer } from './market-quality-replay-checkpoint-v1';
import {
	deriveMarketQualityReplayHeadNamespaceIdV1,
	serializeMarketQualityReplayHeadReceiptV1,
	signMarketQualityReplayHeadReceiptV1,
	type MarketQualityReplayHeadReceiptV1Envelope,
	type MarketQualityReplayHeadReceiptV1Witness,
} from './market-quality-replay-head-receipt-v1';
import {
	MarketQualityReplayHeadServiceV1Error,
	type MarketQualityReplayHeadServiceV1ScopeConfiguration,
} from './market-quality-replay-head-service-contract-v1';

export const MARKET_QUALITY_REPLAY_HEAD_MAX_CHAIN_ENTRIES_V1 = 100_000;

const UINT64_MAX = (1n << 64n) - 1n;
const ZERO_BYTES32 = `0x${'00'.repeat(32)}`;

/** Canonical public identities plus the local witness signer used by any backend. */
export interface CanonicalMarketQualityReplayHeadScopeConfigurationV1 {
	scope: MarketQualityReplayHeadScopeV1;
	checkpointSigner: MarketQualityReplayCheckpointV1Signer;
	witness: MarketQualityReplayHeadReceiptV1Witness;
	witnessAccount: PrivateKeyAccount;
}

/** Authenticated request/receipt pair stored by a persistence backend. */
export interface MarketQualityReplayHeadStoredEntryV1 {
	canonicalRequest: string;
	receiptText: string;
	receipt: MarketQualityReplayHeadReceiptV1Envelope;
}

/** Canonical request plus the exact five-field routing scope checked before CAS. */
export interface MarketQualityReplayHeadCasInvocationV1 {
	request: MarketQualityReplayHeadCasRequestV1;
	canonicalRequest: string;
	scope: MarketQualityReplayHeadScopeV1;
	scopeHeaders: ReturnType<typeof buildMarketQualityReplayHeadScopeHeadersV1>;
}

export interface ExecuteMarketQualityReplayHeadCasV1Options {
	invocation: MarketQualityReplayHeadCasInvocationV1;
	configuration: CanonicalMarketQualityReplayHeadScopeConfigurationV1;
	/** Authenticated current head read while the backend holds its scope lock. */
	current: MarketQualityReplayHeadStoredEntryV1 | null;
	/** Read an authenticated immutable entry in the same locked transaction. */
	readRetainedEntry: (
		checkpointId: string,
	) => Promise<MarketQualityReplayHeadStoredEntryV1 | null>;
	/** Unix seconds. Production callers should supply a trusted service clock. */
	clock: () => bigint;
	/** Atomically commit the candidate while the backend's scope lock is held. */
	commit: (entry: MarketQualityReplayHeadStoredEntryV1) => Promise<void>;
}

export interface ExecuteMarketQualityReplayHeadCasV1Result {
	idempotent: boolean;
	entry: MarketQualityReplayHeadStoredEntryV1;
}

export function canonicalizeMarketQualityReplayHeadScopeV1(
	scope: MarketQualityReplayHeadScopeV1,
) {
	return parseMarketQualityReplayHeadScopeHeadersV1(
		buildMarketQualityReplayHeadScopeHeadersV1(scope),
	);
}

export function marketQualityReplayHeadScopesEqualV1(
	left: MarketQualityReplayHeadScopeV1,
	right: MarketQualityReplayHeadScopeV1,
) {
	return left.storeId === right.storeId
		&& left.environmentId === right.environmentId
		&& left.namespaceId === right.namespaceId
		&& left.ledgerId === right.ledgerId
		&& left.deploymentId === right.deploymentId;
}

function canonicalIdentityKeyId(value: unknown, label: string) {
	if (typeof value !== 'string') throw new Error(`${label} must be a string.`);
	const keyId = value.trim();
	if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/.test(keyId)) {
		throw new Error(`${label} is invalid.`);
	}
	return keyId;
}

function canonicalIdentityAddress(value: unknown, label: string) {
	if (typeof value !== 'string'
		|| !isAddress(value, { strict: true })
		|| isAddressEqual(value, zeroAddress)) {
		throw new Error(`${label} is invalid.`);
	}
	return getAddress(value);
}

export function canonicalizeMarketQualityReplayHeadScopeConfigurationV1(
	configuration: MarketQualityReplayHeadServiceV1ScopeConfiguration,
): CanonicalMarketQualityReplayHeadScopeConfigurationV1 {
	const scope = canonicalizeMarketQualityReplayHeadScopeV1(configuration);
	const checkpointSigner: MarketQualityReplayCheckpointV1Signer = {
		keyId: canonicalIdentityKeyId(
			configuration.checkpointSigner.keyId,
			'Replay checkpoint signer key ID',
		),
		address: canonicalIdentityAddress(
			configuration.checkpointSigner.address,
			'Replay checkpoint signer address',
		),
	};
	const witness: MarketQualityReplayHeadReceiptV1Witness = {
		keyId: canonicalIdentityKeyId(configuration.witnessKeyId, 'Replay head witness key ID'),
		address: canonicalIdentityAddress(
			configuration.witnessAccount.address,
			'Replay head witness address',
		),
	};
	if (checkpointSigner.keyId === witness.keyId
		|| isAddressEqual(checkpointSigner.address, witness.address)) {
		throw new Error('Replay checkpoint signer and head witness must be separate identities.');
	}
	const expectedNamespaceId = deriveMarketQualityReplayHeadNamespaceIdV1({
		environmentId: scope.environmentId,
		ledgerId: scope.ledgerId,
		deploymentId: scope.deploymentId,
		checkpointSigner,
	});
	if (scope.namespaceId !== expectedNamespaceId) {
		throw new Error('Replay head service scope namespace does not match its checkpoint signer identity.');
	}
	return {
		scope,
		checkpointSigner,
		witness,
		witnessAccount: configuration.witnessAccount,
	};
}

/**
 * Parse and bind a CAS request to the exact routing scope before any
 * idempotent lookup can return. The request parser intentionally keeps its
 * existing validation errors; malformed scope headers use the service error
 * consumed by the HTTP adapter.
 */
export function parseMarketQualityReplayHeadCasInvocationV1(
	input: string | Uint8Array,
	scopeHeaders: MarketQualityReplayHeadScopeHeaderSourceV1,
): MarketQualityReplayHeadCasInvocationV1 {
	const request = parseMarketQualityReplayHeadCasRequestV1(input);
	const canonicalRequest = serializeMarketQualityReplayHeadCasRequestV1(request);
	const scope = canonicalizeMarketQualityReplayHeadScopeV1(request);
	let headerScope: MarketQualityReplayHeadScopeV1;
	try {
		headerScope = parseMarketQualityReplayHeadScopeHeadersV1(scopeHeaders);
	} catch (error) {
		throw new MarketQualityReplayHeadServiceV1Error(
			'invalid-request',
			'Replay head scope headers are invalid.',
			{ cause: error },
		);
	}
	if (!marketQualityReplayHeadScopesEqualV1(headerScope, scope)) {
		throw new MarketQualityReplayHeadServiceV1Error(
			'invalid-request',
			'Replay head scope headers do not match the canonical request scope.',
		);
	}
	return {
		request,
		canonicalRequest,
		scope,
		scopeHeaders: buildMarketQualityReplayHeadScopeHeadersV1(headerScope),
	};
}

function committedAtFromClock(clock: () => bigint) {
	const value = clock();
	if (typeof value !== 'bigint' || value < 1n || value > UINT64_MAX) {
		throw new Error('Replay head service clock must return a positive uint64 Unix timestamp.');
	}
	return value;
}

function expectedTupleMatchesCurrent(
	request: MarketQualityReplayHeadCasRequestV1,
	current: MarketQualityReplayHeadStoredEntryV1 | null,
) {
	if (current === null) {
		return request.expected.revision === '0'
			&& request.expected.receiptId === ZERO_BYTES32
			&& request.expected.checkpointId === ZERO_BYTES32;
	}
	return request.expected.revision === current.receipt.message.revision
		&& request.expected.receiptId === current.receipt.receiptId
		&& request.expected.checkpointId === current.receipt.message.checkpointId;
}

function idempotencyConflict() {
	return new MarketQualityReplayHeadServiceV1Error(
		'idempotency-conflict',
		'Replay head checkpoint idempotency key is already bound to different canonical request bytes.',
	);
}

/**
 * Backend-neutral replay-head CAS state machine.
 *
 * The caller must hold an exclusive/serializable lock for the exact scope for
 * the complete call. Persistence ownership stays in `readRetainedEntry` and
 * `commit`; validation, idempotency ordering, witness signing and capacity
 * rules stay identical across file and database backends.
 */
export async function executeMarketQualityReplayHeadCasV1(
	options: ExecuteMarketQualityReplayHeadCasV1Options,
): Promise<ExecuteMarketQualityReplayHeadCasV1Result> {
	const { invocation, configuration, current } = options;
	if (!marketQualityReplayHeadScopesEqualV1(invocation.scope, configuration.scope)) {
		throw new MarketQualityReplayHeadServiceV1Error(
			'unknown-scope',
			'Replay head service scope is not configured.',
		);
	}

	const checkpointId = invocation.request.candidate.checkpointId;
	if (current?.receipt.message.checkpointId === checkpointId) {
		if (current.canonicalRequest !== invocation.canonicalRequest) throw idempotencyConflict();
		return { idempotent: true, entry: current };
	}

	const retained = await options.readRetainedEntry(checkpointId);
	if (retained !== null) {
		if (retained.canonicalRequest !== invocation.canonicalRequest) throw idempotencyConflict();
		return { idempotent: true, entry: retained };
	}
	if (!expectedTupleMatchesCurrent(invocation.request, current)) {
		throw new MarketQualityReplayHeadServiceV1Error(
			'cas-rejected',
			'Replay head compare-and-set expectation does not match the current head.',
		);
	}
	if (current !== null
		&& BigInt(current.receipt.message.revision)
			>= BigInt(MARKET_QUALITY_REPLAY_HEAD_MAX_CHAIN_ENTRIES_V1)) {
		throw new MarketQualityReplayHeadServiceV1Error(
			'invalid-request',
			'Replay head recovery-chain capacity is exhausted; refusing an unrecoverable successor.',
		);
	}

	const committedAt = committedAtFromClock(options.clock);
	let validated;
	try {
		validated = await validateMarketQualityReplayHeadCasRequestForServiceV1(
			invocation.canonicalRequest,
			{
				...configuration.scope,
				scopeHeaders: invocation.scopeHeaders,
				checkpointSigner: configuration.checkpointSigner,
				witness: configuration.witness,
				currentReceipt: current?.receipt ?? null,
				committedAt,
			},
		);
	} catch (error) {
		throw new MarketQualityReplayHeadServiceV1Error(
			'invalid-request',
			'Replay head compare-and-set request is invalid.',
			{ cause: error },
		);
	}
	const receipt = await signMarketQualityReplayHeadReceiptV1(validated.receiptMessage, {
		keyId: configuration.witness.keyId,
		account: configuration.witnessAccount,
		checkpointSigner: configuration.checkpointSigner,
	});
	const entry: MarketQualityReplayHeadStoredEntryV1 = {
		canonicalRequest: invocation.canonicalRequest,
		receiptText: serializeMarketQualityReplayHeadReceiptV1(receipt),
		receipt,
	};
	await options.commit(entry);
	return { idempotent: false, entry };
}
