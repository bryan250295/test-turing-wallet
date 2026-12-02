import assert from 'node:assert/strict';
import test from 'node:test';
import { keccak256, stringToHex } from 'viem';
import { MARKET_QUALITY_POLICY, MARKET_SOURCE_SPECS } from '../../../shared/src/config/market';
import {
	buildMarketEvidenceV1,
	canonicalizeMarketEvidenceV1,
	hashMarketEvidenceV1,
} from './market-evidence-v1';
import type { TbcMarketSnapshot } from './market.service';

const GENERATED_AT = '2026-12-02T12:00:15.000Z';

function snapshot(): TbcMarketSnapshot {
	return {
		mode: 'websocket-aggregator',
		generatedAt: GENERATED_AT,
		cacheSeconds: 20,
		fallbackPollSeconds: 20,
		sourceStaleSeconds: 90,
		qualityPolicy: MARKET_QUALITY_POLICY,
		strictEstimate: {
			status: 'available',
			tbcUsdt: 2.7548741234564,
			tbcUsd: 2.7521192493324,
			reason: 'All five sources passed.',
		},
		indicativeEstimate: {
			tbcUsdt: 2.7548741234564,
			tbcUsd: 2.7521192493324,
			coverageWeight: 1,
			reason: 'Matches strict estimate.',
		},
		sources: MARKET_SOURCE_SPECS.map((source, index) => {
			const observedAt = new Date(Date.parse(GENERATED_AT) - (index + 1) * 1_000).toISOString();
			return {
				key: source.key,
				venue: source.venue,
				pair: source.pair,
				role: source.role,
				weight: source.weight,
				status: 'available' as const,
				bid: source.role === 'conversion' ? 0.9998 + index * 0.00001 : 2.74 + index * 0.01,
				ask: source.role === 'conversion' ? 1.0002 + index * 0.00001 : 2.76 + index * 0.01,
				midpoint: source.role === 'conversion' ? 1 + index * 0.00001 : 2.75 + index * 0.01,
				observedAt,
				receivedAt: new Date(Date.parse(observedAt) + 25).toISOString(),
				transport: index === 2 ? 'rest-fallback' as const : 'websocket' as const,
				streamState: index === 2 ? 'fallback' as const : 'live' as const,
				error: null,
				quality: {
					accepted: true,
					spreadBps: 72.7272727272727 + index,
					sourceAgeMs: (index + 1) * 1_000,
					receiptLagMs: 25,
					observationSkewMs: source.role === 'tbc-market' ? index * 1_000 : null,
					deviationFromMedianBps: source.role === 'tbc-market' ? index * 2.5 : null,
					stablecoinPegDeviationBps: source.role === 'conversion' ? index / 10 : null,
					rejectionReasons: [],
				},
			};
		}),
		disclaimer: 'Learning only.',
	};
}

function suspendedSnapshot() {
	const value = snapshot();
	value.strictEstimate = { status: 'suspended', tbcUsdt: null, tbcUsd: null, reason: 'One source rejected.' };
	const blocked = value.sources[0];
	blocked.status = 'unavailable';
	blocked.bid = null;
	blocked.ask = null;
	blocked.midpoint = null;
	blocked.quality.accepted = false;
	blocked.quality.rejectionReasons = [
		{ code: 'wide-spread', message: 'This prose must not be signed.' },
		{ code: 'unavailable', message: 'This prose must not be signed either.' },
	];
	return value;
}

test('freezes source values to 12 decimals in configured catalog order', () => {
	const value = snapshot();
	value.sources.reverse();
	const built = buildMarketEvidenceV1(value);

	assert.deepEqual(built.evidence.sources.map((source) => source.key), MARKET_SOURCE_SPECS.map((source) => source.key));
	assert.equal(built.evidence.strict.tbcUsdt, '2.756041250000');
	assert.equal(built.evidence.strict.tbcUsd, '2.756151491650');
	assert.equal(built.evidence.sources[0].bid, '2.740000000000');
	assert.equal(built.evidence.sources[0].quality.spreadBps, '72.727272727271');
	assert.equal(built.evidence.sources[2].fallbackActive, true);
	assert.equal(built.evidence.sources[2].transport, 'rest-fallback');
	assert.equal(built.acceptedSourceCount, 5);
	assert.equal(
		built.oldestAcceptedObservedAtSeconds,
		BigInt(Math.floor(Date.parse('2026-12-02T12:00:10.000Z') / 1_000)),
	);
	assert.equal(built.reportObservedAtSeconds, built.oldestAcceptedObservedAtSeconds);
	assert.equal(built.evidenceHash, keccak256(stringToHex(built.canonicalJson)));
});

test('produces the same hash across source/code order and changing prose', () => {
	const first = suspendedSnapshot();
	const second = structuredClone(first);
	second.sources.reverse();
	second.strictEstimate.reason = 'Different strict UI explanation.';
	second.indicativeEstimate.reason = 'Different indicative UI explanation.';
	second.disclaimer = 'Different disclaimer.';
	second.sources[4].error = 'Different source error prose.';
	second.sources[4].quality.rejectionReasons.reverse();
	second.sources[4].quality.rejectionReasons.forEach((reason) => { reason.message = 'Completely different prose.'; });

	const left = buildMarketEvidenceV1(first);
	const right = buildMarketEvidenceV1(second);
	assert.equal(left.canonicalJson, right.canonicalJson);
	assert.equal(left.evidenceHash, right.evidenceHash);
	assert.deepEqual(left.evidence.sources[0].quality.rejectionCodes, ['unavailable']);
	assert.equal(left.acceptedSourceCount, 4);
	assert.equal(left.evidence.strict.tbcUsd, null);
});

test('canonicalizes untrusted evidence objects and hashes only canonical fields', () => {
	const built = buildMarketEvidenceV1(snapshot());
	const untrusted = structuredClone(built.evidence) as unknown as Record<string, unknown>;
	(untrusted as Record<string, unknown>).ignoredProse = 'not committed';
	const sources = (untrusted.sources as Array<Record<string, unknown>>).reverse();
	(sources[0].quality as Record<string, unknown>).ignoredMessage = 'not committed';

	const rebuilt = canonicalizeMarketEvidenceV1(untrusted);
	assert.equal(rebuilt.canonicalJson, built.canonicalJson);
	assert.equal(hashMarketEvidenceV1(untrusted), built.evidenceHash);
});

test('derives coordinator outputs while binding raw quotes, transport and quality evidence into the hash', () => {
	const baseline = buildMarketEvidenceV1(snapshot()).evidenceHash;
	const changedPrice = snapshot();
	changedPrice.strictEstimate.tbcUsd! += 0.000001;
	assert.equal(buildMarketEvidenceV1(changedPrice).evidenceHash, baseline);

	const changedBid = snapshot();
	changedBid.sources[1].bid! += 0.000001;
	assert.notEqual(buildMarketEvidenceV1(changedBid).evidenceHash, baseline);

	const changedTransport = snapshot();
	changedTransport.sources[1].transport = 'rest-fallback';
	changedTransport.sources[1].streamState = 'fallback';
	assert.notEqual(buildMarketEvidenceV1(changedTransport).evidenceHash, baseline);

	const wideSpread = snapshot();
	wideSpread.sources[0].bid = 2;
	wideSpread.sources[0].ask = 3;
	wideSpread.sources[0].midpoint = 2.5;
	const unavailable = suspendedSnapshot();
	assert.notEqual(buildMarketEvidenceV1(wideSpread).evidenceHash, buildMarketEvidenceV1(unavailable).evidenceHash);
});

test('fails closed for incomplete catalogs and inconsistent strict or source decisions', () => {
	const incomplete = snapshot();
	incomplete.sources.pop();
	assert.throws(() => buildMarketEvidenceV1(incomplete), /complete source catalog/);

	const duplicate = snapshot();
	duplicate.sources[4] = structuredClone(duplicate.sources[0]);
	assert.throws(() => buildMarketEvidenceV1(duplicate), /duplicate source key/);

	const wrongIdentity = snapshot();
	wrongIdentity.sources[0].venue = 'MEXC';
	assert.throws(() => buildMarketEvidenceV1(wrongIdentity), /venue does not match/);

	const wrongStatus = snapshot();
	wrongStatus.strictEstimate.status = 'suspended';
	wrongStatus.strictEstimate.tbcUsdt = null;
	wrongStatus.strictEstimate.tbcUsd = null;
	const rebuilt = buildMarketEvidenceV1(wrongStatus);
	assert.equal(rebuilt.evidence.strict.status, 'available');
	const untrusted = structuredClone(rebuilt.evidence);
	untrusted.strict = { status: 'suspended', tbcUsdt: null, tbcUsd: null };
	assert.throws(() => canonicalizeMarketEvidenceV1(untrusted), /strict result does not match/);

	const wrongDecision = snapshot();
	wrongDecision.sources[0].quality.accepted = false;
	assert.throws(() => buildMarketEvidenceV1(wrongDecision), /quality decision is inconsistent/);
});

test('returns null oldest accepted time when every source is rejected', () => {
	const value = snapshot();
	value.strictEstimate = { status: 'suspended', tbcUsdt: null, tbcUsd: null, reason: 'No accepted source.' };
	for (const source of value.sources) {
		source.status = 'unavailable';
		source.bid = null;
		source.ask = null;
		source.midpoint = null;
		source.quality.accepted = false;
		source.quality.rejectionReasons = [{ code: 'unavailable', message: 'Ignored prose.' }];
	}
	const built = buildMarketEvidenceV1(value);
	assert.equal(built.acceptedSourceCount, 0);
	assert.equal(built.oldestAcceptedObservedAtSeconds, null);
	assert.equal(built.reportObservedAtSeconds, BigInt(Math.floor(Date.parse(GENERATED_AT) / 1_000)));
});
