import { Inject, Injectable } from '@nestjs/common';
import { MARKET_LEARNING_ROUND_POLICY, MARKET_QUALITY_POLICY, MARKET_SOURCE_SPECS } from '../../../shared/src/config/market';
import { Prisma, type MarketLearningRound } from '../../generated/prisma/client';
import { PrismaService } from '../database/prisma.service';
import type { TbcMarketSnapshot } from './market.service';

export interface MarketLearningRoundSummary {
	schemaVersion: typeof MARKET_LEARNING_ROUND_POLICY.schemaVersion;
	roundId: string;
	pair: typeof MARKET_LEARNING_ROUND_POLICY.pair;
	bucketStart: string;
	generatedAt: string;
	recordedAt: string;
	formulaVersion: string;
	qualityPolicyVersion: string;
	strict: {
		status: 'available' | 'suspended';
		tbcUsd: string | null;
	};
	indicative: {
		tbcUsd: string | null;
		coverageWeight: number;
	};
	sourceCount: number;
	acceptedSourceCount: number;
	signerKeyId: null;
	signature: null;
}

export interface MarketLearningRoundDetail extends MarketLearningRoundSummary {
	snapshot: TbcMarketSnapshot;
}

export interface MarketLearningRoundPage {
	rounds: MarketLearningRoundSummary[];
	nextCursor: string | null;
}

export interface MarketLearningRoundReplayRecord {
	roundId: string;
	bucketStart: string;
	generatedAt: string;
	snapshot: TbcMarketSnapshot;
}

export interface MarketLearningRoundReplayPage {
	rounds: MarketLearningRoundReplayRecord[];
	nextCursor: string | null;
}

export interface MarketLearningRoundReplayBoundary {
	firstRoundId: string | null;
	throughRoundId: string | null;
	eligibleRoundCountAtStart: number;
}

export interface MarketLearningRoundReplayBatchRequest {
	limit?: number;
	afterRoundId?: bigint;
	throughRoundId: bigint;
}

export const MARKET_LEARNING_REPLAY_BATCH_LIMIT = 500;
export const MARKET_CALIBRATION_EVIDENCE_ROUND_LIMIT = 1_440;

const replayIdentityWhere = (): Prisma.MarketLearningRoundWhereInput => ({
	pair: MARKET_LEARNING_ROUND_POLICY.pair,
	schemaVersion: MARKET_LEARNING_ROUND_POLICY.schemaVersion,
	formulaVersion: MARKET_LEARNING_ROUND_POLICY.formulaVersion,
	qualityPolicyVersion: MARKET_QUALITY_POLICY.version,
});

function decimalText(value: MarketLearningRound['strictTbcUsd']) {
	if (value === null) return null;
	// Prisma Decimal switches to exponent notation for small legal DECIMAL
	// values, while the public contract deliberately uses plain decimal text.
	return value.toFixed(12).replace(/0+$/, '').replace(/\.$/, '');
}

function strictStatus(value: string): 'available' | 'suspended' {
	if (value === 'available' || value === 'suspended') return value;
	throw new Error('Stored learning round has an invalid strict status.');
}

export function marketLearningRoundPublic(row: MarketLearningRound): MarketLearningRoundSummary {
	if (row.schemaVersion !== MARKET_LEARNING_ROUND_POLICY.schemaVersion || row.pair !== MARKET_LEARNING_ROUND_POLICY.pair) {
		throw new Error('Stored learning round uses an unsupported public schema.');
	}
	return {
		schemaVersion: MARKET_LEARNING_ROUND_POLICY.schemaVersion,
		roundId: row.roundId.toString(),
		pair: MARKET_LEARNING_ROUND_POLICY.pair,
		bucketStart: row.bucketStart.toISOString(),
		generatedAt: row.generatedAt.toISOString(),
		recordedAt: row.recordedAt.toISOString(),
		formulaVersion: row.formulaVersion,
		qualityPolicyVersion: row.qualityPolicyVersion,
		strict: {
			status: strictStatus(row.strictStatus),
			tbcUsd: decimalText(row.strictTbcUsd),
		},
		indicative: {
			tbcUsd: decimalText(row.indicativeTbcUsd),
			coverageWeight: row.coverageWeight.toNumber(),
		},
		sourceCount: row.sourceCount,
		acceptedSourceCount: row.acceptedSourceCount,
		signerKeyId: null,
		signature: null,
	};
}

function deepFreeze(value: unknown): void {
	if (!value || typeof value !== 'object' || Object.isFrozen(value)) return;
	Object.freeze(value);
	for (const nested of Object.values(value)) deepFreeze(nested);
}

function frozenSnapshot(snapshot: TbcMarketSnapshot): Prisma.InputJsonValue {
	const copy = JSON.parse(JSON.stringify(snapshot)) as Prisma.InputJsonObject;
	// Source provenance is useful for inspecting the current live adapter, but it
	// is static/repetitive metadata and must not increase every one-minute JSONB
	// learning round. Historical timing and quality evidence remains unchanged.
	const sources = Array.isArray(copy.sources) ? copy.sources : [];
	for (const source of sources) {
		if (source && typeof source === 'object' && !Array.isArray(source)) delete source.provenance;
	}
	deepFreeze(copy);
	return copy;
}

function frozenStoredSnapshot(snapshot: Prisma.JsonValue): TbcMarketSnapshot {
	const copy = JSON.parse(JSON.stringify(snapshot)) as TbcMarketSnapshot;
	if (!copy || typeof copy !== 'object' || copy.mode !== 'websocket-aggregator' || !Array.isArray(copy.sources)) {
		throw new Error('Stored learning round snapshot is invalid.');
	}
	deepFreeze(copy);
	return copy;
}

function positiveDate(value: string, label: string) {
	const date = new Date(value);
	if (!Number.isFinite(date.getTime())) throw new Error(`${label} is invalid.`);
	return date;
}

function validateBucket(bucketStart: Date, generatedAt: Date) {
	const bucketMs = bucketStart.getTime();
	if (!Number.isFinite(bucketMs) || bucketMs % MARKET_LEARNING_ROUND_POLICY.cadenceMs !== 0) {
		throw new Error('Learning round bucket must be aligned to the capture cadence.');
	}
	const generatedMs = generatedAt.getTime();
	if (generatedMs < bucketMs || generatedMs >= bucketMs + MARKET_LEARNING_ROUND_POLICY.cadenceMs) {
		throw new Error('Learning round generation time must fall inside its bucket.');
	}
}

function validateSourceCatalog(snapshot: TbcMarketSnapshot) {
	if (snapshot.sources.length !== MARKET_SOURCE_SPECS.length) {
		throw new Error('Learning round must contain the complete source catalog.');
	}
	const sources = new Map(snapshot.sources.map((source) => [source.key, source]));
	if (sources.size !== MARKET_SOURCE_SPECS.length) throw new Error('Learning round source identities must be unique.');
	for (const expected of MARKET_SOURCE_SPECS) {
		const source = sources.get(expected.key);
		if (!source || source.venue !== expected.venue || source.pair !== expected.pair
			|| source.role !== expected.role || source.weight !== expected.weight) {
			throw new Error(`Learning round source ${expected.key} does not match the v1 catalog.`);
		}
	}
}

@Injectable()
export class MarketLearningRoundsRepository {
	constructor(
		@Inject(PrismaService)
		private readonly db: Pick<Prisma.TransactionClient, 'marketLearningRound' | '$queryRaw'>,
	) {}

	async insertSnapshot(bucketStart: Date, snapshot: TbcMarketSnapshot) {
		const generatedAt = positiveDate(snapshot.generatedAt, 'Learning round generation time');
		validateBucket(bucketStart, generatedAt);
		validateSourceCatalog(snapshot);
		const sourceCount = snapshot.sources.length;
		const acceptedSourceCount = snapshot.sources.filter((source) => source.status === 'available' && source.quality.accepted).length;
		if (sourceCount < 1 || acceptedSourceCount > sourceCount) throw new Error('Learning round source counts are invalid.');
		const archivedSnapshot = frozenSnapshot(snapshot);
		const result = await this.db.$queryRaw<Array<{ inserted: boolean }>>`
			SELECT public.insert_market_learning_round(
				${bucketStart}::timestamptz,
				${generatedAt}::timestamptz,
				${snapshot.strictEstimate.status}::text,
				${snapshot.strictEstimate.tbcUsdt}::numeric,
				${snapshot.strictEstimate.tbcUsd}::numeric,
				${snapshot.indicativeEstimate.tbcUsdt}::numeric,
				${snapshot.indicativeEstimate.tbcUsd}::numeric,
				${snapshot.indicativeEstimate.coverageWeight}::numeric,
				${sourceCount}::smallint,
				${acceptedSourceCount}::smallint,
				${JSON.stringify(archivedSnapshot)}::jsonb
			) AS "inserted"
		`;
		return result[0]?.inserted === true;
	}

	async listPublic(limit: number, before?: bigint): Promise<MarketLearningRoundPage> {
		if (!Number.isSafeInteger(limit) || limit < 1 || limit > MARKET_LEARNING_ROUND_POLICY.maxPageLimit) {
			throw new RangeError(`Learning round page limit must be between 1 and ${MARKET_LEARNING_ROUND_POLICY.maxPageLimit}.`);
		}
		if (before !== undefined && before < 1n) throw new RangeError('Learning round cursor must be positive.');
		const rows = await this.db.marketLearningRound.findMany({
			where: {
				pair: MARKET_LEARNING_ROUND_POLICY.pair,
				...(before === undefined ? {} : { roundId: { lt: before } }),
			},
			orderBy: { roundId: 'desc' },
			take: limit + 1,
		});
		const page = rows.slice(0, limit);
		return {
			rounds: page.map(marketLearningRoundPublic),
			nextCursor: rows.length > limit ? page.at(-1)!.roundId.toString() : null,
		};
	}

	async findPublic(roundId: bigint): Promise<MarketLearningRoundDetail | null> {
		if (roundId < 1n) throw new RangeError('Learning round ID must be positive.');
		const row = await this.db.marketLearningRound.findFirst({
			where: { roundId, pair: MARKET_LEARNING_ROUND_POLICY.pair },
		});
		return row ? { ...marketLearningRoundPublic(row), snapshot: frozenStoredSnapshot(row.snapshot) } : null;
	}

	/**
	 * Capture the retained v1 replay endpoints and count in one read statement. The
	 * returned maximum becomes the inclusive bound for every later page, excluding
	 * round IDs above it. Transaction isolation is owned by the caller: the replay
	 * CLI supplies one read-only REPEATABLE READ transaction, while direct callers
	 * receive only this statement-level manifest. This internal read is not exposed
	 * by the controller.
	 */
	async captureReplayBoundary(requestedThroughRoundId?: bigint): Promise<MarketLearningRoundReplayBoundary> {
		if (requestedThroughRoundId !== undefined && requestedThroughRoundId < 1n) {
			throw new RangeError('Replay boundary must be positive.');
		}
		const aggregate = await this.db.marketLearningRound.aggregate({
			where: {
				...replayIdentityWhere(),
				...(requestedThroughRoundId === undefined ? {} : { roundId: { lte: requestedThroughRoundId } }),
			},
			_min: { roundId: true },
			_max: { roundId: true },
			_count: { _all: true },
		});
		const firstRoundId = aggregate._min.roundId;
		const throughRoundId = aggregate._max.roundId;
		const eligibleRoundCountAtStart = aggregate._count._all;
		if (!Number.isSafeInteger(eligibleRoundCountAtStart) || eligibleRoundCountAtStart < 0) {
			throw new Error('Replay boundary returned an invalid eligible round count.');
		}
		if (requestedThroughRoundId !== undefined && throughRoundId !== requestedThroughRoundId) {
			throw new Error('Requested replay boundary is missing, pruned or ineligible.');
		}
		if ((eligibleRoundCountAtStart === 0) !== (firstRoundId === null && throughRoundId === null)) {
			throw new Error('Replay boundary aggregate is internally inconsistent.');
		}
		return {
			firstRoundId: firstRoundId?.toString() ?? null,
			throughRoundId: throughRoundId?.toString() ?? null,
			eligibleRoundCountAtStart,
		};
	}

	async listReplayBatch(
		request: MarketLearningRoundReplayBatchRequest,
	): Promise<MarketLearningRoundReplayPage> {
		const limit = request.limit ?? MARKET_LEARNING_REPLAY_BATCH_LIMIT;
		const { afterRoundId, throughRoundId } = request;
		if (!Number.isSafeInteger(limit) || limit < 1 || limit > MARKET_LEARNING_REPLAY_BATCH_LIMIT) {
			throw new RangeError(`Replay batch limit must be between 1 and ${MARKET_LEARNING_REPLAY_BATCH_LIMIT}.`);
		}
		if (afterRoundId !== undefined && afterRoundId < 1n) throw new RangeError('Replay cursor must be positive.');
		if (throughRoundId < 1n) throw new RangeError('Replay boundary must be positive.');
		if (afterRoundId !== undefined && afterRoundId >= throughRoundId) {
			throw new RangeError('Replay cursor must be below the inclusive boundary.');
		}
		const rows = await this.db.marketLearningRound.findMany({
			where: {
				...replayIdentityWhere(),
				roundId: {
					...(afterRoundId === undefined ? {} : { gt: afterRoundId }),
					lte: throughRoundId,
				},
			},
			orderBy: { roundId: 'asc' },
			take: limit + 1,
			select: {
				roundId: true,
				bucketStart: true,
				generatedAt: true,
				snapshot: true,
			},
		});
		const page = rows.slice(0, limit);
		return {
			rounds: page.map((row) => ({
				roundId: row.roundId.toString(),
				bucketStart: row.bucketStart.toISOString(),
				generatedAt: row.generatedAt.toISOString(),
				snapshot: frozenStoredSnapshot(row.snapshot),
			})),
			nextCursor: rows.length > limit ? page.at(-1)!.roundId.toString() : null,
		};
	}

	/**
	 * Read one bounded, recent window for the public descriptive calibration
	 * evidence panel. This is deliberately separate from the full replay scan:
	 * the HTTP path must never expand to the complete retained history by
	 * accident. Rows are returned oldest-first for deterministic replay.
	 */
	async listRecentCalibrationRounds(
		limit = MARKET_CALIBRATION_EVIDENCE_ROUND_LIMIT,
	): Promise<MarketLearningRoundReplayRecord[]> {
		if (!Number.isSafeInteger(limit) || limit < 1 || limit > MARKET_CALIBRATION_EVIDENCE_ROUND_LIMIT) {
			throw new RangeError(
				`Calibration evidence limit must be between 1 and ${MARKET_CALIBRATION_EVIDENCE_ROUND_LIMIT}.`,
			);
		}
		const rows = await this.db.marketLearningRound.findMany({
			where: replayIdentityWhere(),
			orderBy: { roundId: 'desc' },
			take: limit,
			select: {
				roundId: true,
				bucketStart: true,
				generatedAt: true,
				snapshot: true,
			},
		});
		return rows.reverse().map((row) => ({
			roundId: row.roundId.toString(),
			bucketStart: row.bucketStart.toISOString(),
			generatedAt: row.generatedAt.toISOString(),
			snapshot: frozenStoredSnapshot(row.snapshot),
		}));
	}

	async pruneExpired() {
		const rows = await this.db.$queryRaw<Array<{ removed: number }>>`SELECT public.prune_market_learning_rounds() AS "removed"`;
		return rows[0]?.removed ?? 0;
	}
}
