import {
	summarizeMarketSourceProvenance,
	type MarketProvenanceSource,
} from '../../services/marketSourceProvenance';

interface Props {
	sources: readonly MarketProvenanceSource[];
}

export default function MarketSourceProvenance({ sources }: Props) {
	const summary = summarizeMarketSourceProvenance(sources);
	const boundaryId = 'market-source-provenance-boundary';

	return (
		<details className="market-source-provenance">
			<summary aria-describedby={boundaryId}>
				<span>Source provenance</span>
				<strong>{summary.activePathCount}/{sources.length} active paths · {summary.signedPayloadCount}/{sources.length} signed</strong>
			</summary>
			<div className="market-source-provenance-body">
				<p id={boundaryId} className="market-source-provenance-boundary">
					Connection identity is descriptive evidence from the backend&apos;s configured TLS path and feed parser. It is not cryptographic proof of an individual price, exchange asset identity, or backend honesty. Every displayed exchange payload is unsigned.
				</p>
				<div className="market-source-provenance-table-region" role="region" aria-label="Market source provenance details" tabIndex={0}>
					<table className="market-source-provenance-table">
						<caption className="sr-only">Connection-level provenance and cryptographic proof boundary for each canonical market source</caption>
						<thead><tr><th scope="col">Source</th><th scope="col">Active path</th><th scope="col">Endpoint</th><th scope="col">Upstream symbol</th><th scope="col">Timestamp / freshness</th><th scope="col">Payload proof</th></tr></thead>
						<tbody>
							{summary.rows.map((row) => (
								<tr key={row.key}>
									<th scope="row">{row.sourceLabel}<small>{row.validationLabel}</small></th>
									<td><span className={row.pathActive ? 'active' : 'inactive'}>{row.pathLabel}</span></td>
									<td>{row.endpointLabel}</td>
									<td><code>{row.upstreamSymbol}</code></td>
									<td>{row.timestampLabel}<small>{row.freshnessLabel}</small></td>
									<td><span className="unsigned">{row.payloadProofLabel}</span></td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
				<p className="market-source-provenance-note">The browser validates the canonical source catalog and recomputes quote relationships, but it receives all rows from the same backend snapshot. Quality acceptance and source provenance are separate checks.</p>
			</div>
		</details>
	);
}
