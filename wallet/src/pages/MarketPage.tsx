import { useCallback, useEffect, useMemo, useState } from 'react';
import { backendData } from '../services/backendClient';

const HYPERLIQUID_WEIGHT = 0.5;
const LBANK_WEIGHT = 0.4;
const MEXC_WEIGHT = 0.1;

interface LiveMarketSource {
	venue: 'Hyperliquid' | 'LBank' | 'MEXC' | 'Kraken';
	pair: string;
	role: 'tbc-market' | 'conversion';
	weight: number | null;
	status: 'available' | 'unavailable';
	bid: number | null;
	ask: number | null;
	midpoint: number | null;
	observedAt: string | null;
	error: string | null;
}

interface LiveMarketSnapshot {
	generatedAt: string;
	cacheSeconds: number;
	strictEstimate: { status: 'available' | 'suspended'; tbcUsdt: number | null; tbcUsd: number | null; reason: string };
	indicativeEstimate: { tbcUsdt: number | null; tbcUsd: number | null; coverageWeight: number; reason: string };
	sources: LiveMarketSource[];
	disclaimer: string;
}

function localDateTimeValue(date: Date) {
	const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
	return local.toISOString().slice(0, 16);
}

function initialTimes() {
	const now = new Date();
	return {
		observedAt: localDateTimeValue(now),
		issuedAt: localDateTimeValue(now),
		expiresAt: localDateTimeValue(new Date(now.getTime() + 5 * 60_000)),
	};
}

function positiveNumber(value: string) {
	const parsed = Number(value);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function timestamp(value: string) {
	const parsed = new Date(value).getTime();
	return Number.isFinite(parsed) ? parsed : null;
}

function decimal(value: number | null, digits = 8) {
	return value == null ? '—' : value.toFixed(digits).replace(/\.?0+$/, '');
}

function displayTime(value: string | null | undefined) {
	if (!value || !Number.isFinite(Date.parse(value))) return '—';
	return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(value));
}

export default function MarketPage() {
	const [hyperliquidUsdc, setHyperliquidUsdc] = useState('3.10');
	const [usdcUsdt, setUsdcUsdt] = useState('0.9998');
	const [lbankUsdt, setLbankUsdt] = useState('3.08');
	const [mexcUsdt, setMexcUsdt] = useState('3.12');
	const [usdtUsd, setUsdtUsd] = useState('0.9995');
	const [walletTbc, setWalletTbc] = useState('2');
	const [roundId, setRoundId] = useState('learning-round-1');
	const [times, setTimes] = useState(initialTimes);
	const [now, setNow] = useState(() => Date.now());
	const [live, setLive] = useState<LiveMarketSnapshot | null>(null);
	const [liveBusy, setLiveBusy] = useState(true);
	const [liveError, setLiveError] = useState('');

	const loadLive = useCallback(async (showBusy = true) => {
		if (showBusy) setLiveBusy(true);
		setLiveError('');
		try {
			const result = await backendData('/api/market/tbc-usd', undefined, false, AbortSignal.timeout(12_000));
			setLive(result as LiveMarketSnapshot);
		} catch (error) {
			setLiveError(error instanceof Error ? error.message : 'Live market data is unavailable.');
		} finally {
			if (showBusy) setLiveBusy(false);
		}
	}, []);

	useEffect(() => {
		const timer = window.setInterval(() => setNow(Date.now()), 1_000);
		return () => window.clearInterval(timer);
	}, []);

	useEffect(() => {
		void loadLive();
		const timer = window.setInterval(() => {
			if (document.visibilityState === 'visible') void loadLive(false);
		}, 30_000);
		return () => window.clearInterval(timer);
	}, [loadLive]);

	const quote = useMemo(() => {
		const hyperliquid = positiveNumber(hyperliquidUsdc);
		const conversion = positiveNumber(usdcUsdt);
		const lbank = positiveNumber(lbankUsdt);
		const mexc = positiveNumber(mexcUsdt);
		const stablecoinUsd = positiveNumber(usdtUsd);
		const holding = positiveNumber(walletTbc);
		const observed = timestamp(times.observedAt);
		const issued = timestamp(times.issuedAt);
		const expires = timestamp(times.expiresAt);
		const sourceValuesValid = hyperliquid != null && conversion != null && lbank != null && mexc != null && stablecoinUsd != null;
		const convertedHyperliquid = hyperliquid != null && conversion != null ? hyperliquid * conversion : null;
		const tbcUsdt = sourceValuesValid && convertedHyperliquid != null
			? convertedHyperliquid * HYPERLIQUID_WEIGHT + lbank * LBANK_WEIGHT + mexc * MEXC_WEIGHT
			: null;
		const tbcUsd = tbcUsdt != null && stablecoinUsd != null ? tbcUsdt * stablecoinUsd : null;
		const walletUsd = tbcUsd != null && holding != null ? tbcUsd * holding : null;
		const sources = convertedHyperliquid != null && lbank != null && mexc != null ? [convertedHyperliquid, lbank, mexc] : [];
		const spreadPercent = tbcUsdt != null && sources.length
			? (Math.max(...sources) - Math.min(...sources)) / tbcUsdt * 100
			: null;

		let status: 'usable' | 'expired' | 'invalid' = 'usable';
		let reason = 'All required learning checks pass. This is still not a signed live quote.';
		if (!sourceValuesValid) {
			status = 'invalid';
			reason = 'Every required market and conversion price must be greater than zero.';
		} else if (observed == null || issued == null || expires == null) {
			status = 'invalid';
			reason = 'Observed, issued and expiry times are required.';
		} else if (observed > issued || issued >= expires) {
			status = 'invalid';
			reason = 'Expected ordering: observedAt ≤ issuedAt < expiresAt.';
		} else if (observed > now + 60_000) {
			status = 'invalid';
			reason = 'The market observation is more than one minute in the future.';
		} else if (now >= expires) {
			status = 'expired';
			reason = 'The report has reached expiresAt and must not be used.';
		}

		return { convertedHyperliquid, tbcUsdt, tbcUsd, walletUsd, spreadPercent, status, reason };
	}, [hyperliquidUsdc, usdcUsdt, lbankUsdt, mexcUsdt, usdtUsd, walletTbc, times, now]);

	const report = {
		schemaVersion: 'learning-only',
		pair: 'TBC/USD',
		roundId: roundId.trim() || 'missing',
		price: quote.tbcUsd == null ? null : quote.tbcUsd.toFixed(8),
		decimals: 8,
		observedAt: times.observedAt ? new Date(times.observedAt).toISOString() : null,
		issuedAt: times.issuedAt ? new Date(times.issuedAt).toISOString() : null,
		expiresAt: times.expiresAt ? new Date(times.expiresAt).toISOString() : null,
		status: quote.status,
		signerKeyId: null,
		signature: null,
	};

	function resetExample() {
		setHyperliquidUsdc('3.10');
		setUsdcUsdt('0.9998');
		setLbankUsdt('3.08');
		setMexcUsdt('3.12');
		setUsdtUsd('0.9995');
		setWalletTbc('2');
		setRoundId('learning-round-1');
		setTimes(initialTimes());
	}

	const displayedLiveUsd = live?.strictEstimate.tbcUsd ?? live?.indicativeEstimate.tbcUsd ?? null;
	const isStrictLive = live?.strictEstimate.status === 'available';
	const coverage = live ? Math.round(live.indicativeEstimate.coverageWeight * 100) : 0;

	return (
		<section className="card history-card oracle-market-page">
			<header className="history-titlebar">
				<div>
					<p className="eyebrow">ORACLE LEARNING LAB</p>
					<h1>Market</h1>
					<p className="intro">Build a TBC/USD reference quote from market inputs, then inspect its timing and trust checks.</p>
				</div>
				<button type="button" className="history-secondary" onClick={resetExample}>Reset example</button>
			</header>

			<section className="oracle-live-panel" aria-labelledby="live-tbc-price-heading" aria-busy={liveBusy}>
				<div className="oracle-live-heading">
					<div>
						<p className="eyebrow">PUBLIC EXCHANGE MARKET DATA</p>
						<h2 id="live-tbc-price-heading">Live value of 1 TBC</h2>
					</div>
					<div className="oracle-live-actions">
						{live && <span className={`oracle-live-badge ${isStrictLive ? 'complete' : 'partial'}`}>{isStrictLive ? 'Complete composite' : `Partial · ${coverage}% weight`}</span>}
						<button type="button" className="history-secondary" disabled={liveBusy} onClick={() => void loadLive()}>{liveBusy ? 'Refreshing…' : 'Refresh live price'}</button>
					</div>
				</div>
				<div className="oracle-live-summary" aria-live="polite">
					<div>
						<span>Estimated market value</span>
						<strong>1 TBC ≈ {displayedLiveUsd == null ? '—' : `US$${decimal(displayedLiveUsd, 6)}`}</strong>
						<small>{live ? `Updated ${displayTime(live.generatedAt)} · backend cache ${live.cacheSeconds}s` : 'Loading public order books…'}</small>
					</div>
					{live && <p className={isStrictLive ? 'success' : 'warning'}>{isStrictLive ? live.strictEstimate.reason : live.indicativeEstimate.reason}</p>}
				</div>
				{liveError && <p className="result error">Could not refresh live market data: {liveError}</p>}
				{live && (
					<div className="oracle-live-sources">
						{live.sources.map((source) => (
							<article key={`${source.venue}-${source.pair}`} className={source.status === 'available' ? '' : 'unavailable'}>
								<header><strong>{source.venue}</strong><span>{source.pair}{source.weight == null ? '' : ` · ${Math.round(source.weight * 100)}%`}</span></header>
								<b>{source.midpoint == null ? 'Unavailable' : decimal(source.midpoint, 8)}</b>
								<small>{source.midpoint == null ? source.error : `Bid ${decimal(source.bid)} · Ask ${decimal(source.ask)}`}</small>
							</article>
						))}
					</div>
				)}
				{live && <p className="oracle-live-disclaimer">{live.disclaimer}</p>}
			</section>

			<aside className="oracle-learning-notice">
				<strong>Manual learning simulator below.</strong> Its editable values are separate from the live market estimate above. Neither section is a signed Oracle report or safe for borrowing and liquidation.
			</aside>

			<div className="oracle-market-grid">
				<section className="oracle-market-panel" aria-labelledby="market-sources-heading">
					<div className="oracle-section-heading">
						<div><span>Step 1</span><h2 id="market-sources-heading">Market sources</h2></div>
						<small>All sources are required</small>
					</div>
					<div className="oracle-input-grid">
						<label>Hyperliquid · TBC/USDC<input inputMode="decimal" value={hyperliquidUsdc} onChange={(event) => setHyperliquidUsdc(event.target.value)} /></label>
						<label>Kraken · USDC/USDT<input inputMode="decimal" value={usdcUsdt} onChange={(event) => setUsdcUsdt(event.target.value)} /></label>
						<label>LBank · TBC/USDT<input inputMode="decimal" value={lbankUsdt} onChange={(event) => setLbankUsdt(event.target.value)} /></label>
						<label>MEXC · TBC/USDT<input inputMode="decimal" value={mexcUsdt} onChange={(event) => setMexcUsdt(event.target.value)} /></label>
						<label>USDT/USD reference<input inputMode="decimal" value={usdtUsd} onChange={(event) => setUsdtUsd(event.target.value)} /></label>
						<label>Example wallet · TBC<input inputMode="decimal" value={walletTbc} onChange={(event) => setWalletTbc(event.target.value)} /></label>
					</div>
					<div className="oracle-weight-list" aria-label="Source weights">
						<span>Hyperliquid <strong>50%</strong></span>
						<span>LBank <strong>40%</strong></span>
						<span>MEXC <strong>10%</strong></span>
					</div>
				</section>

				<section className="oracle-market-panel" aria-labelledby="derived-quote-heading">
					<div className="oracle-section-heading"><div><span>Step 2</span><h2 id="derived-quote-heading">Derived quote</h2></div></div>
					<dl className="oracle-quote-values">
						<div><dt>Converted Hyperliquid</dt><dd>{decimal(quote.convertedHyperliquid)} <small>TBC/USDT</small></dd></div>
						<div><dt>Weighted TBC/USDT</dt><dd>{decimal(quote.tbcUsdt)} <small>USDT</small></dd></div>
						<div className="oracle-primary-value"><dt>Derived TBC/USD</dt><dd>{decimal(quote.tbcUsd)} <small>USD</small></dd></div>
						<div><dt>Example wallet value</dt><dd>{decimal(quote.walletUsd, 4)} <small>USD</small></dd></div>
						<div><dt>Source range</dt><dd>{decimal(quote.spreadPercent, 4)} <small>%</small></dd></div>
					</dl>
					<div className="oracle-formula">
						<code>TBC/USDT = (Hyperliquid × USDC/USDT × 50%) + (LBank × 40%) + (MEXC × 10%)</code>
						<code>TBC/USD = TBC/USDT × USDT/USD</code>
					</div>
					<p className="oracle-threshold-note">Source deviation is displayed for learning only. The official acceptance threshold has not been provided.</p>
				</section>
			</div>

			<section className="oracle-market-panel oracle-report-panel" aria-labelledby="report-lifecycle-heading">
				<div className="oracle-section-heading">
					<div><span>Step 3</span><h2 id="report-lifecycle-heading">Report lifecycle</h2></div>
					<strong className={`oracle-quote-status oracle-quote-status-${quote.status}`} role="status">{quote.status === 'usable' ? 'Locally usable' : quote.status === 'expired' ? 'Expired' : 'Invalid'}</strong>
				</div>
				<div className="oracle-report-grid">
					<label>Round ID<input value={roundId} onChange={(event) => setRoundId(event.target.value)} /></label>
					<label>Observed at<input type="datetime-local" value={times.observedAt} onChange={(event) => setTimes((current) => ({ ...current, observedAt: event.target.value }))} /></label>
					<label>Issued at<input type="datetime-local" value={times.issuedAt} onChange={(event) => setTimes((current) => ({ ...current, issuedAt: event.target.value }))} /></label>
					<label>Expires at<input type="datetime-local" value={times.expiresAt} onChange={(event) => setTimes((current) => ({ ...current, expiresAt: event.target.value }))} /></label>
				</div>
				<p className={`result ${quote.status === 'usable' ? 'success' : quote.status === 'expired' ? 'warning' : 'error'}`}>{quote.reason}</p>
				<div className="oracle-checks">
					<div><span>✓</span><p><strong>Pair and round</strong>Bind the report to one price pair and a unique round.</p></div>
					<div><span>✓</span><p><strong>Freshness</strong>Check observedAt and expiresAt instead of trusting the displayed price alone.</p></div>
					<div className="oracle-check-missing"><span>!</span><p><strong>Signature not verified</strong>The official schema, signer public key and test vectors are still required.</p></div>
					<div className="oracle-check-missing"><span>!</span><p><strong>Live availability not checked</strong>A non-expired report can still be suspended when a required source fails.</p></div>
				</div>
				<details className="oracle-report-preview">
					<summary>View learning report JSON</summary>
					<pre>{JSON.stringify(report, null, 2)}</pre>
				</details>
			</section>
		</section>
	);
}
