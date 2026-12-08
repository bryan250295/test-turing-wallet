import assert from 'node:assert/strict';
import test from 'node:test';
import { createLatestRequestGate } from './latestRequestGate';

test('only the latest wallet read may commit', () => {
	const gate = createLatestRequestGate();
	const walletTwoRead = gate.begin();
	const walletOneRead = gate.begin();
	assert.equal(gate.isCurrent(walletOneRead), true);
	assert.equal(gate.isCurrent(walletTwoRead), false);
});

test('cleanup invalidates an in-flight wallet read', () => {
	const gate = createLatestRequestGate();
	const pending = gate.begin();
	gate.invalidate();
	assert.equal(gate.isCurrent(pending), false);
});
