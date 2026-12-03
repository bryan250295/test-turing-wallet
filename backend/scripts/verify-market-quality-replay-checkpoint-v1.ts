import { lstat } from 'node:fs/promises';
import { getAddress, isAddress, isAddressEqual, zeroAddress, type Address, type Hex } from 'viem';
import {
	verifyMarketQualityReplayCheckpointV1,
} from '../src/market/market-quality-replay-checkpoint-v1';
import { readMarketQualityReplayAnchorLedger } from './anchor-market-quality-replay-v2';
import {
	MAX_MARKET_QUALITY_REPLAY_CHECKPOINT_BYTES,
	MarketQualityReplayCheckpointStateChangedError,
} from './checkpoint-market-quality-replay-anchor-v1';
import {
	StableRegularFileChangedError,
	readBoundedStableRegularFile,
} from './verify-market-quality-replay-v2';

export const MARKET_QUALITY_REPLAY_CHECKPOINT_VERIFICATION_RESULT_SCHEMA_VERSION =
	'market-quality-replay-anchor-checkpoint-verification-result-v1' as const;
const BYTES32 = /^0x[0-9a-f]{64}$/;

export interface VerifyMarketQualityReplayCheckpointCliOptions {
	checkpointPath: string;
	ledgerDirectory: string;
	ledgerId: Hex;
	deploymentId: Hex;
	expectedKeyId: string;
	expectedSignerAddress: Address;
	expectedCheckpointId: Hex;
	minimumSequence: number | null;
	requireCurrentHead: boolean;
	allowHistorical: boolean;
}

export interface MarketQualityReplayCheckpointVerificationResult {
	schemaVersion: typeof MARKET_QUALITY_REPLAY_CHECKPOINT_VERIFICATION_RESULT_SCHEMA_VERSION;
	authenticated: true;
	verificationScope: 'current-local-head' | 'historical-signed-prefix';
	signatureValid: true;
	expectedIdentityMatched: true;
	expectedCheckpointIdMatched: true;
	deploymentMatched: true;
	localChainValid: true;
	checkpointIncluded: true;
	checkpointChainLink: 'not-checked-with-standalone-file';
	latestExternalHeadMatched: 'not-checked';
	trustedTimeStatus: 'signer-asserted-only';
	checkpointIndex: number;
	checkpointSequence: number;
	checkpointId: Hex;
	currentHeadSequence: number;
	currentHeadMatched: boolean;
	unsignedTailRecords: number;
}

function strictText(value: string, name: string) {
	if (value.length === 0 || value.trim() !== value
		|| /[\u0000-\u001f\u007f-\u009f]/.test(value)) {
		throw new Error(`${name} must be non-empty and contain no surrounding whitespace or control characters.`);
	}
	return value;
}

function strictBytes32(value: string, name: string) {
	if (!BYTES32.test(value)) throw new Error(`${name} must be a lowercase 0x-prefixed bytes32 value.`);
	return value as Hex;
}

function strictKeyId(value: string) {
	const keyId = strictText(value, '--expected-key-id');
	if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/.test(keyId)) {
		throw new Error('--expected-key-id is invalid.');
	}
	return keyId;
}

function strictAddress(value: string) {
	if (!isAddress(value, { strict: true }) || isAddressEqual(value, zeroAddress)) {
		throw new Error('--expected-signer-address is invalid.');
	}
	return getAddress(value);
}

function strictPositiveInteger(value: string, name: string) {
	if (!/^[1-9]\d*$/.test(value)) throw new Error(`${name} must be a canonical positive integer.`);
	const number = Number(value);
	if (!Number.isSafeInteger(number)) throw new Error(`${name} is outside the safe integer range.`);
	return number;
}

const VALUE_FLAGS = [
	'--checkpoint', '--ledger', '--ledger-id', '--deployment-id',
	'--expected-key-id', '--expected-signer-address', '--expected-checkpoint-id', '--minimum-sequence',
] as const;
type ValueFlag = typeof VALUE_FLAGS[number];

function inlineValue(argument: string, name: ValueFlag) {
	const prefix = `${name}=`;
	return argument.startsWith(prefix) ? argument.slice(prefix.length) : null;
}

/** Parse the pinned verifier identity and optional strict-current policy. */
export function parseVerifyMarketQualityReplayCheckpointCliArgs(
	argv: readonly string[],
): VerifyMarketQualityReplayCheckpointCliOptions {
	const values = new Map<ValueFlag, string>();
	let requireCurrentHead = false;
	let allowHistorical = false;
	for (let index = 0; index < argv.length; index += 1) {
		const argument = argv[index]!;
		if (argument === '--require-current-head') {
			if (requireCurrentHead) throw new Error('--require-current-head may be provided only once.');
			requireCurrentHead = true;
			continue;
		}
		if (argument === '--allow-historical') {
			if (allowHistorical) throw new Error('--allow-historical may be provided only once.');
			allowHistorical = true;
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
	for (const name of VALUE_FLAGS.slice(0, 7)) {
		if (!values.has(name)) throw new Error(`${name} is required.`);
	}
	if (requireCurrentHead === allowHistorical) {
		throw new Error('Exactly one of --require-current-head or --allow-historical is required.');
	}
	return {
		checkpointPath: strictText(values.get('--checkpoint')!, '--checkpoint'),
		ledgerDirectory: strictText(values.get('--ledger')!, '--ledger'),
		ledgerId: strictBytes32(values.get('--ledger-id')!, '--ledger-id'),
		deploymentId: strictBytes32(values.get('--deployment-id')!, '--deployment-id'),
		expectedKeyId: strictKeyId(values.get('--expected-key-id')!),
		expectedSignerAddress: strictAddress(values.get('--expected-signer-address')!),
		expectedCheckpointId: strictBytes32(values.get('--expected-checkpoint-id')!, '--expected-checkpoint-id'),
		minimumSequence: values.has('--minimum-sequence')
			? strictPositiveInteger(values.get('--minimum-sequence')!, '--minimum-sequence')
			: null,
		requireCurrentHead,
		allowHistorical,
	};
}

async function readCheckpoint(path: string) {
	const before = await lstat(path, { bigint: true });
	if (before.isSymbolicLink() || !before.isFile()) {
		throw new Error('Replay checkpoint must be a real regular file.');
	}
	if ((before.mode & 0o022n) !== 0n) {
		throw new Error('Replay checkpoint must not be writable by group or other users.');
	}
	let bytes: Buffer;
	try {
		bytes = await readBoundedStableRegularFile(
			path,
			MAX_MARKET_QUALITY_REPLAY_CHECKPOINT_BYTES,
			'Replay checkpoint',
		);
	} catch (error) {
		if (error instanceof StableRegularFileChangedError) {
			throw new MarketQualityReplayCheckpointStateChangedError();
		}
		throw error;
	}
	const after = await lstat(path, { bigint: true });
	if (before.dev !== after.dev || before.ino !== after.ino || before.mode !== after.mode
		|| before.size !== after.size || before.mtimeNs !== after.mtimeNs
		|| before.ctimeNs !== after.ctimeNs) {
		throw new MarketQualityReplayCheckpointStateChangedError();
	}
	return bytes;
}

function assertRuntimeVerificationPolicy(
	options: Pick<
		VerifyMarketQualityReplayCheckpointCliOptions,
		'minimumSequence' | 'requireCurrentHead' | 'allowHistorical'
	>,
) {
	if (typeof options.requireCurrentHead !== 'boolean'
		|| typeof options.allowHistorical !== 'boolean'
		|| options.requireCurrentHead === options.allowHistorical) {
		throw new Error('Exactly one of requireCurrentHead or allowHistorical must be true.');
	}
	if (options.minimumSequence !== null
		&& (!Number.isSafeInteger(options.minimumSequence) || options.minimumSequence < 1)) {
		throw new Error('minimumSequence must be null or a positive safe integer.');
	}
}

/** Verify signer origin and prove the signed anchor prefix exists locally. */
export async function executeMarketQualityReplayCheckpointVerification(
	options: VerifyMarketQualityReplayCheckpointCliOptions,
): Promise<MarketQualityReplayCheckpointVerificationResult> {
	assertRuntimeVerificationPolicy(options);
	const bytes = await readCheckpoint(options.checkpointPath);
	const checkpoint = await verifyMarketQualityReplayCheckpointV1(bytes, {
		keyId: options.expectedKeyId,
		address: options.expectedSignerAddress,
		ledgerId: options.ledgerId,
		deploymentId: options.deploymentId,
		// Standalone inspection proves the signature and local inclusion. The
		// preceding checkpoint must come from an external retained chain if its
		// link is also required.
		previousCheckpoint: undefined,
	});
	if (checkpoint.checkpointId !== options.expectedCheckpointId) {
		throw new Error('Replay checkpoint ID does not match the independently expected checkpoint ID.');
	}
	const sequence = Number(checkpoint.message.anchorSequence);
	const checkpointIndex = Number(checkpoint.message.checkpointIndex);
	if (!Number.isSafeInteger(sequence) || sequence < 1
		|| !Number.isSafeInteger(checkpointIndex) || checkpointIndex < 1) {
		throw new Error('Replay checkpoint contains an unsupported numeric boundary.');
	}
	if (options.minimumSequence !== null && sequence < options.minimumSequence) {
		throw new Error('Replay checkpoint is older than the independently required minimum sequence.');
	}

	const ledger = await readMarketQualityReplayAnchorLedger(options.ledgerDirectory);
	const record = ledger.records[sequence - 1];
	if (!record || record.sequence !== sequence
		|| `0x${record.recordDigest.value}` !== checkpoint.message.headRecordDigest) {
		throw new Error('The retained replay anchor ledger does not include the signed checkpoint head.');
	}
	const currentHeadSequence = ledger.head?.sequence ?? 0;
	const unsignedTailRecords = currentHeadSequence - sequence;
	if (unsignedTailRecords < 0) throw new Error('Replay anchor ledger is truncated below the signed checkpoint.');
	if (options.requireCurrentHead && unsignedTailRecords !== 0) {
		throw new Error('Replay anchor ledger contains records newer than the supplied checkpoint.');
	}
	return {
		schemaVersion: MARKET_QUALITY_REPLAY_CHECKPOINT_VERIFICATION_RESULT_SCHEMA_VERSION,
		authenticated: true,
		verificationScope: options.requireCurrentHead ? 'current-local-head' : 'historical-signed-prefix',
		signatureValid: true,
		expectedIdentityMatched: true,
		expectedCheckpointIdMatched: true,
		deploymentMatched: true,
		localChainValid: true,
		checkpointIncluded: true,
		checkpointChainLink: 'not-checked-with-standalone-file',
		latestExternalHeadMatched: 'not-checked',
		trustedTimeStatus: 'signer-asserted-only',
		checkpointIndex,
		checkpointSequence: sequence,
		checkpointId: checkpoint.checkpointId,
		currentHeadSequence,
		currentHeadMatched: unsignedTailRecords === 0,
		unsignedTailRecords,
	};
}

function sanitizedFailureMessage() {
	return 'Market quality replay checkpoint verification failed: invalid arguments or mismatched, changed or tampered evidence.';
}

export async function main(argv = process.argv.slice(2)) {
	const options = parseVerifyMarketQualityReplayCheckpointCliArgs(argv);
	const result = await executeMarketQualityReplayCheckpointVerification(options);
	process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (require.main === module) {
	void main().catch(() => {
		console.error(sanitizedFailureMessage());
		process.exitCode = 1;
	});
}
