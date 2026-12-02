import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { MarketLearningRoundReplayRecord } from '../src/market/market-rounds.repository';
import type { MarketQualityReplayResultV2 } from '../src/market/market-quality-replay-v2';
import {
	DEFAULT_MARKET_QUALITY_REPLAY_MAX_ROUNDS,
	buildMarketQualityReplayCliDocument,
	parseMarketQualityReplayCliArgs,
	scanMarketLearningRounds,
	serializeMarketQualityReplayCliDocument,
	writeReplayOutputAtomically,
} from './replay-market-quality-v2';

test('replay CLI accepts only bounded documented arguments', () => {
	assert.deepEqual(parseMarketQualityReplayCliArgs([]), {
		maxRounds: DEFAULT_MARKET_QUALITY_REPLAY_MAX_ROUNDS,
		outputPath: null,
	});
	assert.deepEqual(parseMarketQualityReplayCliArgs(['--output=result.json', '--max-rounds', '501']), {
		maxRounds: 501,
		outputPath: 'result.json',
	});
	for (const args of [
		['rounds.json'], ['--unknown'], ['--max-rounds'], ['--max-rounds', '0'],
		['--max-rounds=01'], ['--max-rounds=43201'], ['--max-rounds=1', '--max-rounds=2'],
		['--output'], ['--output='], ['--output', ' bad.json'], ['--output=a', '--output=b'],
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

function fakeRepository(total: number, calls: Array<{ limit: number; cursor: bigint | undefined }>) {
	return {
		async listReplayBatch(limit: number, afterRoundId?: bigint) {
			calls.push({ limit, cursor: afterRoundId });
			const start = Number(afterRoundId ?? 0n) + 1;
			const available = Math.max(0, total - start + 1);
			const count = Math.min(limit, available);
			const rounds = Array.from({ length: count }, (_, index) => replayRecord(start + index));
			return {
				rounds,
				nextCursor: available > limit ? rounds.at(-1)!.roundId : null,
			};
		},
	};
}

test('replay scan uses ascending bounded batches and reports truncation', async () => {
	const calls: Array<{ limit: number; cursor: bigint | undefined }> = [];
	const result = await scanMarketLearningRounds(fakeRepository(503, calls), 501);
	assert.deepEqual(calls, [
		{ limit: 500, cursor: undefined },
		{ limit: 1, cursor: 500n },
	]);
	assert.equal(result.rounds.length, 501);
	assert.deepEqual(result.scan, {
		source: {
			storage: 'market_learning_rounds',
			pair: 'TBC/USD',
			snapshotSchemaVersion: 'learning-round-v1',
			formulaVersion: 'weighted-midpoint-50-40-10-v1',
			qualityPolicyVersion: 'learning-v1',
		},
		order: 'roundId-ascending',
		consistency: 'best-effort-live-read',
		deterministicScope: 'fixed-input-only',
		batchLimit: 500,
		maxRounds: 501,
		scannedRounds: 501,
		firstRoundId: '1',
		lastRoundId: '501',
		truncated: true,
	});
});

test('replay scan rejects row/snapshot time drift and out-of-bucket evidence', async () => {
	const mismatch = replayRecord(1);
	mismatch.snapshot = { generatedAt: '2026-12-01T00:00:02.000Z' } as MarketLearningRoundReplayRecord['snapshot'];
	const outside = replayRecord(2);
	outside.generatedAt = '2026-12-01T00:01:00.000Z';
	outside.snapshot = { generatedAt: outside.generatedAt } as MarketLearningRoundReplayRecord['snapshot'];
	for (const round of [mismatch, outside]) {
		await assert.rejects(() => scanMarketLearningRounds({
			async listReplayBatch() { return { rounds: [round], nextCursor: null }; },
		}, 1));
	}
});

test('replay scan marks a fully consumed history as complete', async () => {
	const calls: Array<{ limit: number; cursor: bigint | undefined }> = [];
	const result = await scanMarketLearningRounds(fakeRepository(503, calls), 503);
	assert.equal(result.scan.scannedRounds, 503);
	assert.equal(result.scan.truncated, false);
	assert.deepEqual(calls, [
		{ limit: 500, cursor: undefined },
		{ limit: 3, cursor: 500n },
	]);
});

test('CLI document states replay-only activation boundaries and serializes deterministically', () => {
	const scan = {
		source: {
			storage: 'market_learning_rounds' as const,
			pair: 'TBC/USD' as const,
			snapshotSchemaVersion: 'learning-round-v1' as const,
			formulaVersion: 'weighted-midpoint-50-40-10-v1' as const,
			qualityPolicyVersion: 'learning-v1' as const,
		},
		order: 'roundId-ascending' as const,
		consistency: 'best-effort-live-read' as const,
		deterministicScope: 'fixed-input-only' as const,
		batchLimit: 500 as const,
		maxRounds: 10,
		scannedRounds: 0,
		firstRoundId: null,
		lastRoundId: null,
		truncated: false,
	};
	const replay = { totals: { inputRounds: 0 } } as MarketQualityReplayResultV2;
	const document = buildMarketQualityReplayCliDocument(scan, replay);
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

test('output file is replaced atomically without leaving a temporary file', async () => {
	const directory = await mkdtemp(join(tmpdir(), 'market-replay-'));
	try {
		const target = join(directory, 'result.json');
		await writeReplayOutputAtomically(target, '{"version":1}\n');
		assert.equal(await readFile(target, 'utf8'), '{"version":1}\n');
		assert.deepEqual(await readdir(directory), ['result.json']);
		await writeReplayOutputAtomically(target, '{"version":2}\n');
		assert.equal(await readFile(target, 'utf8'), '{"version":2}\n');
		assert.deepEqual(await readdir(directory), ['result.json']);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
