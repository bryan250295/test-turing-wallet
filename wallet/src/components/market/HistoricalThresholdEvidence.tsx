import { useCallback, useEffect, useRef, useState } from 'react';
import {
	fetchMarketCalibrationEvidence,
	type MarketCalibrationEvidence,
	type MarketCalibrationEvidenceMetric,
	type MarketCalibrationMetricName,
} from '../../services/marketCalibrationEvidence';

const METRIC_LABELS: Record<MarketCalibrationMetricName, string> = {
	sourceAgeMs: 'Source age',
	receiptLagMs: 'Receipt lag',
	observationSkewMs: 'Observation skew',
	spreadBps: 'Bid/ask spread',
	deviationFromMedianBps: 'Median deviation',
	stablecoinPegDeviationBps: 'Peg deviation',
};

function displayTime(value: string) {
	return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(value));
}

function rate(value: number, total: number) {
	if (total === 0) return '—';
	return new Intl.NumberFormat(undefined, {
		style: 'percent',
		maximumFractionDigits: 1,
	}).format(value / total);
}

function countRate(value: number, total: number) {
	return `${value.toLocaleString()} / ${total.toLocaleString()} · ${rate(value, total)}`;
}

function minuteCount(value: number) {
	return `${value.toLocaleString()} ${value === 1 ? 'minute' : 'minutes'}`;
}

function compactFixed(value: string) {
	if (!value.includes('.')) return value;
	return value.replace(/0+$/, '').replace(/\.$/, '');
}

function conciseFixed(value: string) {
	const numeric = Number(value);
	if (!Number.isFinite(numeric)) return compactFixed(value);
	return new Intl.NumberFormat(undefined, {
		maximumSignificantDigits: 6,
		useGrouping: true,
	}).format(numeric);
}

function unitLabel(metric: MarketCalibrationEvidenceMetric) {
	return metric.unit === 'milliseconds' ? 'ms' : 'bps';
}

function metricValue(value: string | null, metric: MarketCalibrationEvidenceMetric) {
	return value === null ? '—' : `${conciseFixed(value)} ${unitLabel(metric)}`;
}

function exactMetricValue(value: string | null, metric: MarketCalibrationEvidenceMetric) {
	return value === null ? undefined : `${compactFixed(value)} ${unitLabel(metric)}`;
}

function currentLimit(metric: MarketCalibrationEvidenceMetric) {
	const maximum = `${conciseFixed(metric.currentLimit.maximumInclusive)} ${unitLabel(metric)}`;
	if (metric.currentLimit.minimumInclusive === null) return `≤ ${maximum}`;
	return `${conciseFixed(metric.currentLimit.minimumInclusive)}–${maximum}`;
}

function exactCurrentLimit(metric: MarketCalibrationEvidenceMetric) {
	const maximum = `${compactFixed(metric.currentLimit.maximumInclusive)} ${unitLabel(metric)}`;
	if (metric.currentLimit.minimumInclusive === null) return `≤ ${maximum}`;
	return `${compactFixed(metric.currentLimit.minimumInclusive)}–${maximum}`;
}

interface SourceGroup {
	key: string;
	venue: string;
	pair: string;
	metrics: MarketCalibrationEvidenceMetric[];
}

function groupMetrics(metrics: MarketCalibrationEvidenceMetric[]) {
	const groups: SourceGroup[] = [];
	for (const metric of metrics) {
		const last = groups.at(-1);
		if (last?.key === metric.key) last.metrics.push(metric);
		else groups.push({ key: metric.key, venue: metric.venue, pair: metric.pair, metrics: [metric] });
	}
	return groups;
}

export default function HistoricalThresholdEvidence() {
	const [evidence, setEvidence] = useState<MarketCalibrationEvidence | null>(null);
	const [busy, setBusy] = useState(true);
	const [error, setError] = useState('');
	const [loadedAt, setLoadedAt] = useState<string | null>(null);
	const requestSequence = useRef(0);
	const activeRequest = useRef<AbortController | null>(null);

	const load = useCallback(async () => {
		const sequence = requestSequence.current + 1;
		requestSequence.current = sequence;
		activeRequest.current?.abort();
		const controller = new AbortController();
		activeRequest.current = controller;
		setBusy(true);
		setError('');
		try {
			const result = await fetchMarketCalibrationEvidence({ signal: controller.signal });
			if (sequence !== requestSequence.current || controller.signal.aborted) return;
			setEvidence(result);
			setLoadedAt(new Date().toISOString());
		} catch (cause) {
			if (sequence !== requestSequence.current || controller.signal.aborted) return;
			setError(cause instanceof Error ? cause.message : 'Historical threshold evidence is unavailable.');
		} finally {
			if (sequence === requestSequence.current && !controller.signal.aborted) setBusy(false);
		}
	}, []);

	useEffect(() => {
		void load();
		return () => {
			requestSequence.current += 1;
			activeRequest.current?.abort();
		};
	}, [load]);

	const groups = evidence ? groupMetrics(evidence.metrics) : [];
	const continuity = evidence?.reliability.capture.continuity;
	return (
		<section className="threshold-evidence" aria-labelledby="threshold-evidence-heading" aria-busy={busy}>
			<header className="threshold-evidence-heading">
				<div>
					<p className="eyebrow">HISTORICAL QUALITY EVIDENCE</p>
					<h2 id="threshold-evidence-heading">Historical reliability and threshold evidence</h2>
				</div>
				<div className="threshold-evidence-actions">
					<span className="oracle-round-badge learning">Learning only</span>
					<span className="oracle-round-badge unsigned">Unsigned</span>
					<button type="button" className="history-secondary" disabled={busy} onClick={() => void load()}>
						{busy ? 'Refreshing…' : 'Refresh evidence'}
					</button>
				</div>
			</header>

			<div className="threshold-evidence-boundary" role="note">
				<strong>Learning-only, unsigned, non-activation boundary</strong>
				<p>
					This panel describes retained historical learning evidence only. Threshold selection is <code>none</code>, automatic selection is <code>false</code>, and the active quality policy is unchanged. It does not alter the live quote or reference-confidence result and is not a signed price proof.
				</p>
			</div>

			{busy && evidence === null && (
				<p className="threshold-evidence-loading" role="status" aria-live="polite">Loading historical threshold evidence…</p>
			)}
			{error && (
				<div className={`result ${evidence ? 'warning' : 'error'} threshold-evidence-error`} role="alert">
					<span>
						{evidence && loadedAt ? `Could not refresh; showing evidence loaded ${displayTime(loadedAt)}. ` : ''}
						{error} Live quote and reference confidence remain unaffected.
					</span>
					<button type="button" className="history-secondary" disabled={busy} onClick={() => void load()}>Retry</button>
				</div>
			)}

			{evidence && (
				<>
					<div className="threshold-evidence-window">
						<div>
							<span>Bounded input</span>
							<strong>{evidence.window.inputRounds.toLocaleString()} / {evidence.window.maxRounds.toLocaleString()}</strong>
							<small>Most recent eligible learning rounds; gaps may exist</small>
						</div>
						<div>
							<span>Evaluated</span>
							<strong>{evidence.window.evaluatedRounds.toLocaleString()}</strong>
							<small>Rounds included in metric distributions</small>
						</div>
						<div>
							<span>Unavailable</span>
							<strong>{evidence.window.unavailableRounds.toLocaleString()}</strong>
							<small>Replay-unavailable rounds kept separate</small>
						</div>
					</div>

					<div className="threshold-evidence-range">
						<strong>Evidence window</strong>
						{evidence.window.inputRounds === 0 ? (
							<span>No historical learning rounds have been recorded yet.</span>
						) : (
							<span>
								Rounds {evidence.window.firstRoundId}–{evidence.window.throughRoundId}
								{' · '}{displayTime(evidence.window.firstGeneratedAt!)} to {displayTime(evidence.window.lastGeneratedAt!)}
							</span>
						)}
						<small>Current limits below belong to replay policy {evidence.replayPolicyVersion}; active policy remains {evidence.activePolicyVersion}.</small>
					</div>

					<section className="threshold-reliability" aria-labelledby="threshold-reliability-heading">
						<header>
							<div>
								<p className="eyebrow">HISTORICAL RELIABILITY SUMMARY</p>
								<h3 id="threshold-reliability-heading">Retained and evaluable learning evidence</h3>
							</div>
							<p>
								These rates describe only retained rounds and the rounds that could be replayed. They are not exchange uptime, an SLA, proof that a price is true, or a signed Oracle result.
							</p>
						</header>

						<div className="threshold-reliability-summary">
							<div>
								<span>Capture completeness</span>
								<strong>{countRate(evidence.reliability.capture.recordedRounds, evidence.reliability.capture.expectedRounds)}</strong>
								<small>{evidence.reliability.capture.missingRounds.toLocaleString()} expected cadence buckets are not retained in this window</small>
							</div>
							<div>
								<span>Strict quote available</span>
								<strong>{countRate(evidence.reliability.strict.availableRounds, evidence.reliability.evaluatedRounds)}</strong>
								<small>{evidence.reliability.strict.suspendedRounds.toLocaleString()} evaluable rounds recomputed as suspended</small>
							</div>
							<div>
								<span>Full TBC/USDT market coverage</span>
								<strong>{countRate(evidence.reliability.coverage.fullRounds, evidence.reliability.evaluatedRounds)}</strong>
								<small>All weighted TBC/USDT market paths passed; this is not strict TBC/USD output availability</small>
							</div>
							<div>
								<span>Partial / zero coverage</span>
								<strong>
									{evidence.reliability.coverage.partialRounds.toLocaleString()} / {evidence.reliability.coverage.zeroRounds.toLocaleString()}
								</strong>
								<small>
									{rate(evidence.reliability.coverage.partialRounds, evidence.reliability.evaluatedRounds)} partial · {' '}
									{rate(evidence.reliability.coverage.zeroRounds, evidence.reliability.evaluatedRounds)} zero
								</small>
							</div>
						</div>

						{continuity && (
							<div className="threshold-continuity" role="note" aria-label="Observed learning-round cadence continuity">
								<header>
									<div>
										<strong>Observed cadence continuity</strong>
										<span>Derived in memory from the same retained minute buckets; no extra database query or write</span>
									</div>
									<small>Gap timing known · root cause not recorded</small>
								</header>
								<div className="threshold-continuity-metrics">
									<div>
										<span>Interior gap runs</span>
										<strong>{continuity.gapRunCount.toLocaleString()}</strong>
										<small>{continuity.singleBucketGapRuns.toLocaleString()} single-minute · {continuity.multiBucketGapRuns.toLocaleString()} multi-minute</small>
									</div>
									<div>
										<span>Largest observed gap</span>
										<strong>{continuity.longestGap ? minuteCount(continuity.longestGap.missingRounds) : 'None'}</strong>
										<small>{continuity.longestGap
											? `${displayTime(continuity.longestGap.previousRecordedBucketStart)} → ${displayTime(continuity.longestGap.nextRecordedBucketStart)}`
											: 'Every retained bucket is adjacent in this bounded window'}</small>
									</div>
									<div>
										<span>Longest recorded run</span>
										<strong>{minuteCount(continuity.longestRecordedRunRounds)}</strong>
										<small>Longest uninterrupted retained sequence inside this evidence window</small>
									</div>
									<div>
										<span>Trailing recorded run</span>
										<strong>{minuteCount(continuity.trailingRecordedRunRounds)}</strong>
										<small>Ends at the latest stored bucket; this is not current service uptime</small>
									</div>
								</div>
								<p>
									These records prove only that expected one-minute buckets are absent. They cannot distinguish backend downtime or restart, a snapshot or insert failure, or a capture cycle that ran too long. Missing periods are never backfilled with unobserved prices.
								</p>
							</div>
						)}

						<div className="threshold-reliability-context">
							<span>
								Evaluable retained rounds: <strong>{evidence.reliability.evaluatedRounds.toLocaleString()}</strong>
							</span>
							<span>
								Replay unavailable: <strong>{evidence.reliability.replayUnavailableRounds.toLocaleString()}</strong>
							</span>
							<small>Decision basis: recomputed active v1 decisions after replay integrity checks</small>
						</div>

						<div className="threshold-reliability-sources" role="list" aria-label="Per-source retained evidence rates">
							{evidence.reliability.sources.map((source) => (
								<article key={source.key} role="listitem">
									<header>
										<strong>{source.venue}</strong>
										<small>{source.pair}</small>
									</header>
									<dl>
										<div>
											<dt>Accepted / evaluable</dt>
											<dd>{countRate(source.acceptedRounds, evidence.reliability.evaluatedRounds)}</dd>
										</div>
										<div>
											<dt>Available / evaluable</dt>
											<dd>{countRate(source.availableRounds, evidence.reliability.evaluatedRounds)}</dd>
										</div>
									</dl>
								</article>
							))}
						</div>
					</section>

					<div className="threshold-evidence-groups">
						{groups.map((group) => {
							const headingId = `threshold-evidence-source-${group.key}`;
							return (
								<article key={group.key} className="threshold-evidence-source" aria-labelledby={headingId}>
									<header><h3 id={headingId}><span>{group.venue}</span><small>{group.pair}</small></h3></header>
									<div className="history-scroll threshold-evidence-table-region" role="region" aria-labelledby={headingId} tabIndex={0}>
									<table className="history-table threshold-evidence-table">
										<caption className="sr-only">Descriptive metric distributions for {group.venue} {group.pair}</caption>
										<colgroup>
											<col className="threshold-evidence-col-metric" />
											<col className="threshold-evidence-col-limit" />
											<col span={4} className="threshold-evidence-col-value" />
											<col span={2} className="threshold-evidence-col-count" />
											<col span={2} className="threshold-evidence-col-breach" />
										</colgroup>
										<thead>
											<tr>
												<th scope="col">Metric</th>
												<th scope="col">Replay policy limit</th>
												<th scope="col">p50</th>
												<th scope="col">p95</th>
												<th scope="col">p99</th>
												<th scope="col">Max</th>
												<th scope="col">Samples</th>
												<th scope="col">Missing</th>
												<th scope="col">Below min</th>
												<th scope="col">Above max</th>
											</tr>
										</thead>
										<tbody>
											{group.metrics.map((metric) => (
												<tr key={metric.metric}>
													<th scope="row">{METRIC_LABELS[metric.metric]}</th>
													<td title={exactCurrentLimit(metric)}>{currentLimit(metric)}</td>
													<td title={exactMetricValue(metric.p50, metric)}>{metricValue(metric.p50, metric)}</td>
													<td title={exactMetricValue(metric.p95, metric)}>{metricValue(metric.p95, metric)}</td>
													<td title={exactMetricValue(metric.p99, metric)}>{metricValue(metric.p99, metric)}</td>
													<td title={exactMetricValue(metric.max, metric)}>{metricValue(metric.max, metric)}</td>
													<td>{metric.sampleCount.toLocaleString()}</td>
													<td>{metric.missingSampleCount.toLocaleString()}</td>
													<td>{metric.belowLimitCount.toLocaleString()}</td>
													<td>{metric.aboveLimitCount.toLocaleString()}</td>
												</tr>
											))}
										</tbody>
									</table>
									</div>
								</article>
							);
						})}
					</div>

					<details className="threshold-evidence-limitations">
						<summary>Evidence limitations</summary>
						<ul>{evidence.limitations.map((limitation) => <li key={limitation}>{limitation}</li>)}</ul>
					</details>
				</>
			)}
		</section>
	);
}
