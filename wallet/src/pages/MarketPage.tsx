import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
	MARKET_FEED_STATES,
	MARKET_QUALITY_POLICY,
	MARKET_QUALITY_REJECTION_CODES,
	MARKET_SOURCE_SPECS,
	MARKET_STREAM_VERSION,
	MARKET_TRANSPORTS,
	marketCompositeWeight,
	type MarketFeedState,
	type MarketQualityRejectionCode,
	type MarketRole,
	type MarketSourceKey,
	type MarketSourceProvenance,
	type MarketTransport,
	type MarketVenue,
} from '../../../shared/src/config/market';
import { backendData } from '../services/backendClient';
import { openBoundedWebSocket, type BoundedSocketState } from '../utils/boundedWebSocket';
import { deriveMarketConfidence, type MarketConfidenceLevel } from '../utils/marketConfidence';
import OracleSigningReadiness from '../components/market/OracleSigningReadiness';
import MarketSourceProvenancePanel from '../components/market/MarketSourceProvenance';
import { parseMarketSourceProvenance } from '../services/marketSourceProvenance';

const HYPERLIQUID_WEIGHT = marketCompositeWeight('hyperliquid-tbc-usdc');
const LBANK_WEIGHT = marketCompositeWeight('lbank-tbc-usdt');
const MEXC_WEIGHT = marketCompositeWeight('mexc-tbc-usdt');
const COMPOSITE_SOURCE_SPECS = MARKET_SOURCE_SPECS.filter((source) => source.weight != null);
const EXAMPLE_MARKET_INPUTS = {
	walletTbc: '2',
	roundId: 'learning-round-1',
};

const CONFIDENCE_LABELS: ReadonlyArray<{ level: MarketConfidenceLevel; label: string; explanation: string }> = [
	{ level: 'high', label: 'High', explanation: 'A fresh strict quote is available, all sources pass, coverage is complete, and all live WebSocket connections are working.' },
	{ level: 'limited', label: 'Limited', explanation: 'A fresh reference value is available, but coverage, a quality check, or delivery is degraded. The value may be indicative.' },
	{ level: 'unavailable', label: 'Unavailable', explanation: 'No usable fresh TBC/USD estimate is available, or the snapshot or a contributing source is stale. The price is hidden until a usable fresh update arrives.' },
];

function ConfidenceChip({ current }: { current: MarketConfidenceLevel }) {
	const [hovered, setHovered] = useState(false);
	const [focused, setFocused] = useState(false);
	const [pinned, setPinned] = useState(false);
	const open = hovered || focused || pinned;
	const label = CONFIDENCE_LABELS.find((item) => item.level === current)?.label ?? 'Unavailable';
	return (
		<div className="oracle-confidence-chip-container" onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)} onBlur={(event) => {
			if (!event.currentTarget.contains(event.relatedTarget)) { setFocused(false); setPinned(false); }
		}} onKeyDown={(event) => {
			if (event.key === 'Escape') { setHovered(false); setFocused(false); setPinned(false); }
		}}>
			<button type="button" className={`oracle-confidence-chip confidence-${current}`} aria-label={`${label}, current reference confidence. Explain confidence levels`}
				aria-describedby={open ? 'market-confidence-tooltip' : undefined} onFocus={(event) => setFocused(event.currentTarget.matches(':focus-visible'))}
				onClick={() => setPinned((previous) => !previous)}>{label} <span className="oracle-confidence-help-icon" aria-hidden="true">?</span></button>
			{open && <div className="oracle-confidence-tooltip" id="market-confidence-tooltip" role="tooltip">
				{CONFIDENCE_LABELS.map((item) => <div className="oracle-confidence-tooltip-row" key={item.level}>
					<strong>{item.label}{item.level === current && <small>Current</small>}</strong><div>{item.explanation}</div>
				</div>)}
			</div>}
		</div>
	);
}

function weightPercent(weight: number) {
	return `${(weight * 100).toFixed(4).replace(/\.?0+$/, '')}%`;
}

const COMPOSITE_FORMULA = `TBC/USDT = ${COMPOSITE_SOURCE_SPECS.map((source) => {
	const conversion = source.pair.endsWith('/USDC') ? ' × USDC/USDT' : '';
	return `(${source.venue}${conversion} × ${weightPercent(source.weight)})`;
}).join(' + ')}`;

interface LiveMarketSource {
	key: MarketSourceKey;
	venue: MarketVenue;
	pair: string;
	role: MarketRole;
	weight: number | null;
	status: 'available' | 'unavailable';
	transport: MarketTransport;
	streamState: MarketFeedState;
	bid: number | null;
	ask: number | null;
	midpoint: number | null;
	observedAt: string | null;
	receivedAt: string | null;
	error: string | null;
	provenance: MarketSourceProvenance | null;
	quality: {
		accepted: boolean;
		spreadBps: number | null;
		sourceAgeMs: number | null;
		receiptLagMs: number | null;
		observationSkewMs: number | null;
		deviationFromMedianBps: number | null;
		stablecoinPegDeviationBps: number | null;
		rejectionReasons: Array<{ code: MarketQualityRejectionCode; message: string }>;
	};
}

interface LiveMarketSnapshot {
	generatedAt: string;
	mode: 'websocket-aggregator';
	fallbackPollSeconds: number;
	sourceStaleSeconds: number;
	qualityPolicy: typeof MARKET_QUALITY_POLICY;
	strictEstimate: { status: 'available' | 'suspended'; tbcUsdt: number | null; tbcUsd: number | null; reason: string };
	indicativeEstimate: { tbcUsdt: number | null; tbcUsd: number | null; coverageWeight: number; reason: string };
	sources: LiveMarketSource[];
	disclaimer: string;
}

function marketObject(value: unknown, message: string) {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(message);
	return value as Record<string, unknown>;
}

function marketText(value: unknown, message: string) {
	if (typeof value !== 'string' || !value.trim()) throw new Error(message);
	return value;
}

function marketPrice(value: unknown, message: string) {
	if (value === null) return null;
	if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new Error(message);
	return value;
}

function marketMetric(value: unknown, message: string) {
	if (value === null) return null;
	if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error(message);
	return value;
}

function marketSignedMetric(value: unknown, message: string) {
	if (value === null) return null;
	if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(message);
	return value;
}

function marketPositiveInteger(value: unknown, message: string) {
	if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) throw new Error(message);
	return value;
}

function approximatelyEqual(left: number, right: number) {
	return Math.abs(left - right) <= Math.max(1e-10, Math.max(Math.abs(left), Math.abs(right)) * 1e-8);
}

function parseLiveMarketSnapshot(value: unknown): LiveMarketSnapshot {
	const snapshot = marketObject(value, 'Invalid live market snapshot.');
	const generatedAt = marketText(snapshot.generatedAt, 'Invalid market generation time.');
	const generatedAtMs = Date.parse(generatedAt);
	if (!Number.isFinite(generatedAtMs)) throw new Error('Invalid market generation time.');
	if (snapshot.mode !== 'websocket-aggregator') throw new Error('Invalid market delivery mode.');
	const fallbackPollSeconds = marketPositiveInteger(snapshot.fallbackPollSeconds, 'Invalid market fallback interval.');
	const sourceStaleSeconds = marketPositiveInteger(snapshot.sourceStaleSeconds, 'Invalid market source freshness interval.');
	const qualityPolicy = marketObject(snapshot.qualityPolicy, 'Invalid market quality policy.');
	for (const [key, expected] of Object.entries(MARKET_QUALITY_POLICY)) {
		if (qualityPolicy[key] !== expected) throw new Error('Unsupported market quality policy.');
	}
	const strict = marketObject(snapshot.strictEstimate, 'Invalid strict market estimate.');
	if (strict.status !== 'available' && strict.status !== 'suspended') throw new Error('Invalid strict market status.');
	const indicative = marketObject(snapshot.indicativeEstimate, 'Invalid indicative market estimate.');
	if (typeof indicative.coverageWeight !== 'number' || !Number.isFinite(indicative.coverageWeight) || indicative.coverageWeight < 0 || indicative.coverageWeight > 1) throw new Error('Invalid market coverage.');
	if (!Array.isArray(snapshot.sources) || snapshot.sources.length !== MARKET_SOURCE_SPECS.length) throw new Error('Invalid market sources.');
	const transports: ReadonlySet<string> = new Set(MARKET_TRANSPORTS);
	const streamStates: ReadonlySet<string> = new Set(MARKET_FEED_STATES);
	const qualityRejectionCodes: ReadonlySet<string> = new Set(MARKET_QUALITY_REJECTION_CODES);
	const sourceKeys = new Set<MarketSourceKey>();
	const sources = snapshot.sources.map((value): LiveMarketSource => {
		const source = marketObject(value, 'Invalid live market source.');
		const key = marketText(source.key, 'Invalid market source key.');
		const expected = MARKET_SOURCE_SPECS.find((spec) => spec.key === key);
		if (!expected || sourceKeys.has(expected.key)) throw new Error('Unexpected or duplicate live market source.');
		sourceKeys.add(expected.key);
		if (source.venue !== expected.venue || source.role !== expected.role || (source.status !== 'available' && source.status !== 'unavailable')) throw new Error('Invalid live market source.');
		if (!transports.has(String(source.transport)) || !streamStates.has(String(source.streamState))) throw new Error('Invalid live market source connection state.');
		const pair = marketText(source.pair, 'Invalid market pair.');
		if (pair !== expected.pair) throw new Error('Unexpected live market pair.');
		const weight = source.weight === null ? null : marketPrice(source.weight, 'Invalid market source weight.');
		if (weight !== expected.weight) throw new Error('Invalid market source weight.');
		const observedAt = source.observedAt === null ? null : marketText(source.observedAt, 'Invalid market observation time.');
		if (observedAt && !Number.isFinite(Date.parse(observedAt))) throw new Error('Invalid market observation time.');
		const receivedAt = source.receivedAt === null ? null : marketText(source.receivedAt, 'Invalid market receipt time.');
		if (receivedAt && !Number.isFinite(Date.parse(receivedAt))) throw new Error('Invalid market receipt time.');
		const error = source.error === null ? null : marketText(source.error, 'Invalid market source error.');
		const bid = marketPrice(source.bid, 'Invalid market bid.');
		const ask = marketPrice(source.ask, 'Invalid market ask.');
		const midpoint = marketPrice(source.midpoint, 'Invalid market midpoint.');
		const quality = marketObject(source.quality, 'Invalid market source quality.');
		if (typeof quality.accepted !== 'boolean') throw new Error('Invalid market source quality decision.');
		if (!Array.isArray(quality.rejectionReasons)) throw new Error('Invalid market source quality reasons.');
		const rejectionCodes = new Set<MarketQualityRejectionCode>();
		const rejectionReasons = quality.rejectionReasons.map((value) => {
			const rejection = marketObject(value, 'Invalid market source rejection reason.');
			const code = marketText(rejection.code, 'Invalid market source rejection code.');
			if (!qualityRejectionCodes.has(code) || rejectionCodes.has(code as MarketQualityRejectionCode)) {
				throw new Error('Unknown or duplicate market source rejection code.');
			}
			rejectionCodes.add(code as MarketQualityRejectionCode);
			return {
				code: code as MarketQualityRejectionCode,
				message: marketText(rejection.message, 'Invalid market source rejection message.'),
			};
		});
		const parsedQuality: LiveMarketSource['quality'] = {
			accepted: quality.accepted,
			spreadBps: marketMetric(quality.spreadBps, 'Invalid market source spread.'),
			sourceAgeMs: marketMetric(quality.sourceAgeMs, 'Invalid market source age.'),
			receiptLagMs: marketSignedMetric(quality.receiptLagMs, 'Invalid market source receipt lag.'),
			observationSkewMs: marketMetric(quality.observationSkewMs, 'Invalid market source observation skew.'),
			deviationFromMedianBps: marketMetric(quality.deviationFromMedianBps, 'Invalid market source median deviation.'),
			stablecoinPegDeviationBps: marketMetric(quality.stablecoinPegDeviationBps, 'Invalid stablecoin peg deviation.'),
			rejectionReasons,
		};
		const provenance = parseMarketSourceProvenance(source.provenance, expected.key, source.transport as MarketTransport, source.status);
		const observedAtMs = observedAt == null ? null : Date.parse(observedAt);
		const receivedAtMs = receivedAt == null ? null : Date.parse(receivedAt);
		const expectedAgeMs = observedAtMs == null || receivedAtMs == null
			? null
			: Math.max(0, generatedAtMs - Math.min(observedAtMs, receivedAtMs));
		const expectedReceiptLagMs = observedAtMs == null || receivedAtMs == null ? null : receivedAtMs - observedAtMs;
		if (expectedAgeMs == null ? parsedQuality.sourceAgeMs != null : parsedQuality.sourceAgeMs == null || !approximatelyEqual(parsedQuality.sourceAgeMs, expectedAgeMs)) {
			throw new Error('Inconsistent market source age metric.');
		}
		if (expectedReceiptLagMs == null ? parsedQuality.receiptLagMs != null : parsedQuality.receiptLagMs == null || !approximatelyEqual(parsedQuality.receiptLagMs, expectedReceiptLagMs)) {
			throw new Error('Inconsistent market source receipt lag.');
		}
		if (source.status === 'available') {
			if (source.transport === 'none' || bid == null || ask == null || midpoint == null || observedAt == null || receivedAt == null || error != null) throw new Error('Inconsistent available market source.');
			if (ask < bid || !approximatelyEqual(midpoint, (bid + ask) / 2)) throw new Error('Invalid live market order book.');
			const expectedSpreadBps = Math.abs(ask - bid) / midpoint * 10_000;
			if (parsedQuality.spreadBps == null || !approximatelyEqual(parsedQuality.spreadBps, expectedSpreadBps)) throw new Error('Inconsistent market source spread.');
			const expectedPegDeviationBps = expected.role === 'conversion' ? Math.abs(midpoint - 1) * 10_000 : null;
			if (expectedPegDeviationBps == null ? parsedQuality.stablecoinPegDeviationBps != null : parsedQuality.stablecoinPegDeviationBps == null || !approximatelyEqual(parsedQuality.stablecoinPegDeviationBps, expectedPegDeviationBps)) {
				throw new Error('Inconsistent stablecoin peg deviation.');
			}
		} else if (bid != null || ask != null || midpoint != null || error == null) {
			throw new Error('Inconsistent unavailable market source.');
		}
		if (expected.role === 'conversion' && parsedQuality.observationSkewMs != null) throw new Error('Unexpected conversion observation skew.');
		if (parsedQuality.accepted !== (source.status === 'available' && rejectionReasons.length === 0)) {
			throw new Error('Inconsistent market source quality decision.');
		}
		return {
			key: expected.key, venue: expected.venue, pair,
			role: expected.role, weight, status: source.status,
			transport: source.transport as LiveMarketSource['transport'], streamState: source.streamState as LiveMarketSource['streamState'],
			bid, ask, midpoint, observedAt, receivedAt, error, provenance, quality: parsedQuality,
		};
	});
	const strictTbcUsdt = marketPrice(strict.tbcUsdt, 'Invalid strict TBC/USDT estimate.');
	const strictTbcUsd = marketPrice(strict.tbcUsd, 'Invalid strict TBC/USD estimate.');
	const indicativeTbcUsdt = marketPrice(indicative.tbcUsdt, 'Invalid indicative TBC/USDT estimate.');
	const indicativeTbcUsd = marketPrice(indicative.tbcUsd, 'Invalid indicative TBC/USD estimate.');
	const bySource = new Map(sources.map((source) => [source.key, source]));
	const hyperliquid = bySource.get('hyperliquid-tbc-usdc')!;
	const lbank = bySource.get('lbank-tbc-usdt')!;
	const mexc = bySource.get('mexc-tbc-usdt')!;
	const usdcUsdt = bySource.get('kraken-usdc-usdt')!;
	const usdtUsd = bySource.get('kraken-usdt-usd')!;
	const usable = (source: LiveMarketSource) => source.status === 'available' && source.quality.accepted && source.midpoint != null;
	const weightedCandidates: Array<{ price: number | null; weight: number }> = [
		{ price: usable(hyperliquid) && usable(usdcUsdt) ? hyperliquid.midpoint! * usdcUsdt.midpoint! : null, weight: HYPERLIQUID_WEIGHT },
		{ price: usable(lbank) ? lbank.midpoint : null, weight: LBANK_WEIGHT },
		{ price: usable(mexc) ? mexc.midpoint : null, weight: MEXC_WEIGHT },
	];
	const weightedMarkets = weightedCandidates.filter((entry): entry is { price: number; weight: number } => entry.price != null);
	const expectedCoverage = weightedMarkets.reduce((total, entry) => total + entry.weight, 0);
	const expectedIndicativeUsdt = expectedCoverage > 0
		? weightedMarkets.reduce((total, entry) => total + entry.price * entry.weight, 0) / expectedCoverage
		: null;
	const expectedIndicativeUsd = expectedIndicativeUsdt != null && usable(usdtUsd) ? expectedIndicativeUsdt * usdtUsd.midpoint! : null;
	if (!approximatelyEqual(indicative.coverageWeight, expectedCoverage)
		|| (expectedIndicativeUsdt == null ? indicativeTbcUsdt != null : indicativeTbcUsdt == null || !approximatelyEqual(indicativeTbcUsdt, expectedIndicativeUsdt))
		|| (expectedIndicativeUsd == null ? indicativeTbcUsd != null : indicativeTbcUsd == null || !approximatelyEqual(indicativeTbcUsd, expectedIndicativeUsd))) {
		throw new Error('Inconsistent indicative market estimate.');
	}
	const allSourcesAccepted = sources.every(usable);
	if (strict.status === 'available') {
		if (!allSourcesAccepted || strictTbcUsdt == null || strictTbcUsd == null || expectedIndicativeUsdt == null || expectedIndicativeUsd == null
			|| !approximatelyEqual(strictTbcUsdt, expectedIndicativeUsdt) || !approximatelyEqual(strictTbcUsd, expectedIndicativeUsd)) {
			throw new Error('Inconsistent strict market estimate.');
		}
	} else if (allSourcesAccepted || strictTbcUsdt != null || strictTbcUsd != null) {
		throw new Error('Inconsistent suspended market estimate.');
	}
	return {
		generatedAt, mode: snapshot.mode, fallbackPollSeconds, sourceStaleSeconds,
		qualityPolicy: MARKET_QUALITY_POLICY,
		strictEstimate: {
			status: strict.status, tbcUsdt: strictTbcUsdt,
			tbcUsd: strictTbcUsd, reason: marketText(strict.reason, 'Invalid strict estimate reason.'),
		},
		indicativeEstimate: {
			tbcUsdt: indicativeTbcUsdt,
			tbcUsd: indicativeTbcUsd, coverageWeight: indicative.coverageWeight,
			reason: marketText(indicative.reason, 'Invalid indicative estimate reason.'),
		},
		sources, disclaimer: marketText(snapshot.disclaimer, 'Invalid market disclaimer.'),
	};
}

function parseLiveMarketMessage(data: string) {
	const message = marketObject(JSON.parse(data), 'Invalid live market message.');
	if (message.type !== 'market-snapshot') throw new Error('Unexpected live market message.');
	if (message.version !== MARKET_STREAM_VERSION) throw new Error('Unsupported live market message version.');
	return parseLiveMarketSnapshot(message.data);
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

function isoDate(value: string) {
	const parsed = timestamp(value);
	return parsed == null ? null : new Date(parsed).toISOString();
}

function validRoundId(value: string) {
	return /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value.trim());
}

function decimal(value: number | null, digits = 8) {
	return value == null ? '—' : value.toFixed(digits).replace(/\.?0+$/, '');
}

function marketInputValue(value: number | null) {
	return value == null ? '' : decimal(value);
}

function displayTime(value: string | null | undefined) {
	if (!value || !Number.isFinite(Date.parse(value))) return '—';
	return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' }).format(new Date(value));
}

function sourceTransportLabel(transport: LiveMarketSource['transport']) {
	if (transport === 'websocket') return 'Exchange WebSocket';
	if (transport === 'rest-fallback') return 'REST fallback';
	return 'No quote transport';
}

function sourceStateLabel(state: LiveMarketSource['streamState']) {
	if (state === 'live') return 'Live';
	if (state === 'retrying') return 'Retrying';
	if (state === 'fallback') return 'Fallback active';
	if (state === 'connecting') return 'Connecting';
	if (state === 'stopped') return 'Stopped';
	return 'Idle';
}

function durationMetric(value: number) {
	const absolute = Math.abs(value);
	const formatted = absolute >= 1_000 ? `${decimal(absolute / 1_000, 2)}s` : `${decimal(absolute, 0)}ms`;
	return value < 0 ? `−${formatted}` : formatted;
}

function sourceQualitySummary(quality: LiveMarketSource['quality']) {
	const metrics: string[] = [];
	if (quality.spreadBps != null) metrics.push(`Spread ${decimal(quality.spreadBps, 2)} bps`);
	if (quality.sourceAgeMs != null) metrics.push(`Age ${durationMetric(quality.sourceAgeMs)}`);
	if (quality.receiptLagMs != null) metrics.push(`Receipt lag ${durationMetric(quality.receiptLagMs)}`);
	if (quality.observationSkewMs != null) metrics.push(`Time skew ${durationMetric(quality.observationSkewMs)}`);
	if (quality.deviationFromMedianBps != null) metrics.push(`Median Δ ${decimal(quality.deviationFromMedianBps, 2)} bps`);
	if (quality.stablecoinPegDeviationBps != null) metrics.push(`Peg Δ ${decimal(quality.stablecoinPegDeviationBps, 2)} bps`);
	return metrics.length ? metrics.join(' · ') : 'Quality metrics unavailable';
}

export default function MarketPage() {
	const [walletTbc, setWalletTbc] = useState(EXAMPLE_MARKET_INPUTS.walletTbc);
	const [roundId, setRoundId] = useState(EXAMPLE_MARKET_INPUTS.roundId);
	const [times, setTimes] = useState(initialTimes);
	const [now, setNow] = useState(() => Date.now());
	const [live, setLive] = useState<LiveMarketSnapshot | null>(null);
	const [liveBusy, setLiveBusy] = useState(true);
	const [liveError, setLiveError] = useState('');
	const [realtime, setRealtime] = useState<BoundedSocketState>('off');
	const latestGeneratedAt = useRef(Number.NEGATIVE_INFINITY);
	const liveRevision = useRef(0);
	const latestHttpRequest = useRef(0);

	const acceptLiveSnapshot = useCallback((snapshot: LiveMarketSnapshot) => {
		const generatedAt = Date.parse(snapshot.generatedAt);
		if (generatedAt <= latestGeneratedAt.current) return false;
		latestGeneratedAt.current = generatedAt;
		liveRevision.current += 1;
		setLive(snapshot);
		return true;
	}, []);

	const loadLive = useCallback(async () => {
		const requestId = latestHttpRequest.current + 1;
		latestHttpRequest.current = requestId;
		const revisionAtStart = liveRevision.current;
		setLiveBusy(true);
		setLiveError('');
		try {
			const result = await backendData('/api/market/tbc-usd', undefined, false, AbortSignal.timeout(12_000));
			if (requestId !== latestHttpRequest.current || liveRevision.current !== revisionAtStart) return;
			acceptLiveSnapshot(parseLiveMarketSnapshot(result));
			setLiveError('');
		} catch (error) {
			if (requestId === latestHttpRequest.current && liveRevision.current === revisionAtStart) {
				setLiveError(error instanceof Error ? error.message : 'Live market data is unavailable.');
			}
		} finally {
			if (requestId === latestHttpRequest.current) setLiveBusy(false);
		}
	}, [acceptLiveSnapshot]);

	useEffect(() => {
		const timer = window.setInterval(() => setNow(Date.now()), 1_000);
		return () => window.clearInterval(timer);
	}, []);

	useEffect(() => {
		void loadLive();
	}, [loadLive]);

	useEffect(() => {
		const controller = new AbortController();
		let fallbackUsed = false;
		let invalidStreamMessage = false;
		const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
		const disconnect = openBoundedWebSocket({
			url: `${protocol}//${window.location.host}/api/market/tbc-usd/ws`, signal: controller.signal,
			onState: (next) => {
				setRealtime(next);
				if (next === 'stopped' && !fallbackUsed && !invalidStreamMessage) {
					fallbackUsed = true;
					void loadLive();
				}
			},
			onMessage: (data) => {
				try {
					if (acceptLiveSnapshot(parseLiveMarketMessage(data))) setLiveError('');
				} catch (error) {
					invalidStreamMessage = true;
					setLiveError(error instanceof Error ? error.message : 'The live market stream returned invalid data.');
					throw error;
				}
			},
		});
		return () => {
			controller.abort();
			disconnect();
		};
	}, [acceptLiveSnapshot, loadLive]);

	const liveSourcesByKey = useMemo(() => new Map<MarketSourceKey, LiveMarketSource>(
		(live?.sources ?? []).map((source) => [source.key, source]),
	), [live]);
	const availableMidpoint = (key: MarketSourceKey) => {
		const source = liveSourcesByKey.get(key);
		if (!live || source?.status !== 'available' || !source.quality.accepted || source.midpoint == null || !source.observedAt || !source.receivedAt) return null;
		const observedAt = Date.parse(source.observedAt);
		const receivedAt = Date.parse(source.receivedAt);
		const staleAfterMs = live.sourceStaleSeconds * 1_000;
		const fresh = Number.isFinite(observedAt) && Number.isFinite(receivedAt)
			&& observedAt <= now + 60_000 && receivedAt <= now + 60_000
			&& now - observedAt <= staleAfterMs && now - receivedAt <= staleAfterMs;
		return fresh ? source.midpoint : null;
	};
	const hyperliquidUsdc = availableMidpoint('hyperliquid-tbc-usdc');
	const usdcUsdt = availableMidpoint('kraken-usdc-usdt');
	const lbankUsdt = availableMidpoint('lbank-tbc-usdt');
	const mexcUsdt = availableMidpoint('mexc-tbc-usdt');
	const usdtUsd = availableMidpoint('kraken-usdt-usd');

	const quote = useMemo(() => {
		const hyperliquid = hyperliquidUsdc;
		const conversion = usdcUsdt;
		const lbank = lbankUsdt;
		const mexc = mexcUsdt;
		const stablecoinUsd = usdtUsd;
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
		if (!validRoundId(roundId)) {
			status = 'invalid';
			reason = 'Round ID must start with a letter or number and use only letters, numbers, dots, underscores, colons or hyphens.';
		} else if (!sourceValuesValid) {
			status = 'invalid';
			reason = 'Waiting for every required live market and conversion source.';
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
	}, [hyperliquidUsdc, usdcUsdt, lbankUsdt, mexcUsdt, usdtUsd, walletTbc, roundId, times, now]);

	const report = {
		schemaVersion: 'learning-only',
		pair: 'TBC/USD',
		roundId: validRoundId(roundId) ? roundId.trim() : null,
		price: quote.tbcUsd == null ? null : quote.tbcUsd.toFixed(8),
		decimals: 8,
		observedAt: isoDate(times.observedAt),
		issuedAt: isoDate(times.issuedAt),
		expiresAt: isoDate(times.expiresAt),
		status: quote.status,
		signerKeyId: null,
		signature: null,
	};

	function resetExample() {
		setWalletTbc(EXAMPLE_MARKET_INPUTS.walletTbc);
		setRoundId(EXAMPLE_MARKET_INPUTS.roundId);
		setTimes(initialTimes());
	}

	const confidence = deriveMarketConfidence(live, realtime, now, liveError);
	const displayedLiveUsd = confidence.level === 'unavailable'
		? null
		: live?.strictEstimate.tbcUsd ?? live?.indicativeEstimate.tbcUsd ?? null;
	const isStrictLive = live?.strictEstimate.status === 'available';
	const coverage = live ? Math.round(live.indicativeEstimate.coverageWeight * 100) : 0;
	const realtimeLabel = realtime === 'connected' ? 'WebSocket live'
		: realtime === 'reconnecting' ? 'Reconnecting once…'
			: realtime === 'stopped' ? 'Stream stopped · use manual refresh'
				: realtime === 'connecting' ? 'WebSocket connecting…' : 'Live stream off';

	return (
		<section className="card history-card oracle-market-page">
			<header className="history-titlebar">
				<div>
					<p className="eyebrow">ORACLE LEARNING LAB</p>
					<h1>Market</h1>
					<p className="intro">Build a TBC/USD reference quote from market inputs, then inspect its timing and trust checks.</p>
				</div>
				<button type="button" className="history-secondary" onClick={resetExample}>Reset learning fields</button>
			</header>

			<section className="oracle-live-panel" aria-labelledby="live-tbc-price-heading" aria-busy={liveBusy}>
				<div className="oracle-live-heading">
					<div>
						<p className="eyebrow">PUBLIC EXCHANGE MARKET DATA</p>
						<h2 id="live-tbc-price-heading">Live value of 1 TBC</h2>
					</div>
					<div className="oracle-live-actions">
						<span className={`oracle-live-badge ${realtime === 'connected' ? 'complete' : 'partial'}`} role="status" aria-live="polite" aria-atomic="true">{realtimeLabel}</span>
						<span className={`oracle-live-badge confidence-${confidence.level}`} role="status" aria-live="polite" aria-atomic="true">Reference confidence · {confidence.label}</span>
						{live && <span className={`oracle-live-badge ${isStrictLive ? 'complete' : 'partial'}`}>{isStrictLive ? 'Complete composite' : `Partial · ${coverage}% weight`}</span>}
						{live && <span className={`oracle-live-badge ${isStrictLive ? 'complete' : 'blocked'}`}>{isStrictLive ? 'Quality passed' : 'Quality blocked'}</span>}
						<button type="button" className="history-secondary" disabled={liveBusy} aria-label="Fetch the latest market snapshot from the backend" onClick={() => void loadLive()}>{liveBusy ? 'Refreshing…' : 'Refresh live price'}</button>
					</div>
				</div>
				<div className="oracle-live-summary">
					<div>
						<span>Estimated market value</span>
						<strong>1 TBC ≈ {displayedLiveUsd == null ? '—' : `US$${decimal(displayedLiveUsd, 6)}`}</strong>
						<small>{live ? `Updated ${displayTime(live.generatedAt)} · quality policy ${live.qualityPolicy.version} · event-driven backend WebSocket · REST fallback every ${live.fallbackPollSeconds}s · sources stale after ${live.sourceStaleSeconds}s` : 'Connecting to the backend market stream…'}</small>
					</div>
					<article className={`oracle-confidence-card confidence-${confidence.level}`}>
						<header><span>Reference confidence</span><ConfidenceChip current={confidence.level} /></header>
						<p>{confidence.summary}</p>
						<ul>{confidence.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
						{live && <small>Backend decision: {isStrictLive ? live.strictEstimate.reason : live.indicativeEstimate.reason}</small>}
						<small>Display policy: {confidence.policyVersion}</small>
						<small>{confidence.boundary}</small>
					</article>
				</div>
				{liveError && <p className="result error" role="alert">Live market data error: {liveError}</p>}
				{live && (
					<div className="oracle-live-sources">
						{live.sources.map((source) => (
							<article key={source.key} className={`${source.status === 'available' ? '' : 'unavailable'} ${source.quality.accepted ? '' : 'quality-rejected'}`.trim()}>
								<header><strong>{source.venue}</strong><span>{source.pair}{source.weight == null ? '' : ` · ${Math.round(source.weight * 100)}%`}</span></header>
								<div className="oracle-source-badges" aria-label={`${source.venue} feed status`}>
									<span className={`oracle-source-transport oracle-source-transport-${source.transport}`}>{sourceTransportLabel(source.transport)}</span>
									<span className={`oracle-source-state oracle-source-state-${source.streamState}`}>{sourceStateLabel(source.streamState)}</span>
									<span className={`oracle-source-quality oracle-source-quality-${source.quality.accepted ? 'accepted' : 'rejected'}`}>{source.quality.accepted ? 'Accepted' : 'Rejected'}</span>
								</div>
								<b>{source.midpoint == null ? 'Unavailable' : decimal(source.midpoint, 8)}</b>
								<small>{source.midpoint == null ? source.error : `Bid ${decimal(source.bid)} · Ask ${decimal(source.ask)}`}</small>
								<small className="oracle-source-quality-metrics">{sourceQualitySummary(source.quality)}</small>
								{source.quality.rejectionReasons.length > 0 && (
									<ul className="oracle-source-rejections" aria-label={`${source.venue} quality rejection reasons`}>
										{source.quality.rejectionReasons.map((reason) => <li key={reason.code}>{reason.message}</li>)}
									</ul>
								)}
								<small className="oracle-source-time">Received {displayTime(source.receivedAt)}{source.observedAt ? ` · ${source.provenance?.timestampBasis === 'exchange-event' ? 'Exchange event time' : 'Backend receipt fallback'} ${displayTime(source.observedAt)}` : ''}</small>
							</article>
						))}
					</div>
				)}
				{live && <MarketSourceProvenancePanel sources={live.sources} />}
				{live && <p className="oracle-live-disclaimer">{live.disclaimer}</p>}
			</section>


			<aside className="oracle-learning-notice">
				<strong>Live-linked learning simulator below.</strong> Step 1 market prices update automatically from the backend aggregator; only the example wallet amount is editable in that step. This is not a signed Oracle report or safe for borrowing and liquidation.
			</aside>

			<div className="oracle-market-grid">
				<section className="oracle-market-panel" aria-labelledby="market-sources-heading">
					<div className="oracle-section-heading">
						<div><span>Step 1</span><h2 id="market-sources-heading">Market sources</h2></div>
						<small>Live-linked · market prices are read only</small>
					</div>
					<div className="oracle-input-grid">
						<label>Hyperliquid · TBC/USDC<input disabled value={marketInputValue(hyperliquidUsdc)} placeholder="Waiting for live data" title="Updated automatically from the live Hyperliquid feed" /></label>
						<label>Kraken · USDC/USDT<input disabled value={marketInputValue(usdcUsdt)} placeholder="Waiting for live data" title="Updated automatically from the live Kraken feed" /></label>
						<label>LBank · TBC/USDT<input disabled value={marketInputValue(lbankUsdt)} placeholder="Waiting for live data" title="Updated automatically from the live LBank feed" /></label>
						<label>MEXC · TBC/USDT<input disabled value={marketInputValue(mexcUsdt)} placeholder="Waiting for live data" title="Updated automatically from the live MEXC feed" /></label>
						<label>Kraken · USDT/USD<input disabled value={marketInputValue(usdtUsd)} placeholder="Waiting for live data" title="Updated automatically from the live Kraken feed" /></label>
						<label>Example wallet · TBC<input inputMode="decimal" value={walletTbc} onChange={(event) => setWalletTbc(event.target.value)} /></label>
					</div>
					<div className="oracle-weight-list" aria-label="Source weights">
						{COMPOSITE_SOURCE_SPECS.map((source) => <span key={source.key}>{source.venue} <strong>{weightPercent(source.weight)}</strong></span>)}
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
						<code>{COMPOSITE_FORMULA}</code>
						<code>TBC/USD = TBC/USDT × USDT/USD</code>
					</div>
					<p className="oracle-threshold-note">The learning-v1 quality thresholds are illustrative and uncalibrated; they are not an official production risk policy.</p>
				</section>
			</div>

			<section className="oracle-market-panel oracle-report-panel" aria-labelledby="report-lifecycle-heading">
				<div className="oracle-section-heading">
					<div><span>Step 3</span><h2 id="report-lifecycle-heading">Report lifecycle</h2></div>
					<strong className={`oracle-quote-status oracle-quote-status-${quote.status}`} role="status">{quote.status === 'usable' ? 'Learning checks pass' : quote.status === 'expired' ? 'Expired' : 'Invalid'}</strong>
				</div>
				<div className="oracle-report-grid">
					<label>Round ID<input value={roundId} maxLength={128} pattern="[A-Za-z0-9][A-Za-z0-9._:-]*" aria-invalid={!validRoundId(roundId)} onChange={(event) => setRoundId(event.target.value)} /></label>
					<label>Observed at<input type="datetime-local" value={times.observedAt} onChange={(event) => setTimes((current) => ({ ...current, observedAt: event.target.value }))} /></label>
					<label>Issued at<input type="datetime-local" value={times.issuedAt} onChange={(event) => setTimes((current) => ({ ...current, issuedAt: event.target.value }))} /></label>
					<label>Expires at<input type="datetime-local" value={times.expiresAt} onChange={(event) => setTimes((current) => ({ ...current, expiresAt: event.target.value }))} /></label>
				</div>
				<p className={`result ${quote.status === 'usable' ? 'success' : quote.status === 'expired' ? 'warning' : 'error'}`}>{quote.reason}</p>
				<div className="oracle-checks">
					<div><span>✓</span><p><strong>Pair and round</strong>Bind the report to one price pair and a unique round.</p></div>
					<div><span>✓</span><p><strong>Freshness</strong>Check observedAt and expiresAt instead of trusting the displayed price alone.</p></div>
					<div className="oracle-check-missing"><span>!</span><p><strong>Learning preview remains unsigned</strong>This editable preview is deliberately never signed. The separate canonical signing runtime and its current quorum status are shown in Step 4.</p></div>
					<div className={isStrictLive ? '' : 'oracle-check-missing'}><span>{isStrictLive ? '✓' : '!'}</span><p><strong>Source quality gate</strong>{isStrictLive ? 'All required sources currently pass the learning quality policy.' : 'One or more required sources are unavailable or rejected; the strict composite is suspended.'}</p></div>
				</div>
				<details className="oracle-report-preview">
					<summary>View learning report JSON</summary>
					<pre>{JSON.stringify(report, null, 2)}</pre>
				</details>
			</section>

			<OracleSigningReadiness />
		</section>
	);
}
