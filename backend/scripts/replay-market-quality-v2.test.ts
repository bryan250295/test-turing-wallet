import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type {
	MarketLearningRoundReplayBatchRequest,
	MarketLearningRoundReplayRecord,
} from '../src/market/market-rounds.repository';
import type { MarketQualityReplayResultV2 } from '../src/market/market-quality-replay-v2';
import {
	DEFAULT_MARKET_QUALITY_REPLAY_MAX_ROUNDS,
	MAX_POSTGRES_BIGINT,
	buildMarketQualityReplayCliDocument,
	fingerprintMarketLearningRounds,
	parseMarketQualityReplayCliArgs,
	scanMarketLearningRounds,
	serializeMarketQualityReplayCliDocument,
	writeReplayOutputAtomically,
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

test('output file is replaced atomically with private mode and no temporary file', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'market-replay-'));
	try {
		const target = join(directory, 'result.json');
		await writeReplayOutputAtomically(target, '{"version":1}\n');
		assert.equal(await readFile(target, 'utf8'), '{"version":1}\n');
		assert.equal((await stat(target)).mode & 0o777, 0o600);
		assert.deepEqual(await readdir(directory), ['result.json']);
		await writeReplayOutputAtomically(target, '{"version":2}\n');
		assert.equal(await readFile(target, 'utf8'), '{"version":2}\n');
		assert.deepEqual(await readdir(directory), ['result.json']);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
