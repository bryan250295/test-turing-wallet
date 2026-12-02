import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rename as renameFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type {
	MarketLearningRoundReplayBatchRequest,
	MarketLearningRoundReplayRecord,
} from '../src/market/market-rounds.repository';
import type { MarketQualityReplayResultV2 } from '../src/market/market-quality-replay-v2';
import {
	buildMarketQualityReplayArtifactManifest,
	serializeMarketQualityReplayArtifactManifest,
	verifyMarketQualityReplayArtifact,
} from '../src/market/market-quality-replay-artifact';
import {
	DEFAULT_MARKET_QUALITY_REPLAY_MAX_ROUNDS,
	MARKET_QUALITY_REPLAY_TRANSACTION_MAX_WAIT_MS,
	MARKET_QUALITY_REPLAY_TRANSACTION_TIMEOUT_MS,
	MAX_POSTGRES_BIGINT,
	buildMarketQualityReplayCliDocument,
	executeMarketQualityReplaySnapshot,
	fingerprintMarketLearningRounds,
	marketQualityReplayManifestPath,
	parseMarketQualityReplayCliArgs,
	scanMarketLearningRounds,
	serializeMarketQualityReplayCliDocument,
	writeReplayBundleDurably,
} from './replay-market-quality-v2';

test('replay CLI accepts only bounded documented arguments', () => {
	assert.deepEqual(parseMarketQualityReplayCliArgs([]), {
		maxRounds: DEFAULT_MARKET_QUALITY_REPLAY_MAX_ROUNDS,
		outputPath: null,
		throughRoundId: null,
	});
	assert.deepEqual(parseMarketQualityReplayCliArgs([
		'--output=result.json', '--max-rounds', '501', `--through-round-id=${MAX_POSTGRES_BIGINT}`,
	]), {
		maxRounds: 501,
		outputPath: 'result.json',
		throughRoundId: MAX_POSTGRES_BIGINT,
	});
	for (const args of [
		['rounds.json'], ['--unknown'], ['--max-rounds'], ['--max-rounds', '0'],
		['--max-rounds=01'], ['--max-rounds=43201'], ['--max-rounds=1', '--max-rounds=2'],
		['--output'], ['--output='], ['--output', ' bad.json'], ['--output=a', '--output=b'],
		['--through-round-id'], ['--through-round-id=0'], ['--through-round-id=01'],
		[`--through-round-id=${MAX_POSTGRES_BIGINT + 1n}`],
		['--through-round-id=1', '--through-round-id=2'],
	]) assert.throws(() => parseMarketQualityReplayCliArgs(args));
});

function replayRecord(roundId: number): MarketLearningRoundReplayRecord {
	return {
		roundId: String(roundId),
		bucketStart: '2026-12-01T00:00:00.000Z',
		generatedAt: '2026-12-01T00:00:01.000Z',
		snapshot: { generatedAt: '2026-12-01T00:00:01.000Z' } as MarketLearningRoundReplayRecord['snapshot'],
	};
}

interface FakeCall {
	limit: number;
	cursor: bigint | undefined;
	throughRoundId: bigint;
}

function replayDatabaseRow(roundId: number) {
	const bucketStart = new Date('2026-12-01T00:00:00.000Z');
	const generatedAt = new Date('2026-12-01T00:00:01.000Z');
	return {
		roundId: BigInt(roundId),
		bucketStart,
		generatedAt,
		snapshot: {
			mode: 'websocket-aggregator',
			generatedAt: generatedAt.toISOString(),
			sources: [],
		},
	};
}

function snapshotDatabaseHarness(
	roundIds: readonly number[],
	options: { failBatch?: number; failCommit?: boolean } = {},
) {
	const events: string[] = [];
	let batch = 0;
	const rows = roundIds.map(replayDatabaseRow);
	const transactionClient = {
		$executeRaw: async () => { events.push('set-read-only'); return 0; },
		marketLearningRound: {
			aggregate: async () => {
				events.push('capture-boundary');
				return {
					_min: { roundId: rows[0]?.roundId ?? null },
					_max: { roundId: rows.at(-1)?.roundId ?? null },
					_count: { _all: rows.length },
				};
			},
			findMany: async (request: Record<string, unknown>) => {
				batch += 1;
				events.push(`batch-${batch}`);
				if (options.failBatch === batch) throw new Error(`batch ${batch} failed`);
				const where = request.where as { roundId: { gt?: bigint; lte: bigint } };
				const take = request.take as number;
				return rows.filter((row) => (
					(where.roundId.gt === undefined || row.roundId > where.roundId.gt)
					&& row.roundId <= where.roundId.lte
				)).slice(0, take);
			},
		},
	};
	const database = {
		$transaction: async (callback: (transaction: typeof transactionClient) => Promise<unknown>) => {
			events.push('begin');
			try {
				const result = await callback(transactionClient);
				if (options.failCommit) throw new Error('commit failed');
				events.push('commit');
				return result;
			} catch (error) {
				events.push('rollback');
				throw error;
			}
		},
	};
	return {
		database: database as unknown as Parameters<typeof executeMarketQualityReplaySnapshot>[0],
		events,
	};
}

function fakeRepository(manifestTotal: number, calls: FakeCall[], visibleTotal = manifestTotal) {
	return {
		async captureReplayBoundary(requestedThroughRoundId?: bigint) {
			const through = requestedThroughRoundId ?? (manifestTotal === 0 ? null : BigInt(manifestTotal));
			if (through !== null && (through < 1n || through > BigInt(manifestTotal))) {
				throw new Error('Requested replay boundary is missing, pruned or ineligible.');
			}
			return {
				firstRoundId: through === null ? null : '1',
				throughRoundId: through?.toString() ?? null,
				eligibleRoundCountAtStart: through === null ? 0 : Number(through),
			};
		},
		async listReplayBatch(request: MarketLearningRoundReplayBatchRequest) {
			const limit = request.limit ?? 500;
			calls.push({ limit, cursor: request.afterRoundId, throughRoundId: request.throughRoundId });
			const start = Number(request.afterRoundId ?? 0n) + 1;
			const lastVisible = Math.min(visibleTotal, Number(request.throughRoundId));
			const available = Math.max(0, lastVisible - start + 1);
			const count = Math.min(limit, available);
			const rounds = Array.from({ length: count }, (_, index) => replayRecord(start + index));
			return {
				rounds,
				nextCursor: available > limit ? rounds.at(-1)!.roundId : null,
			};
		},
	};
}

test('replay scan captures one inclusive boundary, excludes higher round IDs and reports truncation', async () => {
	const calls: FakeCall[] = [];
	const result = await scanMarketLearningRounds(fakeRepository(503, calls, 600), {
		maxRounds: 501,
		throughRoundId: null,
	});
	assert.deepEqual(calls, [
		{ limit: 500, cursor: undefined, throughRoundId: 503n },
		{ limit: 1, cursor: 500n, throughRoundId: 503n },
	]);
	assert.equal(result.rounds.length, 501);
	assert.equal(result.rounds.some((round) => BigInt(round.roundId) > 503n), false);
	assert.equal(result.scan.consistency, 'fixed-upper-bound-best-effort-live-read');
	assert.equal(result.scan.deterministicScope, 'fixed-boundary-and-observed-input-only');
	assert.deepEqual(result.scan.boundary, {
		mode: 'captured-latest-eligible',
		requestedRoundId: null,
		firstRoundIdAtStart: '1',
		throughRoundId: '503',
		inclusive: true,
		eligibleRoundCountAtStart: 503,
		roundIdsAboveBoundaryExcluded: true,
		retentionPruneIsolation: false,
	});
	assert.equal(result.scan.scannedRounds, 501);
	assert.equal(result.scan.firstRoundId, '1');
	assert.equal(result.scan.lastRoundId, '501');
	assert.equal(result.scan.truncated, true);
	assert.match(result.scan.inputFingerprint.value, /^[0-9a-f]{64}$/);
});

test('database replay uses one bounded read-only repeatable-read snapshot before evaluation', async () => {
	const events: string[] = [];
	let transactionOptions: Record<string, unknown> | undefined;
	const transactionClient = {
		$executeRaw: async (strings: TemplateStringsArray) => {
			events.push('set-read-only');
			assert.equal(strings.join(''), 'SET TRANSACTION READ ONLY');
			return 0;
		},
		marketLearningRound: {
			aggregate: async () => {
				events.push('capture-boundary');
				return { _min: { roundId: null }, _max: { roundId: null }, _count: { _all: 0 } };
			},
		},
	};
	const database = {
		$transaction: async (
			callback: (transaction: typeof transactionClient) => Promise<unknown>,
			options: Record<string, unknown>,
		) => {
			events.push('begin');
			transactionOptions = options;
			const result = await callback(transactionClient);
			events.push('commit');
			return result;
		},
	};
	const document = await executeMarketQualityReplaySnapshot(
		database as unknown as Parameters<typeof executeMarketQualityReplaySnapshot>[0],
		{ maxRounds: 1, throughRoundId: null },
	);
	assert.deepEqual(events, ['begin', 'set-read-only', 'capture-boundary', 'commit']);
	assert.deepEqual(transactionOptions, {
		isolationLevel: 'RepeatableRead',
		maxWait: MARKET_QUALITY_REPLAY_TRANSACTION_MAX_WAIT_MS,
		timeout: MARKET_QUALITY_REPLAY_TRANSACTION_TIMEOUT_MS,
	});
	assert.equal(document.scan.consistency, 'postgres-repeatable-read-read-only-snapshot');
	assert.equal(document.scan.deterministicScope, 'transaction-snapshot-and-observed-input-only');
	assert.equal(document.scan.boundary.retentionPruneIsolation, true);
	assert.deepEqual(document.replay.totals, {
		inputRounds: 0,
		evaluatedRounds: 0,
		matchedRounds: 0,
		mismatchedRounds: 0,
		acceptanceMismatchRounds: 0,
		rejectionCodeOnlyMismatchRounds: 0,
		adapterUnavailableRounds: 0,
		storedV1IntegrityUnavailableRounds: 0,
		otherUnavailableRounds: 0,
	});
});

test('database replay stops before reading when read-only transaction setup fails', async () => {
	let reads = 0;
	const transactionClient = {
		$executeRaw: async () => { throw new Error('read-only setup failed'); },
		marketLearningRound: {
			aggregate: async () => {
				reads += 1;
				return { _min: { roundId: null }, _max: { roundId: null }, _count: { _all: 0 } };
			},
		},
	};
	const database = {
		$transaction: async (callback: (transaction: typeof transactionClient) => Promise<unknown>) => (
			callback(transactionClient)
		),
	};
	await assert.rejects(() => executeMarketQualityReplaySnapshot(
		database as unknown as Parameters<typeof executeMarketQualityReplaySnapshot>[0],
		{ maxRounds: 1, throughRoundId: null },
	), /read-only setup failed/);
	assert.equal(reads, 0);
});

test('database replay keeps a 500 plus remainder scan on one transaction client', async () => {
	const harness = snapshotDatabaseHarness(Array.from({ length: 501 }, (_, index) => index + 1));
	const document = await executeMarketQualityReplaySnapshot(harness.database, {
		maxRounds: 501,
		throughRoundId: 501n,
	});
	assert.deepEqual(harness.events, [
		'begin', 'set-read-only', 'capture-boundary', 'batch-1', 'batch-2', 'commit',
	]);
	assert.equal(document.scan.scannedRounds, 501);
	assert.equal(document.scan.truncated, false);
	assert.equal(document.scan.firstRoundId, '1');
	assert.equal(document.scan.lastRoundId, '501');
	assert.equal(document.replay.totals.inputRounds, 501);
	assert.equal(document.replay.totals.evaluatedRounds, 0);
	assert.equal(document.replay.totals.otherUnavailableRounds, 501);
});

test('database replay rejects a mid-batch failure without committing an artifact', async () => {
	const harness = snapshotDatabaseHarness(
		Array.from({ length: 501 }, (_, index) => index + 1),
		{ failBatch: 2 },
	);
	await assert.rejects(() => executeMarketQualityReplaySnapshot(harness.database, {
		maxRounds: 501,
		throughRoundId: 501n,
	}), /batch 2 failed/);
	assert.deepEqual(harness.events, [
		'begin', 'set-read-only', 'capture-boundary', 'batch-1', 'batch-2', 'rollback',
	]);
});

test('database replay propagates acquisition and commit failures without returning a document', async () => {
	let callbackRuns = 0;
	const unavailableDatabase = {
		$transaction: async () => { throw new Error('transaction acquisition timed out'); },
	};
	await assert.rejects(() => executeMarketQualityReplaySnapshot(
		unavailableDatabase as unknown as Parameters<typeof executeMarketQualityReplaySnapshot>[0],
		{ maxRounds: 1, throughRoundId: null },
	), /acquisition timed out/);
	assert.equal(callbackRuns, 0);

	const commitFailure = snapshotDatabaseHarness([], { failCommit: true });
	await assert.rejects(() => executeMarketQualityReplaySnapshot(commitFailure.database, {
		maxRounds: 1,
		throughRoundId: null,
	}), /commit failed/);
	assert.deepEqual(commitFailure.events, [
		'begin', 'set-read-only', 'capture-boundary', 'rollback',
	]);
});

test('truncated replay fails closed when its first retained round drifts after boundary capture', async () => {
	await assert.rejects(() => scanMarketLearningRounds({
		async captureReplayBoundary() {
			return { firstRoundId: '1', throughRoundId: '503', eligibleRoundCountAtStart: 503 };
		},
		async listReplayBatch() {
			return { rounds: [replayRecord(2)], nextCursor: '2' };
		},
	}, { maxRounds: 1, throughRoundId: null }), /first round does not match/);
});

test('replay scan rejects row drift, an over-boundary row and a prune-shortened manifest', async () => {
	const mismatch = replayRecord(1);
	mismatch.snapshot = { generatedAt: '2026-12-01T00:00:02.000Z' } as MarketLearningRoundReplayRecord['snapshot'];
	const outside = replayRecord(2);
	outside.generatedAt = '2026-12-01T00:01:00.000Z';
	outside.snapshot = { generatedAt: outside.generatedAt } as MarketLearningRoundReplayRecord['snapshot'];
	for (const round of [mismatch, outside]) {
		await assert.rejects(() => scanMarketLearningRounds({
			async captureReplayBoundary() {
				return { firstRoundId: round.roundId, throughRoundId: round.roundId, eligibleRoundCountAtStart: 1 };
			},
			async listReplayBatch() { return { rounds: [round], nextCursor: null }; },
		}, { maxRounds: 1, throughRoundId: null }));
	}
	await assert.rejects(() => scanMarketLearningRounds({
		async captureReplayBoundary() {
			return { firstRoundId: '1', throughRoundId: '1', eligibleRoundCountAtStart: 1 };
		},
		async listReplayBatch() { return { rounds: [replayRecord(2)], nextCursor: null }; },
	}, { maxRounds: 1, throughRoundId: null }), /above the fixed boundary/);
	await assert.rejects(() => scanMarketLearningRounds(fakeRepository(503, [], 500), {
		maxRounds: 503,
		throughRoundId: null,
	}), /pruned or changed/);
});

test('replay scan marks a complete explicit manifest and handles empty history without paging', async () => {
	const calls: FakeCall[] = [];
	const result = await scanMarketLearningRounds(fakeRepository(503, calls), {
		maxRounds: 503,
		throughRoundId: 503n,
	});
	assert.equal(result.scan.scannedRounds, 503);
	assert.equal(result.scan.truncated, false);
	assert.equal(result.scan.boundary.mode, 'explicit-eligible-round');
	assert.equal(result.scan.boundary.requestedRoundId, '503');
	assert.deepEqual(calls, [
		{ limit: 500, cursor: undefined, throughRoundId: 503n },
		{ limit: 3, cursor: 500n, throughRoundId: 503n },
	]);
	const emptyCalls: FakeCall[] = [];
	const empty = await scanMarketLearningRounds(fakeRepository(0, emptyCalls), {
		maxRounds: 10,
		throughRoundId: null,
	});
	assert.equal(empty.scan.scannedRounds, 0);
	assert.deepEqual(emptyCalls, []);
});

test('canonical input fingerprint ignores object key order and detects input or boundary changes', () => {
	const first = replayRecord(1);
	first.snapshot = { generatedAt: first.generatedAt, cacheSeconds: 20 } as MarketLearningRoundReplayRecord['snapshot'];
	const reordered = replayRecord(1);
	reordered.snapshot = { cacheSeconds: 20, generatedAt: reordered.generatedAt } as MarketLearningRoundReplayRecord['snapshot'];
	const boundary = { firstRoundId: '1', throughRoundId: '1', eligibleRoundCountAtStart: 1 };
	assert.equal(
		fingerprintMarketLearningRounds([first], boundary, false),
		fingerprintMarketLearningRounds([reordered], boundary, false),
	);
	const changed = replayRecord(1);
	changed.snapshot = { generatedAt: changed.generatedAt, cacheSeconds: 21 } as MarketLearningRoundReplayRecord['snapshot'];
	assert.notEqual(
		fingerprintMarketLearningRounds([first], boundary, false),
		fingerprintMarketLearningRounds([changed], boundary, false),
	);
	assert.notEqual(
		fingerprintMarketLearningRounds([first], boundary, false),
		fingerprintMarketLearningRounds([first], { ...boundary, throughRoundId: '2' }, false),
	);
});

test('CLI document keeps retained-input and evaluator coverage separate', async () => {
	const { scan } = await scanMarketLearningRounds(fakeRepository(0, []), {
		maxRounds: 10,
		throughRoundId: null,
	});
	const replay = { totals: { inputRounds: 0, evaluatedRounds: 0 } } as MarketQualityReplayResultV2;
	const document = buildMarketQualityReplayCliDocument(scan, replay);
	assert.equal(document.schemaVersion, 'market-quality-replay-cli-v2');
	assert.deepEqual(document.coverage, {
		retainedInput: 'no-input',
		evaluation: 'no-input',
	});
	assert.deepEqual(document.activation, {
		activePolicyVersion: 'learning-v1',
		activePolicyChanged: false,
		replayOnly: true,
		automaticThresholdSelection: false,
	});
	const first = serializeMarketQualityReplayCliDocument(document);
	assert.equal(first, serializeMarketQualityReplayCliDocument(document));
	assert.equal(first.includes('"bid"'), false);
	assert.equal(first.includes('"ask"'), false);
	assert.equal(first.endsWith('\n'), true);
});

test('CLI document distinguishes a truncated prefix from replay-unavailable rounds', async () => {
	const { scan: truncatedScan } = await scanMarketLearningRounds(fakeRepository(2, []), {
		maxRounds: 1,
		throughRoundId: null,
	});
	const truncated = buildMarketQualityReplayCliDocument(truncatedScan, {
		totals: { inputRounds: 1, evaluatedRounds: 0 },
	} as MarketQualityReplayResultV2);
	assert.deepEqual(truncated.coverage, {
		retainedInput: 'truncated-prefix',
		evaluation: 'has-unavailable-rounds',
	});

	const { scan: completeScan } = await scanMarketLearningRounds(fakeRepository(1, []), {
		maxRounds: 1,
		throughRoundId: null,
	});
	const complete = buildMarketQualityReplayCliDocument(completeScan, {
		totals: { inputRounds: 1, evaluatedRounds: 1 },
	} as MarketQualityReplayResultV2);
	assert.deepEqual(complete.coverage, {
		retainedInput: 'complete-boundary',
		evaluation: 'complete',
	});
});

test('artifact and detached manifest are durably replaced with private modes and no temporary files', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'market-replay-'));
	try {
		const target = join(directory, 'result.json');
		const manifest = marketQualityReplayManifestPath(target);
		await writeReplayBundleDurably(target, '{"version":1}\n', '{"digest":"first"}\n');
		assert.equal(await readFile(target, 'utf8'), '{"version":1}\n');
		assert.equal(await readFile(manifest, 'utf8'), '{"digest":"first"}\n');
		assert.equal((await stat(target)).mode & 0o777, 0o600);
		assert.equal((await stat(manifest)).mode & 0o777, 0o600);
		assert.deepEqual((await readdir(directory)).sort(), ['result.json', 'result.json.manifest.json']);
		await writeReplayBundleDurably(target, '{"version":2}\n', '{"digest":"second"}\n');
		assert.equal(await readFile(target, 'utf8'), '{"version":2}\n');
		assert.equal(await readFile(manifest, 'utf8'), '{"digest":"second"}\n');
		assert.deepEqual((await readdir(directory)).sort(), ['result.json', 'result.json.manifest.json']);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});

test('bundle persistence installs the durable artifact before the candidate manifest', async () => {
	const events: string[] = [];
	const classify = (path: string) => path.includes('.manifest.json.') || path.endsWith('.manifest.json')
		? 'manifest' : 'artifact';
	await writeReplayBundleDurably('/tmp/replay-order.json', 'artifact', 'manifest', {
		writePrivateDurableTemporary: async (path) => { events.push(`write-${classify(path)}`); },
		rename: async (_existingPath, newPath) => { events.push(`rename-${classify(newPath)}`); },
		syncDirectory: async () => { events.push('sync-directory'); },
		unlinkTemporary: async (path) => { events.push(`cleanup-${classify(path)}`); },
	});
	assert.deepEqual(events, [
		'write-artifact',
		'write-manifest',
		'rename-artifact',
		'sync-directory',
		'rename-manifest',
		'sync-directory',
		'cleanup-artifact',
		'cleanup-manifest',
	]);
});

test('bundle persistence cleans both temporary names when manifest installation fails', async () => {
	const events: string[] = [];
	let renameCount = 0;
	await assert.rejects(() => writeReplayBundleDurably('/tmp/replay-failure.json', 'artifact', 'manifest', {
		writePrivateDurableTemporary: async () => { events.push('write'); },
		rename: async () => {
			renameCount += 1;
			events.push(`rename-${renameCount}`);
			if (renameCount === 2) throw new Error('manifest install failed');
		},
		syncDirectory: async () => { events.push('sync-directory'); },
		unlinkTemporary: async () => { events.push('cleanup'); },
	}), /manifest install failed/);
	assert.deepEqual(events, [
		'write', 'write', 'rename-1', 'sync-directory', 'rename-2', 'cleanup', 'cleanup',
	]);
});

test('overwriting an existing pair cannot be considered complete when the second manifest install fails', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'market-replay-overwrite-'));
	try {
		const target = join(directory, 'result.json');
		const manifestPath = marketQualityReplayManifestPath(target);
		const firstDocument = await executeMarketQualityReplaySnapshot(
			snapshotDatabaseHarness([]).database,
			{ maxRounds: 1, throughRoundId: null },
		);
		const firstArtifact = serializeMarketQualityReplayCliDocument(firstDocument);
		const firstManifest = serializeMarketQualityReplayArtifactManifest(
			buildMarketQualityReplayArtifactManifest(firstArtifact),
		);
		await writeReplayBundleDurably(target, firstArtifact, firstManifest);
		assert.doesNotThrow(() => verifyMarketQualityReplayArtifact(firstManifest, firstArtifact));

		const secondDocument = await executeMarketQualityReplaySnapshot(
			snapshotDatabaseHarness([]).database,
			{ maxRounds: 2, throughRoundId: null },
		);
		const secondArtifact = serializeMarketQualityReplayCliDocument(secondDocument);
		const secondManifest = serializeMarketQualityReplayArtifactManifest(
			buildMarketQualityReplayArtifactManifest(secondArtifact),
		);
		assert.notEqual(secondArtifact, firstArtifact);

		await assert.rejects(() => writeReplayBundleDurably(
			target,
			secondArtifact,
			secondManifest,
			{
				rename: async (existingPath, newPath) => {
					if (newPath === manifestPath) throw new Error('simulated manifest install failure');
					await renameFile(existingPath, newPath);
				},
			},
		), /simulated manifest install failure/);

		const installedArtifact = await readFile(target, 'utf8');
		const installedManifest = await readFile(manifestPath, 'utf8');
		assert.equal(installedArtifact, secondArtifact, 'the new artifact was already installed');
		assert.equal(installedManifest, firstManifest, 'the old manifest remains after the failed replacement');
		assert.throws(
			() => verifyMarketQualityReplayArtifact(installedManifest, installedArtifact),
			/does not match the supplied artifact bytes and critical fields/,
			'a manifest file merely being present must not be treated as successful completion',
		);
		assert.deepEqual((await readdir(directory)).sort(), ['result.json', 'result.json.manifest.json']);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
