import assert from 'node:assert/strict';
import { link, mkdtemp, open, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { Hex } from 'viem';
import {
	FileOracleSignerCommitStore,
	OracleSignerEquivocationError,
	type OracleSignerStorageProbeOperations,
} from './oracle-signer-store';

const FIRST = `0x${'11'.repeat(32)}` as Hex;
const SECOND = `0x${'22'.repeat(32)}` as Hex;

type ProbeFailure = 'write' | 'file-sync' | 'hard-link' | 'directory-sync';

function probeOperations(events: string[], failAt?: ProbeFailure): OracleSignerStorageProbeOperations {
	let directorySyncs = 0;
	return {
		async openExclusive(path) {
			events.push('open');
			const handle = await open(path, 'wx', 0o600);
			return {
				async write(contents) {
					events.push('write');
					await handle.writeFile(contents, 'utf8');
					if (failAt === 'write') throw new Error('simulated write failure');
				},
				async sync() {
					events.push('file-sync');
					if (failAt === 'file-sync') throw new Error('simulated file sync failure');
					await handle.sync();
				},
				async close() {
					events.push('close');
					await handle.close();
				},
			};
		},
		async link(existingPath, newPath) {
			events.push('hard-link');
			if (failAt === 'hard-link') throw new Error('simulated hard-link failure');
			await link(existingPath, newPath);
		},
		async syncDirectory(path) {
			events.push('directory-sync');
			directorySyncs += 1;
			if (failAt === 'directory-sync' && directorySyncs === 1) {
				throw new Error('simulated directory sync failure');
			}
			const handle = await open(path, 'r');
			try {
				await handle.sync();
			} finally {
				await handle.close();
			}
		},
	};
}

async function withStore(
	run: (directory: string, store: FileOracleSignerCommitStore) => Promise<void>,
) {
	const directory = await mkdtemp(join(tmpdir(), 'oracle-signer-commit-'));
	try {
		await run(directory, new FileOracleSignerCommitStore(directory));
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}

test('readiness probe exercises every durability primitive and leaves no probe files', async () => {
	await withStore(async (directory) => {
		const events: string[] = [];
		await new FileOracleSignerCommitStore(directory, probeOperations(events)).assertReady();

		assert.deepEqual(events, [
			'open', 'write', 'file-sync', 'close', 'hard-link', 'directory-sync', 'directory-sync',
		]);
		assert.deepEqual(await readdir(directory), []);
	});
});

for (const failure of ['write', 'file-sync', 'hard-link', 'directory-sync'] as const) {
	test(`readiness probe fails closed and cleans up after a ${failure} failure`, async () => {
		await withStore(async (directory) => {
			const events: string[] = [];
			await assert.rejects(
				() => new FileOracleSignerCommitStore(directory, probeOperations(events, failure)).assertReady(),
				/Oracle signer state storage capability probe failed/,
			);

			assert.ok(events.includes(failure));
			assert.deepEqual(await readdir(directory), []);
		});
	});
}

test('durably reuses the same digest after a store restart without temporary files', async () => {
	await withStore(async (directory, store) => {
		await store.assertConsistent(42n, FIRST);
		await new FileOracleSignerCommitStore(directory).assertConsistent(42n, FIRST);

		assert.equal(await readFile(join(directory, 'round-42.commit'), 'utf8'), `${FIRST}\n`);
		assert.deepEqual(await readdir(directory), ['round-42.commit']);
	});
});

test('rejects a conflicting digest after restart and leaves the first commit intact', async () => {
	await withStore(async (directory, store) => {
		await store.assertConsistent(7n, FIRST);
		await assert.rejects(
			() => new FileOracleSignerCommitStore(directory).assertConsistent(7n, SECOND),
			OracleSignerEquivocationError,
		);

		assert.equal(await readFile(join(directory, 'round-7.commit'), 'utf8'), `${FIRST}\n`);
		assert.deepEqual(await readdir(directory), ['round-7.commit']);
	});
});

test('concurrent idempotent commits converge on one durable file', async () => {
	await withStore(async (directory) => {
		await Promise.all(Array.from({ length: 24 }, async () => {
			await new FileOracleSignerCommitStore(directory).assertConsistent(99n, FIRST);
		}));

		assert.equal(await readFile(join(directory, 'round-99.commit'), 'utf8'), `${FIRST}\n`);
		assert.deepEqual(await readdir(directory), ['round-99.commit']);
	});
});

test('concurrent conflicting commits choose exactly one digest and reject the other', async () => {
	await withStore(async (directory) => {
		const results = await Promise.allSettled([
			new FileOracleSignerCommitStore(directory).assertConsistent(123n, FIRST),
			new FileOracleSignerCommitStore(directory).assertConsistent(123n, SECOND),
		]);
		const fulfilled = results.filter((result) => result.status === 'fulfilled');
		const rejected = results.filter((result) => result.status === 'rejected');

		assert.equal(fulfilled.length, 1);
		assert.equal(rejected.length, 1);
		assert.ok(rejected[0]?.status === 'rejected');
		assert.ok(rejected[0].reason instanceof OracleSignerEquivocationError);
		assert.ok([`${FIRST}\n`, `${SECOND}\n`].includes(
			await readFile(join(directory, 'round-123.commit'), 'utf8'),
		));
		assert.deepEqual(await readdir(directory), ['round-123.commit']);
	});
});
