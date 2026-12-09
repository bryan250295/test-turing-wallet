import assert from 'node:assert/strict';
import test from 'node:test';
import { MARKET_QUALITY_POLICY, MARKET_SOURCE_PROVENANCE_SCHEMA_VERSION, MARKET_SOURCE_SPECS } from '../../../shared/src/config/market';
import { Prisma, type MarketLearningRound } from '../../generated/prisma/client';
import type { PrismaService } from '../database/prisma.service';
import type { TbcMarketSnapshot } from './market.service';
import {
	MARKET_CALIBRATION_EVIDENCE_ROUND_LIMIT,
	MarketLearningRoundsRepository,
	marketLearningRoundPublic,
} from './market-rounds.repository';

function snapshot(generatedAt = '2026-12-01T12:00:15.000Z'): TbcMarketSnapshot {
	return {
		mode: 'websocket-aggregator',
		generatedAt,
		cacheSeconds: 20,
		fallbackPollSeconds: 20,
		sourceStaleSeconds: 90,
		qualityPolicy: MARKET_QUALITY_POLICY,
		strictEstimate: { status: 'available', tbcUsdt: 2.75, tbcUsd: 2.74725, reason: 'All sources accepted.' },
		indicativeEstimate: { tbcUsdt: 2.75, tbcUsd: 2.74725, coverageWeight: 1, reason: 'Complete coverage.' },
		sources: MARKET_SOURCE_SPECS.map((source) => ({
			key: source.key,
			venue: source.venue,
			pair: source.pair,
			role: source.role,
			weight: source.weight,
			status: 'available',
			bid: 2.74,
			ask: 2.76,
			midpoint: 2.75,
			observedAt: generatedAt,
			receivedAt: generatedAt,
			transport: 'websocket',
			streamState: 'live',
			error: null,
			quality: {
				accepted: true,
				spreadBps: 72.7,
				sourceAgeMs: 0,
				receiptLagMs: 0,
				observationSkewMs: 0,
				deviationFromMedianBps: 0,
				stablecoinPegDeviationBps: null,
				rejectionReasons: [],
			},
		})),
		disclaimer: 'Learning only.',
	};
}

function row(roundId: bigint, bucketStart: string): MarketLearningRound {
	return {
		roundId,
		pair: 'TBC/USD',
		bucketStart: new Date(bucketStart),
		generatedAt: new Date(Date.parse(bucketStart) + 15_000),
		recordedAt: new Date(Date.parse(bucketStart) + 16_000),
		schemaVersion: 'learning-round-v1',
		formulaVersion: 'weighted-midpoint-50-40-10-v1',
		qualityPolicyVersion: 'learning-v1',
		strictStatus: 'available',
		strictTbcUsdt: new Prisma.Decimal('2.750000000000'),
		strictTbcUsd: new Prisma.Decimal('2.747250000000'),
		indicativeTbcUsdt: new Prisma.Decimal('2.750000000000'),
		indicativeTbcUsd: new Prisma.Decimal('2.747250000000'),
		coverageWeight: new Prisma.Decimal('1.00000'),
		sourceCount: 5,
		acceptedSourceCount: 5,
		snapshot: JSON.parse(JSON.stringify(snapshot(new Date(Date.parse(bucketStart) + 15_000).toISOString()))) as Prisma.JsonObject,
	};
}

function repository(db: object) {
	return new MarketLearningRoundsRepository(db as PrismaService);
}

test('inserts a detached serialized snapshot through the fixed append function', async () => {
	let queryValues: unknown[] = [];
	const db = {
		$queryRaw: async (_strings: TemplateStringsArray, ...values: unknown[]) => {
			queryValues = values;
			return [{ inserted: true }];
		},
	};
	const value = snapshot();
	value.sources[0]!.provenance = {
		schemaVersion: MARKET_SOURCE_PROVENANCE_SCHEMA_VERSION,
		feedId: 'hyperliquid',
		upstreamSymbol: '@1059',
		endpoint: { protocol: 'wss', host: 'api.hyperliquid.xyz', disclosure: 'official' },
		timestampBasis: 'exchange-event',
		payloadAuthentication: 'none',
	};
	const inserted = await repository(db).insertSnapshot(new Date('2026-12-01T12:00:00.000Z'), value);
	assert.equal(inserted, true);
	assert.equal(queryValues[2], 'available');
	assert.equal(queryValues[8], 5);
	assert.equal(queryValues[9], 5);
	const storedSnapshot = JSON.parse(queryValues[10] as string) as Record<string, unknown>;
	assert.notEqual(storedSnapshot, value);
	const storedSources = storedSnapshot.sources as Array<Record<string, unknown>>;
	assert.equal('provenance' in storedSources[0]!, false, 'live-only provenance must not be repeated in learning-round JSONB');
	assert.ok(value.sources[0]!.provenance, 'persistence projection must not mutate the live snapshot');
	value.strictEstimate.tbcUsd = 99;
	assert.equal((storedSnapshot.strictEstimate as Record<string, unknown>).tbcUsd, 2.74725);
});

test('rejects an incomplete or duplicated v1 source catalog before persistence', async () => {
	let writes = 0;
	const db = { $queryRaw: async () => { writes += 1; return [{ inserted: true }]; } };
	const incomplete = snapshot();
	incomplete.sources.pop();
	await assert.rejects(
		repository(db).insertSnapshot(new Date('2026-12-01T12:00:00.000Z'), incomplete),
		/complete source catalog/,
	);
	const duplicated = snapshot();
	duplicated.sources[4] = { ...duplicated.sources[0] };
	await assert.rejects(
		repository(db).insertSnapshot(new Date('2026-12-01T12:00:00.000Z'), duplicated),
		/source identities must be unique/,
	);
	assert.equal(writes, 0);
});

test('reports a duplicate bucket as not inserted without rewriting it', async () => {
	const db = { $queryRaw: async () => [{ inserted: false }] };
	assert.equal(await repository(db).insertSnapshot(new Date('2026-12-01T12:00:00.000Z'), snapshot()), false);
});

test('records a suspended observation with null strict prices', async () => {
	let queryValues: unknown[] = [];
	const db = {
		$queryRaw: async (_strings: TemplateStringsArray, ...values: unknown[]) => {
			queryValues = values;
			return [{ inserted: true }];
		},
	};
	const value = snapshot();
	value.strictEstimate = { status: 'suspended', tbcUsdt: null, tbcUsd: null, reason: 'Source rejected.' };
	value.indicativeEstimate = { tbcUsdt: null, tbcUsd: null, coverageWeight: 0, reason: 'No accepted source.' };
	for (const source of value.sources) {
		source.status = 'unavailable';
		source.quality.accepted = false;
	}
	assert.equal(await repository(db).insertSnapshot(new Date('2026-12-01T12:00:00.000Z'), value), true);
	assert.equal(queryValues[2], 'suspended');
	assert.equal(queryValues[3], null);
	assert.equal(queryValues[4], null);
	assert.equal(queryValues[9], 0);
});

test('serializes BigInt IDs and Decimal prices into the exact public contract', () => {
	const result = marketLearningRoundPublic(row(9_007_199_254_740_993n, '2026-12-01T12:00:00.000Z'));
	assert.deepEqual(result, {
		schemaVersion: 'learning-round-v1',
		roundId: '9007199254740993',
		pair: 'TBC/USD',
		bucketStart: '2026-12-01T12:00:00.000Z',
		generatedAt: '2026-12-01T12:00:15.000Z',
		recordedAt: '2026-12-01T12:00:16.000Z',
		formulaVersion: 'weighted-midpoint-50-40-10-v1',
		qualityPolicyVersion: 'learning-v1',
		strict: { status: 'available', tbcUsd: '2.74725' },
		indicative: { tbcUsd: '2.74725', coverageWeight: 1 },
		sourceCount: 5,
		acceptedSourceCount: 5,
		signerKeyId: null,
		signature: null,
	});
});

test('serializes the smallest positive stored price without exponent notation', () => {
	const stored = row(2n, '2026-12-01T12:00:00.000Z');
	stored.strictTbcUsd = new Prisma.Decimal('0.000000000001');
	stored.indicativeTbcUsd = new Prisma.Decimal('0.000000000001');
	const result = marketLearningRoundPublic(stored);
	assert.equal(result.strict.tbcUsd, '0.000000000001');
	assert.equal(result.indicative.tbcUsd, '0.000000000001');
});

test('paginates newest-first using a strict BigInt before cursor', async () => {
	let findArguments: Record<string, unknown> | undefined;
	const rows = [
		row(10n, '2026-12-01T12:02:00.000Z'),
		row(9n, '2026-12-01T12:01:00.000Z'),
		row(8n, '2026-12-01T12:00:00.000Z'),
	];
	const db = {
		marketLearningRound: {
			findMany: async (value: Record<string, unknown>) => {
				findArguments = value;
				return rows;
			},
		},
	};
	const page = await repository(db).listPublic(2, 11n);
	assert.deepEqual(page.rounds.map((item) => item.roundId), ['10', '9']);
	assert.equal(page.nextCursor, '9');
	assert.deepEqual(findArguments!.orderBy, { roundId: 'desc' });
	assert.equal(findArguments!.take, 3);
	assert.deepEqual(findArguments!.where, { pair: 'TBC/USD', roundId: { lt: 11n } });
});

test('captures one eligible replay manifest and fails closed on a missing explicit boundary', async () => {
	let aggregateArguments: Record<string, unknown> | undefined;
	const db = {
		marketLearningRound: {
			aggregate: async (value: Record<string, unknown>) => {
				aggregateArguments = value;
				return { _min: { roundId: 7n }, _max: { roundId: 9n }, _count: { _all: 3 } };
			},
		},
	};
	const rounds = repository(db);
	assert.deepEqual(await rounds.captureReplayBoundary(9n), {
		firstRoundId: '7',
		throughRoundId: '9',
		eligibleRoundCountAtStart: 3,
	});
	assert.deepEqual(aggregateArguments, {
		where: {
			pair: 'TBC/USD',
			schemaVersion: 'learning-round-v1',
			formulaVersion: 'weighted-midpoint-50-40-10-v1',
			qualityPolicyVersion: 'learning-v1',
			roundId: { lte: 9n },
		},
		_min: { roundId: true },
		_max: { roundId: true },
		_count: { _all: true },
	});
	assert.deepEqual(await rounds.captureReplayBoundary(), {
		firstRoundId: '7',
		throughRoundId: '9',
		eligibleRoundCountAtStart: 3,
	});
	assert.deepEqual(aggregateArguments, {
		where: {
			pair: 'TBC/USD',
			schemaVersion: 'learning-round-v1',
			formulaVersion: 'weighted-midpoint-50-40-10-v1',
			qualityPolicyVersion: 'learning-v1',
		},
		_min: { roundId: true },
		_max: { roundId: true },
		_count: { _all: true },
	});
	await assert.rejects(() => rounds.captureReplayBoundary(10n), /missing, pruned or ineligible/);
});

test('captures an empty automatic replay manifest without inventing a boundary', async () => {
	const rounds = repository({
		marketLearningRound: {
			aggregate: async () => ({ _min: { roundId: null }, _max: { roundId: null }, _count: { _all: 0 } }),
		},
	});
	assert.deepEqual(await rounds.captureReplayBoundary(), {
		firstRoundId: null,
		throughRoundId: null,
		eligibleRoundCountAtStart: 0,
	});
	await assert.rejects(() => rounds.captureReplayBoundary(1n), /missing, pruned or ineligible/);
});

test('scans replay evidence oldest-first with fixed v1 identity filters, cursor and boundary', async () => {
	let findArguments: Record<string, unknown> | undefined;
	const rows = [
		row(7n, '2026-12-01T12:00:00.000Z'),
		row(8n, '2026-12-01T12:01:00.000Z'),
		row(9n, '2026-12-01T12:02:00.000Z'),
	];
	const db = {
		marketLearningRound: {
			findMany: async (value: Record<string, unknown>) => {
				findArguments = value;
				return rows;
			},
		},
	};
	const page = await repository(db).listReplayBatch({ limit: 2, afterRoundId: 6n, throughRoundId: 9n });
	assert.deepEqual(page.rounds.map((item) => item.roundId), ['7', '8']);
	assert.equal(page.nextCursor, '8');
	assert.equal(Object.isFrozen(page.rounds[0]?.snapshot), true);
	assert.deepEqual(findArguments!.orderBy, { roundId: 'asc' });
	assert.equal(findArguments!.take, 3);
	assert.deepEqual(findArguments!.where, {
		pair: 'TBC/USD',
		schemaVersion: 'learning-round-v1',
		formulaVersion: 'weighted-midpoint-50-40-10-v1',
		qualityPolicyVersion: 'learning-v1',
		roundId: { gt: 6n, lte: 9n },
	});
	assert.deepEqual(findArguments!.select, {
		roundId: true,
		bucketStart: true,
		generatedAt: true,
		snapshot: true,
	});
});

test('rejects unsafe replay batch limits and cursors before querying the database', async () => {
	let reads = 0;
	const rounds = repository({ marketLearningRound: { findMany: async () => { reads += 1; return []; } } });
	await assert.rejects(rounds.listReplayBatch({ limit: 0, throughRoundId: 1n }), /Replay batch limit/);
	await assert.rejects(rounds.listReplayBatch({ limit: 501, throughRoundId: 1n }), /Replay batch limit/);
	await assert.rejects(rounds.listReplayBatch({ limit: 1, afterRoundId: 0n, throughRoundId: 2n }), /Replay cursor/);
	await assert.rejects(rounds.listReplayBatch({ limit: 1, throughRoundId: 0n }), /Replay boundary/);
	await assert.rejects(rounds.listReplayBatch({ limit: 1, afterRoundId: 2n, throughRoundId: 2n }), /below/);
	assert.equal(reads, 0);
});

test('reads one bounded recent calibration window and returns it oldest-first', async () => {
	let findArguments: Record<string, unknown> | undefined;
	const newest = row(9n, '2026-12-01T12:02:00.000Z');
	const older = row(8n, '2026-12-01T12:01:00.000Z');
	const rounds = repository({
		marketLearningRound: {
			findMany: async (value: Record<string, unknown>) => {
				findArguments = value;
				return [newest, older];
			},
		},
	});
	const result = await rounds.listRecentCalibrationRounds(2);
	assert.deepEqual(result.map((item) => item.roundId), ['8', '9']);
	assert.equal(Object.isFrozen(result[0]?.snapshot), true);
	assert.deepEqual(findArguments, {
		where: {
			pair: 'TBC/USD',
			schemaVersion: 'learning-round-v1',
			formulaVersion: 'weighted-midpoint-50-40-10-v1',
			qualityPolicyVersion: 'learning-v1',
		},
		orderBy: { roundId: 'desc' },
		take: 2,
		select: {
			roundId: true,
			bucketStart: true,
			generatedAt: true,
			snapshot: true,
		},
	});
});

test('rejects calibration windows outside the fixed public bound before querying', async () => {
	let reads = 0;
	const rounds = repository({
		marketLearningRound: { findMany: async () => { reads += 1; return []; } },
	});
	await assert.rejects(rounds.listRecentCalibrationRounds(0), /Calibration evidence limit/);
	await assert.rejects(
		rounds.listRecentCalibrationRounds(MARKET_CALIBRATION_EVIDENCE_ROUND_LIMIT + 1),
		/Calibration evidence limit/,
	);
	assert.equal(reads, 0);
});

test('finds a public round and invokes only the fixed database prune function', async () => {
	let pruneSql = '';
	const expected = row(7n, '2026-12-01T12:00:00.000Z');
	const db = {
		marketLearningRound: {
			findFirst: async () => expected,
		},
		$queryRaw: async (strings: TemplateStringsArray) => {
			pruneSql = strings.join('');
			return [{ removed: 4 }];
		},
	};
	const rounds = repository(db);
	const detail = await rounds.findPublic(7n);
	assert.equal(detail?.roundId, '7');
	assert.equal(detail?.snapshot.mode, 'websocket-aggregator');
	assert.equal(Object.isFrozen(detail?.snapshot), true);
	assert.equal(await rounds.pruneExpired(), 4);
	assert.match(pruneSql, /^SELECT public\.prune_market_learning_rounds\(\) AS "removed"$/);
});
