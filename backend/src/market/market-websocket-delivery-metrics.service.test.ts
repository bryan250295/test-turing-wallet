import assert from 'node:assert/strict';
import test from 'node:test';
import {
	MARKET_WEBSOCKET_DELIVERY_METRICS_SCHEMA_VERSION,
	MarketWebSocketDeliveryMetricsService,
} from './market-websocket-delivery-metrics.service';
import { MarketController } from './market.controller';
import type { MarketCalibrationEvidenceService } from './market-calibration-evidence.service';
import type { MarketOracleRuntimeService } from './market-oracle-runtime.service';
import type { MarketLearningRoundsRepository } from './market-rounds.repository';
import type { MarketService } from './market.service';

test('keeps low-cardinality Market WebSocket delivery metrics in memory without client identity or persistence', () => {
	const metrics = new MarketWebSocketDeliveryMetricsService();
	metrics.recordConnection(1);
	metrics.recordConnection(2);
	metrics.recordDisconnection(1);
	metrics.recordUpstreamSubscriptionStarted();
	metrics.recordUpstreamSubscriptionStopped();
	metrics.recordSnapshotReceived();
	metrics.recordSemanticDuplicateSuppressed();
	metrics.recordThrottleDeferral();
	metrics.recordCoalescedSnapshotReplacement();
	metrics.recordEventBroadcast();
	metrics.recordHeartbeatBroadcast();
	metrics.recordLateJoinMessageAttempt();
	metrics.recordPayloadSerialization();
	metrics.recordClientMessageAttempt(123.9);
	metrics.recordSlowClientClosure();
	metrics.recordSendFailure();

	const snapshot = metrics.snapshot(new Date('2026-12-09T08:00:00.000Z'));
	assert.equal(snapshot.schemaVersion, MARKET_WEBSOCKET_DELIVERY_METRICS_SCHEMA_VERSION);
	assert.equal(snapshot.observedAt, '2026-12-09T08:00:00.000Z');
	assert.match(snapshot.processStartedAt, /^\d{4}-\d{2}-\d{2}T/);
	assert.deepEqual(snapshot.scope, {
		lifetime: 'process',
		persistence: 'none',
		databaseWrites: 0,
		metricsStoreClientIdentity: false,
	});
	assert.deepEqual(snapshot.gauges, { activeClients: 1, peakActiveClients: 2 });
	assert.deepEqual(snapshot.counters, {
		connectionsAccepted: 2,
		disconnections: 1,
		upstreamSubscriptionsStarted: 1,
		upstreamSubscriptionsStopped: 1,
		snapshotsReceived: 1,
		semanticDuplicatesSuppressed: 1,
		throttleDeferrals: 1,
		coalescedSnapshotReplacements: 1,
		eventBroadcasts: 1,
		heartbeatBroadcasts: 1,
		lateJoinMessageAttempts: 1,
		payloadSerializations: 1,
		clientMessageAttempts: 1,
		clientBytesAttempted: 123,
		slowClientClosures: 1,
		sendFailures: 1,
	});
	assert.equal(JSON.stringify(snapshot).includes('address'), false);

	const controller = new MarketController(
		{} as MarketService,
		{} as MarketLearningRoundsRepository,
		{} as MarketOracleRuntimeService,
		{} as MarketCalibrationEvidenceService,
		metrics,
	);
	const endpoint = controller.marketWebSocketDeliveryMetrics();
	assert.deepEqual(endpoint.data.gauges, snapshot.gauges, 'the read-only endpoint observes the same singleton counters');
	assert.deepEqual(endpoint.data.counters, snapshot.counters);
});
