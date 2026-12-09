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
				<strong>{summary.activePathCount}/{sources.length} paths · TBC: {summary.routeLinkedIdentityCount} route-linked + {summary.listingMatchedIdentityCount} listing matches · {summary.signedPayloadCount}/{sources.length} signed</strong>
			</summary>
			<div className="market-source-provenance-body">
				<p id={boundaryId} className="market-source-provenance-boundary">
					Evidence is graded separately: Hyperliquid has a reviewed official route/contract link; LBank and MEXC have official listing matches without a chain-specific asset ID in the cited evidence. These static references were reviewed 9 Dec 2026. They are not signatures, deposit-route guarantees, proof of backend honesty, or proof that Devnet TBC is redeemable for the exchange asset. Every displayed exchange payload is unsigned.
				</p>
				<div className="market-source-provenance-table-region" role="region" aria-label="Market source provenance details" tabIndex={0}>
					<table className="market-source-provenance-table">
						<caption className="sr-only">Connection-level provenance and cryptographic proof boundary for each canonical market source</caption>
						<thead><tr><th scope="col">Source</th><th scope="col">Active path</th><th scope="col">Endpoint</th><th scope="col">Upstream symbol</th><th scope="col">Asset identity</th><th scope="col">Timestamp / freshness</th><th scope="col">Payload proof</th></tr></thead>
						<tbody>
							{summary.rows.map((row) => (
								<tr key={row.key}>
									<th scope="row">{row.sourceLabel}<small>{row.validationLabel}</small></th>
									<td><span className={row.pathActive ? 'active' : 'inactive'}>{row.pathLabel}</span></td>
									<td>{row.endpointLabel}</td>
									<td><code>{row.upstreamSymbol}</code></td>
									<td className={`asset-identity-${row.assetIdentityStatus}`}>
										<strong>{row.assetIdentityLabel}</strong>
										<small>{row.assetIdentityDetail}</small>
										{row.assetIdentityReferences.map((reference) => (
											<a key={reference.url} href={reference.url} target="_blank" rel="noreferrer noopener">{reference.label}</a>
										))}
										<small>Reviewed {row.assetIdentityReviewedAt}</small>
									</td>
									<td>{row.timestampLabel}<small>{row.freshnessLabel}</small></td>
									<td><span className="unsigned">{row.payloadProofLabel}</span></td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
				<p className="market-source-provenance-note">The browser validates the canonical source catalog and recomputes quote relationships, but it receives all live rows from the same backend snapshot. Asset-reference strength, connection provenance, quote quality, and payload signatures are four separate checks. The identity catalog adds no recurring API call or database write.</p>
			</div>
		</details>
	);
}
