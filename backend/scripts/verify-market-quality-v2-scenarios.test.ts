import assert from 'node:assert/strict';
import test from 'node:test';
import {
	runMarketQualityV2SyntheticScenarios,
	serializeMarketQualityV2SyntheticScenarios,
} from './verify-market-quality-v2-scenarios';

test('synthetic scenario runner is deterministic, isolated and never activates v2', () => {
	const first = runMarketQualityV2SyntheticScenarios();
	const second = runMarketQualityV2SyntheticScenarios();

	assert.deepEqual(second, first);
	assert.equal(serializeMarketQualityV2SyntheticScenarios(second),
		serializeMarketQualityV2SyntheticScenarios(first));
	assert.equal(first.schemaVersion, 'market-quality-v2-synthetic-scenarios-v1');
	assert.equal(first.purpose, 'deterministic-synthetic-policy-verification');
	assert.equal(first.evaluationTime, '2026-12-02T08:00:00.000Z');
	assert.equal(first.activePolicyVersion, 'learning-v1');
	assert.equal(first.referencePolicyVersion, 'learning-fixed-point-v2');
	assert.deepEqual(first.executionBoundary, {
		networkRead: false,
		databaseRead: false,
		databaseWrite: false,
		activePolicyChanged: false,
		v2Activated: false,
		automaticThresholdSelection: false,
	});
	assert.deepEqual(first.summary, {
		totalScenarios: 12,
		passedScenarios: 12,
		failedScenarios: 0,
		v1V2MatchedScenarios: 9,
		acceptanceMismatchScenarios: 1,
		rejectionCodeOnlyMismatchScenarios: 1,
		v2UnavailableScenarios: 1,
	});
	first.scenarios[0]!.expected.v1.rejectionCodes.push('unavailable');
	assert.deepEqual(runMarketQualityV2SyntheticScenarios().scenarios[0]!.expected.v1.rejectionCodes, [],
		'one caller must not be able to mutate future deterministic runs');
});

test('output keeps labels, expected decisions and observed v1/v2 results distinct', () => {
	const document = runMarketQualityV2SyntheticScenarios();
	for (const scenario of document.scenarios) {
		assert.ok(scenario.label.length > 0);
		assert.equal(scenario.provenance, 'synthetic-deterministic-input');
		assert.equal(scenario.claimBoundary, 'expected-policy-behaviour-not-observed-market-outcome');
		assert.equal(scenario.matchesExpected, true);
		assert.ok('expected' in scenario);
		assert.ok('observed' in scenario);
		assert.equal(scenario.expected.v1.status, 'evaluated');
		assert.equal(scenario.observed.v1.status, 'evaluated');
	}

	const crossed = document.scenarios.find((scenario) => scenario.id === 'crossed-book');
	assert.ok(crossed);
	assert.deepEqual(crossed.observed.v1, {
		status: 'evaluated', accepted: false, rejectionCodes: ['wide-spread'],
	});
	assert.deepEqual(crossed.observed.v2, {
		status: 'unavailable',
		accepted: null,
		rejectionCodes: [],
		reason: 'fixed-point-assessment-failed',
	});
	assert.equal(crossed.v1V2Comparison, 'v2-unavailable');

	const exactBoundary = document.scenarios.find((scenario) =>
		scenario.id === 'fixed12-one-unit-over-spread');
	assert.ok(exactBoundary);
	assert.equal(exactBoundary.observed.v1.accepted, true);
	assert.equal(exactBoundary.observed.v2.accepted, false);
	assert.equal(exactBoundary.v1V2Comparison, 'acceptance-mismatch');

	const censored = document.scenarios.find((scenario) =>
		scenario.id === 'unavailable-stale-censoring');
	assert.ok(censored);
	assert.deepEqual(censored.observed.v1.rejectionCodes, ['unavailable', 'stale-source']);
	assert.deepEqual(censored.observed.v2.rejectionCodes, ['unavailable']);
	assert.equal(censored.v1V2Comparison, 'rejection-code-only-mismatch');
});

test('scenario matrix covers the requested stress categories without exposing raw inputs', () => {
	const document = runMarketQualityV2SyntheticScenarios();
	assert.deepEqual(document.scenarios.map((scenario) => scenario.id), [
		'healthy-baseline',
		'crossed-book',
		'wide-spread',
		'fixed12-one-unit-over-spread',
		'stale-source',
		'future-timestamp',
		'receipt-lag',
		'observation-skew',
		'tbc-deviation',
		'stablecoin-depeg',
		'unavailable-source',
		'unavailable-stale-censoring',
	]);
	const json = serializeMarketQualityV2SyntheticScenarios(document);
	assert.equal(json.includes('"bid"'), false);
	assert.equal(json.includes('"ask"'), false);
	assert.equal(json.includes('snapshot'), false);
	assert.equal(json.endsWith('\n'), true);
});
