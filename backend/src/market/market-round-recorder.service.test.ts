import assert from 'node:assert/strict';
import test from 'node:test';
import { MARKET_QUALITY_POLICY } from '../../../shared/src/config/market';
import type { TbcMarketSnapshot, MarketService } from './market.service';
import type { MarketLearningRoundsRepository } from './market-rounds.repository';
import {
	MarketRoundRecorderService,
	type MarketRoundRuntime,
	type MarketRoundTimerHandle,
} from './market-round-recorder.service';

interface ScheduledTimer {
	dueAt: number;
	callback: () => void;
}

class FakeRuntime implements MarketRoundRuntime {
	private nextId = 1;
	private readonly timers = new Map<number, ScheduledTimer>();
	constructor(private timestamp: number) {}
	now() { return this.timestamp; }
	setTimeout(callback: () => void, delayMs: number) {
		const id = this.nextId++;
		this.timers.set(id, { dueAt: this.timestamp + delayMs, callback });
		return id;
	}
	clearTimeout(handle: MarketRoundTimerHandle) {
		this.timers.delete(handle as number);
	}
	advanceBy(delayMs: number) {
		this.advanceTo(this.timestamp + delayMs);
	}
	advanceTo(target: number) {
		while (true) {
			const due = [...this.timers.entries()]
				.filter(([, timer]) => timer.dueAt <= target)
				.sort((left, right) => left[1].dueAt - right[1].dueAt || left[0] - right[0])[0];
			if (!due) break;
			this.timestamp = due[1].dueAt;
			this.timers.delete(due[0]);
			due[1].callback();
		}
		this.timestamp = target;
	}
	activeTimerCount() { return this.timers.size; }
}

class FakeRounds {
	readonly inserts: Array<{ bucketStart: Date; snapshot: TbcMarketSnapshot }> = [];
	pruneCalls = 0;
	insertFailure: Error | undefined;
	insertResult = true;
	async insertSnapshot(bucketStart: Date, value: TbcMarketSnapshot) {
		this.inserts.push({ bucketStart, snapshot: value });
		if (this.insertFailure) {
			const failure = this.insertFailure;
			this.insertFailure = undefined;
			throw failure;
		}
		return this.insertResult;
	}
	async pruneExpired() {
		this.pruneCalls += 1;
		return 0;
	}
}

function snapshot(generatedAt: string, status: 'available' | 'suspended' = 'available'): TbcMarketSnapshot {
	const available = status === 'available';
	return {
		mode: 'websocket-aggregator',
		generatedAt,
		cacheSeconds: 20,
		fallbackPollSeconds: 20,
		sourceStaleSeconds: 90,
		qualityPolicy: MARKET_QUALITY_POLICY,
		strictEstimate: {
			status,
			tbcUsdt: available ? 2.75 : null,
			tbcUsd: available ? 2.74725 : null,
			reason: available ? 'All sources accepted.' : 'One source was rejected.',
		},
		indicativeEstimate: {
			tbcUsdt: 2.75,
			tbcUsd: 2.74725,
			coverageWeight: available ? 1 : 0.9,
			reason: available ? 'Complete coverage.' : 'Partial coverage.',
		},
		sources: [],
		disclaimer: 'Learning only.',
	};
}

function recorder(
	runtime: FakeRuntime,
	rounds: FakeRounds,
	getSnapshot: () => Promise<TbcMarketSnapshot>,
) {
	const market = { getTbcUsd: getSnapshot } as MarketService;
	const service = new MarketRoundRecorderService(
		market,
		rounds as unknown as MarketLearningRoundsRepository,
		runtime,
	);
	(service as unknown as { logger: { warn(message: string): void } }).logger = { warn: () => undefined };
	return service;
}

async function flushAsync() {
	for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

test('captures immediately, aligns to UTC minute boundaries and deduplicates the same bucket', async () => {
	const runtime = new FakeRuntime(Date.parse('2026-12-01T12:00:10.000Z'));
	const rounds = new FakeRounds();
	let marketCalls = 0;
	const service = recorder(runtime, rounds, async () => {
		marketCalls += 1;
		return snapshot(new Date(runtime.now()).toISOString());
	});
	service.onModuleInit();
	await flushAsync();
	assert.equal(rounds.inserts.length, 1);
	assert.equal(rounds.inserts[0].bucketStart.toISOString(), '2026-12-01T12:00:00.000Z');
	assert.equal(await service.captureCurrentBucket(), false);
	assert.equal(marketCalls, 1);
	runtime.advanceBy(49_999);
	await flushAsync();
	assert.equal(rounds.inserts.length, 1);
	runtime.advanceBy(1);
	await flushAsync();
	assert.equal(rounds.inserts.length, 2);
	assert.equal(rounds.inserts[1].bucketStart.toISOString(), '2026-12-01T12:01:00.000Z');
	service.onModuleDestroy();
});

test('persists a suspended strict estimate instead of dropping the evidence', async () => {
	const runtime = new FakeRuntime(Date.parse('2026-12-01T12:00:20.000Z'));
	const rounds = new FakeRounds();
	const service = recorder(runtime, rounds, async () => snapshot(new Date(runtime.now()).toISOString(), 'suspended'));
	assert.equal(await service.captureCurrentBucket(), true);
	assert.equal(rounds.inserts[0].snapshot.strictEstimate.status, 'suspended');
	assert.equal(rounds.inserts[0].snapshot.strictEstimate.tbcUsd, null);
	service.onModuleDestroy();
});

test('allows only one capture in flight', async () => {
	const runtime = new FakeRuntime(Date.parse('2026-12-01T12:00:30.000Z'));
	const rounds = new FakeRounds();
	let release!: (value: TbcMarketSnapshot) => void;
	const pending = new Promise<TbcMarketSnapshot>((resolve) => { release = resolve; });
	let marketCalls = 0;
	const service = recorder(runtime, rounds, async () => {
		marketCalls += 1;
		return pending;
	});
	service.onModuleInit();
	await flushAsync();
	assert.equal(await service.captureCurrentBucket(), false);
	assert.equal(marketCalls, 1);
	assert.equal(rounds.inserts.length, 0);
	release(snapshot(new Date(runtime.now()).toISOString()));
	await flushAsync();
	assert.equal(rounds.inserts.length, 1);
	service.onModuleDestroy();
});

test('fails open without retrying the same bucket and recovers at the next boundary', async () => {
	const runtime = new FakeRuntime(Date.parse('2026-12-01T12:00:10.000Z'));
	const rounds = new FakeRounds();
	rounds.insertFailure = new Error('database temporarily unavailable');
	const service = recorder(runtime, rounds, async () => snapshot(new Date(runtime.now()).toISOString()));
	service.onModuleInit();
	await flushAsync();
	assert.equal(rounds.inserts.length, 1);
	assert.equal(await service.captureCurrentBucket(), false);
	assert.equal(rounds.inserts.length, 1);
	runtime.advanceBy(50_000);
	await flushAsync();
	assert.equal(rounds.inserts.length, 2);
	assert.equal(rounds.inserts[1].bucketStart.toISOString(), '2026-12-01T12:01:00.000Z');
	service.onModuleDestroy();
});

test('returns the database first-write-wins result', async () => {
	const runtime = new FakeRuntime(Date.parse('2026-12-01T12:00:10.000Z'));
	const rounds = new FakeRounds();
	rounds.insertResult = false;
	const service = recorder(runtime, rounds, async () => snapshot(new Date(runtime.now()).toISOString()));
	assert.equal(await service.captureCurrentBucket(), false);
	assert.equal(rounds.inserts.length, 1);
	service.onModuleDestroy();
});

test('prunes immediately and then only at the next daily boundary', async () => {
	const runtime = new FakeRuntime(Date.parse('2026-12-01T12:00:10.000Z'));
	const rounds = new FakeRounds();
	const service = recorder(runtime, rounds, async () => snapshot(new Date(runtime.now()).toISOString()));
	service.onModuleInit();
	await flushAsync();
	assert.equal(rounds.pruneCalls, 1);
	runtime.advanceTo(Date.parse('2026-12-01T23:59:59.999Z'));
	await flushAsync();
	assert.equal(rounds.pruneCalls, 1);
	runtime.advanceBy(1);
	await flushAsync();
	assert.equal(rounds.pruneCalls, 2);
	service.onModuleDestroy();
});

test('destroy clears scheduled work and prevents future captures', async () => {
	const runtime = new FakeRuntime(Date.parse('2026-12-01T12:00:10.000Z'));
	const rounds = new FakeRounds();
	const service = recorder(runtime, rounds, async () => snapshot(new Date(runtime.now()).toISOString()));
	service.onModuleInit();
	await flushAsync();
	assert.equal(runtime.activeTimerCount(), 2);
	service.onModuleDestroy();
	assert.equal(runtime.activeTimerCount(), 0);
	runtime.advanceBy(24 * 60 * 60 * 1_000);
	await flushAsync();
	assert.equal(rounds.inserts.length, 1);
	assert.equal(rounds.pruneCalls, 1);
});
