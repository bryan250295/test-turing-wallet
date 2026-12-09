import { Injectable } from '@nestjs/common';

export const MARKET_WEBSOCKET_DELIVERY_METRICS_SCHEMA_VERSION = 'market-websocket-delivery-metrics-v1' as const;

export interface MarketWebSocketDeliveryMetricsSnapshot {
	schemaVersion: typeof MARKET_WEBSOCKET_DELIVERY_METRICS_SCHEMA_VERSION;
	observedAt: string;
	processStartedAt: string;
	scope: {
		lifetime: 'process';
		persistence: 'none';
		databaseWrites: 0;
		metricsStoreClientIdentity: false;
	};
	gauges: {
		activeClients: number;
		peakActiveClients: number;
	};
	counters: {
		connectionsAccepted: number;
		disconnections: number;
		upstreamSubscriptionsStarted: number;
		upstreamSubscriptionsStopped: number;
		snapshotsReceived: number;
		semanticDuplicatesSuppressed: number;
		throttleDeferrals: number;
		coalescedSnapshotReplacements: number;
		eventBroadcasts: number;
		heartbeatBroadcasts: number;
		lateJoinMessageAttempts: number;
		payloadSerializations: number;
		clientMessageAttempts: number;
		clientBytesAttempted: number;
		slowClientClosures: number;
		sendFailures: number;
	};
}

/**
 * Process-local, low-cardinality delivery counters for the public learning
 * stream. They intentionally store no client identity and perform no I/O, so
 * observing delivery efficiency cannot create a second persistence workload.
 */
@Injectable()
export class MarketWebSocketDeliveryMetricsService {
	private readonly processStartedAt = new Date().toISOString();
	private activeClients = 0;
	private peakActiveClients = 0;
	private connectionsAccepted = 0;
	private disconnections = 0;
	private upstreamSubscriptionsStarted = 0;
	private upstreamSubscriptionsStopped = 0;
	private snapshotsReceived = 0;
	private semanticDuplicatesSuppressed = 0;
	private throttleDeferrals = 0;
	private coalescedSnapshotReplacements = 0;
	private eventBroadcasts = 0;
	private heartbeatBroadcasts = 0;
	private lateJoinMessageAttempts = 0;
	private payloadSerializations = 0;
	private clientMessageAttempts = 0;
	private clientBytesAttempted = 0;
	private slowClientClosures = 0;
	private sendFailures = 0;

	recordConnection(activeClients: number) {
		this.connectionsAccepted += 1;
		this.setActiveClients(activeClients);
	}

	recordDisconnection(activeClients: number) {
		this.disconnections += 1;
		this.setActiveClients(activeClients);
	}

	setActiveClients(activeClients: number) {
		this.activeClients = Math.max(0, Math.trunc(activeClients));
		this.peakActiveClients = Math.max(this.peakActiveClients, this.activeClients);
	}

	recordUpstreamSubscriptionStarted() { this.upstreamSubscriptionsStarted += 1; }
	recordUpstreamSubscriptionStopped() { this.upstreamSubscriptionsStopped += 1; }
	recordSnapshotReceived() { this.snapshotsReceived += 1; }
	recordSemanticDuplicateSuppressed() { this.semanticDuplicatesSuppressed += 1; }
	recordThrottleDeferral() { this.throttleDeferrals += 1; }
	recordCoalescedSnapshotReplacement() { this.coalescedSnapshotReplacements += 1; }
	recordEventBroadcast() { this.eventBroadcasts += 1; }
	recordHeartbeatBroadcast() { this.heartbeatBroadcasts += 1; }
	recordLateJoinMessageAttempt() { this.lateJoinMessageAttempts += 1; }
	recordPayloadSerialization() { this.payloadSerializations += 1; }
	recordClientMessageAttempt(bytes: number) {
		this.clientMessageAttempts += 1;
		this.clientBytesAttempted += Math.max(0, Math.trunc(bytes));
	}
	recordSlowClientClosure() { this.slowClientClosures += 1; }
	recordSendFailure() { this.sendFailures += 1; }

	snapshot(observedAt = new Date()): MarketWebSocketDeliveryMetricsSnapshot {
		return {
			schemaVersion: MARKET_WEBSOCKET_DELIVERY_METRICS_SCHEMA_VERSION,
			observedAt: observedAt.toISOString(),
			processStartedAt: this.processStartedAt,
			scope: {
				lifetime: 'process',
				persistence: 'none',
				databaseWrites: 0,
				metricsStoreClientIdentity: false,
			},
			gauges: {
				activeClients: this.activeClients,
				peakActiveClients: this.peakActiveClients,
			},
			counters: {
				connectionsAccepted: this.connectionsAccepted,
				disconnections: this.disconnections,
				upstreamSubscriptionsStarted: this.upstreamSubscriptionsStarted,
				upstreamSubscriptionsStopped: this.upstreamSubscriptionsStopped,
				snapshotsReceived: this.snapshotsReceived,
				semanticDuplicatesSuppressed: this.semanticDuplicatesSuppressed,
				throttleDeferrals: this.throttleDeferrals,
				coalescedSnapshotReplacements: this.coalescedSnapshotReplacements,
				eventBroadcasts: this.eventBroadcasts,
				heartbeatBroadcasts: this.heartbeatBroadcasts,
				lateJoinMessageAttempts: this.lateJoinMessageAttempts,
				payloadSerializations: this.payloadSerializations,
				clientMessageAttempts: this.clientMessageAttempts,
				clientBytesAttempted: this.clientBytesAttempted,
				slowClientClosures: this.slowClientClosures,
				sendFailures: this.sendFailures,
			},
		};
	}
}
