import { useCallback, useEffect, useRef, useState } from 'react';
import { MARKET_REPORT_V1_POLICY } from '../../../../shared/src/config/market';
import {
	fetchLatestMarketOracleRuntimeStatus,
	parseMarketOracleRuntimeMessage,
	type MarketOracleCoordinationStatus,
	type MarketOracleRuntimeStatus,
} from '../../services/marketOracleReports';
import { openBoundedWebSocket, type BoundedSocketState } from '../../utils/boundedWebSocket';

type FlowState = 'active' | 'implemented' | 'pending' | 'blocked';

function shortIdentifier(value: string) {
	return value.length <= 20 ? value : `${value.slice(0, 10)}…${value.slice(-8)}`;
}

function displayTime(value: string | null | undefined) {
	if (!value || !Number.isFinite(Date.parse(value))) return '—';
	return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(value));
}

function statusLabel(status: MarketOracleCoordinationStatus, configured: boolean, valid: number) {
	if (status === 'not-configured') return configured ? 'Configured · awaiting a round' : 'Signers not configured';
	if (status === 'collecting') return `Collecting signatures · ${valid}/${MARKET_REPORT_V1_POLICY.quorum}`;
	if (status === 'verified') return `Verified quorum · ${valid}/${MARKET_REPORT_V1_POLICY.signerCount}`;
	if (status === 'suspended') return `Signed suspension · ${valid}/${MARKET_REPORT_V1_POLICY.signerCount}`;
	if (status === 'expired') return 'Signed report expired';
	return 'Quorum failed';
}

function statusDetail(status: MarketOracleCoordinationStatus) {
	if (status === 'not-configured') return 'No current signed report is available.';
	if (status === 'collecting') return 'The coordinator is making one bounded request to each configured signer.';
	if (status === 'verified') return 'The current report reached the required cryptographic quorum.';
	if (status === 'suspended') return 'Quorum signed a suspension, so no price may be consumed.';
	if (status === 'expired') return 'The report is past expiresAt and must not be consumed.';
	return 'The candidate or signer quorum failed closed; no price may be consumed.';
}

function statusTone(status: MarketOracleCoordinationStatus) {
	if (status === 'verified') return 'verified';
	if (status === 'suspended' || status === 'collecting' || status === 'expired') return 'warning';
	if (status === 'failed') return 'failed';
	return 'idle';
}

export default function OracleSigningReadiness() {
	const [runtime, setRuntime] = useState<MarketOracleRuntimeStatus | null>(null);
	const [runtimeError, setRuntimeError] = useState('');
	const [streamState, setStreamState] = useState<BoundedSocketState>('off');
	const [now, setNow] = useState(() => Date.now());
	const latestUpdate = useRef(Number.NEGATIVE_INFINITY);

	const acceptRuntime = useCallback((next: MarketOracleRuntimeStatus) => {
		const updatedAt = Date.parse(next.updatedAt);
		if (updatedAt < latestUpdate.current) return;
		latestUpdate.current = updatedAt;
		setRuntime(next);
		setRuntimeError('');
	}, []);

	useEffect(() => {
		const controller = new AbortController();
		void fetchLatestMarketOracleRuntimeStatus(controller.signal)
			.then(acceptRuntime)
			.catch((error) => {
				if (!controller.signal.aborted) setRuntimeError(error instanceof Error ? error.message : 'Oracle report status is unavailable.');
			});
		return () => controller.abort();
	}, [acceptRuntime]);

	useEffect(() => {
		const controller = new AbortController();
		const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
		const disconnect = openBoundedWebSocket({
			url: `${protocol}//${window.location.host}/api/market/tbc-usd/reports/ws`,
			signal: controller.signal,
			onState: setStreamState,
			onMessage: (data) => {
				try { acceptRuntime(parseMarketOracleRuntimeMessage(data)); }
				catch (error) {
					setRuntimeError(error instanceof Error ? error.message : 'The Oracle status stream returned invalid data.');
					throw error;
				}
			},
		});
		return () => {
			controller.abort();
			disconnect();
		};
	}, [acceptRuntime]);

	useEffect(() => {
		const timer = window.setInterval(() => setNow(Date.now()), 1_000);
		return () => window.clearInterval(timer);
	}, []);

	const coordination = runtime?.coordination ?? null;
	const locallyExpired = Boolean(
		runtime?.report
		&& (coordination?.status === 'verified' || coordination?.status === 'suspended')
		&& Date.parse(runtime.report.expiresAt) <= now,
	);
	const effectiveStatus: MarketOracleCoordinationStatus = locallyExpired
		? 'expired'
		: coordination?.status ?? 'not-configured';
	const configured = coordination?.configured ?? false;
	const quorumValid = coordination?.quorum.valid ?? 0;
	const quorumReached = !locallyExpired && (effectiveStatus === 'verified' || effectiveStatus === 'suspended');
	const signerFlowState: FlowState = !runtime ? 'pending' : quorumReached ? 'implemented'
		: effectiveStatus === 'collecting' ? 'pending' : 'blocked';
	const signerFlowDetail = !runtime
		? runtimeError ? 'Runtime status unavailable' : 'Loading signer runtime status'
		: quorumReached
		? `${quorumValid}-of-${MARKET_REPORT_V1_POLICY.signerCount} signatures cryptographically verified`
		: effectiveStatus === 'collecting' ? `${quorumValid}-of-${MARKET_REPORT_V1_POLICY.quorum} required signatures collected`
			: configured ? 'No currently usable signer quorum' : 'Dedicated signer endpoints are disabled';
	const flow: Array<{ label: string; detail: string; state: FlowState }> = [
		{ label: 'Exchange WebSockets', detail: '5 normalized source quotes', state: 'active' },
		{ label: 'Canonical evidence', detail: 'Deterministic evidence hash', state: 'implemented' },
		{ label: 'Canonical report', detail: `${MARKET_REPORT_V1_POLICY.priceDecimals}-decimal fixed-point + EIP-712`, state: 'implemented' },
		{ label: 'Signer quorum', detail: signerFlowDetail, state: signerFlowState },
		{ label: 'On-chain consumer', detail: 'Verifier + TuringUSD policy not configured', state: 'blocked' },
	];
	const streamLabel = streamState === 'connected' ? 'Status stream live'
		: streamState === 'connecting' ? 'Status stream connecting…'
			: streamState === 'reconnecting' ? 'Status stream reconnecting once…'
				: streamState === 'stopped' ? 'Status stream stopped' : 'Status stream off';

	return (
		<section className="oracle-market-panel oracle-signing-panel" aria-labelledby="oracle-signing-heading">
			<div className="oracle-section-heading">
				<div><span>Step 4</span><h2 id="oracle-signing-heading">From evidence to a signed Oracle report</h2></div>
				<div className="oracle-signing-status-stack">
					<strong className={`oracle-signing-stage oracle-signing-stage-${statusTone(effectiveStatus)}`} role="status">
						{runtime ? statusLabel(effectiveStatus, configured, quorumValid) : runtimeError ? 'Runtime status unavailable' : 'Loading runtime status…'}
					</strong>
					<small>{streamLabel}</small>
				</div>
			</div>
			<p className="oracle-signing-intro">
				The signed-report runtime is separate from the unsigned learning simulator and learning-round history. It canonicalizes evidence, asks three purpose-specific signer endpoints once per round, and accepts only a verified {MARKET_REPORT_V1_POLICY.quorum}-of-{MARKET_REPORT_V1_POLICY.signerCount} quorum.
			</p>
			{runtimeError && <p className="result error" role="alert">Oracle runtime status error: {runtimeError}</p>}
			<div className="oracle-signing-flow" aria-label="Signed Oracle report trust flow">
				{flow.map((step, index) => (
					<div className="oracle-signing-flow-item" key={step.label}>
						<article className={`oracle-signing-flow-${step.state}`}>
							<small>{index + 1}</small>
							<strong>{step.label}</strong>
							<span>{step.detail}</span>
						</article>
						{index < flow.length - 1 && <b aria-hidden="true">→</b>}
					</div>
				))}
			</div>

			{coordination && (
				<div className={`oracle-runtime-summary oracle-runtime-summary-${statusTone(effectiveStatus)}`}>
					<div>
						<span>Current coordination state</span>
						<strong>{statusLabel(effectiveStatus, coordination.configured, coordination.quorum.valid)}</strong>
						<small>{statusDetail(effectiveStatus)}</small>
					</div>
					<dl>
						<div><dt>Round</dt><dd>{coordination.roundId ?? '—'}</dd></div>
						<div><dt>Report ID</dt><dd title={coordination.reportId ?? undefined}>{coordination.reportId ? shortIdentifier(coordination.reportId) : '—'}</dd></div>
						<div><dt>Source decision</dt><dd>{coordination.sourceStatus ?? '—'}</dd></div>
						<div><dt>Expires</dt><dd>{displayTime(runtime?.report?.expiresAt)}</dd></div>
					</dl>
				</div>
			)}

			{coordination?.signers.length ? (
				<div className="oracle-signer-statuses" aria-label="Sanitized Oracle signer status">
					{coordination.signers.map((signer) => (
						<article key={signer.keyId} className={`oracle-signer-status oracle-signer-status-${signer.state}`}>
							<span>{signer.keyId}</span>
							<strong>{signer.state.replace('-', ' ')}</strong>
						</article>
					))}
				</div>
			) : (
				<p className="oracle-signers-empty">{runtime
					? 'No signer identities are exposed because the signed-report runtime is not configured.'
					: runtimeError ? 'Signer state is unavailable because the runtime status request failed.' : 'Loading sanitized signer state…'}</p>
			)}

			{runtime?.report && (
				<details className="oracle-report-preview oracle-signed-report-preview">
					<summary>View sanitized signed-report summary</summary>
					<dl>
						<div><dt>Pair / status</dt><dd>{runtime.report.pair} · {runtime.report.status}</dd></div>
						<div><dt>Price</dt><dd>{runtime.report.price ?? 'Suspended — no price'}{runtime.report.price ? ` USD (${runtime.report.decimals} decimals)` : ''}</dd></div>
						<div><dt>Observed</dt><dd>{displayTime(runtime.report.observedAt)}</dd></div>
						<div><dt>Evidence hash</dt><dd title={runtime.report.evidenceHash}>{shortIdentifier(runtime.report.evidenceHash)}</dd></div>
					</dl>
					<p>No signatures or signer addresses are returned by this public status view.</p>
				</details>
			)}

			<div className="oracle-signing-boundaries">
				<div>
					<h3>Cryptographic report boundary</h3>
					<ul>
						<li>Exact fixed-point price, evidence hash, round, timestamps, signer set, chain and verifier domain are bound by EIP-712.</li>
						<li>Unknown, duplicate, mismatched, invalid or late signer responses do not count toward quorum.</li>
						<li>Expired reports and signed suspensions cannot provide a current consumer price.</li>
					</ul>
				</div>
				<div className="oracle-signing-pending">
					<h3>On-chain consumer boundary</h3>
					<p>{runtime?.consumer.message ?? 'No deployed on-chain verifier or TuringUSD consumer is configured. A signed report must not drive borrowing or liquidation yet.'}</p>
				</div>
				<div className="oracle-signing-pending">
					<h3>Operational independence boundary</h3>
					<p>{runtime?.trustBoundary.message ?? 'Separate signer processes on one host/operator do not create independent Oracle operators.'}</p>
				</div>
				<div className="oracle-signing-pending">
					<h3>Still required before production</h3>
					<ul>
						<li>Independent hosts/operators or managed keys with separate control and failure boundaries.</li>
						<li>Immutable signed-report storage, authenticated signer transport and a public verification API.</li>
						<li>A deployed verifier plus an explicitly reviewed TuringUSD consumer and incident policy.</li>
					</ul>
				</div>
			</div>
			<p className="oracle-signing-warning" role="note">
				A {MARKET_REPORT_V1_POLICY.quorum}-of-{MARKET_REPORT_V1_POLICY.signerCount} signature result proves the configured keys agreed; it does not prove that three independent organizations operated them. One host or one operator remains one operational trust boundary.
			</p>
		</section>
	);
}
