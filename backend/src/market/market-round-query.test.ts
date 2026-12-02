import assert from 'node:assert/strict';
import test from 'node:test';
import { BadRequestException } from '@nestjs/common';
import { MARKET_LEARNING_ROUND_POLICY } from '../../../shared/src/config/market';
import { parseMarketRoundCursor, parseMarketRoundId, parseMarketRoundLimit } from './market-round-query';

test('round list query uses a bounded default and accepts the public maximum', () => {
	assert.equal(parseMarketRoundLimit(undefined), MARKET_LEARNING_ROUND_POLICY.defaultPageLimit);
	assert.equal(parseMarketRoundLimit(String(MARKET_LEARNING_ROUND_POLICY.maxPageLimit)), MARKET_LEARNING_ROUND_POLICY.maxPageLimit);
	assert.equal(parseMarketRoundCursor(undefined), undefined);
	assert.equal(parseMarketRoundCursor('42'), 42n);
});

test('round list query rejects zero, non-integers and limits above the maximum', () => {
	for (const value of ['0', '-1', '1.5', 'abc', String(MARKET_LEARNING_ROUND_POLICY.maxPageLimit + 1)]) {
		assert.throws(() => parseMarketRoundLimit(value), BadRequestException);
	}
});

test('round identifiers are positive decimal BigInts and never JSON numbers', () => {
	assert.equal(parseMarketRoundId('9007199254740993'), 9_007_199_254_740_993n);
	assert.equal(parseMarketRoundId('9223372036854775807'), 9_223_372_036_854_775_807n);
	for (const value of [undefined, '', '0', '-2', '1.2', '0x10', ' 7', '9223372036854775808']) {
		assert.throws(() => parseMarketRoundId(value), BadRequestException);
	}
});
