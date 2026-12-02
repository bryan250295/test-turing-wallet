import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { MARKET_LEARNING_ROUND_POLICY } from '../../../shared/src/config/market';
import { MarketService } from './market.service';
import { MarketLearningRoundsRepository } from './market-rounds.repository';

const DAILY_PRUNE_MS = 24 * 60 * 60 * 1_000;

export type MarketRoundTimerHandle = object | number;

export interface MarketRoundRuntime {
	now(): number;
	setTimeout(callback: () => void, delayMs: number): MarketRoundTimerHandle;
	clearTimeout(handle: MarketRoundTimerHandle): void;
}

export const MARKET_ROUND_RUNTIME = Symbol('MARKET_ROUND_RUNTIME');

const SYSTEM_RUNTIME: MarketRoundRuntime = {
	now: () => Date.now(),
	setTimeout: (callback, delayMs) => {
		const handle = setTimeout(callback, delayMs);
		handle.unref();
		return handle;
	},
	clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

function alignedStart(timestamp: number, cadenceMs: number) {
	return Math.floor(timestamp / cadenceMs) * cadenceMs;
}

function delayToNextBoundary(timestamp: number, cadenceMs: number) {
	return cadenceMs - (timestamp % cadenceMs);
}

function errorMessage(cause: unknown) {
	return cause instanceof Error ? cause.message : 'Unknown learning round recorder error.';
}

@Injectable()
export class MarketRoundRecorderService implements OnModuleInit, OnModuleDestroy {
	private readonly logger = new Logger(MarketRoundRecorderService.name);
	private readonly runtime: MarketRoundRuntime;
	private captureTimer: MarketRoundTimerHandle | undefined;
	private pruneTimer: MarketRoundTimerHandle | undefined;
	private captureInFlight = false;
	private lastAttemptedBucketMs: number | undefined;
	private destroyed = false;

	constructor(
		@Inject(MarketService) private readonly market: MarketService,
		@Inject(MarketLearningRoundsRepository) private readonly rounds: MarketLearningRoundsRepository,
		@Optional() @Inject(MARKET_ROUND_RUNTIME) runtime?: MarketRoundRuntime,
	) {
		this.runtime = runtime ?? SYSTEM_RUNTIME;
	}

	onModuleInit() {
		void this.captureCycle();
		void this.pruneCycle();
	}

	onModuleDestroy() {
		this.destroyed = true;
		if (this.captureTimer !== undefined) this.runtime.clearTimeout(this.captureTimer);
		if (this.pruneTimer !== undefined) this.runtime.clearTimeout(this.pruneTimer);
		this.captureTimer = undefined;
		this.pruneTimer = undefined;
	}

	async captureCurrentBucket() {
		if (this.destroyed || this.captureInFlight) return false;
		const requestedBucketMs = alignedStart(this.runtime.now(), MARKET_LEARNING_ROUND_POLICY.cadenceMs);
		if (this.lastAttemptedBucketMs !== undefined && requestedBucketMs <= this.lastAttemptedBucketMs) return false;
		this.lastAttemptedBucketMs = requestedBucketMs;
		this.captureInFlight = true;
		try {
			const snapshot = await this.market.getTbcUsd();
			const generatedAtMs = Date.parse(snapshot.generatedAt);
			if (!Number.isFinite(generatedAtMs)) throw new Error('Market snapshot generation time is invalid.');
			const generatedBucketMs = alignedStart(generatedAtMs, MARKET_LEARNING_ROUND_POLICY.cadenceMs);
			this.lastAttemptedBucketMs = Math.max(this.lastAttemptedBucketMs, generatedBucketMs);
			return await this.rounds.insertSnapshot(new Date(generatedBucketMs), snapshot);
		} catch (cause) {
			this.logger.warn(`Learning round capture failed open; the next aligned bucket remains scheduled: ${errorMessage(cause)}`);
			return false;
		} finally {
			this.captureInFlight = false;
		}
	}

	private async captureCycle() {
		await this.captureCurrentBucket();
		if (this.destroyed) return;
		const delayMs = delayToNextBoundary(this.runtime.now(), MARKET_LEARNING_ROUND_POLICY.cadenceMs);
		this.captureTimer = this.runtime.setTimeout(() => {
			this.captureTimer = undefined;
			void this.captureCycle();
		}, delayMs);
	}

	private async pruneCycle() {
		try {
			await this.rounds.pruneExpired();
		} catch (cause) {
			this.logger.warn(`Learning round retention prune failed open; no early retry will run: ${errorMessage(cause)}`);
		}
		if (this.destroyed) return;
		const delayMs = delayToNextBoundary(this.runtime.now(), DAILY_PRUNE_MS);
		this.pruneTimer = this.runtime.setTimeout(() => {
			this.pruneTimer = undefined;
			void this.pruneCycle();
		}, delayMs);
	}
}
