import assert from 'node:assert/strict';
import test from 'node:test';
import { deriveMarketConfidence, type ConfidenceSnapshot } from './marketConfidence';

const NOW = Date.parse('2026-12-08T06:00:00.000Z');

function source(venue: string, pair: string) {
	return {
		venue,
		pair,
		status: 'available' as const,
		transport: 'websocket' as const,
		streamState: 'live',
		observedAt: new Date(NOW - 2_000).toISOString(),
		receivedAt: new Date(NOW - 1_500).toISOString(),
		quality: { accepted: true, rejectionReasons: [] as Array<{ code: string; message: string }> },
	};
}

function snapshot(): ConfidenceSnapshot {
	return {
		generatedAt: new Date(NOW - 2_000).toISOString(),
		sourceStaleSeconds: 90,
		qualityPolicy: { version: 'learning-v1', evaluatesDepth: false, evaluatesRecentTrades: false },
		strictEstimate: { status: 'available', tbcUsd: 2.8 },
		indicativeEstimate: { tbcUsd: 2.8, coverageWeight: 1 },
		sources: [
			source('Hyperliquid', 'TBC/USDC'),
			source('LBank', 'TBC/USDT'),
			source('MEXC', 'TBC/USDT'),
			source('Kraken', 'USDC/USDT'),
			source('Kraken', 'USDT/USD'),
		],
	};
}

test('classifies a fresh complete all-WebSocket snapshot as High', () => {
	const result = deriveMarketConfidence(snapshot(), 'connected', NOW);
	assert.equal(result.level, 'high');
	assert.match(result.reasons.join(' '), /5\/5 sources.*learning-v1/);
	assert.match(result.boundary, /not a signed price proof/);
});

test('downgrades an accepted REST fallback to Limited', () => {
	const value = snapshot();
	const sources = [...value.sources];
	sources[2] = { ...sources[2], transport: 'rest-fallback', streamState: 'fallback' };
	const result = deriveMarketConfidence({ ...value, sources }, 'connected', NOW);
	assert.equal(result.level, 'limited');
	assert.match(result.reasons.join(' '), /MEXC TBC\/USDT uses REST fallback/);
});

test('keeps a partial indicative quote Limited and exposes its rejection reason', () => {
	const value = snapshot();
	value.strictEstimate = { status: 'suspended', tbcUsd: null };
	value.indicativeEstimate = { tbcUsd: 2.79, coverageWeight: 0.9 };
	const sources = [...value.sources];
	sources[2] = {
		...sources[2],
		status: 'unavailable',
		transport: 'none',
		streamState: 'stopped',
		quality: { accepted: false, rejectionReasons: [{ code: 'stale-source', message: 'Source quote is stale.' }] },
	};
	const result = deriveMarketConfidence({ ...value, sources }, 'connected', NOW);
	assert.equal(result.level, 'limited');
	assert.match(result.reasons.join(' '), /90%.*\[stale-source\] Source quote is stale/);
});

test('marks a snapshot without a USD conversion estimate Unavailable', () => {
	const value = snapshot();
	value.strictEstimate = { status: 'suspended', tbcUsd: null };
	value.indicativeEstimate = { tbcUsd: null, coverageWeight: 1 };
	const sources = [...value.sources];
	sources[4] = {
		...sources[4],
		quality: { accepted: false, rejectionReasons: [{ code: 'stablecoin-depeg', message: 'USDT/USD is outside the peg limit.' }] },
	};
	const result = deriveMarketConfidence({ ...value, sources }, 'connected', NOW);
	assert.equal(result.level, 'unavailable');
	assert.match(result.reasons.join(' '), /cannot be formed.*\[stablecoin-depeg\]/);
});

test('hides an expired snapshot until a fresh complete snapshot recovers', () => {
	const stale = snapshot();
	stale.generatedAt = new Date(NOW - 91_000).toISOString();
	const unavailable = deriveMarketConfidence(stale, 'stopped', NOW);
	assert.equal(unavailable.level, 'unavailable');
	assert.match(unavailable.reasons.join(' '), /91s exceeds the 90s/);

	const recovered = deriveMarketConfidence(snapshot(), 'connected', NOW);
	assert.equal(recovered.level, 'high');
	assert.doesNotMatch(recovered.reasons.join(' '), /91s|stale/);
});

test('hides a fresh snapshot when one accepted contributing quote expires locally', () => {
	const value = snapshot();
	const sources = [...value.sources];
	sources[0] = { ...sources[0], observedAt: new Date(NOW - 91_000).toISOString() };
	const result = deriveMarketConfidence({ ...value, sources }, 'connected', NOW);
	assert.equal(result.level, 'unavailable');
	assert.match(result.reasons.join(' '), /Hyperliquid TBC\/USDC.*90s.*previous TBC\/USD value is hidden/);
});

test('downgrades a fresh cached quote when delivery has an error', () => {
	const result = deriveMarketConfidence(snapshot(), 'reconnecting', NOW, 'Stream interrupted.');
	assert.equal(result.level, 'limited');
	assert.match(result.reasons.join(' '), /reconnecting.*Stream interrupted/);
});
