import { Injectable } from '@nestjs/common';

const HYPERLIQUID_WEIGHT = 0.5;
const LBANK_WEIGHT = 0.4;
const MEXC_WEIGHT = 0.1;
const CACHE_MS = 20_000;
const REQUEST_TIMEOUT_MS = 7_000;

type SourceStatus = 'available' | 'unavailable';

export interface MarketSourceQuote {
	venue: 'Hyperliquid' | 'LBank' | 'MEXC' | 'Kraken';
	pair: string;
	role: 'tbc-market' | 'conversion';
	weight: number | null;
	status: SourceStatus;
	bid: number | null;
	ask: number | null;
	midpoint: number | null;
	observedAt: string | null;
	error: string | null;
}

export interface TbcMarketSnapshot {
	generatedAt: string;
	cacheSeconds: number;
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

function unavailable(venue: MarketSourceQuote['venue'], pair: string, role: MarketSourceQuote['role'], weight: number | null): MarketSourceQuote {
	return { venue, pair, role, weight, status: 'unavailable', bid: null, ask: null, midpoint: null, observedAt: null, error: 'The public market-data API did not respond with a usable order book.' };
}

@Injectable()
export class MarketService {
	private cache: { until: number; value: TbcMarketSnapshot } | undefined;
	private inFlight: Promise<TbcMarketSnapshot> | undefined;

	getTbcUsd() {
		if (this.cache && this.cache.until > Date.now()) return Promise.resolve(this.cache.value);
		if (this.inFlight) return this.inFlight;
		this.inFlight = this.load().then((value) => {
			this.cache = { until: Date.now() + CACHE_MS, value };
			return value;
		}).finally(() => { this.inFlight = undefined; });
		return this.inFlight;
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

	private async hyperliquid(): Promise<MarketSourceQuote> {
		const base = { venue: 'Hyperliquid' as const, pair: 'TBC/USDC', role: 'tbc-market' as const, weight: HYPERLIQUID_WEIGHT };
		try {
			const body = object(await this.json('https://api.hyperliquid.xyz/info', {
				method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'l2Book', coin: '@1059', nSigFigs: 5 }),
			}));
			const levels = body.levels;
			if (!Array.isArray(levels) || !Array.isArray(levels[0]) || !Array.isArray(levels[1])) throw new Error('Missing order book.');
			const bid = positive(object(levels[0][0]).px);
			const ask = positive(object(levels[1][0]).px);
			const observed = Number(body.time);
			return { ...base, status: 'available', bid, ask, midpoint: midpoint(bid, ask), observedAt: Number.isFinite(observed) ? new Date(observed).toISOString() : new Date().toISOString(), error: null };
		} catch { return unavailable(base.venue, base.pair, base.role, base.weight); }
	}

	private async lbank(): Promise<MarketSourceQuote> {
		const base = { venue: 'LBank' as const, pair: 'TBC/USDT', role: 'tbc-market' as const, weight: LBANK_WEIGHT };
		try {
			const body = object(await this.json('https://api.lbank.info/v2/depth.do?symbol=tbc_usdt&size=1'));
			const data = object(body.data);
			const bids = data.bids;
			const asks = data.asks;
			if (!Array.isArray(bids) || !Array.isArray(asks) || !Array.isArray(bids[0]) || !Array.isArray(asks[0])) throw new Error('Missing order book.');
			const bid = positive(bids[0][0]);
			const ask = positive(asks[0][0]);
			const observed = Number(data.timestamp ?? body.ts);
			return { ...base, status: 'available', bid, ask, midpoint: midpoint(bid, ask), observedAt: Number.isFinite(observed) ? new Date(observed).toISOString() : new Date().toISOString(), error: null };
		} catch { return unavailable(base.venue, base.pair, base.role, base.weight); }
	}

	private async mexc(): Promise<MarketSourceQuote> {
		const base = { venue: 'MEXC' as const, pair: 'TBC/USDT', role: 'tbc-market' as const, weight: MEXC_WEIGHT };
		try {
			const body = object(await this.json('https://api.mexc.com/api/v3/ticker/bookTicker?symbol=TBCUSDT'));
			const bid = positive(body.bidPrice);
			const ask = positive(body.askPrice);
			return { ...base, status: 'available', bid, ask, midpoint: midpoint(bid, ask), observedAt: new Date().toISOString(), error: null };
		} catch { return unavailable(base.venue, base.pair, base.role, base.weight); }
	}

	private async kraken(pair: 'USDCUSDT' | 'USDTUSD'): Promise<MarketSourceQuote> {
		const displayPair = pair === 'USDCUSDT' ? 'USDC/USDT' : 'USDT/USD';
		try {
			const body = object(await this.json(`https://api.kraken.com/0/public/Ticker?pair=${pair}`));
			if (Array.isArray(body.error) && body.error.length) throw new Error('Kraken returned an error.');
			const result = object(body.result);
			const ticker = object(Object.values(result)[0]);
			const bidValues = ticker.b;
			const askValues = ticker.a;
			if (!Array.isArray(bidValues) || !Array.isArray(askValues)) throw new Error('Missing ticker.');
			const bid = positive(bidValues[0]);
			const ask = positive(askValues[0]);
			return { venue: 'Kraken', pair: displayPair, role: 'conversion', weight: null, status: 'available', bid, ask, midpoint: midpoint(bid, ask), observedAt: new Date().toISOString(), error: null };
		} catch { return unavailable('Kraken', displayPair, 'conversion', null); }
	}

	private async load(): Promise<TbcMarketSnapshot> {
		const sources = await Promise.all([this.hyperliquid(), this.lbank(), this.mexc(), this.kraken('USDCUSDT'), this.kraken('USDTUSD')]);
		const [hyperliquid, lbank, mexc, usdcUsdt, usdtUsd] = sources;
		const hyperliquidUsdt = hyperliquid.midpoint != null && usdcUsdt.midpoint != null ? hyperliquid.midpoint * usdcUsdt.midpoint : null;
		const required = [hyperliquidUsdt, lbank.midpoint, mexc.midpoint, usdtUsd.midpoint];
		const strictAvailable = required.every((value) => value != null);
		const strictTbcUsdt = strictAvailable ? hyperliquidUsdt! * HYPERLIQUID_WEIGHT + lbank.midpoint! * LBANK_WEIGHT + mexc.midpoint! * MEXC_WEIGHT : null;
		const strictTbcUsd = strictTbcUsdt != null ? strictTbcUsdt * usdtUsd.midpoint! : null;

		const weightedMarkets = [
			{ price: hyperliquidUsdt, weight: HYPERLIQUID_WEIGHT },
			{ price: lbank.midpoint, weight: LBANK_WEIGHT },
			{ price: mexc.midpoint, weight: MEXC_WEIGHT },
		].filter((entry): entry is { price: number; weight: number } => entry.price != null);
		const coverageWeight = weightedMarkets.reduce((total, entry) => total + entry.weight, 0);
		const indicativeTbcUsdt = coverageWeight > 0 ? weightedMarkets.reduce((total, entry) => total + entry.price * entry.weight, 0) / coverageWeight : null;
		const indicativeTbcUsd = indicativeTbcUsdt != null && usdtUsd.midpoint != null ? indicativeTbcUsdt * usdtUsd.midpoint : null;

		return {
			generatedAt: new Date().toISOString(), cacheSeconds: CACHE_MS / 1_000,
			strictEstimate: {
				status: strictAvailable ? 'available' : 'suspended', tbcUsdt: strictTbcUsdt, tbcUsd: strictTbcUsd,
				reason: strictAvailable ? 'All required public market sources responded.' : 'At least one required source is unavailable, so the documented 50/40/10 composite is suspended.',
			},
			indicativeEstimate: {
				tbcUsdt: indicativeTbcUsdt, tbcUsd: indicativeTbcUsd, coverageWeight,
				reason: strictAvailable ? 'Matches the complete weighted market estimate.' : 'Renormalized from responding TBC markets only; use as an indicative market value, not an Oracle price.',
			},
			sources,
			disclaimer: 'Public exchange bid/ask midpoint estimate only. It is not a signed TBC Oracle report and must not be used for borrowing or liquidation.',
		};
	}
}
