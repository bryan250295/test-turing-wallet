import { backendData } from './backendClient';

export const MARKET_DELIVERY_METRICS_SCHEMA_VERSION = 'market-websocket-delivery-metrics-v1' as const;

export const MARKET_DELIVERY_COUNTER_KEYS = [
	'connectionsAccepted',
	'disconnections',
	'upstreamSubscriptionsStarted',
	'upstreamSubscriptionsStopped',
	'snapshotsReceived',
	'semanticDuplicatesSuppressed',
	'throttleDeferrals',
	'coalescedSnapshotReplacements',
	'eventBroadcasts',
	'heartbeatBroadcasts',
	'lateJoinMessageAttempts',
	'payloadSerializations',
	'clientMessageAttempts',
	'clientBytesAttempted',
	'slowClientClosures',
	'sendFailures',
] as const;

export type MarketDeliveryCounterKey = typeof MARKET_DELIVERY_COUNTER_KEYS[number];

export interface MarketDeliveryMetrics {
	schemaVersion: typeof MARKET_DELIVERY_METRICS_SCHEMA_VERSION;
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
	counters: Record<MarketDeliveryCounterKey, number>;
}

export interface FetchMarketDeliveryMetricsOptions {
	signal?: AbortSignal;
}

const REQUEST_TIMEOUT_MS = 12_000;

function object(value: unknown, message: string) {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(message);
	return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[], message: string) {
	const actual = Object.keys(value).sort();
	const expected = [...keys].sort();
	if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) throw new Error(message);
}

function dateTime(value: unknown, message: string) {
	if (typeof value !== 'string' || value.length > 64) throw new Error(message);
	const milliseconds = Date.parse(value);
	if (!Number.isFinite(milliseconds) || new Date(milliseconds).toISOString() !== value) throw new Error(message);
	return value;
}

function count(value: unknown, message: string) {
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error(message);
	return value;
}

export function parseMarketDeliveryMetrics(value: unknown): MarketDeliveryMetrics {
	const candidate = object(value, 'Invalid Market delivery metrics response.');
	exactKeys(
		candidate,
		['schemaVersion', 'observedAt', 'processStartedAt', 'scope', 'gauges', 'counters'],
		'Invalid Market delivery metrics response fields.',
	);
	if (candidate.schemaVersion !== MARKET_DELIVERY_METRICS_SCHEMA_VERSION) {
		throw new Error('Unsupported Market delivery metrics schema.');
	}

	const observedAt = dateTime(candidate.observedAt, 'Invalid Market delivery metrics observation time.');
	const processStartedAt = dateTime(candidate.processStartedAt, 'Invalid Market delivery metrics process start time.');
	if (Date.parse(processStartedAt) > Date.parse(observedAt)) {
		throw new Error('Inconsistent Market delivery metrics timestamps.');
	}

	const scope = object(candidate.scope, 'Invalid Market delivery metrics scope.');
	exactKeys(
		scope,
		['lifetime', 'persistence', 'databaseWrites', 'metricsStoreClientIdentity'],
		'Invalid Market delivery metrics scope fields.',
	);
	if (scope.lifetime !== 'process' || scope.persistence !== 'none'
		|| scope.databaseWrites !== 0 || scope.metricsStoreClientIdentity !== false) {
		throw new Error('Unsupported Market delivery metrics scope.');
	}

	const gauges = object(candidate.gauges, 'Invalid Market delivery metrics gauges.');
	exactKeys(gauges, ['activeClients', 'peakActiveClients'], 'Invalid Market delivery metrics gauge fields.');
	const activeClients = count(gauges.activeClients, 'Invalid active Market client count.');
	const peakActiveClients = count(gauges.peakActiveClients, 'Invalid peak Market client count.');

	const rawCounters = object(candidate.counters, 'Invalid Market delivery metrics counters.');
	exactKeys(rawCounters, MARKET_DELIVERY_COUNTER_KEYS, 'Invalid Market delivery metrics counter fields.');
	const counters = Object.fromEntries(MARKET_DELIVERY_COUNTER_KEYS.map((key) => [
		key,
		count(rawCounters[key], `Invalid Market delivery metric counter: ${key}.`),
	])) as Record<MarketDeliveryCounterKey, number>;

	if (activeClients > peakActiveClients || peakActiveClients > counters.connectionsAccepted
		|| counters.disconnections > counters.connectionsAccepted
		|| activeClients !== counters.connectionsAccepted - counters.disconnections) {
		throw new Error('Inconsistent Market delivery client lifecycle.');
	}
	if (counters.upstreamSubscriptionsStopped > counters.upstreamSubscriptionsStarted
		|| counters.upstreamSubscriptionsStarted > counters.connectionsAccepted
		|| counters.upstreamSubscriptionsStarted - counters.upstreamSubscriptionsStopped !== (activeClients > 0 ? 1 : 0)) {
		throw new Error('Inconsistent Market delivery upstream lifecycle.');
	}
	if (counters.semanticDuplicatesSuppressed > counters.snapshotsReceived
		|| counters.eventBroadcasts > counters.snapshotsReceived
		|| counters.semanticDuplicatesSuppressed + counters.eventBroadcasts > counters.snapshotsReceived) {
		throw new Error('Inconsistent Market delivery snapshot counters.');
	}
	if (counters.lateJoinMessageAttempts > counters.connectionsAccepted
		|| counters.slowClientClosures > counters.connectionsAccepted
		|| counters.sendFailures > counters.clientMessageAttempts) {
		throw new Error('Inconsistent Market delivery attempt counters.');
	}

	return {
		schemaVersion: MARKET_DELIVERY_METRICS_SCHEMA_VERSION,
		observedAt,
		processStartedAt,
		scope: {
			lifetime: 'process',
			persistence: 'none',
			databaseWrites: 0,
			metricsStoreClientIdentity: false,
		},
		gauges: { activeClients, peakActiveClients },
		counters,
	};
}

export async function fetchMarketDeliveryMetrics(
	options: FetchMarketDeliveryMetricsOptions = {},
): Promise<MarketDeliveryMetrics> {
	const controller = new AbortController();
	let timedOut = false;
	const forwardAbort = () => controller.abort(options.signal?.reason);
	if (options.signal?.aborted) forwardAbort();
	else options.signal?.addEventListener('abort', forwardAbort, { once: true });
	const timeout = window.setTimeout(() => {
		timedOut = true;
		controller.abort(new DOMException('Market delivery metrics request timed out.', 'TimeoutError'));
	}, REQUEST_TIMEOUT_MS);
	try {
		const value = await backendData('/api/market/tbc-usd/delivery-metrics', undefined, false, controller.signal);
		return parseMarketDeliveryMetrics(value);
	} catch (error) {
		if (timedOut) throw new Error('Market delivery metrics request timed out. Try again.');
		throw error;
	} finally {
		window.clearTimeout(timeout);
		options.signal?.removeEventListener('abort', forwardAbort);
	}
}
