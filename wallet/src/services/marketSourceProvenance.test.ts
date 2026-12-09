import assert from 'node:assert/strict';
import test from 'node:test';
import {
	deriveMarketSourceProvenanceRow,
	parseMarketSourceProvenance,
	provenanceDuration,
	summarizeMarketSourceProvenance,
	type MarketProvenanceSource,
	type MarketSourceProvenance,
} from './marketSourceProvenance';

function provenance(): MarketSourceProvenance {
	return {
		schemaVersion: 'market-source-provenance-v1',
		feedId: 'hyperliquid',
		upstreamSymbol: '@1059',
		endpoint: { protocol: 'wss', host: 'api.hyperliquid.xyz', disclosure: 'official' },
		timestampBasis: 'exchange-event',
		payloadAuthentication: 'none',
	};
}

function source(overrides: Partial<MarketProvenanceSource> = {}): MarketProvenanceSource {
	return {
		key: 'hyperliquid-tbc-usdc',
		venue: 'Hyperliquid',
		pair: 'TBC/USDC',
		status: 'available',
		transport: 'websocket',
		streamState: 'live',
		quality: { sourceAgeMs: 1_250 },
		provenance: provenance(),
		...overrides,
	};
}

test('describes an active WebSocket path without promoting it to payload proof', () => {
	const parsed = parseMarketSourceProvenance(provenance(), 'hyperliquid-tbc-usdc', 'websocket', 'available');
	const row = deriveMarketSourceProvenanceRow(source({ provenance: parsed }));
	assert.equal(row.pathActive, true);
	assert.equal(row.pathLabel, 'WSS WebSocket · Live');
	assert.equal(row.endpointLabel, 'api.hyperliquid.xyz');
	assert.equal(row.payloadProofLabel, 'Unsigned');
	assert.equal(row.assetIdentityStatus, 'official-route-linked');
	assert.equal(row.assetIdentityLabel, 'Official route linked');
	assert.match(row.assetIdentityDetail, /isCanonical=false/);
	assert.equal(row.assetIdentityReferences[0]?.url, 'https://docs.turingbitchain.io/en/guides/TBC-to-HyperCore');
	assert.equal(row.assetIdentityReferences[1]?.url, 'https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint/spot');
	assert.throws(() => parseMarketSourceProvenance(
		{ ...provenance(), upstreamSymbol: 'TBCUSDC' }, 'hyperliquid-tbc-usdc', 'websocket', 'available',
	), /canonical source catalog/);
});

test('describes REST fallback and backend receipt timestamp fallback independently', () => {
	const row = deriveMarketSourceProvenanceRow(source({
		transport: 'rest-fallback',
		streamState: 'fallback',
		provenance: {
			...provenance(),
			endpoint: { protocol: 'https', host: 'api.hyperliquid.xyz', disclosure: 'official' },
			timestampBasis: 'backend-receipt-fallback',
		},
	}));
	assert.equal(row.pathLabel, 'HTTPS REST fallback');
	assert.equal(row.timestampLabel, 'Backend receipt fallback');
	assert.throws(() => parseMarketSourceProvenance(
		provenance(), 'hyperliquid-tbc-usdc', 'rest-fallback', 'available',
	), /active transport/);
});

test('keeps custom endpoint hosts redacted and marks unavailable paths inactive', () => {
	const row = deriveMarketSourceProvenanceRow(source({
		status: 'unavailable', transport: 'none', streamState: 'retrying',
		quality: { sourceAgeMs: null },
		provenance: {
			...provenance(),
			endpoint: { protocol: 'wss', host: null, disclosure: 'custom-redacted' },
		},
	}));
	assert.equal(row.pathActive, false);
	assert.equal(row.endpointLabel, 'Custom endpoint · host redacted');
	assert.equal(row.freshnessLabel, 'No usable quote age');
	assert.throws(() => parseMarketSourceProvenance({
		...provenance(), endpoint: { protocol: 'wss', host: 'private.example', disclosure: 'custom-redacted' },
	}, 'hyperliquid-tbc-usdc', 'none', 'unavailable'), /must remain redacted/);
});

test('summarizes active paths while keeping unsigned payload count at zero', () => {
	const unavailable = source({
		key: 'lbank-tbc-usdt', venue: 'LBank', pair: 'TBC/USDT',
		status: 'unavailable', transport: 'none', streamState: 'retrying', provenance: null,
	});
	const conversion = source({
		key: 'kraken-usdc-usdt', venue: 'Kraken', pair: 'USDC/USDT',
		status: 'unavailable', transport: 'none', streamState: 'retrying', provenance: null,
	});
	const result = summarizeMarketSourceProvenance([source(), unavailable, conversion]);
	assert.equal(result.activePathCount, 1);
	assert.equal(result.signedPayloadCount, 0);
	assert.equal(result.tbcIdentityCount, 2);
	assert.equal(result.routeLinkedIdentityCount, 1);
	assert.equal(result.listingMatchedIdentityCount, 1);
	assert.equal(result.rows.length, 3);
});

test('keeps listing evidence and conversion feeds below route-linked identity strength', () => {
	const listing = deriveMarketSourceProvenanceRow(source({
		key: 'mexc-tbc-usdt', venue: 'MEXC', pair: 'TBC/USDT',
		status: 'unavailable', transport: 'none', streamState: 'retrying', provenance: null,
	}));
	const conversion = deriveMarketSourceProvenanceRow(source({
		key: 'kraken-usdt-usd', venue: 'Kraken', pair: 'USDT/USD',
		status: 'unavailable', transport: 'none', streamState: 'retrying', provenance: null,
	}));
	assert.equal(listing.assetIdentityStatus, 'official-listing-match');
	assert.equal(listing.assetIdentityLabel, 'Official listing match');
	assert.match(listing.assetIdentityDetail, /does not expose a chain-specific asset ID/);
	assert.equal(conversion.assetIdentityStatus, 'not-applicable');
	assert.deepEqual(conversion.assetIdentityReferences, []);
});

test('formats sub-second and second freshness without implying exchange signatures', () => {
	assert.equal(provenanceDuration(355), '355ms old');
	assert.equal(provenanceDuration(12_148), '12.15s old');
	assert.equal(provenanceDuration(null), 'No usable quote age');
});
