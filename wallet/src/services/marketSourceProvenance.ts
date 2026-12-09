import {
	MARKET_ENDPOINT_DISCLOSURES,
	MARKET_ENDPOINT_PROTOCOLS,
	MARKET_SOURCE_PROVENANCE_SCHEMA_VERSION,
	MARKET_SOURCE_SPECS,
	MARKET_SOURCE_TIMESTAMP_BASES,
	marketSourceSpec,
	type MarketFeedState,
	type MarketAssetIdentityStatus,
	type MarketSourceKey,
	type MarketSourceProvenance,
	type MarketTransport,
} from '../../../shared/src/config/market';

export type { MarketSourceProvenance } from '../../../shared/src/config/market';

export interface MarketProvenanceSource {
	key: MarketSourceKey;
	venue: string;
	pair: string;
	status: 'available' | 'unavailable';
	transport: MarketTransport;
	streamState: MarketFeedState;
	quality: { sourceAgeMs: number | null };
	provenance: MarketSourceProvenance | null;
}

export interface MarketSourceProvenanceRow {
	key: MarketSourceKey;
	sourceLabel: string;
	validationLabel: string;
	pathLabel: string;
	pathActive: boolean;
	endpointLabel: string;
	upstreamSymbol: string;
	timestampLabel: string;
	freshnessLabel: string;
	payloadProofLabel: 'Unsigned';
	assetIdentityStatus: MarketAssetIdentityStatus;
	assetIdentityLabel: string;
	assetIdentityDetail: string;
	assetIdentityReferences: readonly { label: string; url: string }[];
	assetIdentityReviewedAt: string;
}

function object(value: unknown, message: string) {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(message);
	return value as Record<string, unknown>;
}

function text(value: unknown, message: string) {
	if (typeof value !== 'string' || !value.trim()) throw new Error(message);
	return value;
}

export function parseMarketSourceProvenance(
	value: unknown,
	key: MarketSourceKey,
	transport: MarketTransport,
	status: MarketProvenanceSource['status'],
): MarketSourceProvenance | null {
	if (value === null) {
		if (status === 'available') throw new Error('Available market source lacks provenance.');
		return null;
	}
	const expected = marketSourceSpec(key);
	const provenance = object(value, 'Invalid market source provenance.');
	if (provenance.schemaVersion !== MARKET_SOURCE_PROVENANCE_SCHEMA_VERSION
		|| provenance.feedId !== expected.feedId
		|| provenance.upstreamSymbol !== expected.upstreamSymbol
		|| provenance.payloadAuthentication !== 'none') {
		throw new Error('Market source provenance does not match the canonical source catalog.');
	}
	if (!(MARKET_SOURCE_TIMESTAMP_BASES as readonly unknown[]).includes(provenance.timestampBasis)) {
		throw new Error('Invalid market source timestamp provenance.');
	}
	const endpoint = object(provenance.endpoint, 'Invalid market source endpoint provenance.');
	if (!(MARKET_ENDPOINT_PROTOCOLS as readonly unknown[]).includes(endpoint.protocol)
		|| !(MARKET_ENDPOINT_DISCLOSURES as readonly unknown[]).includes(endpoint.disclosure)) {
		throw new Error('Invalid market source endpoint provenance.');
	}
	if ((transport === 'websocket' && endpoint.protocol !== 'wss')
		|| (transport === 'rest-fallback' && endpoint.protocol !== 'https')) {
		throw new Error('Market source provenance conflicts with its active transport.');
	}
	if (endpoint.disclosure === 'custom-redacted') {
		if (endpoint.host !== null) throw new Error('Custom market endpoint host must remain redacted.');
	} else {
		const host = text(endpoint.host, 'Official market endpoint host is missing.');
		const allowedHosts: readonly string[] = endpoint.protocol === 'wss'
			? expected.officialEndpointHosts.websocket
			: expected.officialEndpointHosts.rest;
		if (!allowedHosts.includes(host)) throw new Error('Market endpoint host is not in the canonical source catalog.');
	}
	return {
		schemaVersion: MARKET_SOURCE_PROVENANCE_SCHEMA_VERSION,
		feedId: expected.feedId,
		upstreamSymbol: expected.upstreamSymbol,
		endpoint: {
			protocol: endpoint.protocol as MarketSourceProvenance['endpoint']['protocol'],
			host: endpoint.host as string | null,
			disclosure: endpoint.disclosure as MarketSourceProvenance['endpoint']['disclosure'],
		},
		timestampBasis: provenance.timestampBasis as MarketSourceProvenance['timestampBasis'],
		payloadAuthentication: 'none',
	};
}

function decimal(value: number, digits: number) {
	return value.toFixed(digits).replace(/\.?0+$/, '');
}

export function provenanceDuration(value: number | null) {
	if (value == null) return 'No usable quote age';
	return value >= 1_000 ? `${decimal(value / 1_000, 2)}s old` : `${decimal(value, 0)}ms old`;
}

export function deriveMarketSourceProvenanceRow(source: MarketProvenanceSource): MarketSourceProvenanceRow {
	const spec = marketSourceSpec(source.key);
	const identity = spec.assetIdentity;
	const pathActive = source.status === 'available' && source.transport !== 'none';
	const stateLabel = `${source.streamState.slice(0, 1).toUpperCase()}${source.streamState.slice(1)}`;
	const pathLabel = source.transport === 'websocket'
		? `WSS WebSocket · ${stateLabel}`
		: source.transport === 'rest-fallback'
			? 'HTTPS REST fallback'
			: 'No active quote path';
	const endpointLabel = source.provenance == null
		? 'No active provenance'
		: source.provenance.endpoint.disclosure === 'official'
			? source.provenance.endpoint.host ?? 'Official host unavailable'
			: 'Custom endpoint · host redacted';
	const timestampLabel = source.provenance?.timestampBasis === 'exchange-event'
		? 'Exchange event time'
		: source.provenance == null ? 'No timestamp provenance' : 'Backend receipt fallback';
	const assetIdentityLabel = identity.status === 'official-route-linked'
		? 'Official route linked'
		: identity.status === 'official-listing-match'
			? 'Official listing match'
			: 'TBC identity not applicable';

	return {
		key: source.key,
		sourceLabel: `${source.venue} · ${source.pair}`,
		validationLabel: source.provenance == null ? 'Snapshot catalog matched' : 'Catalog + feed parser matched',
		pathLabel,
		pathActive,
		endpointLabel,
		upstreamSymbol: source.provenance?.upstreamSymbol ?? spec.upstreamSymbol,
		timestampLabel,
		freshnessLabel: provenanceDuration(source.quality.sourceAgeMs),
		payloadProofLabel: 'Unsigned',
		assetIdentityStatus: identity.status,
		assetIdentityLabel,
		assetIdentityDetail: identity.detail,
		assetIdentityReferences: identity.references.map((reference) => ({ label: reference.label, url: reference.url })),
		assetIdentityReviewedAt: identity.reviewedAt,
	};
}

export function summarizeMarketSourceProvenance(sources: readonly MarketProvenanceSource[]) {
	const order = new Map(MARKET_SOURCE_SPECS.map((spec, index) => [spec.key, index] as const));
	const rows = [...sources]
		.sort((left, right) => order.get(left.key)! - order.get(right.key)!)
		.map(deriveMarketSourceProvenanceRow);
	return {
		rows,
		activePathCount: rows.filter((row) => row.pathActive).length,
		tbcIdentityCount: rows.filter((row) => row.assetIdentityStatus !== 'not-applicable').length,
		routeLinkedIdentityCount: rows.filter((row) => row.assetIdentityStatus === 'official-route-linked').length,
		listingMatchedIdentityCount: rows.filter((row) => row.assetIdentityStatus === 'official-listing-match').length,
		// The v1 schema deliberately permits only unauthenticated exchange payloads.
		signedPayloadCount: 0,
	};
}
