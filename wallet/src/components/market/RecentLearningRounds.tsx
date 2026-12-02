import { useCallback, useEffect, useRef, useState } from 'react';
import {
	fetchLearningRounds,
	type LearningRoundPage,
	type LearningRoundSummary,
} from '../../services/marketLearningRounds';

function displayTime(value: string) {
	return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(value));
}

function coveragePercent(value: number) {
	return `${(value * 100).toFixed(2).replace(/\.?0+$/, '')}%`;
}

function strictStatus(round: LearningRoundSummary) {
	return round.strict.status === 'available' ? 'Quality passed' : 'Quality blocked';
}

export default function RecentLearningRounds() {
	const [page, setPage] = useState<LearningRoundPage | null>(null);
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
			const nextPage = await fetchLearningRounds({ limit: 10, signal: controller.signal });
			if (sequence !== requestSequence.current || controller.signal.aborted) return;
			setPage(nextPage);
			setLoadedAt(new Date().toISOString());
		} catch (cause) {
			if (sequence !== requestSequence.current || controller.signal.aborted) return;
			setError(cause instanceof Error ? cause.message : 'Recent learning rounds are unavailable.');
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

	const hasCachedRows = (page?.rounds.length ?? 0) > 0;
	return (
		<section className="oracle-round-history" aria-labelledby="learning-round-history-heading" aria-busy={busy}>
			<header className="oracle-round-heading">
				<div>
					<p className="eyebrow">BACKEND SNAPSHOT HISTORY</p>
					<h2 id="learning-round-history-heading">Recent backend learning rounds</h2>
				</div>
				<div className="oracle-round-actions">
					<span className="oracle-round-badge learning">Learning only</span>
					<span className="oracle-round-badge unsigned">Unsigned</span>
					<button type="button" className="history-secondary" disabled={busy} aria-label="Refresh recent backend learning rounds" onClick={() => void load()}>{busy ? 'Refreshing…' : 'Refresh rounds'}</button>
				</div>
			</header>
			<p className="oracle-round-warning">
				These are stored learning snapshots from the backend aggregator. They are unsigned, are not Oracle attestations, and must not be used for borrowing or liquidation.
			</p>

			{busy && page === null && <p className="oracle-round-loading" role="status" aria-live="polite">Loading recent learning rounds…</p>}
			{error && (
				<div className={`result ${hasCachedRows ? 'warning' : 'error'} oracle-round-error`} role="alert">
					<span>{hasCachedRows && loadedAt ? `Could not refresh; showing the list loaded ${displayTime(loadedAt)}. ` : ''}{error}</span>
					<button type="button" className="history-secondary" disabled={busy} onClick={() => void load()}>Retry</button>
				</div>
			)}
			{page && page.rounds.length === 0 && !busy && !error && (
				<div className="history-empty oracle-round-empty">
					<h3>No learning rounds recorded yet</h3>
					<p>The backend has not captured a learning observation yet. Refresh after the next recording interval.</p>
				</div>
			)}
			{page && page.rounds.length > 0 && (
				<>
					<div className="history-scroll oracle-round-table-region" role="region" aria-label="Recent unsigned backend learning rounds" tabIndex={0}>
						<table className="history-table oracle-round-table">
							<caption className="sr-only">Recent unsigned learning snapshots recorded by the backend market aggregator</caption>
							<thead>
								<tr>
									<th scope="col">Learning round</th>
									<th scope="col">Recorded</th>
									<th scope="col">Strict quality</th>
									<th scope="col">Strict US$/TBC</th>
									<th scope="col">Indicative US$/TBC</th>
									<th scope="col">Coverage</th>
									<th scope="col">Versions</th>
								</tr>
							</thead>
							<tbody>
								{page.rounds.map((round) => (
									<tr key={round.roundId}>
										<td>
											<strong className="oracle-round-id" title={round.roundId}>{round.roundId}</strong>
											<span className="oracle-round-row-badges"><span>Learning only</span><span>Unsigned</span></span>
										</td>
										<td><time dateTime={round.recordedAt}>{displayTime(round.recordedAt)}</time><small>Bucket {displayTime(round.bucketStart)}</small></td>
										<td><span className={`oracle-round-quality ${round.strict.status}`}>{strictStatus(round)}</span><small>{round.acceptedSourceCount}/{round.sourceCount} sources accepted</small></td>
										<td className="oracle-round-price">{round.strict.status === 'available' ? `US$${round.strict.tbcUsd}` : '—'}</td>
										<td className="oracle-round-indicative">{round.indicative.tbcUsd === null ? '—' : `US$${round.indicative.tbcUsd}`}</td>
										<td>{coveragePercent(round.indicative.coverageWeight)}</td>
										<td><small>Formula {round.formulaVersion}</small><small>Policy {round.qualityPolicyVersion}</small></td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
					<p className="oracle-round-footnote" role="status" aria-live="polite">
						Showing {page.rounds.length} most recent learning round{page.rounds.length === 1 ? '' : 's'}{page.nextCursor ? '; older rounds are also stored.' : '.'}
					</p>
				</>
			)}
		</section>
	);
}
