import { MARKET_REPORT_V1_POLICY } from '../../../../shared/src/config/market';

const FLOW = [
	{ label: 'Exchange WebSockets', detail: '5 normalized source quotes', state: 'active' },
	{ label: 'Unsigned evidence', detail: 'Append-only learning round', state: 'active' },
	{ label: 'Canonical report', detail: `${MARKET_REPORT_V1_POLICY.priceDecimals}-decimal fixed-point + EIP-712`, state: 'implemented' },
	{ label: 'Signer quorum', detail: `${MARKET_REPORT_V1_POLICY.quorum}-of-${MARKET_REPORT_V1_POLICY.signerCount} dedicated Oracle identities`, state: 'pending' },
	{ label: 'On-chain consumer', detail: 'Verifier + TuringUSD policy', state: 'blocked' },
] as const;

export default function OracleSigningReadiness() {
	return (
		<section className="oracle-market-panel oracle-signing-panel" aria-labelledby="oracle-signing-heading">
			<div className="oracle-section-heading">
				<div><span>Step 4</span><h2 id="oracle-signing-heading">From evidence to a signed Oracle report</h2></div>
				<strong className="oracle-signing-stage">Foundation only</strong>
			</div>
			<p className="oracle-signing-intro">
				The backend now has a deterministic <code>{MARKET_REPORT_V1_POLICY.schemaVersion}</code> codec and a fail-closed quorum verifier. Live prices above remain unsigned because no dedicated signer set or TuringUSD verifier contract has been activated.
			</p>
			<div className="oracle-signing-flow" aria-label="Signed Oracle report trust flow">
				{FLOW.map((step, index) => (
					<div className="oracle-signing-flow-item" key={step.label}>
						<article className={`oracle-signing-flow-${step.state}`}>
							<small>{index + 1}</small>
							<strong>{step.label}</strong>
							<span>{step.detail}</span>
						</article>
						{index < FLOW.length - 1 && <b aria-hidden="true">→</b>}
					</div>
				))}
			</div>
			<div className="oracle-signing-boundaries">
				<div>
					<h3>Implemented and tested</h3>
					<ul>
						<li>Plain decimal input becomes an exact unsigned integer; JavaScript float text is not signed directly.</li>
						<li>EIP-712 binds schema, pair, formula, quality policy, a signer-set ID derived from the exact allowlist, chain and verifier contract.</li>
						<li>Duplicate, unknown, mismatched or fewer than {MARKET_REPORT_V1_POLICY.quorum} signers fail closed.</li>
						<li>Stale observations plus expired, future, suspended and replayed rounds cannot supply a consumer price.</li>
					</ul>
				</div>
				<div className="oracle-signing-pending">
					<h3>Still required before activation</h3>
					<ul>
						<li>Three purpose-specific signer keys in independent services or operators; bridge Admin/Minter keys are excluded.</li>
						<li>Immutable signed-report and signature storage plus a public verification API.</li>
						<li>A deployed verifier and the official TuringUSD consumer interface on its actual chain.</li>
						<li>Production-calibrated source, depth, deviation and incident-response policies.</li>
					</ul>
				</div>
			</div>
			<p className="oracle-signing-warning" role="note">
				Three keys inside one backend or one VPS are not three independent Oracle nodes. Quorum becomes meaningful only when the signers have separate failure and control boundaries.
			</p>
		</section>
	);
}
