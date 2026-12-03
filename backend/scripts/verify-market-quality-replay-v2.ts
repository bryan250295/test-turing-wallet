import { constants, type BigIntStats } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import {
	type MarketQualityReplayArtifactManifest,
	verifyMarketQualityReplayArtifact,
} from '../src/market/market-quality-replay-artifact';

export const MAX_MARKET_QUALITY_REPLAY_ARTIFACT_BYTES = 32 * 1024 * 1024;
export const MAX_MARKET_QUALITY_REPLAY_MANIFEST_BYTES = 256 * 1024;
export const MARKET_QUALITY_REPLAY_VERIFICATION_RESULT_SCHEMA_VERSION =
	'market-quality-replay-verification-result-v1' as const;

export interface VerifyMarketQualityReplayCliOptions {
	inputPath: string;
	manifestPath: string;
}

export interface MarketQualityReplayVerificationSummary {
	schemaVersion: typeof MARKET_QUALITY_REPLAY_VERIFICATION_RESULT_SCHEMA_VERSION;
	verified: true;
	integrity: 'exact-bytes-and-critical-summary-verified';
	authenticity: 'unsigned-integrity-only';
	artifact: {
		algorithm: 'sha256';
		digest: string;
		byteLength: number;
	};
	inputFingerprint: string;
	throughRoundId: string | null;
}

export interface VerifiedMarketQualityReplayBundle {
	artifactBytes: Buffer;
	manifestBytes: Buffer;
	manifest: MarketQualityReplayArtifactManifest;
}

function optionValue(argument: string, name: '--input' | '--manifest') {
	const prefix = `${name}=`;
	return argument.startsWith(prefix) ? argument.slice(prefix.length) : null;
}

function strictPath(value: string, name: '--input' | '--manifest') {
	if (value.length === 0 || value.trim() !== value || /[\u0000-\u001f\u007f-\u009f]/.test(value)) {
		throw new Error(`${name} must be a non-empty path without surrounding whitespace or control characters.`);
	}
	return value;
}

/** Parse only the documented flags; positional, missing and duplicate arguments fail closed. */
export function parseVerifyMarketQualityReplayCliArgs(
	argv: readonly string[],
): VerifyMarketQualityReplayCliOptions {
	let inputPath: string | null = null;
	let manifestPath: string | null = null;
	let sawInput = false;
	let sawManifest = false;

	for (let index = 0; index < argv.length; index += 1) {
		const argument = argv[index]!;
		const inlineInput = optionValue(argument, '--input');
		if (argument === '--input' || inlineInput !== null) {
			if (sawInput) throw new Error('--input may be provided only once.');
			sawInput = true;
			const value = inlineInput ?? argv[++index];
			if (value === undefined || value.startsWith('--')) throw new Error('--input requires a value.');
			inputPath = strictPath(value, '--input');
			continue;
		}

		const inlineManifest = optionValue(argument, '--manifest');
		if (argument === '--manifest' || inlineManifest !== null) {
			if (sawManifest) throw new Error('--manifest may be provided only once.');
			sawManifest = true;
			const value = inlineManifest ?? argv[++index];
			if (value === undefined || value.startsWith('--')) throw new Error('--manifest requires a value.');
			manifestPath = strictPath(value, '--manifest');
			continue;
		}

		throw new Error(`Unknown argument: ${argument}`);
	}

	if (inputPath === null) throw new Error('--input is required.');
	return {
		inputPath,
		manifestPath: manifestPath ?? `${inputPath}.manifest.json`,
	};
}

function changedDuringRead(
	before: BigIntStats,
	after: BigIntStats,
) {
	return before.dev !== after.dev
		|| before.ino !== after.ino
		|| before.size !== after.size
		|| before.mtimeNs !== after.mtimeNs
		|| before.ctimeNs !== after.ctimeNs;
}

interface FileIdentityAndType {
	dev: bigint;
	ino: bigint;
	mode: bigint;
}

/** Compare the opened object with pre-open path metadata without trusting its pathname. */
export function hasSameFileIdentityAndType(
	preOpen: FileIdentityAndType,
	opened: FileIdentityAndType,
) {
	const typeMask = BigInt(constants.S_IFMT);
	return preOpen.dev === opened.dev
		&& preOpen.ino === opened.ino
		&& (preOpen.mode & typeMask) === (opened.mode & typeMask);
}

export interface StableRegularFileReadOptions {
	/** Test/platform capability override used to exercise the secure fallback path. */
	forceNoFollowUnavailable?: boolean;
}

export class StableRegularFileChangedError extends Error {
	constructor(label: string) {
		super(`${label} changed while it was being read.`);
		this.name = 'StableRegularFileChangedError';
	}
}

function hasCode(error: unknown, ...codes: string[]): error is NodeJS.ErrnoException {
	return error instanceof Error && 'code' in error
		&& typeof error.code === 'string' && codes.includes(error.code);
}

/**
 * Read one stable regular file through a read-only descriptor. O_NOFOLLOW is
 * used when Node exposes it; the lstat fallback rejects an already-present
 * symlink on platforms without that flag.
 */
export async function readBoundedStableRegularFile(
	path: string,
	maximumBytes: number,
	label = 'Replay evidence',
	options: StableRegularFileReadOptions = {},
): Promise<Buffer> {
	if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 0) {
		throw new Error('Read limit must be a non-negative safe integer.');
	}
	const platformNoFollow = typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0;
	const noFollow = options.forceNoFollowUnavailable === true ? 0 : platformNoFollow;
	const preOpen = await lstat(path, { bigint: true });
	if (preOpen.isSymbolicLink()) throw new Error(`${label} must not be a symbolic link.`);
	if (!preOpen.isFile()) throw new Error(`${label} must be a regular file.`);

	let handle;
	try {
		handle = await open(path, constants.O_RDONLY | noFollow);
	} catch (error) {
		if (hasCode(error, 'ENOENT', 'ELOOP')) throw new StableRegularFileChangedError(label);
		throw error;
	}
	try {
		const before = await handle.stat({ bigint: true });
		if (!before.isFile()) throw new Error(`${label} must be a regular file.`);
		if (!hasSameFileIdentityAndType(preOpen, before) || changedDuringRead(preOpen, before)) {
			throw new StableRegularFileChangedError(label);
		}
		if (before.size > BigInt(maximumBytes)) {
			throw new Error(`${label} exceeds its maximum allowed size.`);
		}

		const contents = Buffer.allocUnsafe(Number(before.size));
		let offset = 0;
		while (offset < contents.length) {
			const { bytesRead } = await handle.read(contents, offset, contents.length - offset, offset);
			if (bytesRead === 0) throw new StableRegularFileChangedError(label);
			offset += bytesRead;
		}

		const overflow = Buffer.allocUnsafe(1);
		const { bytesRead: overflowBytes } = await handle.read(overflow, 0, 1, contents.length);
		const after = await handle.stat({ bigint: true });
		if (overflowBytes !== 0 || changedDuringRead(before, after)) {
			throw new StableRegularFileChangedError(label);
		}

		let postRead: BigIntStats;
		try {
			postRead = await lstat(path, { bigint: true });
		} catch (error) {
			if (hasCode(error, 'ENOENT', 'ELOOP')) throw new StableRegularFileChangedError(label);
			throw error;
		}
		if (!hasSameFileIdentityAndType(after, postRead) || changedDuringRead(after, postRead)) {
			throw new StableRegularFileChangedError(label);
		}
		return contents;
	} finally {
		await handle.close();
	}
}

/** Read and verify one stable artifact / manifest pair without network, database, signer or writes. */
export async function readAndVerifyMarketQualityReplayBundle(
	options: VerifyMarketQualityReplayCliOptions,
): Promise<VerifiedMarketQualityReplayBundle> {
	const artifactBytes = await readBoundedStableRegularFile(
		options.inputPath,
		MAX_MARKET_QUALITY_REPLAY_ARTIFACT_BYTES,
		'Replay artifact',
	);
	const manifestBytes = await readBoundedStableRegularFile(
		options.manifestPath,
		MAX_MARKET_QUALITY_REPLAY_MANIFEST_BYTES,
		'Replay manifest',
	);
	const manifest = verifyMarketQualityReplayArtifact(manifestBytes, artifactBytes);
	return { artifactBytes, manifestBytes, manifest };
}

/** Verify an artifact and detached manifest without network, database, signer or filesystem writes. */
export async function executeMarketQualityReplayVerification(
	options: VerifyMarketQualityReplayCliOptions,
): Promise<MarketQualityReplayVerificationSummary> {
	const { manifest } = await readAndVerifyMarketQualityReplayBundle(options);
	return {
		schemaVersion: MARKET_QUALITY_REPLAY_VERIFICATION_RESULT_SCHEMA_VERSION,
		verified: true,
		integrity: 'exact-bytes-and-critical-summary-verified',
		authenticity: 'unsigned-integrity-only',
		artifact: {
			algorithm: manifest.artifact.hash.algorithm,
			digest: manifest.artifact.hash.value,
			byteLength: manifest.artifact.byteLength,
		},
		inputFingerprint: manifest.inputFingerprint.value,
		throughRoundId: manifest.scan.boundary.throughRoundId,
	};
}

function sanitizedFailureMessage() {
	return 'Market quality replay verification failed: invalid arguments or unreadable, changed or tampered evidence.';
}

export async function main(argv = process.argv.slice(2)) {
	const options = parseVerifyMarketQualityReplayCliArgs(argv);
	const summary = await executeMarketQualityReplayVerification(options);
	process.stdout.write(`${JSON.stringify(summary)}\n`);
}

if (require.main === module) {
	void main().catch(() => {
		console.error(sanitizedFailureMessage());
		process.exitCode = 1;
	});
}
