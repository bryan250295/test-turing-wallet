import {
	MARKET_SOURCE_SPECS,
	marketRequestSymbol,
	marketSourceSpec,
	type MarketSourceKey,
} from '../../../shared/src/config/market';

export const MARKET_METADATA_REVIEW_SCHEMA_VERSION = 'market-metadata-review-v1' as const;
export const MARKET_METADATA_REVIEW_STATUSES = ['match', 'drift', 'unavailable'] as const;
export type MarketMetadataReviewStatus = typeof MARKET_METADATA_REVIEW_STATUSES[number];

export interface MarketMetadataSourceReview {
	key: MarketSourceKey;
	venue: string;
	pair: string;
	requestSymbol: string;
	endpointHost: string;
	status: MarketMetadataReviewStatus;
	detail: string;
}

export interface MarketMetadataReviewDocument {
	schemaVersion: typeof MARKET_METADATA_REVIEW_SCHEMA_VERSION;
	purpose: 'manual-exchange-metadata-drift-review';
	checkedAt: string;
	executionBoundary: {
		trigger: 'manual';
		persistentOutput: false;
		databaseRead: false;
		databaseWrite: false;
		runtimePolicyChanged: false;
	};
	summary: {
		total: number;
		match: number;
		drift: number;
		unavailable: number;
		allMatch: boolean;
	};
	sources: MarketMetadataSourceReview[];
}

export type MarketMetadataFetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface ReviewMarketMetadataOptions {
	fetchImpl?: MarketMetadataFetch;
	now?: () => Date;
	timeoutMs?: number;
	maxResponseBytes?: number;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const HYPERLIQUID_KEY = 'hyperliquid-tbc-usdc' as const;
const LBANK_KEY = 'lbank-tbc-usdt' as const;
const MEXC_KEY = 'mexc-tbc-usdt' as const;
const KRAKEN_KEYS = ['kraken-usdc-usdt', 'kraken-usdt-usd'] as const;

export const MARKET_METADATA_REVIEWED_SOURCE_KEYS = [
	HYPERLIQUID_KEY,
	LBANK_KEY,
	MEXC_KEY,
	...KRAKEN_KEYS,
] as const satisfies readonly MarketSourceKey[];

export const MARKET_METADATA_ENDPOINTS = {
	hyperliquid: `https://${marketSourceSpec(HYPERLIQUID_KEY).officialEndpointHosts.rest[0]}/info`,
	lbank: `https://${marketSourceSpec(LBANK_KEY).officialEndpointHosts.rest[0]}/v2/currencyPairs.do`,
	mexc: `https://${marketSourceSpec(MEXC_KEY).officialEndpointHosts.rest[0]}/api/v3/exchangeInfo?symbol=${marketRequestSymbol(MEXC_KEY, 'rest')}`,
	kraken: `https://${marketSourceSpec(KRAKEN_KEYS[0]).officialEndpointHosts.rest[0]}/0/public/AssetPairs?pair=${KRAKEN_KEYS.map((key) => marketRequestSymbol(key, 'rest')).join('%2C')}&assetVersion=1`,
} as const;

type FailureCode =
	| 'timeout'
	| 'http-status'
	| 'response-too-large'
	| 'malformed-json'
	| 'malformed-payload'
	| 'upstream-error'
	| 'request-failed';

class MetadataRequestError extends Error {
	constructor(readonly code: FailureCode, message: string) {
		super(message);
		this.name = 'MetadataRequestError';
	}
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requiredArray(record: Record<string, unknown>, key: string) {
	const value = record[key];
	if (!Array.isArray(value)) throw new MetadataRequestError('malformed-payload', `Expected ${key} to be an array.`);
	return value;
}

function safeValue(value: unknown) {
	return String(value).replace(/[\u0000-\u001f\u007f-\u009f]/g, '?').slice(0, 120);
}

function hyperliquidEvmContractAddress(value: unknown) {
	if (typeof value === 'string') return value;
	if (isRecord(value) && typeof value.address === 'string') return value.address;
	return null;
}

function sourceReview(
	key: MarketSourceKey,
	status: MarketMetadataReviewStatus,
	detail: string,
): MarketMetadataSourceReview {
	const spec = marketSourceSpec(key);
	return {
		key,
		venue: spec.venue,
		pair: spec.pair,
		requestSymbol: marketRequestSymbol(key, 'rest'),
		endpointHost: spec.officialEndpointHosts.rest[0]!,
		status,
		detail,
	};
}

function unavailableReview(key: MarketSourceKey, error: unknown) {
	if (error instanceof MetadataRequestError) {
		return sourceReview(key, 'unavailable', `${error.code}: ${error.message}`);
	}
	if (error instanceof Error && error.name === 'AbortError') {
		return sourceReview(key, 'unavailable', 'timeout: Official metadata request timed out.');
	}
	return sourceReview(key, 'unavailable', 'request-failed: Official metadata request failed.');
}

async function readBoundedText(response: Response, maximumBytes: number) {
	const advertisedLength = response.headers.get('content-length');
	if (advertisedLength !== null && /^\d+$/.test(advertisedLength) && Number(advertisedLength) > maximumBytes) {
		throw new MetadataRequestError('response-too-large', `Response exceeds ${maximumBytes} bytes.`);
	}
	if (response.body === null) return '';

	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let byteLength = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			byteLength += value.byteLength;
			if (byteLength > maximumBytes) {
				throw new MetadataRequestError('response-too-large', `Response exceeds ${maximumBytes} bytes.`);
			}
			chunks.push(value);
		}
	} finally {
		await reader.cancel().catch(() => undefined);
	}
	return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8');
}

async function fetchJson(
	fetchImpl: MarketMetadataFetch,
	url: string,
	init: RequestInit,
	timeoutMs: number,
	maxResponseBytes: number,
) {
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), timeoutMs);
	try {
		let response: Response;
		try {
			response = await fetchImpl(url, { ...init, signal: controller.signal });
		} catch (error) {
			if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
				throw new MetadataRequestError('timeout', 'Official metadata request timed out.');
			}
			throw new MetadataRequestError('request-failed', 'Official metadata request failed.');
		}
		if (!response.ok) {
			throw new MetadataRequestError('http-status', `Official metadata endpoint returned HTTP ${response.status}.`);
		}
		const text = await readBoundedText(response, maxResponseBytes);
		try {
			return JSON.parse(text) as unknown;
		} catch {
			throw new MetadataRequestError('malformed-json', 'Official metadata response was not valid JSON.');
		}
	} finally {
		clearTimeout(timeout);
	}
}

function assessHyperliquid(payload: unknown) {
	if (!isRecord(payload)) throw new MetadataRequestError('malformed-payload', 'Expected a spotMeta object.');
	const tokens = requiredArray(payload, 'tokens');
	const universe = requiredArray(payload, 'universe');
	const symbol = marketRequestSymbol(HYPERLIQUID_KEY, 'rest');
	const markets = universe.filter((candidate) => isRecord(candidate) && candidate.name === symbol);
	if (markets.length === 0) return sourceReview(HYPERLIQUID_KEY, 'drift', `Configured market ${symbol} was not listed.`);
	if (markets.length !== 1) {
		throw new MetadataRequestError('malformed-payload', `Market ${symbol} appeared more than once.`);
	}
	const market = markets[0]!;
	if (!Array.isArray(market.tokens) || market.tokens.length !== 2 || !market.tokens.every(Number.isSafeInteger)) {
		throw new MetadataRequestError('malformed-payload', `Market ${symbol} did not contain two valid token indexes.`);
	}
	if (market.tokens[0] === market.tokens[1]) {
		throw new MetadataRequestError('malformed-payload', `Market ${symbol} repeated one token index.`);
	}
	const tokenRecords = tokens.filter(isRecord);
	if (tokenRecords.length !== tokens.length || !tokenRecords.every((token) => Number.isSafeInteger(token.index))) {
		throw new MetadataRequestError('malformed-payload', 'spotMeta contained an invalid token record.');
	}
	const tokenIndexes = tokenRecords.map((token) => token.index as number);
	if (new Set(tokenIndexes).size !== tokenIndexes.length) {
		throw new MetadataRequestError('malformed-payload', 'spotMeta contained duplicate token indexes.');
	}
	const tokenByIndex = new Map(tokenRecords.map((token) => [token.index as number, token]));
	const base = tokenByIndex.get(market.tokens[0] as number);
	const quote = tokenByIndex.get(market.tokens[1] as number);
	if (!isRecord(base) || !isRecord(quote)) {
		throw new MetadataRequestError('malformed-payload', `Market ${symbol} referenced an unknown token index.`);
	}

	const expected = {
		baseName: 'TBC',
		quoteName: 'USDC',
		tokenId: '0xbd000fe4fd5cc113a1d50fb130b659cc',
		evmContract: '0x43091e1de65b7347dc0a0c248008836e17814830',
		weiDecimals: 6,
		isCanonical: false,
	};
	const mismatches: string[] = [];
	if (base.name !== expected.baseName) mismatches.push(`base=${safeValue(base.name)}`);
	if (quote.name !== expected.quoteName) mismatches.push(`quote=${safeValue(quote.name)}`);
	if (typeof base.tokenId !== 'string' || base.tokenId.toLowerCase() !== expected.tokenId) {
		mismatches.push(`tokenId=${safeValue(base.tokenId)}`);
	}
	const evmContractAddress = hyperliquidEvmContractAddress(base.evmContract);
	if (evmContractAddress === null || evmContractAddress.toLowerCase() !== expected.evmContract) {
		mismatches.push(`evmContract=${safeValue(base.evmContract)}`);
	}
	if (base.weiDecimals !== expected.weiDecimals) mismatches.push(`weiDecimals=${safeValue(base.weiDecimals)}`);
	if (market.index !== 1059) mismatches.push(`index=${safeValue(market.index)}`);
	if (market.isCanonical !== expected.isCanonical) mismatches.push(`isCanonical=${safeValue(market.isCanonical)}`);
	return mismatches.length === 0
		? sourceReview(HYPERLIQUID_KEY, 'match', `${symbol} maps to the expected TBC/USDC identity and route metadata.`)
		: sourceReview(HYPERLIQUID_KEY, 'drift', `Metadata mismatch: ${mismatches.join(', ')}.`);
}

function assessLBank(payload: unknown) {
	if (!isRecord(payload)) throw new MetadataRequestError('malformed-payload', 'Expected a currency-pair object.');
	if (payload.error_code !== undefined && payload.error_code !== 0 && payload.error_code !== '0') {
		throw new MetadataRequestError('upstream-error', 'Currency-pair endpoint reported an API error.');
	}
	if (payload.result === false || payload.result === 'false') {
		throw new MetadataRequestError('upstream-error', 'Currency-pair endpoint reported an unsuccessful result.');
	}
	if (payload.result !== true && payload.result !== 'true') {
		throw new MetadataRequestError('malformed-payload', 'Currency-pair success field was malformed.');
	}
	const pairs = requiredArray(payload, 'data');
	if (!pairs.every((pair) => typeof pair === 'string')) {
		throw new MetadataRequestError('malformed-payload', 'Currency-pair data contained a non-string entry.');
	}
	const symbol = marketRequestSymbol(LBANK_KEY, 'rest');
	return pairs.includes(symbol)
		? sourceReview(LBANK_KEY, 'match', `Official pair list contains ${symbol}.`)
		: sourceReview(LBANK_KEY, 'drift', `Configured pair ${symbol} was not listed.`);
}

function assessMexc(payload: unknown) {
	if (!isRecord(payload)) throw new MetadataRequestError('malformed-payload', 'Expected an exchangeInfo object.');
	if (
		payload.code !== undefined
		&& payload.code !== 0
		&& payload.code !== '0'
		&& payload.code !== 200
		&& payload.code !== '200'
	) {
		throw new MetadataRequestError('upstream-error', 'exchangeInfo endpoint reported an API error.');
	}
	const symbols = requiredArray(payload, 'symbols');
	const expectedSymbol = marketRequestSymbol(MEXC_KEY, 'rest');
	const markets = symbols.filter((candidate) => isRecord(candidate) && candidate.symbol === expectedSymbol);
	if (markets.length === 0) return sourceReview(MEXC_KEY, 'drift', `Configured market ${expectedSymbol} was not listed.`);
	if (markets.length !== 1) {
		throw new MetadataRequestError('malformed-payload', `Market ${expectedSymbol} appeared more than once.`);
	}
	const market = markets[0]!;
	const mismatches: string[] = [];
	if (market.baseAsset !== 'TBC') mismatches.push(`baseAsset=${safeValue(market.baseAsset)}`);
	if (market.quoteAsset !== 'USDT') mismatches.push(`quoteAsset=${safeValue(market.quoteAsset)}`);
	if (market.status !== '1') mismatches.push(`status=${safeValue(market.status)}`);
	if (market.isSpotTradingAllowed !== true) {
		mismatches.push(`isSpotTradingAllowed=${safeValue(market.isSpotTradingAllowed)}`);
	}
	return mismatches.length === 0
		? sourceReview(MEXC_KEY, 'match', `${expectedSymbol} is listed as an enabled TBC/USDT spot market.`)
		: sourceReview(MEXC_KEY, 'drift', `Metadata mismatch: ${mismatches.join(', ')}.`);
}

function assessKraken(payload: unknown) {
	if (!isRecord(payload)) throw new MetadataRequestError('malformed-payload', 'Expected an AssetPairs object.');
	if (!Array.isArray(payload.error) || !payload.error.every((entry) => typeof entry === 'string')) {
		throw new MetadataRequestError('malformed-payload', 'AssetPairs error field was malformed.');
	}
	if (payload.error.length > 0) {
		throw new MetadataRequestError('upstream-error', 'AssetPairs endpoint reported an API error.');
	}
	if (!isRecord(payload.result)) throw new MetadataRequestError('malformed-payload', 'AssetPairs result was malformed.');
	const pairs = Object.values(payload.result).filter(isRecord);
	return KRAKEN_KEYS.map((key) => {
		const restSymbol = marketRequestSymbol(key, 'rest');
		const websocketSymbol = marketRequestSymbol(key, 'websocket');
		const [expectedBase, expectedQuote, ...unexpectedPairParts] = marketSourceSpec(key).pair.split('/');
		if (unexpectedPairParts.length > 0 || expectedBase === undefined || expectedQuote === undefined) {
			return unavailableReview(
				key,
				new MetadataRequestError('malformed-payload', `Configured pair ${marketSourceSpec(key).pair} was malformed.`),
			);
		}
		const markets = pairs.filter((candidate) => candidate.altname === restSymbol);
		if (markets.length === 0) return sourceReview(key, 'drift', `Configured pair ${restSymbol} was not listed.`);
		if (markets.length !== 1) {
			return unavailableReview(
				key,
				new MetadataRequestError('malformed-payload', `Pair ${restSymbol} appeared more than once.`),
			);
		}
		const market = markets[0]!;
		const mismatches: string[] = [];
		if (market.wsname !== websocketSymbol) mismatches.push(`wsname=${safeValue(market.wsname)}`);
		if (market.base !== expectedBase) mismatches.push(`base=${safeValue(market.base)}`);
		if (market.quote !== expectedQuote) mismatches.push(`quote=${safeValue(market.quote)}`);
		if (market.status !== 'online') mismatches.push(`status=${safeValue(market.status)}`);
		return mismatches.length === 0
			? sourceReview(
				key,
				'match',
				`${restSymbol} maps to ${websocketSymbol} with the expected assets and online status.`,
			)
			: sourceReview(key, 'drift', `Metadata mismatch: ${mismatches.join(', ')}.`);
	});
}

async function reviewOne(
	key: MarketSourceKey,
	request: () => Promise<unknown>,
	assess: (payload: unknown) => MarketMetadataSourceReview,
) {
	try {
		return assess(await request());
	} catch (error) {
		return unavailableReview(key, error);
	}
}

function positiveInteger(value: number, label: string) {
	if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${label} must be a positive safe integer.`);
	return value;
}

/**
 * Perform one bounded, opt-in review of official public exchange metadata.
 * This function has no persistence or runtime-policy dependencies; callers
 * must invoke it explicitly and decide how to handle the returned document.
 */
export async function reviewMarketMetadata(
	options: ReviewMarketMetadataOptions = {},
): Promise<MarketMetadataReviewDocument> {
	const fetchImpl = options.fetchImpl ?? globalThis.fetch;
	const now = options.now ?? (() => new Date());
	const timeoutMs = positiveInteger(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, 'timeoutMs');
	const maxResponseBytes = positiveInteger(
		options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES,
		'maxResponseBytes',
	);
	const getJson = (url: string, init: RequestInit = {}) => fetchJson(
		fetchImpl,
		url,
		{
			...init,
			headers: { accept: 'application/json', ...init.headers },
			credentials: 'omit',
			redirect: 'error',
		},
		timeoutMs,
		maxResponseBytes,
	);

	const [hyperliquid, lbank, mexc, kraken] = await Promise.all([
		reviewOne(
			HYPERLIQUID_KEY,
			() => getJson(MARKET_METADATA_ENDPOINTS.hyperliquid, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ type: 'spotMeta' }),
			}),
			assessHyperliquid,
		),
		reviewOne(LBANK_KEY, () => getJson(MARKET_METADATA_ENDPOINTS.lbank), assessLBank),
		reviewOne(MEXC_KEY, () => getJson(MARKET_METADATA_ENDPOINTS.mexc), assessMexc),
		(async () => {
			try {
				return assessKraken(await getJson(MARKET_METADATA_ENDPOINTS.kraken));
			} catch (error) {
				return KRAKEN_KEYS.map((key) => unavailableReview(key, error));
			}
		})(),
	]);
	const byKey = new Map<MarketSourceKey, MarketMetadataSourceReview>([
		[hyperliquid.key, hyperliquid],
		[lbank.key, lbank],
		[mexc.key, mexc],
		...kraken.map((source) => [source.key, source] as const),
	]);
	const sources = MARKET_SOURCE_SPECS.map((spec) => byKey.get(spec.key) ?? sourceReview(
		spec.key,
		'unavailable',
		'unsupported-source: No metadata verifier is configured for this catalog source.',
	));
	const count = (status: MarketMetadataReviewStatus) => sources.filter((source) => source.status === status).length;
	const match = count('match');
	const drift = count('drift');
	const unavailable = count('unavailable');
	return {
		schemaVersion: MARKET_METADATA_REVIEW_SCHEMA_VERSION,
		purpose: 'manual-exchange-metadata-drift-review',
		checkedAt: now().toISOString(),
		executionBoundary: {
			trigger: 'manual',
			persistentOutput: false,
			databaseRead: false,
			databaseWrite: false,
			runtimePolicyChanged: false,
		},
		summary: {
			total: sources.length,
			match,
			drift,
			unavailable,
			allMatch: match === sources.length,
		},
		sources,
	};
}
