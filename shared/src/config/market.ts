export const MARKET_STREAM_VERSION = 3 as const;
export const MARKET_ORACLE_RUNTIME_STREAM_VERSION = 'market-oracle-runtime-stream-v1' as const;
export const MARKET_SOURCE_PROVENANCE_SCHEMA_VERSION = 'market-source-provenance-v1' as const;

/**
 * Canonical signed-report contract for the next Oracle learning stage.
 *
 * This policy defines encoding and verification rules. Live snapshots and
 * stored learning rounds remain unsigned. An optional process-isolated signer
 * runtime may produce signed reports, but those reports remain learning-only
 * until an independently operated signer set and deployed consumer verifier
 * are configured.
 */
export const MARKET_REPORT_V1_POLICY = {
	schemaVersion: 'market-report-v1',
	pair: 'TBC/USD',
	domainName: 'LearningMaterials TBC Market Oracle',
	domainVersion: '1',
	signerSetVersion: 'oracle-signer-set-v1',
	formulaVersion: 'weighted-midpoint-50-40-10-v1',
	qualityPolicyVersion: 'learning-v1',
	priceDecimals: 12,
	cadenceSeconds: 60,
	maxValiditySeconds: 60,
	maxObservationAgeSeconds: 90,
	maxFutureSkewSeconds: 10,
	requiredSourceCount: 5,
	signerCount: 3,
	quorum: 2,
} as const;

export const MARKET_REPORT_V1_STATUSES = ['available', 'suspended'] as const;
export type MarketReportV1Status = typeof MARKET_REPORT_V1_STATUSES[number];

/**
 * Bounded, append-only evidence for the learning aggregator. A round is a
 * frozen observation, not a signed Oracle attestation and not a price that is
 * safe for borrowing or liquidation.
 */
export const MARKET_LEARNING_ROUND_POLICY = {
	schemaVersion: 'learning-round-v1',
	pair: 'TBC/USD',
	formulaVersion: 'weighted-midpoint-50-40-10-v1',
	cadenceMs: 60_000,
	retentionDays: 30,
	defaultPageLimit: 10,
	maxPageLimit: 100,
} as const;

/**
 * Learning-lab thresholds for the first source quality gate. These values are
 * deliberately explicit and versioned, but they are not vendor-prescribed or
 * calibrated for production borrowing/liquidation. Production limits must be
 * derived per pair from recorded distributions, stress replays and risk policy.
 */
export const MARKET_QUALITY_POLICY = {
	version: 'learning-v1',
	maxSourceAgeMs: 90_000,
	maxFutureSkewMs: 10_000,
	maxReceiptLagMs: 30_000,
	maxObservationSkewMs: 30_000,
	maxTbcSpreadBps: 100,
	maxConversionSpreadBps: 50,
	maxTbcDeviationBps: 300,
	maxStablecoinPegDeviationBps: 300,
	evaluatesDepth: false,
	evaluatesRecentTrades: false,
} as const;

export const MARKET_QUALITY_REJECTION_CODES = [
	'unavailable',
	'stale-source',
	'future-timestamp',
	'receipt-lag',
	'observation-skew',
	'wide-spread',
	'tbc-deviation',
	'stablecoin-depeg',
] as const;

export const MARKET_FEED_STATES = ['idle', 'connecting', 'live', 'retrying', 'fallback', 'stopped'] as const;
export const MARKET_TRANSPORTS = ['websocket', 'rest-fallback', 'none'] as const;
export const MARKET_ENDPOINT_PROTOCOLS = ['wss', 'https'] as const;
export const MARKET_ENDPOINT_DISCLOSURES = ['official', 'custom-redacted'] as const;
export const MARKET_SOURCE_TIMESTAMP_BASES = ['exchange-event', 'backend-receipt-fallback'] as const;
export const MARKET_FEED_IDS = ['hyperliquid', 'lbank', 'mexc', 'kraken'] as const;
export const MARKET_VENUES = ['Hyperliquid', 'LBank', 'MEXC', 'Kraken'] as const;
export const MARKET_ROLES = ['tbc-market', 'conversion'] as const;

export type MarketFeedState = typeof MARKET_FEED_STATES[number];
export type MarketTransport = typeof MARKET_TRANSPORTS[number];
export type MarketEndpointProtocol = typeof MARKET_ENDPOINT_PROTOCOLS[number];
export type MarketEndpointDisclosure = typeof MARKET_ENDPOINT_DISCLOSURES[number];
export type MarketSourceTimestampBasis = typeof MARKET_SOURCE_TIMESTAMP_BASES[number];
export type MarketFeedId = typeof MARKET_FEED_IDS[number];
export type MarketVenue = typeof MARKET_VENUES[number];
export type MarketRole = typeof MARKET_ROLES[number];
export type MarketQualityRejectionCode = typeof MARKET_QUALITY_REJECTION_CODES[number];

interface MarketSourceShape {
	key: string;
	feedId: MarketFeedId;
	venue: MarketVenue;
	pair: string;
	upstreamSymbol: string;
	officialEndpointHosts: {
		websocket: readonly string[];
		rest: readonly string[];
	};
	role: MarketRole;
	weight: number | null;
}

export const MARKET_SOURCE_SPECS = [
	{
		key: 'hyperliquid-tbc-usdc', feedId: 'hyperliquid', venue: 'Hyperliquid', pair: 'TBC/USDC', upstreamSymbol: '@1059',
		officialEndpointHosts: { websocket: ['api.hyperliquid.xyz'], rest: ['api.hyperliquid.xyz'] }, role: 'tbc-market', weight: 0.5,
	},
	{
		key: 'lbank-tbc-usdt', feedId: 'lbank', venue: 'LBank', pair: 'TBC/USDT', upstreamSymbol: 'tbc_usdt',
		officialEndpointHosts: { websocket: ['openapi.lbank.com', 'api.lbank.info'], rest: ['api.lbank.info'] }, role: 'tbc-market', weight: 0.4,
	},
	{
		key: 'mexc-tbc-usdt', feedId: 'mexc', venue: 'MEXC', pair: 'TBC/USDT', upstreamSymbol: 'TBCUSDT',
		officialEndpointHosts: { websocket: ['wbs-api.mexc.com'], rest: ['api.mexc.com'] }, role: 'tbc-market', weight: 0.1,
	},
	{
		key: 'kraken-usdc-usdt', feedId: 'kraken', venue: 'Kraken', pair: 'USDC/USDT', upstreamSymbol: 'USDC/USDT',
		officialEndpointHosts: { websocket: ['ws.kraken.com'], rest: ['api.kraken.com'] }, role: 'conversion', weight: null,
	},
	{
		key: 'kraken-usdt-usd', feedId: 'kraken', venue: 'Kraken', pair: 'USDT/USD', upstreamSymbol: 'USDT/USD',
		officialEndpointHosts: { websocket: ['ws.kraken.com'], rest: ['api.kraken.com'] }, role: 'conversion', weight: null,
	},
] as const satisfies readonly MarketSourceShape[];

type MarketSourceSpec = typeof MARKET_SOURCE_SPECS[number];
export type MarketSourceKey = MarketSourceSpec['key'];
type MarketSourceSpecFor<K extends MarketSourceKey> = Extract<MarketSourceSpec, { key: K }>;

export interface MarketSourceProvenance {
	schemaVersion: typeof MARKET_SOURCE_PROVENANCE_SCHEMA_VERSION;
	feedId: MarketFeedId;
	upstreamSymbol: string;
	endpoint: {
		protocol: MarketEndpointProtocol;
		host: string | null;
		disclosure: MarketEndpointDisclosure;
	};
	timestampBasis: MarketSourceTimestampBasis;
	payloadAuthentication: 'none';
}

export function marketSourceSpec<K extends MarketSourceKey>(key: K): MarketSourceSpecFor<K> {
	const spec = MARKET_SOURCE_SPECS.find((candidate) => candidate.key === key);
	if (!spec) throw new Error(`Unknown market source ${key}.`);
	return spec as MarketSourceSpecFor<K>;
}

export function marketQuoteIdentity<K extends MarketSourceKey>(key: K) {
	const spec = marketSourceSpec(key);
	return { key: spec.key, venue: spec.venue, pair: spec.pair, role: spec.role, weight: spec.weight };
}

export function marketCompositeWeight(key: MarketSourceKey) {
	const weight = marketSourceSpec(key).weight;
	if (weight == null) throw new Error(`Market source ${key} does not have a composite weight.`);
	return weight;
}
