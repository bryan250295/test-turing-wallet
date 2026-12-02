import { randomUUID } from 'node:crypto';
import { link, mkdir, open, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { Hex } from 'viem';

export class OracleSignerEquivocationError extends Error {
	readonly code = 'ORACLE_SIGNER_EQUIVOCATION';

	constructor() {
		super('The signer has already committed to a different report for this round.');
		this.name = 'OracleSignerEquivocationError';
	}
}

export interface OracleSignerCommitStore {
	assertReady(): Promise<void>;
	assertConsistent(roundId: bigint, reportId: Hex): Promise<void>;
}

export interface OracleSignerProbeFile {
	write(contents: string): Promise<void>;
	sync(): Promise<void>;
	close(): Promise<void>;
}

export interface OracleSignerStorageProbeOperations {
	openExclusive(path: string): Promise<OracleSignerProbeFile>;
	link(existingPath: string, newPath: string): Promise<void>;
	syncDirectory(path: string): Promise<void>;
}

function checkedReportId(value: string) {
	if (!/^0x[0-9a-f]{64}$/.test(value)) throw new Error('Stored Oracle report ID is invalid.');
	return value as Hex;
}

function hasCode(error: unknown, code: string): error is NodeJS.ErrnoException {
	return error instanceof Error && 'code' in error && error.code === code;
}

async function syncDirectory(path: string) {
	const handle = await open(path, 'r');
	try {
		await handle.sync();
	} finally {
		await handle.close();
	}
}

const DEFAULT_PROBE_OPERATIONS: OracleSignerStorageProbeOperations = {
	async openExclusive(path) {
		const handle = await open(path, 'wx', 0o600);
		return {
			write: async (contents) => { await handle.writeFile(contents, 'utf8'); },
			sync: async () => { await handle.sync(); },
			close: async () => { await handle.close(); },
		};
	},
	link,
	syncDirectory,
};

async function unlinkTemporary(path: string) {
	try {
		await unlink(path);
	} catch (error) {
		if (!hasCode(error, 'ENOENT')) throw error;
	}
}

async function readDurableReportId(path: string) {
	const handle = await open(path, 'r');
	try {
		const value = checkedReportId((await handle.readFile('utf8')).trim().toLowerCase());
		// A concurrent caller may reach the hard link before its creator has
		// completed the directory sync. Syncing both objects in this caller means
		// an idempotent request never returns based on merely cached state.
		await handle.sync();
		return value;
	} finally {
		await handle.close();
	}
}

/** In-memory implementation for focused tests only. */
export class MemoryOracleSignerCommitStore implements OracleSignerCommitStore {
	private readonly reports = new Map<bigint, Hex>();

	async assertReady() {}

	async assertConsistent(roundId: bigint, reportId: Hex) {
		const current = this.reports.get(roundId);
		if (current && current !== reportId) throw new OracleSignerEquivocationError();
		this.reports.set(roundId, reportId);
	}
}

/**
 * A one-file-per-round anti-equivocation ledger. Each digest is fsynced in a
 * private temporary inode before an atomic hard-link installs the first
 * commit. The final directory state (commit present, temporary name absent)
 * is then fsynced before the caller may sign. A competing idempotent caller
 * also fsyncs the existing commit and directory before returning.
 *
 * The file contains only a public report digest; no key material or market
 * evidence is stored. Filesystems that cannot provide hard links or directory
 * fsync fail closed instead of silently weakening durability.
 */
export class FileOracleSignerCommitStore implements OracleSignerCommitStore {
	private readonly directory: string;
	private readonly probeOperations: OracleSignerStorageProbeOperations;

	constructor(directory: string, probeOperations: Partial<OracleSignerStorageProbeOperations> = {}) {
		const normalized = directory.trim();
		if (!normalized) throw new Error('Oracle signer state directory is required.');
		this.directory = resolve(normalized);
		this.probeOperations = { ...DEFAULT_PROBE_OPERATIONS, ...probeOperations };
	}

	/**
	 * Proves that the configured filesystem can provide every durability
	 * primitive used by the anti-equivocation ledger. Probe names are unique,
	 * contain no key material and are removed before this method returns.
	 */
	async assertReady() {
		const created = await mkdir(this.directory, { recursive: true, mode: 0o700 });
		if (created) await this.probeOperations.syncDirectory(dirname(this.directory));

		const id = randomUUID();
		const temporary = join(this.directory, `.oracle-signer-readiness-${id}.tmp`);
		const linked = join(this.directory, `.oracle-signer-readiness-${id}.link`);
		const errors: unknown[] = [];
		let handle: OracleSignerProbeFile | undefined;
		try {
			handle = await this.probeOperations.openExclusive(temporary);
			await handle.write('oracle-signer-storage-probe-v1\n');
			await handle.sync();
			await handle.close();
			handle = undefined;
			await this.probeOperations.link(temporary, linked);
			await this.probeOperations.syncDirectory(this.directory);
		} catch (error) {
			errors.push(error);
		} finally {
			if (handle) {
				try {
					await handle.close();
				} catch (error) {
					errors.push(error);
				}
			}
			for (const path of [linked, temporary]) {
				try {
					await unlinkTemporary(path);
				} catch (error) {
					errors.push(error);
				}
			}
			try {
				await this.probeOperations.syncDirectory(this.directory);
			} catch (error) {
				errors.push(error);
			}
		}

		if (errors.length) {
			const cause = errors.length === 1 ? errors[0] : new AggregateError(errors);
			throw new Error('Oracle signer state storage capability probe failed.', { cause });
		}
	}

	async assertConsistent(roundId: bigint, reportId: Hex) {
		if (roundId < 0n) throw new Error('Oracle round ID is invalid.');
		const normalizedReportId = checkedReportId(reportId.toLowerCase());
		const created = await mkdir(this.directory, { recursive: true, mode: 0o700 });
		if (created) {
			// Persist the configured state-directory entry when this call had to
			// create it. Production mounts normally pre-create this directory.
			await syncDirectory(dirname(this.directory));
		}
		const path = join(this.directory, `round-${roundId.toString(10)}.commit`);
		const temporary = join(this.directory, `.round-${roundId.toString(10)}-${randomUUID()}.tmp`);
		let linked = false;
		let linkError: unknown;
		try {
			const handle = await open(temporary, 'wx', 0o600);
			try {
				await handle.writeFile(`${normalizedReportId}\n`, 'utf8');
				await handle.sync();
			} finally {
				await handle.close();
			}
			try {
				await link(temporary, path);
				linked = true;
			} catch (error) {
				linkError = error;
			}
		} finally {
			await unlinkTemporary(temporary);
		}

		// This single barrier persists both the installed commit name and removal
		// of the temporary name. A signature cannot be returned before it passes.
		await syncDirectory(this.directory);
		if (linked) return;
		if (!hasCode(linkError, 'EEXIST')) throw linkError;

		const current = await readDurableReportId(path);
		await syncDirectory(this.directory);
		if (current !== normalizedReportId) throw new OracleSignerEquivocationError();
	}
}
