import { lstat } from 'node:fs/promises';
import {
	getAddress,
	isAddress,
	isAddressEqual,
	zeroAddress,
	type Address,
	type Hex,
} from 'viem';
import {
	MAX_MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_BYTES,
	parseMarketQualityReplayHeadReceiptV1,
	verifyMarketQualityReplayHeadReceiptV1,
} from '../src/market/market-quality-replay-head-receipt-v1';
import {
	parseMarketQualityReplayCheckpointV1,
} from '../src/market/market-quality-replay-checkpoint-v1';
import { MAX_MARKET_QUALITY_REPLAY_CHECKPOINT_BYTES } from './checkpoint-market-quality-replay-anchor-v1';
import {
	StableRegularFileChangedError,
	readBoundedStableRegularFile,
} from './verify-market-quality-replay-v2';

export const MARKET_QUALITY_REPLAY_HEAD_RECEIPT_VERIFICATION_RESULT_SCHEMA_VERSION =
	'market-quality-replay-head-receipt-verification-result-v1' as const;

const BYTES32 = /^0x[0-9a-f]{64}$/;
const KEY_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/;

export interface VerifyMarketQualityReplayHeadReceiptCliOptions {
	receiptPath: string;
	checkpointPath: string;
	previousReceiptPath: string | null;
	expectedReceiptId: Hex;
	storeId: Hex;
	environmentId: Hex;
	namespaceId: Hex;
	ledgerId: Hex;
	deploymentId: Hex;
	expectedCheckpointKeyId: string;
	expectedCheckpointSignerAddress: Address;
	expectedWitnessKeyId: string;
	expectedWitnessAddress: Address;
}

export interface MarketQualityReplayHeadReceiptVerificationResult {
	schemaVersion: typeof MARKET_QUALITY_REPLAY_HEAD_RECEIPT_VERIFICATION_RESULT_SCHEMA_VERSION;
	authenticated: true;
	verificationScope: 'historical-offline-receipt-transition';
	receiptSignatureValid: true;
	checkpointSignatureValid: true;
	expectedReceiptIdMatched: true;
	receiptTransitionValid: true;
	checkpointLinkageValid: true;
	currentExternalHeadMatched: 'not-checked';
	externalMonotonicStorage: 'not-proven-by-receipt';
	trustedTime: 'witness-asserted-only';
	receiptId: Hex;
	revision: string;
	checkpointId: Hex;
	checkpointIndex: string;
	anchorSequence: string;
}

const VALUE_FLAGS = [
	'--receipt',
	'--checkpoint',
	'--previous-receipt',
	'--expected-receipt-id',
	'--store-id',
	'--environment-id',
	'--namespace-id',
	'--ledger-id',
	'--deployment-id',
	'--expected-checkpoint-key-id',
	'--expected-checkpoint-signer-address',
	'--expected-witness-key-id',
	'--expected-witness-address',
] as const;
type ValueFlag = typeof VALUE_FLAGS[number];

function inlineValue(argument: string, name: ValueFlag) {
	const prefix = `${name}=`;
	return argument.startsWith(prefix) ? argument.slice(prefix.length) : null;
}

function strictText(value: string, name: string) {
	if (value.length === 0 || value.trim() !== value
		|| /[\u0000-\u001f\u007f-\u009f]/.test(value)) {
		throw new Error(`${name} must be non-empty and contain no surrounding whitespace or control characters.`);
	}
	return value;
}

function strictBytes32(value: string, name: string) {
	if (!BYTES32.test(value)) {
		throw new Error(`${name} must be a lowercase 0x-prefixed bytes32 value.`);
	}
	return value as Hex;
}

function strictKeyId(value: string, name: string) {
	const keyId = strictText(value, name);
	if (!KEY_ID.test(keyId)) throw new Error(`${name} is invalid.`);
	return keyId;
}

function strictChecksummedAddress(value: string, name: string) {
	if (!isAddress(value, { strict: true }) || isAddressEqual(value, zeroAddress)) {
		throw new Error(`${name} is invalid.`);
	}
	const checksummed = getAddress(value);
	if (checksummed !== value) throw new Error(`${name} must use its checksummed representation.`);
	return checksummed;
}

/** Parse a fully pinned, offline receipt verification request. */
export function parseVerifyMarketQualityReplayHeadReceiptCliArgs(
	argv: readonly string[],
): VerifyMarketQualityReplayHeadReceiptCliOptions {
	const values = new Map<ValueFlag, string>();
	for (let index = 0; index < argv.length; index += 1) {
		const argument = argv[index]!;
		const name = VALUE_FLAGS.find(
			(candidate) => argument === candidate || inlineValue(argument, candidate) !== null,
		);
		if (!name) throw new Error(`Unknown argument: ${argument}`);
		if (values.has(name)) throw new Error(`${name} may be provided only once.`);
		const value = inlineValue(argument, name) ?? argv[++index];
		if (value === undefined || value.startsWith('--')) throw new Error(`${name} requires a value.`);
		values.set(name, value);
	}
	for (const name of VALUE_FLAGS) {
		if (!values.has(name)) throw new Error(`${name} is required.`);
	}
	const previousReceipt = strictText(values.get('--previous-receipt')!, '--previous-receipt');
	return {
		receiptPath: strictText(values.get('--receipt')!, '--receipt'),
		checkpointPath: strictText(values.get('--checkpoint')!, '--checkpoint'),
		previousReceiptPath: previousReceipt === 'none' ? null : previousReceipt,
		expectedReceiptId: strictBytes32(
			values.get('--expected-receipt-id')!,
			'--expected-receipt-id',
		),
		storeId: strictBytes32(values.get('--store-id')!, '--store-id'),
		environmentId: strictBytes32(values.get('--environment-id')!, '--environment-id'),
		namespaceId: strictBytes32(values.get('--namespace-id')!, '--namespace-id'),
		ledgerId: strictBytes32(values.get('--ledger-id')!, '--ledger-id'),
		deploymentId: strictBytes32(values.get('--deployment-id')!, '--deployment-id'),
		expectedCheckpointKeyId: strictKeyId(
			values.get('--expected-checkpoint-key-id')!,
			'--expected-checkpoint-key-id',
		),
		expectedCheckpointSignerAddress: strictChecksummedAddress(
			values.get('--expected-checkpoint-signer-address')!,
			'--expected-checkpoint-signer-address',
		),
		expectedWitnessKeyId: strictKeyId(
			values.get('--expected-witness-key-id')!,
			'--expected-witness-key-id',
		),
		expectedWitnessAddress: strictChecksummedAddress(
			values.get('--expected-witness-address')!,
			'--expected-witness-address',
		),
	};
}

async function readStrictEvidenceFile(path: string, maximumBytes: number, label: string) {
	const before = await lstat(path, { bigint: true });
	if (before.isSymbolicLink() || !before.isFile()) {
		throw new Error(`${label} must be a real regular file.`);
	}
	if ((before.mode & 0o022n) !== 0n) {
		throw new Error(`${label} must not be writable by group or other users.`);
	}
	const bytes = await readBoundedStableRegularFile(path, maximumBytes, label);
	const after = await lstat(path, { bigint: true });
	if (before.dev !== after.dev || before.ino !== after.ino || before.mode !== after.mode
		|| before.size !== after.size || before.mtimeNs !== after.mtimeNs
		|| before.ctimeNs !== after.ctimeNs) {
		throw new StableRegularFileChangedError(label);
	}
	return bytes;
}

/**
 * Verify one witness-signed receipt and its exact signed checkpoint offline.
 * This deliberately does not inspect a live external store or prove that store
 * is monotonic, independent, durable or currently headed by this receipt.
 */
export async function executeMarketQualityReplayHeadReceiptVerification(
	options: VerifyMarketQualityReplayHeadReceiptCliOptions,
): Promise<MarketQualityReplayHeadReceiptVerificationResult> {
	const [receiptBytes, checkpointBytes, previousReceiptBytes] = await Promise.all([
		readStrictEvidenceFile(
			options.receiptPath,
			MAX_MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_BYTES,
			'Replay head receipt',
		),
		readStrictEvidenceFile(
			options.checkpointPath,
			MAX_MARKET_QUALITY_REPLAY_CHECKPOINT_BYTES,
			'Replay checkpoint',
		),
		options.previousReceiptPath === null
			? Promise.resolve(null)
			: readStrictEvidenceFile(
				options.previousReceiptPath,
				MAX_MARKET_QUALITY_REPLAY_HEAD_RECEIPT_V1_BYTES,
				'Previous replay head receipt',
			),
	]);
	const checkpoint = parseMarketQualityReplayCheckpointV1(checkpointBytes);
	const previousReceipt = previousReceiptBytes === null
		? null
		: parseMarketQualityReplayHeadReceiptV1(previousReceiptBytes);
	const receipt = await verifyMarketQualityReplayHeadReceiptV1(receiptBytes, {
		storeId: options.storeId,
		environmentId: options.environmentId,
		namespaceId: options.namespaceId,
		ledgerId: options.ledgerId,
		deploymentId: options.deploymentId,
		checkpointSigner: {
			keyId: options.expectedCheckpointKeyId,
			address: options.expectedCheckpointSignerAddress,
		},
		witness: {
			keyId: options.expectedWitnessKeyId,
			address: options.expectedWitnessAddress,
		},
		checkpoint,
		previousReceipt,
		expectedReceiptId: options.expectedReceiptId,
	});
	if (receipt.receiptId !== options.expectedReceiptId) {
		throw new Error('Replay head receipt ID does not match the independently expected receipt ID.');
	}
	return {
		schemaVersion: MARKET_QUALITY_REPLAY_HEAD_RECEIPT_VERIFICATION_RESULT_SCHEMA_VERSION,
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
		receiptId: receipt.receiptId,
		revision: receipt.message.revision,
		checkpointId: receipt.message.checkpointId,
		checkpointIndex: receipt.message.checkpointIndex,
		anchorSequence: receipt.message.anchorSequence,
	};
}

function sanitizedFailureMessage() {
	return 'Market quality replay head receipt verification failed: invalid arguments or mismatched, changed or tampered evidence.';
}

export async function main(argv = process.argv.slice(2)) {
	const options = parseVerifyMarketQualityReplayHeadReceiptCliArgs(argv);
	const result = await executeMarketQualityReplayHeadReceiptVerification(options);
	process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (require.main === module) {
	void main().catch(() => {
		console.error(sanitizedFailureMessage());
		process.exitCode = 1;
	});
}
