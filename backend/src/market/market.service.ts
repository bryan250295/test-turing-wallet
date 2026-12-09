import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import {
	MARKET_QUALITY_POLICY,
	MARKET_SOURCE_PROVENANCE_SCHEMA_VERSION,
	MARKET_SOURCE_SPECS,
	marketCompositeWeight,
	marketQuoteIdentity,
	marketRequestSymbol,
	marketSourceSpec,
	type MarketRole,
	type MarketSourceProvenance,
	type MarketVenue,
} from '../../../shared/src/config/market';
import { environment } from '../config/environment';
import { HyperliquidFeed } from './feeds/hyperliquid.feed';
import { KrakenFeed } from './feeds/kraken.feed';
import { LbankFeed } from './feeds/lbank.feed';
import {
	checkedQuote,
	quoteProvenance,
	type MarketFeed,
	type MarketFeedId,
	type MarketFeedQuote,
	type MarketFeedState,
	type MarketFeedStatus,
	type MarketSourceKey,
	type MarketTransport,
} from './feeds/market-feed.types';
import { MexcFeed } from './feeds/mexc.feed';
import { assessMarketQuality, type MarketSourceQuality } from './market-quality';
import { compareMarketQualityV2Shadow } from './market-quality-shadow-v2';

const FALLBACK_POLL_MS = 20_000;
const BROADCAST_COALESCE_MS = 500;
const REQUEST_TIMEOUT_MS = 7_000;
const REJECTION_LOG_INTERVAL_MS = 60_000;
const QUALITY_SHADOW_LOG_INTERVAL_MS = 60_000;

type SourceStatus = 'available' | 'unavailable';
type ActiveTransport = Exclude<MarketTransport, 'none'>;
type KrakenRestSourceKey = Extract<MarketSourceKey, 'kraken-usdc-usdt' | 'kraken-usdt-usd'>;

interface StoredQuote extends MarketFeedQuote {
	transport: ActiveTransport;
}

interface BaseMarketSourceQuote {
	key: MarketSourceKey;
	venue: MarketVenue;
	pair: string;
	role: MarketRole;
	weight: number | null;
	status: SourceStatus;
	bid: number | null;
	ask: number | null;
	midpoint: number | null;
	observedAt: string | null;
	receivedAt: string | null;
	transport: MarketTransport;
	streamState: MarketFeedState;
	error: string | null;
	/** Live-only source trace; intentionally omitted from stored learning rounds. */
	provenance?: MarketSourceProvenance | null;
}

export interface MarketSourceQuote extends BaseMarketSourceQuote {
	quality: MarketSourceQuality;
}

export interface TbcMarketSnapshot {
	mode: 'websocket-aggregator';
	generatedAt: string;
	/** Kept for older clients; this is now the REST fallback poll interval. */
	cacheSeconds: number;
	fallbackPollSeconds: number;
	sourceStaleSeconds: number;
	qualityPolicy: typeof MARKET_QUALITY_POLICY;
	strictEstimate: {
		status: 'available' | 'suspended';
		tbcUsdt: number | null;
		tbcUsd: number | null;
		reason: string;
	};
	indicativeEstimate: {
		tbcUsdt: number | null;
		tbcUsd: number | null;
		coverageWeight: number;
		reason: string;
	};
	sources: MarketSourceQuote[];
	disclaimer: string;
}

function object(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Unexpected market-data response.');
	return value as Record<string, unknown>;
}

function positive(value: unknown): number {
	const parsed = typeof value === 'number' ? value : Number(value);
	if (!Number.isFinite(parsed) || parsed <= 0) throw new Error('Market source returned an invalid price.');
	return parsed;
}

function midpoint(bid: number, ask: number) {
	if (ask < bid) throw new Error('Market source returned a crossed order book.');
	return (bid + ask) / 2;
}

const HYPERLIQUID_WEIGHT = marketCompositeWeight('hyperliquid-tbc-usdc');
const LBANK_WEIGHT = marketCompositeWeight('lbank-tbc-usdt');
const MEXC_WEIGHT = marketCompositeWeight('mexc-tbc-usdt');

function sameSource(quote: MarketFeedQuote, protocol: 'wss' | 'https') {
	const spec = marketSourceSpec(quote.key);
	const provenance = quote.provenance;
	if (!provenance) return false;
	const expectedHosts = protocol === 'wss' ? spec.officialEndpointHosts.websocket : spec.officialEndpointHosts.rest;
	const endpointMatches = provenance.endpoint.protocol === protocol
		&& (provenance.endpoint.disclosure === 'custom-redacted'
			? provenance.endpoint.host === null
			: provenance.endpoint.disclosure === 'official'
				&& provenance.endpoint.host !== null && expectedHosts.some((host) => host === provenance.endpoint.host));
	const timestampBasisMatches = provenance.timestampBasis === 'exchange-event'
		|| provenance.timestampBasis === 'backend-receipt-fallback';
	return quote.venue === spec.venue && quote.pair === spec.pair && quote.role === spec.role && quote.weight === spec.weight
		&& provenance.schemaVersion === MARKET_SOURCE_PROVENANCE_SCHEMA_VERSION
		&& provenance.feedId === spec.feedId
		&& provenance.upstreamSymbol === spec.upstreamSymbol
		&& provenance.payloadAuthentication === 'none'
		&& timestampBasisMatches
		&& endpointMatches;
}

@Injectable()
export class MarketService implements OnModuleDestroy {
	private readonly logger = new Logger(MarketService.name);
	private readonly feeds: readonly MarketFeed[];
	private readonly feedById = new Map<MarketFeedId, MarketFeed>();
	private readonly feedStatuses = new Map<MarketFeedId, MarketFeedStatus>();
	private readonly latest = new Map<MarketSourceKey, StoredQuote>();
	private readonly restErrors = new Map<MarketSourceKey, string>();
	private readonly lastRestAttempt = new Map<MarketSourceKey, number>();
	private readonly rejectionWarningAt = new Map<MarketFeedId, number>();
	private readonly subscribers = new Set<(snapshot: TbcMarketSnapshot) => void>();
	private readonly mexcApiBaseUrl: string;
	private qualityShadowWarningAt = 0;
	private restInFlight: Promise<void> | undefined;
	private maintenanceTimer: NodeJS.Timeout | undefined;
	private broadcastTimer: NodeJS.Timeout | undefined;
	private started = false;
	private destroyed = false;

	constructor() {
		const config = environment();
		this.mexcApiBaseUrl = config.mexcApiBaseUrl;
		this.feeds = [
			new HyperliquidFeed(),
			new LbankFeed(config.lbankWsV3Url, config.lbankWsV2Url),
			new MexcFeed(config.mexcWsUrl),
			new KrakenFeed(),
		];
		for (const feed of this.feeds) {
			this.feedById.set(feed.id, feed);
			this.feedStatuses.set(feed.id, {
				feedId: feed.id, state: 'idle', error: null,
			});
		}
	}

	async getTbcUsd() {
		this.ensureStarted();
		await this.refreshRestFallback();
		return this.snapshot();
	}

	subscribe(listener: (snapshot: TbcMarketSnapshot) => void) {
		this.ensureStarted();
		this.subscribers.add(listener);
		void this.getTbcUsd().then((snapshot) => {
			if (this.subscribers.has(listener)) listener(snapshot);
		}).catch((error: unknown) => this.logger.warn(error instanceof Error ? error.message : 'Initial market refresh failed.'));
		return () => this.subscribers.delete(listener);
	}

	onModuleDestroy() {
		this.destroyed = true;
		if (this.maintenanceTimer) clearInterval(this.maintenanceTimer);
		if (this.broadcastTimer) clearTimeout(this.broadcastTimer);
		this.maintenanceTimer = undefined;
		this.broadcastTimer = undefined;
		for (const feed of this.feeds) feed.stop();
		this.subscribers.clear();
	}

	private ensureStarted() {
		if (this.started || this.destroyed) return;
		this.started = true;
		for (const feed of this.feeds) {
			feed.start({
				onQuote: (quote) => this.acceptWebSocketQuote(feed, quote),
				onState: (status) => this.acceptFeedStatus(status),
			});
		}
		this.maintenanceTimer = setInterval(() => void this.maintain(), FALLBACK_POLL_MS);
		this.maintenanceTimer.unref();
	}

	private acceptWebSocketQuote(feed: MarketFeed, quote: MarketFeedQuote) {
		if (!feed.sourceKeys.some((key) => key === quote.key) || !sameSource(quote, 'wss')) {
			this.warnRejectedFeed(feed, `Discarded a quote that did not match feed ${feed.id}.`);
			return false;
		}
		if (!this.isFresh(quote)) {
			this.warnRejectedFeed(feed, `Discarded a stale or implausibly timed quote from feed ${feed.id}.`);
			return false;
		}
		this.storeQuote({ ...quote, transport: 'websocket' });
		this.restErrors.delete(quote.key);
		this.scheduleBroadcast();
		return true;
	}

	private warnRejectedFeed(feed: MarketFeed, message: string) {
		const now = Date.now();
		if (now - (this.rejectionWarningAt.get(feed.id) ?? 0) < REJECTION_LOG_INTERVAL_MS) return;
		this.rejectionWarningAt.set(feed.id, now);
		this.logger.warn(message);
	}

	private acceptFeedStatus(status: MarketFeedStatus) {
		this.feedStatuses.set(status.feedId, status);
		this.scheduleBroadcast();
		if (status.state === 'fallback') void this.refreshRestFallback();
	}

	private storeQuote(quote: StoredQuote) {
		const current = this.latest.get(quote.key);
		if (current) {
			const currentObserved = Date.parse(current.observedAt);
			const nextObserved = Date.parse(quote.observedAt);
			const currentReceived = Date.parse(current.receivedAt);
			const nextReceived = Date.parse(quote.receivedAt);
			if (currentObserved > nextObserved || currentObserved === nextObserved && currentReceived > nextReceived) return;
		}
		this.latest.set(quote.key, quote);
	}

	private async maintain() {
		if (this.destroyed) return;
		await this.refreshRestFallback();
		this.scheduleBroadcast();
	}

	private needsRest(key: MarketSourceKey) {
		const now = Date.now();
		if (now - (this.lastRestAttempt.get(key) ?? 0) < FALLBACK_POLL_MS) return false;
		const current = this.latest.get(key);
		const state = this.feedStatuses.get(marketSourceSpec(key).feedId)?.state ?? 'idle';
		return !current || !this.isFresh(current, now) || current.transport === 'rest-fallback' || state === 'fallback' || state === 'stopped';
	}

	private async refreshRestFallback() {
		if (this.restInFlight) {
			await this.restInFlight;
			return;
		}
		const targets = MARKET_SOURCE_SPECS.map((spec) => spec.key).filter((key) => this.needsRest(key));
		if (!targets.length) return;
		const attemptStarted = Date.now();
		for (const key of targets) this.lastRestAttempt.set(key, attemptStarted);
		this.restInFlight = Promise.all(targets.map(async (key) => {
			try {
				const quote = await this.loadRestQuote(key);
				if (!sameSource(quote, 'https') || !this.isFresh(quote)) throw new Error('REST fallback returned stale or mismatched data.');
				const existing = this.latest.get(key);
				const feedState = this.feedStatuses.get(marketSourceSpec(key).feedId)?.state ?? 'idle';
				if (!existing || !this.isFresh(existing) || existing.transport !== 'websocket' || feedState !== 'live') {
					this.storeQuote({ ...quote, transport: 'rest-fallback' });
				}
				this.restErrors.delete(key);
				this.feedById.get(marketSourceSpec(key).feedId)?.requestRecovery();
			} catch (error) {
				this.restErrors.set(key, 'REST fallback could not obtain a usable quote.');
				this.logger.warn(`${marketSourceSpec(key).venue} ${marketSourceSpec(key).pair} REST fallback failed: ${error instanceof Error ? error.message : 'unknown error'}`);
			}
		})).then(() => undefined).finally(() => {
			this.restInFlight = undefined;
		});
		await this.restInFlight;
		this.scheduleBroadcast();
	}

	private async json(url: string, init?: RequestInit) {
		const response = await fetch(url, {
			...init,
			headers: { Accept: 'application/json', ...init?.headers },
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		});
		if (!response.ok) throw new Error(`Market source returned HTTP ${response.status}.`);
		return response.json() as Promise<unknown>;
	}

	private loadRestQuote(key: MarketSourceKey) {
		switch (key) {
			case 'hyperliquid-tbc-usdc': return this.hyperliquidRest();
			case 'lbank-tbc-usdt': return this.lbankRest();
			case 'mexc-tbc-usdt': return this.mexcRest();
			case 'kraken-usdc-usdt': return this.krakenRest(key);
			case 'kraken-usdt-usd': return this.krakenRest(key);
		}
	}

	private async hyperliquidRest(): Promise<MarketFeedQuote> {
		const key = 'hyperliquid-tbc-usdc' as const;
		const endpoint = 'https://api.hyperliquid.xyz/info';
		const body = object(await this.json(endpoint, {
			method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'l2Book', coin: marketRequestSymbol(key, 'rest'), nSigFigs: 5 }),
		}));
		const levels = body.levels;
		if (!Array.isArray(levels) || !Array.isArray(levels[0]) || !Array.isArray(levels[1])) throw new Error('Missing order book.');
		const bid = positive(object(levels[0][0]).px);
		const ask = positive(object(levels[1][0]).px);
		const observed = Number(body.time);
		const hasExchangeTime = Number.isFinite(observed) && observed > 0;
		return checkedQuote({
			...marketQuoteIdentity(key),
			bid, ask, observedAt: hasExchangeTime ? new Date(observed).toISOString() : new Date().toISOString(),
			provenance: quoteProvenance(key, endpoint, hasExchangeTime ? 'exchange-event' : 'backend-receipt-fallback'),
		});
	}

	private async lbankRest(): Promise<MarketFeedQuote> {
		const key = 'lbank-tbc-usdt' as const;
		const endpoint = new URL('/v2/depth.do', 'https://api.lbank.info');
		endpoint.searchParams.set('symbol', marketRequestSymbol(key, 'rest'));
		endpoint.searchParams.set('size', '1');
		const body = object(await this.json(endpoint.toString()));
		const data = object(body.data);
		const bids = data.bids;
		const asks = data.asks;
		if (!Array.isArray(bids) || !Array.isArray(asks) || !Array.isArray(bids[0]) || !Array.isArray(asks[0])) throw new Error('Missing order book.');
		const observed = Number(data.timestamp ?? body.ts);
		const hasExchangeTime = Number.isFinite(observed) && observed > 0;
		return checkedQuote({
			...marketQuoteIdentity(key),
			bid: positive(bids[0][0]), ask: positive(asks[0][0]),
			observedAt: hasExchangeTime ? new Date(observed).toISOString() : new Date().toISOString(),
			provenance: quoteProvenance(key, endpoint.toString(), hasExchangeTime ? 'exchange-event' : 'backend-receipt-fallback'),
		});
	}

	private async mexcRest(): Promise<MarketFeedQuote> {
		const key = 'mexc-tbc-usdt' as const;
		const endpoint = new URL('/api/v3/ticker/bookTicker', this.mexcApiBaseUrl);
		endpoint.searchParams.set('symbol', marketRequestSymbol(key, 'rest'));
		const body = object(await this.json(endpoint.toString()));
		return checkedQuote({
			...marketQuoteIdentity(key),
			bid: positive(body.bidPrice), ask: positive(body.askPrice), observedAt: new Date().toISOString(),
			provenance: quoteProvenance(key, endpoint.toString(), 'backend-receipt-fallback'),
		});
	}

	private async krakenRest(key: KrakenRestSourceKey): Promise<MarketFeedQuote> {
		const endpoint = new URL('/0/public/Ticker', 'https://api.kraken.com');
		endpoint.searchParams.set('pair', marketRequestSymbol(key, 'rest'));
		const body = object(await this.json(endpoint.toString()));
		if (Array.isArray(body.error) && body.error.length) throw new Error('Kraken returned an error.');
		const result = object(body.result);
		const ticker = object(Object.values(result)[0]);
		const bidValues = ticker.b;
		const askValues = ticker.a;
		if (!Array.isArray(bidValues) || !Array.isArray(askValues)) throw new Error('Missing ticker.');
		return checkedQuote({
			...marketQuoteIdentity(key),
			bid: positive(bidValues[0]), ask: positive(askValues[0]), observedAt: new Date().toISOString(),
			provenance: quoteProvenance(key, endpoint.toString(), 'backend-receipt-fallback'),
		});
	}

	private isFresh(quote: Pick<MarketFeedQuote, 'observedAt' | 'receivedAt'>, now = Date.now()) {
		const observedAt = Date.parse(quote.observedAt);
		const receivedAt = Date.parse(quote.receivedAt);
		return Number.isFinite(observedAt) && Number.isFinite(receivedAt)
			&& observedAt <= now + 60_000 && receivedAt <= now + 60_000
			&& now - observedAt <= MARKET_QUALITY_POLICY.maxSourceAgeMs && now - receivedAt <= MARKET_QUALITY_POLICY.maxSourceAgeMs;
	}

	private publicSource(key: MarketSourceKey, now: number): BaseMarketSourceQuote {
		const spec = marketSourceSpec(key);
		const quote = this.latest.get(key);
		const stream = this.feedStatuses.get(spec.feedId);
		const fresh = quote ? this.isFresh(quote, now) : false;
		const error = fresh ? null
			: quote ? `Latest quote is older than ${MARKET_QUALITY_POLICY.maxSourceAgeMs / 1_000} seconds.`
				: this.restErrors.get(key) ?? stream?.error ?? 'Waiting for the first usable market quote.';
		return {
			key: spec.key,
			venue: spec.venue,
			pair: spec.pair,
			role: spec.role,
			weight: spec.weight,
			status: fresh ? 'available' : 'unavailable',
			bid: fresh && quote ? quote.bid : null,
			ask: fresh && quote ? quote.ask : null,
			midpoint: fresh && quote ? midpoint(quote.bid, quote.ask) : null,
			observedAt: quote?.observedAt ?? null,
			receivedAt: quote?.receivedAt ?? null,
			transport: quote?.transport ?? 'none',
			streamState: stream?.state ?? 'idle',
			error,
			provenance: quote?.provenance ?? null,
		};
	}

	private snapshot(): TbcMarketSnapshot {
		const now = Date.now();
		const baseSources = MARKET_SOURCE_SPECS.map((spec) => this.publicSource(spec.key, now));
		const qualityByKey = assessMarketQuality(baseSources, now);
		this.observeQualityV2Shadow(baseSources, qualityByKey, now);
		const sources: MarketSourceQuote[] = baseSources.map((source) => ({
			...source,
			quality: qualityByKey.get(source.key)!,
		}));
		const byKey = new Map(MARKET_SOURCE_SPECS.map((spec, index) => [spec.key, sources[index]] as const));
		const hyperliquid = byKey.get('hyperliquid-tbc-usdc')!;
		const lbank = byKey.get('lbank-tbc-usdt')!;
		const mexc = byKey.get('mexc-tbc-usdt')!;
		const usdcUsdt = byKey.get('kraken-usdc-usdt')!;
		const usdtUsd = byKey.get('kraken-usdt-usd')!;
		const usable = (source: MarketSourceQuote) => source.status === 'available' && source.quality.accepted && source.midpoint != null;
		const hyperliquidUsdt = usable(hyperliquid) && usable(usdcUsdt) ? hyperliquid.midpoint! * usdcUsdt.midpoint! : null;
		const strictAvailable = sources.every(usable);
		const strictTbcUsdt = strictAvailable
			? hyperliquidUsdt! * HYPERLIQUID_WEIGHT + lbank.midpoint! * LBANK_WEIGHT + mexc.midpoint! * MEXC_WEIGHT
			: null;
		const strictTbcUsd = strictTbcUsdt != null ? strictTbcUsdt * usdtUsd.midpoint! : null;

		const weightedCandidates: Array<{ price: number | null; weight: number }> = [
			{ price: hyperliquidUsdt, weight: HYPERLIQUID_WEIGHT },
			{ price: usable(lbank) ? lbank.midpoint : null, weight: LBANK_WEIGHT },
			{ price: usable(mexc) ? mexc.midpoint : null, weight: MEXC_WEIGHT },
		];
		const weightedMarkets = weightedCandidates.filter(
			(entry): entry is { price: number; weight: number } => entry.price != null,
		);
		const coverageWeight = Math.min(1, weightedMarkets.reduce((total, entry) => total + entry.weight, 0));
		const indicativeTbcUsdt = coverageWeight > 0
			? weightedMarkets.reduce((total, entry) => total + entry.price * entry.weight, 0) / coverageWeight
			: null;
		const indicativeTbcUsd = indicativeTbcUsdt != null && usable(usdtUsd) ? indicativeTbcUsdt * usdtUsd.midpoint! : null;
		const websocketSources = sources.filter((source) => usable(source) && source.transport === 'websocket').length;
		const restSources = sources.filter((source) => usable(source) && source.transport === 'rest-fallback').length;
		const blockedNames = sources.filter((source) => !usable(source)).map((source) => {
			const detail = source.quality.rejectionReasons.map((reason) => reason.message).join(' ');
			return `${source.venue} ${source.pair}${detail ? ` (${detail})` : ''}`;
		});

		return {
			mode: 'websocket-aggregator',
			generatedAt: new Date(now).toISOString(),
			cacheSeconds: FALLBACK_POLL_MS / 1_000,
			fallbackPollSeconds: FALLBACK_POLL_MS / 1_000,
			sourceStaleSeconds: MARKET_QUALITY_POLICY.maxSourceAgeMs / 1_000,
			qualityPolicy: MARKET_QUALITY_POLICY,
			strictEstimate: {
				status: strictAvailable ? 'available' : 'suspended',
				tbcUsdt: strictTbcUsdt,
				tbcUsd: strictTbcUsd,
				reason: strictAvailable
					? `All required sources passed the learning quality gate (${websocketSources} WebSocket, ${restSources} REST fallback).`
					: `The documented 50/40/10 composite is suspended by source quality: ${blockedNames.join(', ')}.`,
			},
			indicativeEstimate: {
				tbcUsdt: indicativeTbcUsdt,
				tbcUsd: indicativeTbcUsd,
				coverageWeight,
				reason: strictAvailable
					? 'Matches the complete weighted market estimate.'
					: 'Renormalized from currently usable TBC markets only; use as an indicative market value, not an Oracle price.',
			},
			sources,
			disclaimer: 'Learning-only public exchange bid/ask midpoint estimate with uncalibrated example quality thresholds. Depth and recent trades are not evaluated. It is not a signed TBC Oracle report and must not be used for borrowing or liquidation.',
		};
	}

	private observeQualityV2Shadow(
		candidates: readonly BaseMarketSourceQuote[],
		qualityByKey: ReadonlyMap<MarketSourceKey, MarketSourceQuality>,
		now: number,
	) {
		const diagnostic = compareMarketQualityV2Shadow(candidates, qualityByKey, now);
		if (diagnostic.status === 'matched' || now - this.qualityShadowWarningAt < QUALITY_SHADOW_LOG_INTERVAL_MS) return;
		this.qualityShadowWarningAt = now;
		if (diagnostic.status === 'unavailable') {
			this.logger.warn(`Quality Gate v2 shadow unavailable (${diagnostic.unavailableReason}); learning-v1 remains authoritative.`);
			return;
		}
		const mismatchedKeys = diagnostic.mismatches.map((source) => source.key).join(', ');
		this.logger.warn(`Quality Gate v2 shadow differs for ${mismatchedKeys}; learning-v1 remains authoritative.`);
	}

	private scheduleBroadcast() {
		if (this.destroyed || !this.subscribers.size || this.broadcastTimer) return;
		this.broadcastTimer = setTimeout(() => {
			this.broadcastTimer = undefined;
			this.publish(this.snapshot());
		}, BROADCAST_COALESCE_MS);
		this.broadcastTimer.unref();
	}

	private publish(snapshot: TbcMarketSnapshot) {
		for (const listener of this.subscribers) {
			try { listener(snapshot); }
			catch (error) { this.logger.warn(error instanceof Error ? error.message : 'Market subscriber rejected a snapshot.'); }
		}
	}
}
