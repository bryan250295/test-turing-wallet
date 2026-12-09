import assert from 'node:assert/strict';
import test from 'node:test';
import {
	MARKET_DELIVERY_COUNTER_KEYS,
	parseMarketDeliveryMetrics,
} from './marketDeliveryMetrics';

function metrics(): Record<string, unknown> {
	return {
		schemaVersion: 'market-websocket-delivery-metrics-v1',
		observedAt: '2026-12-09T06:00:02.111Z',
		processStartedAt: '2026-12-09T05:58:00.000Z',
		scope: {
			lifetime: 'process',
			persistence: 'none',
			databaseWrites: 0,
			metricsStoreClientIdentity: false,
		},
		gauges: { activeClients: 0, peakActiveClients: 2 },
		counters: {
			connectionsAccepted: 2,
			disconnections: 2,
			upstreamSubscriptionsStarted: 1,
			upstreamSubscriptionsStopped: 1,
			snapshotsReceived: 18,
			semanticDuplicatesSuppressed: 17,
			throttleDeferrals: 0,
			coalescedSnapshotReplacements: 0,
			eventBroadcasts: 1,
			heartbeatBroadcasts: 1,
			lateJoinMessageAttempts: 1,
			payloadSerializations: 2,
			clientMessageAttempts: 4,
			clientBytesAttempted: 14_774,
			slowClientClosures: 0,
			sendFailures: 0,
		},
	};
}

function record(value: unknown) {
	return value as Record<string, unknown>;
}

test('parser accepts and sanitizes a complete process-local delivery snapshot', () => {
	const candidate = metrics();
	const parsed = parseMarketDeliveryMetrics(candidate);

	assert.notEqual(parsed, candidate);
	assert.deepEqual(parsed.scope, {
		lifetime: 'process',
		persistence: 'none',
		databaseWrites: 0,
		metricsStoreClientIdentity: false,
	});
	assert.deepEqual(parsed.gauges, { activeClients: 0, peakActiveClients: 2 });
	assert.deepEqual(Object.keys(parsed.counters), [...MARKET_DELIVERY_COUNTER_KEYS]);
	assert.equal(parsed.counters.snapshotsReceived, 18);
	assert.equal(parsed.counters.clientBytesAttempted, 14_774);
});

test('parser accepts a live subscription lifecycle with active clients', () => {
	const candidate = metrics();
	Object.assign(record(candidate.gauges), { activeClients: 2, peakActiveClients: 2 });
	Object.assign(record(candidate.counters), {
		disconnections: 0,
		upstreamSubscriptionsStopped: 0,
	});

	const parsed = parseMarketDeliveryMetrics(candidate);
	assert.equal(parsed.gauges.activeClients, 2);
	assert.equal(parsed.counters.upstreamSubscriptionsStarted, 1);
	assert.equal(parsed.counters.upstreamSubscriptionsStopped, 0);
});

test('parser rejects unknown top-level, scope, gauge and counter fields', () => {
	const root = metrics();
	root.clientAddresses = [];
	assert.throws(() => parseMarketDeliveryMetrics(root), /response fields/);

	const scope = metrics();
	record(scope.scope).storageEngine = 'memory';
	assert.throws(() => parseMarketDeliveryMetrics(scope), /scope fields/);

	const gauges = metrics();
	record(gauges.gauges).queuedClients = 0;
	assert.throws(() => parseMarketDeliveryMetrics(gauges), /gauge fields/);

	const counters = metrics();
	record(counters.counters).clientAddressesSeen = 2;
	assert.throws(() => parseMarketDeliveryMetrics(counters), /counter fields/);
});

test('parser rejects unsupported persistence, database-write or identity scope claims', () => {
	for (const [field, value] of [
		['persistence', 'postgres'],
		['databaseWrites', 1],
		['metricsStoreClientIdentity', true],
	] as const) {
		const candidate = metrics();
		record(candidate.scope)[field] = value;
		assert.throws(() => parseMarketDeliveryMetrics(candidate), /Unsupported Market delivery metrics scope/, field);
	}
});

test('parser rejects non-canonical or reversed timestamps', () => {
	const nonCanonical = metrics();
	nonCanonical.observedAt = '2026-12-09T06:00:02Z';
	assert.throws(() => parseMarketDeliveryMetrics(nonCanonical), /observation time/);

	const reversed = metrics();
	reversed.processStartedAt = '2026-12-09T06:00:03.000Z';
	assert.throws(() => parseMarketDeliveryMetrics(reversed), /timestamps/);
});

test('parser rejects negative, fractional and unsafe counters', () => {
	for (const value of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
		const candidate = metrics();
		record(candidate.counters).snapshotsReceived = value;
		assert.throws(() => parseMarketDeliveryMetrics(candidate), /snapshotsReceived/);
	}
});

test('parser rejects inconsistent client and upstream lifecycle counters', () => {
	const client = metrics();
	record(client.gauges).activeClients = 1;
	assert.throws(() => parseMarketDeliveryMetrics(client), /client lifecycle/);

	const peak = metrics();
	record(peak.gauges).peakActiveClients = 3;
	assert.throws(() => parseMarketDeliveryMetrics(peak), /client lifecycle/);

	const upstream = metrics();
	record(upstream.counters).upstreamSubscriptionsStopped = 0;
	assert.throws(() => parseMarketDeliveryMetrics(upstream), /upstream lifecycle/);

	const impossibleRestartCount = metrics();
	record(impossibleRestartCount.counters).upstreamSubscriptionsStarted = 3;
	record(impossibleRestartCount.counters).upstreamSubscriptionsStopped = 3;
	assert.throws(() => parseMarketDeliveryMetrics(impossibleRestartCount), /upstream lifecycle/);
});

test('parser rejects impossible snapshot and delivery attempt relationships', () => {
	const snapshots = metrics();
	record(snapshots.counters).semanticDuplicatesSuppressed = 19;
	assert.throws(() => parseMarketDeliveryMetrics(snapshots), /snapshot counters/);

	const duplicateAndBroadcastOverlap = metrics();
	record(duplicateAndBroadcastOverlap.counters).eventBroadcasts = 2;
	assert.throws(() => parseMarketDeliveryMetrics(duplicateAndBroadcastOverlap), /snapshot counters/);

	const lateJoin = metrics();
	record(lateJoin.counters).lateJoinMessageAttempts = 3;
	assert.throws(() => parseMarketDeliveryMetrics(lateJoin), /attempt counters/);

	const failures = metrics();
	record(failures.counters).sendFailures = 5;
	assert.throws(() => parseMarketDeliveryMetrics(failures), /attempt counters/);
});
