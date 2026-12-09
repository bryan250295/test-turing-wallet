import { useCallback, useEffect, useRef, useState } from 'react';
import {
	fetchMarketDeliveryMetrics,
	type MarketDeliveryMetrics,
} from '../../services/marketDeliveryMetrics';

function displayTime(value: string) {
	return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(value));
}

function count(value: number) {
	return value.toLocaleString();
}

export default function MarketDeliveryDiagnostics() {
	const [metrics, setMetrics] = useState<MarketDeliveryMetrics | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const [loadedAt, setLoadedAt] = useState<string | null>(null);
	const requestSequence = useRef(0);
	const activeRequest = useRef<AbortController | null>(null);

	useEffect(() => () => {
		requestSequence.current += 1;
		activeRequest.current?.abort();
		activeRequest.current = null;
	}, []);

	const load = useCallback(async () => {
		const sequence = requestSequence.current + 1;
		requestSequence.current = sequence;
		activeRequest.current?.abort();
		const controller = new AbortController();
		activeRequest.current = controller;
		setBusy(true);
		setError('');
		try {
			const result = await fetchMarketDeliveryMetrics({ signal: controller.signal });
			if (sequence !== requestSequence.current || controller.signal.aborted) return;
			setMetrics(result);
			setLoadedAt(new Date().toISOString());
		} catch (cause) {
			if (sequence !== requestSequence.current || controller.signal.aborted) return;
			setError(cause instanceof Error ? cause.message : 'Market delivery diagnostics are unavailable.');
		} finally {
			if (activeRequest.current === controller) activeRequest.current = null;
			if (sequence === requestSequence.current && !controller.signal.aborted) setBusy(false);
		}
	}, []);

	const statusMessage = busy
		? metrics ? 'Refreshing market delivery diagnostics.' : 'Loading market delivery diagnostics.'
		: error
			? metrics ? 'Market delivery diagnostics refresh failed. The previous snapshot remains visible.' : 'Market delivery diagnostics could not be loaded.'
			: metrics ? `Market delivery diagnostics loaded for ${metrics.observedAt}.` : 'Market delivery diagnostics have not been loaded.';

	return (
		<section className="threshold-evidence market-delivery-diagnostics" aria-labelledby="market-delivery-diagnostics-heading" aria-busy={busy}>
			<p className="sr-only" role="status" aria-live="polite">{statusMessage}</p>
			<header className="threshold-evidence-heading">
				<div>
					<p className="eyebrow">WEBSOCKET DELIVERY OBSERVABILITY</p>
					<h2 id="market-delivery-diagnostics-heading">Market delivery diagnostics</h2>
				</div>
				<div className="threshold-evidence-actions">
					<span className="oracle-round-badge learning">Manual load</span>
					<span className="oracle-round-badge unsigned">Process local</span>
					<button type="button" className="history-secondary" disabled={busy} onClick={() => void load()}>
						{busy ? 'Loading…' : metrics ? 'Refresh diagnostics' : 'Load diagnostics'}
					</button>
				</div>
			</header>

			<div className="threshold-evidence-boundary" role="note">
				<strong>Transport boundary</strong>
				<p>These counters describe WebSocket delivery efficiency only. They do not measure Oracle source quality or trust and are not a signed attestation or price proof.</p>
				<p>Counters are process-local, reset when the backend process restarts, and cannot be treated as a combined total across replicas.</p>
				<p>Attempted UTF-8 bytes cover serialized application payloads only. They are not cloud billing, network overhead, acknowledgement, or proof that a client received the message.</p>
				<p>The metrics store no client identity and add no database writes.</p>
			</div>

			{metrics === null && !busy && !error && (
				<div className="history-empty oracle-round-empty">
					<h3>Diagnostics have not been loaded</h3>
					<p>Use the button above for a one-time, read-only snapshot. This panel does not fetch on page load, poll, open a WebSocket, or save the result.</p>
				</div>
			)}
			{busy && metrics === null && (
				<p className="threshold-evidence-loading" role="status" aria-live="polite">Loading market delivery diagnostics…</p>
			)}
			{error && (
				<div className={`result ${metrics ? 'warning' : 'error'} threshold-evidence-error`} role="alert">
					<span>
						{metrics && loadedAt
							? `Refresh failed; showing the snapshot observed ${displayTime(metrics.observedAt)} and loaded ${displayTime(loadedAt)}. `
							: ''}
						{error}
					</span>
					<button type="button" className="history-secondary" disabled={busy} onClick={() => void load()}>Retry</button>
				</div>
			)}

			{metrics && (
				<>
					<div className="threshold-evidence-range">
						<strong>Process started</strong>
						<span><time dateTime={metrics.processStartedAt}>{displayTime(metrics.processStartedAt)}</time></span>
						<strong>Snapshot observed</strong>
						<span><time dateTime={metrics.observedAt}>{displayTime(metrics.observedAt)}</time></span>
						<small>Schema {metrics.schemaVersion} · lifetime {metrics.scope.lifetime} · persistence {metrics.scope.persistence}</small>
					</div>

					<div className="threshold-evidence-window">
						<div>
							<span>Connections accepted</span>
							<strong>{count(metrics.counters.connectionsAccepted)}</strong>
							<small>Total browser connections accepted in this process</small>
						</div>
						<div>
							<span>Disconnections</span>
							<strong>{count(metrics.counters.disconnections)}</strong>
							<small>Accepted browser connections that have closed</small>
						</div>
						<div>
							<span>Active clients</span>
							<strong>{count(metrics.gauges.activeClients)}</strong>
							<small>Connections open when this snapshot was observed</small>
						</div>
						<div>
							<span>Peak active clients</span>
							<strong>{count(metrics.gauges.peakActiveClients)}</strong>
							<small>Highest concurrent count in this process lifetime</small>
						</div>
						<div>
							<span>Upstream starts / stops</span>
							<strong>{count(metrics.counters.upstreamSubscriptionsStarted)} / {count(metrics.counters.upstreamSubscriptionsStopped)}</strong>
							<small>Lazy shared MarketService subscription lifecycle</small>
						</div>
						<div>
							<span>Snapshots received</span>
							<strong>{count(metrics.counters.snapshotsReceived)}</strong>
							<small>Aggregator updates observed by the delivery layer</small>
						</div>
						<div>
							<span>Duplicates suppressed</span>
							<strong>{count(metrics.counters.semanticDuplicatesSuppressed)}</strong>
							<small>Semantically unchanged snapshots not rebroadcast</small>
						</div>
						<div>
							<span>Throttle deferrals</span>
							<strong>{count(metrics.counters.throttleDeferrals)}</strong>
							<small>Changes held for the current delivery window</small>
						</div>
						<div>
							<span>Coalesced replacements</span>
							<strong>{count(metrics.counters.coalescedSnapshotReplacements)}</strong>
							<small>Deferred snapshots replaced by a newer change</small>
						</div>
						<div>
							<span>Event broadcasts</span>
							<strong>{count(metrics.counters.eventBroadcasts)}</strong>
							<small>Changed market payloads prepared for connected clients</small>
						</div>
						<div>
							<span>Heartbeat broadcasts</span>
							<strong>{count(metrics.counters.heartbeatBroadcasts)}</strong>
							<small>Keepalive payloads prepared for connected clients</small>
						</div>
						<div>
							<span>Payload serializations</span>
							<strong>{count(metrics.counters.payloadSerializations)}</strong>
							<small>Application payloads converted to UTF-8 text</small>
						</div>
						<div>
							<span>Late-join attempts</span>
							<strong>{count(metrics.counters.lateJoinMessageAttempts)}</strong>
							<small>Cached snapshot send attempts for newly joined clients</small>
						</div>
						<div>
							<span>Client send attempts</span>
							<strong>{count(metrics.counters.clientMessageAttempts)}</strong>
							<small>Per-client send attempts, not delivery acknowledgements</small>
						</div>
						<div>
							<span>Attempted UTF-8 bytes</span>
							<strong>{count(metrics.counters.clientBytesAttempted)} B</strong>
							<small>Application payload bytes attempted across clients</small>
						</div>
						<div>
							<span>Slow-client closures</span>
							<strong>{count(metrics.counters.slowClientClosures)}</strong>
							<small>Clients closed after exceeding the buffer boundary</small>
						</div>
						<div>
							<span>Send failures</span>
							<strong>{count(metrics.counters.sendFailures)}</strong>
							<small>WebSocket send callback failures observed</small>
						</div>
					</div>
				</>
			)}
		</section>
	);
}
