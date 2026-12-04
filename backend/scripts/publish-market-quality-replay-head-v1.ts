import { randomUUID } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import {
	chmod,
	link,
	lstat,
	open,
	realpath,
	unlink,
} from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import {
	getAddress,
	isAddress,
	isAddressEqual,
	zeroAddress,
	type Address,
	type Hex,
} from 'viem';
import {
	parseMarketQualityReplayCheckpointV1,
	serializeMarketQualityReplayCheckpointV1,
	verifyMarketQualityReplayCheckpointV1,
	type MarketQualityReplayCheckpointV1Envelope,
	type MarketQualityReplayCheckpointV1Signer,
} from '../src/market/market-quality-replay-checkpoint-v1';
import {
	MAX_MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_BYTES,
	buildMarketQualityReplayHeadReceiptV1,
	deriveMarketQualityReplayHeadNamespaceIdV1,
	parseMarketQualityReplayHeadReceiptV1,
	serializeMarketQualityReplayHeadReceiptV1,
	verifyMarketQualityReplayHeadReceiptAuthenticityV1,
	verifyMarketQualityReplayHeadReceiptV1,
	type MarketQualityReplayHeadReceiptV1Envelope,
	type MarketQualityReplayHeadReceiptV1Message,
	type MarketQualityReplayHeadReceiptV1Witness,
} from '../src/market/market-quality-replay-head-receipt-v1';
import { MAX_MARKET_QUALITY_REPLAY_CHECKPOINT_BYTES } from './checkpoint-market-quality-replay-anchor-v1';
import {
	StableRegularFileChangedError,
	readBoundedStableRegularFile,
} from './verify-market-quality-replay-v2';

export const MARKET_QUALITY_REPLAY_HEAD_CAS_REQUEST_V1_SCHEMA_VERSION =
	'market-quality-replay-latest-head-cas-request-v1' as const;
export const MARKET_QUALITY_REPLAY_HEAD_CAS_REQUEST_V1_SERIALIZATION =
	'json-utf8-2-space-trailing-lf-v1' as const;
export const MARKET_QUALITY_REPLAY_HEAD_PUBLICATION_RESULT_V1_SCHEMA_VERSION =
	'market-quality-replay-latest-head-publication-result-v1' as const;
export const MAX_MARKET_QUALITY_REPLAY_HEAD_CAS_REQUEST_V1_BYTES = 64 * 1024;

export const MARKET_QUALITY_REPLAY_HEAD_SCOPE_HEADER_NAMES_V1 = Object.freeze({
	storeId: 'x-replay-head-store-id',
	environmentId: 'x-replay-head-environment-id',
	namespaceId: 'x-replay-head-namespace-id',
	ledgerId: 'x-replay-head-ledger-id',
	deploymentId: 'x-replay-head-deployment-id',
} as const);

const MAX_AUTH_TOKEN_BYTES = 4 * 1024;
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const BYTES32 = /^0x[0-9a-f]{64}$/;
const ZERO_BYTES32 = `0x${'00'.repeat(32)}` as Hex;

class MarketQualityReplayHeadResponseTransportError extends Error {
	constructor() {
		super('Replay head service response transport failed.');
		this.name = 'MarketQualityReplayHeadResponseTransportError';
	}
}

export interface PublishMarketQualityReplayHeadCliOptions {
	checkpointPath: string;
	previousReceiptPath: string | null;
	expectedPreviousReceiptId: Hex | null;
	endpoint: string;
	storeId: Hex;
	environmentId: Hex;
	namespaceId: Hex;
	ledgerId: Hex;
	deploymentId: Hex;
	expectedCheckpointKeyId: string;
	expectedCheckpointSignerAddress: Address;
	expectedWitnessKeyId: string;
	expectedWitnessAddress: Address;
	outputPath: string;
	authTokenPath: string | null;
	allowHttpLoopback: boolean;
}

export interface MarketQualityReplayHeadCasRequestV1 {
	schemaVersion: typeof MARKET_QUALITY_REPLAY_HEAD_CAS_REQUEST_V1_SCHEMA_VERSION;
	operation: 'compare-and-set-latest-replay-head';
	storeId: Hex;
	environmentId: Hex;
	namespaceId: Hex;
	ledgerId: Hex;
	deploymentId: Hex;
	expected: {
		revision: string;
		receiptId: Hex;
		checkpointId: Hex;
	};
	candidate: {
		checkpointId: Hex;
		checkpoint: MarketQualityReplayCheckpointV1Envelope;
	};
}

export interface MarketQualityReplayHeadScopeV1 {
	storeId: Hex;
	environmentId: Hex;
	namespaceId: Hex;
	ledgerId: Hex;
	deploymentId: Hex;
}

export type MarketQualityReplayHeadScopeHeaderSourceV1 = Headers
	| Readonly<Record<string, string | readonly string[] | undefined>>;

export interface ValidateMarketQualityReplayHeadCasRequestForServiceV1Options
	extends MarketQualityReplayHeadScopeV1 {
	scopeHeaders: MarketQualityReplayHeadScopeHeaderSourceV1;
	checkpointSigner: MarketQualityReplayCheckpointV1Signer;
	witness: MarketQualityReplayHeadReceiptV1Witness;
	/** The authenticated head read inside the same serializable transaction as the CAS, or null for genesis. */
	currentReceipt: MarketQualityReplayHeadReceiptV1Envelope | null;
	/** Service-declared commit time used in the message returned for witness signing. */
	committedAt: bigint;
}

export interface ValidatedMarketQualityReplayHeadCasRequestForServiceV1 {
	request: MarketQualityReplayHeadCasRequestV1;
	checkpoint: MarketQualityReplayCheckpointV1Envelope;
	currentReceipt: MarketQualityReplayHeadReceiptV1Envelope | null;
	receiptMessage: MarketQualityReplayHeadReceiptV1Message;
}

export interface MarketQualityReplayHeadPublicationResultV1 {
	schemaVersion: typeof MARKET_QUALITY_REPLAY_HEAD_PUBLICATION_RESULT_V1_SCHEMA_VERSION;
	published: true;
	publicationEvidence: 'service-signed-receipt-accepted';
	externalPersistenceProof: false;
	localOutputProtection: 'read-only-permissions-not-write-once-storage';
	outputPublished: boolean;
	responseMode:
		| 'direct'
		| 'reconciled-after-conflict'
		| 'reconciled-after-server-error'
		| 'reconciled-after-transport-failure';
	checkpointId: Hex;
	receiptId: Hex;
	revision: string;
}

export interface MarketQualityReplayHeadPublicationExecutionOptions {
	fetch?: typeof fetch;
	timeoutSignal?: (timeoutMs: number) => AbortSignal;
	requestTimeoutMs?: number;
}

type JsonObject = Record<string, unknown>;

function object(value: unknown, label: string): JsonObject {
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
		throw new Error(`${label} has invalid fields.`);
	}
}

function strictText(value: string, name: string) {
	if (value.length === 0 || value.trim() !== value
		|| /[\u0000-\u001f\u007f-\u009f]/.test(value)) {
		throw new Error(`${name} must be non-empty and contain no surrounding whitespace or control characters.`);
	}
	return value;
}

function strictBytes32(value: string, name: string, allowZero = false) {
	if (!BYTES32.test(value)) throw new Error(`${name} must be a lowercase 0x-prefixed bytes32 value.`);
	if (!allowZero && value === ZERO_BYTES32) throw new Error(`${name} must not be zero.`);
	return value as Hex;
}

function strictKeyId(value: string, name: string) {
	const keyId = strictText(value, name);
	if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/.test(keyId)) throw new Error(`${name} is invalid.`);
	return keyId;
}

function strictAddress(value: string, name: string) {
	if (!isAddress(value, { strict: true }) || isAddressEqual(value, zeroAddress)) {
		throw new Error(`${name} is invalid.`);
	}
	return getAddress(value);
}

function canonicalScopeV1(scope: MarketQualityReplayHeadScopeV1, label: string) {
	return {
		storeId: strictBytes32(scope.storeId, `${label} storeId`),
		environmentId: strictBytes32(scope.environmentId, `${label} environmentId`),
		namespaceId: strictBytes32(scope.namespaceId, `${label} namespaceId`),
		ledgerId: strictBytes32(scope.ledgerId, `${label} ledgerId`),
		deploymentId: strictBytes32(scope.deploymentId, `${label} deploymentId`),
	};
}

function uniqueScopeHeaderValue(
	headers: MarketQualityReplayHeadScopeHeaderSourceV1,
	name: string,
) {
	if (headers instanceof Headers) {
		const value = headers.get(name);
		if (value === null) throw new Error(`Replay head scope header ${name} is required.`);
		return value;
	}
	const values: string[] = [];
	for (const [candidateName, candidateValue] of Object.entries(headers)) {
		if (candidateName.toLowerCase() !== name) continue;
		if (typeof candidateValue === 'string') values.push(candidateValue);
		else if (Array.isArray(candidateValue)) values.push(...candidateValue);
	}
	if (values.length !== 1) {
		throw new Error(`Replay head scope header ${name} must occur exactly once.`);
	}
	return values[0]!;
}

/** Build the fixed five-header routing key used by both PUT and GET. */
export function buildMarketQualityReplayHeadScopeHeadersV1(
	scope: MarketQualityReplayHeadScopeV1,
) {
	const canonical = canonicalScopeV1(scope, 'Replay head scope');
	return {
		[MARKET_QUALITY_REPLAY_HEAD_SCOPE_HEADER_NAMES_V1.storeId]: canonical.storeId,
		[MARKET_QUALITY_REPLAY_HEAD_SCOPE_HEADER_NAMES_V1.environmentId]: canonical.environmentId,
		[MARKET_QUALITY_REPLAY_HEAD_SCOPE_HEADER_NAMES_V1.namespaceId]: canonical.namespaceId,
		[MARKET_QUALITY_REPLAY_HEAD_SCOPE_HEADER_NAMES_V1.ledgerId]: canonical.ledgerId,
		[MARKET_QUALITY_REPLAY_HEAD_SCOPE_HEADER_NAMES_V1.deploymentId]: canonical.deploymentId,
	};
}

/** Parse one unambiguous value for every fixed replay-head routing header. */
export function parseMarketQualityReplayHeadScopeHeadersV1(
	headers: MarketQualityReplayHeadScopeHeaderSourceV1,
): MarketQualityReplayHeadScopeV1 {
	return canonicalScopeV1({
		storeId: uniqueScopeHeaderValue(
			headers,
			MARKET_QUALITY_REPLAY_HEAD_SCOPE_HEADER_NAMES_V1.storeId,
		) as Hex,
		environmentId: uniqueScopeHeaderValue(
			headers,
			MARKET_QUALITY_REPLAY_HEAD_SCOPE_HEADER_NAMES_V1.environmentId,
		) as Hex,
		namespaceId: uniqueScopeHeaderValue(
			headers,
			MARKET_QUALITY_REPLAY_HEAD_SCOPE_HEADER_NAMES_V1.namespaceId,
		) as Hex,
		ledgerId: uniqueScopeHeaderValue(
			headers,
			MARKET_QUALITY_REPLAY_HEAD_SCOPE_HEADER_NAMES_V1.ledgerId,
		) as Hex,
		deploymentId: uniqueScopeHeaderValue(
			headers,
			MARKET_QUALITY_REPLAY_HEAD_SCOPE_HEADER_NAMES_V1.deploymentId,
		) as Hex,
	}, 'Replay head scope header');
}

function assertSameScopeV1(
	actual: MarketQualityReplayHeadScopeV1,
	expected: MarketQualityReplayHeadScopeV1,
	label: string,
) {
	const left = canonicalScopeV1(actual, `${label} actual`);
	const right = canonicalScopeV1(expected, `${label} expected`);
	if (left.storeId !== right.storeId
		|| left.environmentId !== right.environmentId
		|| left.namespaceId !== right.namespaceId
		|| left.ledgerId !== right.ledgerId
		|| left.deploymentId !== right.deploymentId) {
		throw new Error(`${label} does not match the pinned store, environment, namespace, ledger and deployment.`);
	}
}

function canonicalUint64(value: unknown, name: string) {
	if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value)) {
		throw new Error(`${name} must be a canonical unsigned decimal string.`);
	}
	const number = BigInt(value);
	if (number > (1n << 64n) - 1n) throw new Error(`${name} is outside uint64.`);
	return value;
}

const VALUE_FLAGS = [
	'--checkpoint', '--previous-receipt', '--expected-previous-receipt-id',
	'--endpoint', '--store-id', '--environment-id', '--namespace-id', '--ledger-id',
	'--deployment-id', '--expected-checkpoint-key-id',
	'--expected-checkpoint-signer-address', '--expected-witness-key-id',
	'--expected-witness-address', '--output', '--auth-token-file',
] as const;
type ValueFlag = typeof VALUE_FLAGS[number];

function inlineValue(argument: string, name: ValueFlag) {
	const prefix = `${name}=`;
	return argument.startsWith(prefix) ? argument.slice(prefix.length) : null;
}

/** Parse only explicit identities and the independently pinned predecessor. */
export function parsePublishMarketQualityReplayHeadCliArgs(
	argv: readonly string[],
): PublishMarketQualityReplayHeadCliOptions {
	const values = new Map<ValueFlag, string>();
	let allowHttpLoopback = false;
	for (let index = 0; index < argv.length; index += 1) {
		const argument = argv[index]!;
		if (argument === '--allow-http-loopback') {
			if (allowHttpLoopback) throw new Error('--allow-http-loopback may be provided only once.');
			allowHttpLoopback = true;
			continue;
		}
		const name = VALUE_FLAGS.find(
			(candidate) => argument === candidate || inlineValue(argument, candidate) !== null,
		);
		if (!name) throw new Error(`Unknown argument: ${argument}`);
		if (values.has(name)) throw new Error(`${name} may be provided only once.`);
		const value = inlineValue(argument, name) ?? argv[++index];
		if (value === undefined || value.startsWith('--')) throw new Error(`${name} requires a value.`);
		values.set(name, value);
	}
	for (const name of VALUE_FLAGS.slice(0, -1)) {
		if (!values.has(name)) throw new Error(`${name} is required.`);
	}
	const previousReceiptPath = values.get('--previous-receipt') === 'none'
		? null
		: strictText(values.get('--previous-receipt')!, '--previous-receipt');
	const expectedPreviousReceiptId = values.get('--expected-previous-receipt-id') === 'none'
		? null
		: strictBytes32(
			values.get('--expected-previous-receipt-id')!,
			'--expected-previous-receipt-id',
		);
	if ((previousReceiptPath === null) !== (expectedPreviousReceiptId === null)) {
		throw new Error('--previous-receipt and --expected-previous-receipt-id must both select genesis or a predecessor.');
	}
	return {
		checkpointPath: strictText(values.get('--checkpoint')!, '--checkpoint'),
		previousReceiptPath,
		expectedPreviousReceiptId,
		endpoint: validateMarketQualityReplayHeadEndpoint(
			values.get('--endpoint')!,
			allowHttpLoopback,
		).toString(),
		storeId: strictBytes32(values.get('--store-id')!, '--store-id'),
		environmentId: strictBytes32(values.get('--environment-id')!, '--environment-id'),
		namespaceId: strictBytes32(values.get('--namespace-id')!, '--namespace-id'),
		ledgerId: strictBytes32(values.get('--ledger-id')!, '--ledger-id'),
		deploymentId: strictBytes32(values.get('--deployment-id')!, '--deployment-id'),
		expectedCheckpointKeyId: strictKeyId(
			values.get('--expected-checkpoint-key-id')!,
			'--expected-checkpoint-key-id',
		),
		expectedCheckpointSignerAddress: strictAddress(
			values.get('--expected-checkpoint-signer-address')!,
			'--expected-checkpoint-signer-address',
		),
		expectedWitnessKeyId: strictKeyId(
			values.get('--expected-witness-key-id')!,
			'--expected-witness-key-id',
		),
		expectedWitnessAddress: strictAddress(
			values.get('--expected-witness-address')!,
			'--expected-witness-address',
		),
		outputPath: strictText(values.get('--output')!, '--output'),
		authTokenPath: values.has('--auth-token-file')
			? strictText(values.get('--auth-token-file')!, '--auth-token-file')
			: null,
		allowHttpLoopback,
	};
}

/** Require TLS except for an explicit literal loopback development endpoint. */
export function validateMarketQualityReplayHeadEndpoint(value: string, allowHttpLoopback: boolean) {
	const text = strictText(value, '--endpoint');
	let endpoint: URL;
	try {
		endpoint = new URL(text);
	} catch {
		throw new Error('--endpoint must be an absolute HTTPS URL.');
	}
	// URL.search/hash are empty for a bare trailing `?`/`#`, so inspect both
	// the parsed fields and delimiters to forbid even empty query/fragment forms.
	if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash
		|| text.includes('?') || text.includes('#')) {
		throw new Error('--endpoint must not contain credentials, a query, or a fragment.');
	}
	if (endpoint.protocol === 'https:') return endpoint;
	const loopback = endpoint.hostname === '127.0.0.1'
		|| endpoint.hostname === '[::1]';
	if (endpoint.protocol !== 'http:' || !allowHttpLoopback || !loopback) {
		throw new Error('--endpoint must use HTTPS (HTTP requires --allow-http-loopback and a loopback host).');
	}
	return endpoint;
}

function exactUtf8(input: string | Uint8Array, label: string) {
	if (typeof input === 'string') {
		if (Buffer.from(input, 'utf8').toString('utf8') !== input) throw new Error(`${label} is not valid UTF-8.`);
		return input;
	}
	const bytes = Buffer.from(input);
	const text = bytes.toString('utf8');
	if (!Buffer.from(text, 'utf8').equals(bytes)) throw new Error(`${label} is not valid UTF-8.`);
	return text;
}

function requestFromUnknown(value: unknown): MarketQualityReplayHeadCasRequestV1 {
	const root = object(value, 'Replay head CAS request');
	exactKeys(root, [
		'schemaVersion', 'operation', 'storeId', 'environmentId', 'namespaceId',
		'ledgerId', 'deploymentId', 'expected', 'candidate',
	], 'Replay head CAS request');
	if (root.schemaVersion !== MARKET_QUALITY_REPLAY_HEAD_CAS_REQUEST_V1_SCHEMA_VERSION
		|| root.operation !== 'compare-and-set-latest-replay-head') {
		throw new Error('Replay head CAS request identity is invalid.');
	}
	const expected = object(root.expected, 'Replay head CAS expectation');
	exactKeys(expected, ['revision', 'receiptId', 'checkpointId'], 'Replay head CAS expectation');
	const candidate = object(root.candidate, 'Replay head CAS candidate');
	exactKeys(candidate, ['checkpointId', 'checkpoint'], 'Replay head CAS candidate');
	const checkpointText = serializeMarketQualityReplayCheckpointV1(
		parseMarketQualityReplayCheckpointV1(
			`${JSON.stringify(candidate.checkpoint, null, 2)}\n`,
		),
	);
	const checkpoint = parseMarketQualityReplayCheckpointV1(checkpointText);
	const checkpointId = strictBytes32(String(candidate.checkpointId), 'candidate.checkpointId');
	if (checkpointId !== checkpoint.checkpointId) {
		throw new Error('Replay head CAS candidate checkpoint ID does not match its checkpoint.');
	}
	const revision = canonicalUint64(expected.revision, 'expected.revision');
	const receiptId = strictBytes32(String(expected.receiptId), 'expected.receiptId', true);
	const expectedCheckpointId = strictBytes32(
		String(expected.checkpointId),
		'expected.checkpointId',
		true,
	);
	const zeroPredecessor = receiptId === ZERO_BYTES32 && expectedCheckpointId === ZERO_BYTES32;
	const completePredecessor = receiptId !== ZERO_BYTES32 && expectedCheckpointId !== ZERO_BYTES32;
	if ((revision === '0' && !zeroPredecessor) || (revision !== '0' && !completePredecessor)) {
		throw new Error('Replay head CAS genesis expectation is inconsistent.');
	}
	const request: MarketQualityReplayHeadCasRequestV1 = {
		schemaVersion: MARKET_QUALITY_REPLAY_HEAD_CAS_REQUEST_V1_SCHEMA_VERSION,
		operation: 'compare-and-set-latest-replay-head',
		storeId: strictBytes32(String(root.storeId), 'storeId'),
		environmentId: strictBytes32(String(root.environmentId), 'environmentId'),
		namespaceId: strictBytes32(String(root.namespaceId), 'namespaceId'),
		ledgerId: strictBytes32(String(root.ledgerId), 'ledgerId'),
		deploymentId: strictBytes32(String(root.deploymentId), 'deploymentId'),
		expected: { revision, receiptId, checkpointId: expectedCheckpointId },
		candidate: { checkpointId, checkpoint },
	};
	if (request.ledgerId !== checkpoint.message.ledgerId
		|| request.deploymentId !== checkpoint.message.deploymentId) {
		throw new Error('Replay head CAS request identity does not match its checkpoint.');
	}
	const derivedNamespaceId = deriveMarketQualityReplayHeadNamespaceIdV1({
		environmentId: request.environmentId,
		ledgerId: request.ledgerId,
		deploymentId: request.deploymentId,
		checkpointSigner: checkpoint.signer,
	});
	if (request.namespaceId !== derivedNamespaceId) {
		throw new Error('Replay head CAS namespace does not match its checkpoint identity.');
	}
	if (request.expected.revision !== '0'
		&& checkpoint.message.previousCheckpointId !== request.expected.checkpointId) {
		throw new Error('Replay head CAS candidate does not extend the expected checkpoint.');
	}
	return request;
}

export function serializeMarketQualityReplayHeadCasRequestV1(
	request: MarketQualityReplayHeadCasRequestV1,
) {
	const serialized = `${JSON.stringify(requestFromUnknown(request), null, 2)}\n`;
	if (Buffer.byteLength(serialized, 'utf8') > MAX_MARKET_QUALITY_REPLAY_HEAD_CAS_REQUEST_V1_BYTES) {
		throw new Error('Replay head CAS request exceeds its maximum size.');
	}
	return serialized;
}

export function parseMarketQualityReplayHeadCasRequestV1(input: string | Uint8Array) {
	const inputBytes = typeof input === 'string' ? Buffer.byteLength(input, 'utf8') : input.byteLength;
	if (inputBytes > MAX_MARKET_QUALITY_REPLAY_HEAD_CAS_REQUEST_V1_BYTES) {
		throw new Error('Replay head CAS request exceeds its maximum size.');
	}
	const text = exactUtf8(input, 'Replay head CAS request');
	let parsed: unknown;
	try {
		parsed = JSON.parse(text) as unknown;
	} catch {
		throw new Error('Replay head CAS request is not valid JSON.');
	}
	const request = requestFromUnknown(parsed);
	if (`${JSON.stringify(request, null, 2)}\n` !== text) {
		throw new Error(`Replay head CAS request does not use ${MARKET_QUALITY_REPLAY_HEAD_CAS_REQUEST_V1_SERIALIZATION} serialization.`);
	}
	return request;
}

function receiptView(receipt: MarketQualityReplayHeadReceiptV1Envelope) {
	const root = receipt as unknown as JsonObject;
	const message = object(root.message, 'Replay head receipt message');
	return {
		receiptId: strictBytes32(String(root.receiptId), 'receiptId'),
		revision: canonicalUint64(message.revision, 'receipt revision'),
		checkpointId: strictBytes32(String(message.checkpointId), 'receipt checkpointId'),
	};
}

/**
 * Validate a service-side CAS candidate against the authenticated head read in
 * the same transaction. The returned message is ready for the dedicated
 * witness to sign only after the caller atomically installs this exact state.
 */
export async function validateMarketQualityReplayHeadCasRequestForServiceV1(
	input: string | Uint8Array,
	options: ValidateMarketQualityReplayHeadCasRequestForServiceV1Options,
): Promise<ValidatedMarketQualityReplayHeadCasRequestForServiceV1> {
	const request = parseMarketQualityReplayHeadCasRequestV1(input);
	const pinnedScope = canonicalScopeV1(options, 'Pinned replay head scope');
	const headerScope = parseMarketQualityReplayHeadScopeHeadersV1(options.scopeHeaders);
	assertSameScopeV1(headerScope, pinnedScope, 'Replay head scope headers');
	assertSameScopeV1(request, pinnedScope, 'Replay head CAS request scope');

	const derivedNamespaceId = deriveMarketQualityReplayHeadNamespaceIdV1({
		environmentId: pinnedScope.environmentId,
		ledgerId: pinnedScope.ledgerId,
		deploymentId: pinnedScope.deploymentId,
		checkpointSigner: options.checkpointSigner,
	});
	if (derivedNamespaceId !== pinnedScope.namespaceId) {
		throw new Error('Pinned replay head namespace does not match the checkpoint signer identity.');
	}

	const checkpoint = await verifyMarketQualityReplayCheckpointV1(
		serializeMarketQualityReplayCheckpointV1(request.candidate.checkpoint),
		{
			keyId: options.checkpointSigner.keyId,
			address: options.checkpointSigner.address,
			ledgerId: pinnedScope.ledgerId,
			deploymentId: pinnedScope.deploymentId,
			previousCheckpoint: undefined,
		},
	);

	let currentReceipt: MarketQualityReplayHeadReceiptV1Envelope | null = null;
	if (options.currentReceipt === null) {
		if (request.expected.revision !== '0'
			|| request.expected.receiptId !== ZERO_BYTES32
			|| request.expected.checkpointId !== ZERO_BYTES32) {
			throw new Error('Replay head CAS expected state does not match genesis.');
		}
	} else {
		currentReceipt = await verifyMarketQualityReplayHeadReceiptAuthenticityV1(
			serializeMarketQualityReplayHeadReceiptV1(options.currentReceipt),
			{
				...pinnedScope,
				checkpointSigner: options.checkpointSigner,
				witness: options.witness,
				expectedReceiptId: options.currentReceipt.receiptId,
			},
		);
		const current = receiptView(currentReceipt);
		if (request.expected.revision !== current.revision
			|| request.expected.receiptId !== current.receiptId
			|| request.expected.checkpointId !== current.checkpointId) {
			throw new Error('Replay head CAS expected tuple does not match the authenticated current receipt.');
		}
	}

	const receiptMessage = await buildMarketQualityReplayHeadReceiptV1({
		storeId: pinnedScope.storeId,
		environmentId: pinnedScope.environmentId,
		ledgerId: pinnedScope.ledgerId,
		deploymentId: pinnedScope.deploymentId,
		committedAt: options.committedAt,
		checkpoint,
		checkpointSigner: options.checkpointSigner,
		witness: options.witness,
		previousReceipt: currentReceipt,
	});
	return { request, checkpoint, currentReceipt, receiptMessage };
}

function buildRequest(
	options: PublishMarketQualityReplayHeadCliOptions,
	checkpoint: MarketQualityReplayCheckpointV1Envelope,
	previousReceipt: MarketQualityReplayHeadReceiptV1Envelope | null,
) {
	const previous = previousReceipt === null ? null : receiptView(previousReceipt);
	return requestFromUnknown({
		schemaVersion: MARKET_QUALITY_REPLAY_HEAD_CAS_REQUEST_V1_SCHEMA_VERSION,
		operation: 'compare-and-set-latest-replay-head',
		storeId: options.storeId,
		environmentId: options.environmentId,
		namespaceId: options.namespaceId,
		ledgerId: options.ledgerId,
		deploymentId: options.deploymentId,
		expected: {
			revision: previous?.revision ?? '0',
			receiptId: previous?.receiptId ?? ZERO_BYTES32,
			checkpointId: previous?.checkpointId ?? ZERO_BYTES32,
		},
		candidate: { checkpointId: checkpoint.checkpointId, checkpoint },
	});
}

function currentUid() {
	return typeof process.getuid === 'function' ? BigInt(process.getuid()) : null;
}

function sameMetadata(left: BigIntStats, right: BigIntStats) {
	return left.dev === right.dev && left.ino === right.ino && left.mode === right.mode
		&& left.uid === right.uid && left.nlink === right.nlink && left.size === right.size
		&& left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs;
}

function hasCode(error: unknown, ...codes: string[]): error is NodeJS.ErrnoException {
	return error instanceof Error && 'code' in error
		&& typeof error.code === 'string' && codes.includes(error.code);
}

async function readStableFile(path: string, maximumBytes: number, label: string, privateFile: boolean) {
	const before = await lstat(path, { bigint: true });
	if (before.isSymbolicLink() || !before.isFile()) throw new Error(`${label} must be a real regular file.`);
	const forbiddenMode = privateFile ? 0o077n : 0o022n;
	if ((before.mode & forbiddenMode) !== 0n) throw new Error(`${label} has unsafe permissions.`);
	const uid = currentUid();
	if (uid !== null && before.uid !== uid) throw new Error(`${label} must be owned by the current user.`);
	if (before.nlink !== 1n) throw new Error(`${label} must not have additional hard-link aliases.`);
	let bytes: Buffer;
	try {
		bytes = await readBoundedStableRegularFile(path, maximumBytes, label);
	} catch (error) {
		if (error instanceof StableRegularFileChangedError) throw new Error(`${label} changed while being read.`);
		throw error;
	}
	const after = await lstat(path, { bigint: true });
	if (!sameMetadata(before, after)) throw new Error(`${label} changed while being read.`);
	return bytes;
}

/** Load one optional private bearer token using the same rules as the replay-head client. */
export async function loadMarketQualityReplayHeadAuthToken(path: string | null) {
	if (path === null) return null;
	const bytes = await readStableFile(resolve(path), MAX_AUTH_TOKEN_BYTES, 'Replay head auth token', true);
	const token = exactUtf8(bytes, 'Replay head auth token');
	if (!/^[\x21-\x7e]{1,4096}$/.test(token)) {
		throw new Error('Replay head auth token must contain one non-whitespace printable ASCII token.');
	}
	return token;
}

async function readJsonReceiptResponse(response: Response) {
	const contentType = response.headers.get('content-type') ?? '';
	if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(contentType)) {
		throw new Error('Replay head service response content type is invalid.');
	}
	const declared = response.headers.get('content-length');
	let declaredBytes: number | null = null;
	if (declared !== null) {
		if (!/^(0|[1-9]\d*)$/.test(declared)
			|| BigInt(declared) > BigInt(MAX_MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_BYTES)) {
			throw new Error('Replay head service response is too large.');
		}
		declaredBytes = Number(declared);
	}
	if (!response.body) throw new Error('Replay head service response body is missing.');
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		for (;;) {
			let item: ReadableStreamReadResult<Uint8Array>;
			try {
				item = await reader.read();
			} catch {
				throw new MarketQualityReplayHeadResponseTransportError();
			}
			if (item.done) break;
			size += item.value.byteLength;
			if (size > MAX_MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_BYTES) {
				await reader.cancel();
				throw new Error('Replay head service response is too large.');
			}
			chunks.push(item.value);
		}
	} finally {
		reader.releaseLock();
	}
	if (declaredBytes !== null && size !== declaredBytes) {
		throw new Error('Replay head service response length does not match Content-Length.');
	}
	return parseMarketQualityReplayHeadReceiptV1(Buffer.concat(
		chunks.map((chunk) => Buffer.from(chunk)),
		size,
	));
}

async function requestReceipt(
	endpoint: URL,
	request: MarketQualityReplayHeadCasRequestV1,
	token: string | null,
	fetcher: typeof fetch,
	signal: AbortSignal,
) {
	const headers: Record<string, string> = {
		...buildMarketQualityReplayHeadScopeHeadersV1(request),
		accept: 'application/json',
		'accept-encoding': 'identity',
		'content-type': 'application/json',
		'idempotency-key': request.candidate.checkpointId,
	};
	if (request.expected.revision === '0') headers['if-none-match'] = '*';
	else headers['if-match'] = `"${request.expected.receiptId}"`;
	if (token !== null) headers.authorization = `Bearer ${token}`;
	return fetcher(endpoint, {
		method: 'PUT',
		headers,
		body: serializeMarketQualityReplayHeadCasRequestV1(request),
		cache: 'no-store',
		redirect: 'error',
		signal,
	});
}

async function reconcileReceipt(
	endpoint: URL,
	request: MarketQualityReplayHeadCasRequestV1,
	token: string | null,
	fetcher: typeof fetch,
	signal: AbortSignal,
) {
	const headers: Record<string, string> = {
		...buildMarketQualityReplayHeadScopeHeadersV1(request),
		accept: 'application/json',
		'accept-encoding': 'identity',
	};
	if (token !== null) headers.authorization = `Bearer ${token}`;
	const response = await fetcher(endpoint, {
		method: 'GET',
		headers,
		cache: 'no-store',
		redirect: 'error',
		signal,
	});
	if (!response.ok) throw new Error('Replay head reconciliation failed.');
	return readJsonReceiptResponse(response);
}

async function syncDirectory(path: string) {
	const handle = await open(path, 'r');
	try {
		await handle.sync();
	} finally {
		await handle.close();
	}
}

async function assertImmutableOutput(path: string, expected: Buffer) {
	const before = await lstat(path, { bigint: true });
	if (before.isSymbolicLink() || !before.isFile() || (before.mode & 0o222n) !== 0n) {
		throw new Error('Replay head receipt output must be an immutable real regular file.');
	}
	const uid = currentUid();
	if (uid !== null && before.uid !== uid) throw new Error('Replay head receipt output must be owned by the current user.');
	if (before.nlink !== 1n) throw new Error('Replay head receipt output must not have additional hard-link aliases.');
	const bytes = await readBoundedStableRegularFile(
		path,
		MAX_MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_BYTES,
		'Replay head receipt output',
	);
	const after = await lstat(path, { bigint: true });
	if (!sameMetadata(before, after)) throw new Error('Replay head receipt output changed while being verified.');
	if (!bytes.equals(expected)) throw new Error('Replay head receipt output already exists with different contents.');
}

async function preflightImmutableOutputPath(outputPath: string) {
	const requested = resolve(outputPath);
	const parent = await realpath(dirname(requested));
	const path = join(parent, basename(requested));
	const parentMetadata = await lstat(parent, { bigint: true });
	if (parentMetadata.isSymbolicLink() || !parentMetadata.isDirectory()
		|| (parentMetadata.mode & 0o022n) !== 0n) {
		throw new Error('Replay head receipt output parent is unsafe.');
	}
	const uid = currentUid();
	if (uid !== null && parentMetadata.uid !== uid) {
		throw new Error('Replay head receipt output parent must be owned by the current user.');
	}
	let existingMetadata: BigIntStats | null = null;
	try {
		const metadata = await lstat(path, { bigint: true });
		if (metadata.isSymbolicLink() || !metadata.isFile() || (metadata.mode & 0o222n) !== 0n
			|| metadata.nlink !== 1n || (uid !== null && metadata.uid !== uid)) {
			throw new Error('Replay head receipt output must be an immutable real regular file.');
		}
		existingMetadata = metadata;
	} catch (error) {
		if (!hasCode(error, 'ENOENT')) throw error;
	}
	return { parent, path, parentMetadata, existingMetadata };
}

async function publishImmutableOutput(outputPath: string, receipt: MarketQualityReplayHeadReceiptV1Envelope) {
	const { parent, path } = await preflightImmutableOutputPath(outputPath);
	const bytes = Buffer.from(serializeMarketQualityReplayHeadReceiptV1(receipt), 'utf8');
	try {
		await assertImmutableOutput(path, bytes);
		return false;
	} catch (error) {
		if (!hasCode(error, 'ENOENT')) throw error;
	}
	const temporary = join(parent, `.${basename(path)}.${process.pid}-${randomUUID()}.tmp`);
	let linked = false;
	let linkError: unknown;
	try {
		const handle = await open(temporary, 'wx', 0o600);
		try {
			await handle.writeFile(bytes);
			await handle.sync();
		} finally {
			await handle.close();
		}
		await chmod(temporary, 0o444);
		try {
			await link(temporary, path);
			linked = true;
		} catch (error) {
			linkError = error;
		}
	} finally {
		try {
			await unlink(temporary);
		} catch (error) {
			if (!hasCode(error, 'ENOENT')) throw error;
		}
	}
	await syncDirectory(parent);
	if (!linked && (!linkError || !hasCode(linkError, 'EEXIST'))) throw linkError;
	await assertImmutableOutput(path, bytes);
	return linked;
}

function verificationExpectations(
	options: PublishMarketQualityReplayHeadCliOptions,
	checkpoint: MarketQualityReplayCheckpointV1Envelope,
	previousReceipt: MarketQualityReplayHeadReceiptV1Envelope | null,
) {
	// This object is kept in one place because the receipt module owns the
	// cryptographic and exact-link validation policy.
	return {
		storeId: options.storeId,
		environmentId: options.environmentId,
		namespaceId: options.namespaceId,
		ledgerId: options.ledgerId,
		deploymentId: options.deploymentId,
		checkpoint,
		checkpointSigner: {
			keyId: options.expectedCheckpointKeyId,
			address: options.expectedCheckpointSignerAddress,
		},
		witness: {
			keyId: options.expectedWitnessKeyId,
			address: options.expectedWitnessAddress,
		},
		previousReceipt,
	};
}

/** Publish exactly once, reconciling a transport/CAS/server commit ambiguity exactly once. */
export async function executeMarketQualityReplayHeadPublication(
	options: PublishMarketQualityReplayHeadCliOptions,
	execution: MarketQualityReplayHeadPublicationExecutionOptions = {},
): Promise<MarketQualityReplayHeadPublicationResultV1> {
	if ((options.previousReceiptPath === null) !== (options.expectedPreviousReceiptId === null)) {
		throw new Error('Replay head predecessor path and independently expected ID are inconsistent.');
	}
	const endpoint = validateMarketQualityReplayHeadEndpoint(options.endpoint, options.allowHttpLoopback);
	const outputTarget = await preflightImmutableOutputPath(options.outputPath);
	const checkpointBytes = await readStableFile(
		resolve(options.checkpointPath),
		MAX_MARKET_QUALITY_REPLAY_CHECKPOINT_BYTES,
		'Replay checkpoint',
		false,
	);
	const checkpoint = await verifyMarketQualityReplayCheckpointV1(checkpointBytes, {
		keyId: options.expectedCheckpointKeyId,
		address: options.expectedCheckpointSignerAddress,
		ledgerId: options.ledgerId,
		deploymentId: options.deploymentId,
		previousCheckpoint: undefined,
	});
	const checkpointSigner = {
		keyId: options.expectedCheckpointKeyId,
		address: options.expectedCheckpointSignerAddress,
	};
	const witness = {
		keyId: options.expectedWitnessKeyId,
		address: options.expectedWitnessAddress,
	};
	const derivedNamespaceId = deriveMarketQualityReplayHeadNamespaceIdV1({
		environmentId: options.environmentId,
		ledgerId: options.ledgerId,
		deploymentId: options.deploymentId,
		checkpointSigner,
	});
	if (derivedNamespaceId !== options.namespaceId) {
		throw new Error('Replay head namespace does not match the pinned environment, ledger, deployment and checkpoint signer.');
	}
	let previousReceipt: MarketQualityReplayHeadReceiptV1Envelope | null = null;
	if (options.previousReceiptPath !== null) {
		const bytes = await readStableFile(
			resolve(options.previousReceiptPath),
			MAX_MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_BYTES,
			'Replay head predecessor receipt',
			false,
		);
		previousReceipt = await verifyMarketQualityReplayHeadReceiptAuthenticityV1(bytes, {
			storeId: options.storeId,
			environmentId: options.environmentId,
			namespaceId: options.namespaceId,
			ledgerId: options.ledgerId,
			deploymentId: options.deploymentId,
			checkpointSigner,
			witness,
			expectedReceiptId: options.expectedPreviousReceiptId!,
		});
	}
	// Validate the exact checkpoint-to-prior-receipt transition locally before
	// making any potentially state-changing request. Reuse the predecessor's
	// declared time so the preflight is nondecreasing without pretending to know
	// the service clock; the service supplies the real committedAt value and
	// witness signature after its atomic CAS.
	await buildMarketQualityReplayHeadReceiptV1({
		storeId: options.storeId,
		environmentId: options.environmentId,
		ledgerId: options.ledgerId,
		deploymentId: options.deploymentId,
		committedAt: previousReceipt === null
			? 1n
			: BigInt(previousReceipt.message.committedAt),
		checkpoint,
		checkpointSigner,
		witness,
		previousReceipt,
	});
	if (outputTarget.existingMetadata !== null) {
		const existingBytes = await readBoundedStableRegularFile(
			outputTarget.path,
			MAX_MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_BYTES,
			'Replay head receipt output',
		);
		const outputAfterRead = await lstat(outputTarget.path, { bigint: true });
		if (!sameMetadata(outputTarget.existingMetadata, outputAfterRead)) {
			throw new Error('Replay head receipt output changed during preflight.');
		}
		await verifyMarketQualityReplayHeadReceiptV1(
			existingBytes,
			verificationExpectations(options, checkpoint, previousReceipt),
		);
	}
	const request = buildRequest(options, checkpoint, previousReceipt);
	const token = await loadMarketQualityReplayHeadAuthToken(options.authTokenPath);
	const fetcher = execution.fetch ?? fetch;
	const timeoutSignal = execution.timeoutSignal ?? AbortSignal.timeout;
	const timeoutMs = execution.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
	if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) {
		throw new Error('Replay head request timeout is invalid.');
	}

	let receipt: MarketQualityReplayHeadReceiptV1Envelope;
	let responseMode: MarketQualityReplayHeadPublicationResultV1['responseMode'];
	let response: Response | null = null;
	try {
		response = await requestReceipt(endpoint, request, token, fetcher, timeoutSignal(timeoutMs));
	} catch {
		responseMode = 'reconciled-after-transport-failure';
		receipt = await reconcileReceipt(endpoint, request, token, fetcher, timeoutSignal(timeoutMs));
	}
	if (response !== null) {
		if (response.status === 409 || response.status === 412) {
			responseMode = 'reconciled-after-conflict';
			receipt = await reconcileReceipt(endpoint, request, token, fetcher, timeoutSignal(timeoutMs));
		} else if (response.status >= 500 && response.status <= 599) {
			// A server can commit its atomic head before a later durability/response
			// step reports failure. Resolve that ambiguity with one read-only GET;
			// never repeat or rebase the state-changing PUT.
			responseMode = 'reconciled-after-server-error';
			receipt = await reconcileReceipt(endpoint, request, token, fetcher, timeoutSignal(timeoutMs));
		} else {
			if (!response.ok) throw new Error('Replay head service rejected the compare-and-set request.');
			responseMode = 'direct';
			try {
				receipt = await readJsonReceiptResponse(response);
			} catch (error) {
				if (!(error instanceof MarketQualityReplayHeadResponseTransportError)) throw error;
				responseMode = 'reconciled-after-transport-failure';
				receipt = await reconcileReceipt(endpoint, request, token, fetcher, timeoutSignal(timeoutMs));
			}
		}
	}
	const verified = await verifyMarketQualityReplayHeadReceiptV1(
		serializeMarketQualityReplayHeadReceiptV1(receipt!),
		verificationExpectations(options, checkpoint, previousReceipt),
	);
	const view = receiptView(verified);
	if (view.checkpointId !== checkpoint.checkpointId) {
		throw new Error('Replay head service returned a receipt for another checkpoint.');
	}
	const outputPublished = await publishImmutableOutput(options.outputPath, verified);
	return {
		schemaVersion: MARKET_QUALITY_REPLAY_HEAD_PUBLICATION_RESULT_V1_SCHEMA_VERSION,
		published: true,
		publicationEvidence: 'service-signed-receipt-accepted',
		externalPersistenceProof: false,
		localOutputProtection: 'read-only-permissions-not-write-once-storage',
		outputPublished,
		responseMode: responseMode!,
		checkpointId: checkpoint.checkpointId,
		receiptId: view.receiptId,
		revision: view.revision,
	};
}

function sanitizedFailureMessage() {
	return 'Market quality replay head publication failed: invalid arguments, unsafe files, rejected CAS, or unauthenticated/mismatched receipt.';
}

export async function main(argv = process.argv.slice(2)) {
	const options = parsePublishMarketQualityReplayHeadCliArgs(argv);
	const result = await executeMarketQualityReplayHeadPublication(options);
	process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (require.main === module) {
	void main().catch(() => {
		console.error(sanitizedFailureMessage());
		process.exitCode = 1;
	});
}
