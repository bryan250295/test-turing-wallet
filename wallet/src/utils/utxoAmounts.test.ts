import assert from 'node:assert/strict';
import test from 'node:test';
import type { Utxo } from '../types/api';
import type { UtxoGroup } from '../types/utxo';
import { getUtxoGroupTotal, getUtxoOutputAmount } from './utxoAmounts';

function output(data: Partial<Utxo>): Utxo { return { txid: 'a', index: 0, ...data }; }
function group(id: string, outputs: Utxo[]): UtxoGroup { return { id, name: id, outputs }; }

test('sums native satoshis precisely without attached token TBC', () => {
	const native = group('native', [output({ value: '203373257' }), output({ satoshis: 1618845 })]);
	assert.equal(getUtxoGroupTotal(native), '204.992102');
	assert.equal(getUtxoOutputAmount(native, native.outputs[0]), '203.373257');
});

test('native TBC uses six protocol decimals for whole coins, the smallest unit and zero', () => {
	for (const [raw, standard] of [['1000000', '1'], ['1', '0.000001'], ['10000000', '10'], ['0', '0']]) {
		// A supplied FT precision must not override native TBC's protocol unit.
		const native = group('native', [output({ value: raw, decimal: 8 })]);
		assert.equal(getUtxoOutputAmount(native, native.outputs[0]), standard);
		assert.equal(getUtxoGroupTotal(native), standard);
	}
	const zero = group('native', [output({ value: 0, satoshis: 1000000 })]);
	assert.equal(getUtxoOutputAmount(zero, zero.outputs[0]), '0');
	assert.equal(getUtxoGroupTotal(zero), '0');
});

test('screenshot amount regression: single outputs and total use TBC units while raw stays unchanged', () => {
	const native = group('native', [output({ value: '203373257' }), output({ value: '10000000' }), output({ satoshis: 1618845 })]);
	assert.deepEqual(native.outputs.map((item) => getUtxoOutputAmount(native, item)), ['203.373257', '10', '1.618845']);
	assert.equal(getUtxoGroupTotal(native), '214.992102');
	assert.deepEqual(native.outputs.map((item) => getUtxoOutputAmount(native, item, 'raw')), ['203,373,257', '10,000,000', '1,618,845']);
	assert.equal(getUtxoGroupTotal(native, 'raw'), '214,992,102');
});

test('TUSD and other fungible tokens retain their own metadata precision', () => {
	for (const [decimals, expected] of [[6, '13.996297'], [2, '139,962.97'], [8, '0.13996297']] as const) {
		const token = group('token', [output({ ft_value: '13996297', decimal: decimals, tbc_value: 500 })]);
		assert.equal(getUtxoOutputAmount(token, token.outputs[0]), expected);
		assert.equal(getUtxoGroupTotal(token), expected);
		assert.equal(getUtxoGroupTotal(token, 'raw'), '13,996,297');
	}
});

test('native six-decimal amounts preserve integer precision beyond the safe JS number range', () => {
	const native = group('native', [output({ value: '10000000000000001' }), output({ satoshis: 1 })]);
	assert.equal(getUtxoOutputAmount(native, native.outputs[0]), '10,000,000,000.000001');
	assert.equal(getUtxoGroupTotal(native), '10,000,000,000.000002');
	assert.equal(getUtxoGroupTotal(native, 'raw'), '10,000,000,000,000,002');
});

test('formats and sums token values larger than the safe JS number range', () => {
	const token = group('contract', [output({ ft_value: '10000000000000001', decimal: 2, tbc_value: 500 }), output({ ft_value: '99', decimal: '2', tbc_value: 500 })]);
	assert.equal(getUtxoGroupTotal(token), '100,000,000,000,001');
	assert.equal(getUtxoOutputAmount(token, token.outputs[0]), '100,000,000,000,000.01');
});

test('returns unavailable for missing, invalid or already-rounded values', () => {
	for (const value of [undefined, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '1.5', '1e6', '']) {
		const native = group('native', [output({ value })]);
		assert.equal(getUtxoGroupTotal(native), null);
	}
	assert.equal(getUtxoGroupTotal(group('token', [output({ ft_value: '4' })])), null);
	assert.equal(getUtxoGroupTotal(group('token', [output({ ft_value: '4', decimal: 256 })])), null);
});

test('requires consistent token precision; empty groups have zero outputs and zero total', () => {
	assert.equal(getUtxoGroupTotal(group('token', [output({ ft_value: '4', decimal: 2 }), output({ ft_value: '4', decimal: 3 })])), null);
	assert.equal(getUtxoGroupTotal(group('token', [])), '0');
	assert.equal(getUtxoGroupTotal(group('native', [])), '0');
});

test('raw display sums and formats satoshis and token units without floating-point rounding', () => {
	const native = group('native', [output({ value: '203373257' }), output({ satoshis: 1618845 })]);
	assert.equal(getUtxoGroupTotal(native, 'raw'), '204,992,102');
	assert.equal(getUtxoOutputAmount(native, native.outputs[0], 'raw'), '203,373,257');
	const token = group('contract', [output({ ft_value: '10000000000000001', decimal: 2 }), output({ ft_value: '99', decimal: 2 })]);
	assert.equal(getUtxoGroupTotal(token, 'raw'), '10,000,000,000,000,100');
	assert.equal(getUtxoOutputAmount(token, token.outputs[0], 'raw'), '10,000,000,000,000,001');
});

test('raw units do not require token decimals, but invalid amounts remain unavailable', () => {
	const missingDecimals = group('token', [output({ ft_value: '123' })]);
	assert.equal(getUtxoGroupTotal(missingDecimals), null);
	assert.equal(getUtxoGroupTotal(missingDecimals, 'raw'), '123');
	assert.equal(getUtxoOutputAmount(missingDecimals, missingDecimals.outputs[0], 'raw'), '123');
	const unsafe = group('token', [output({ ft_value: Number.MAX_SAFE_INTEGER + 1, decimal: 2 })]);
	assert.equal(getUtxoGroupTotal(unsafe, 'raw'), null);
	assert.equal(getUtxoOutputAmount(unsafe, unsafe.outputs[0], 'raw'), null);
	assert.equal(getUtxoGroupTotal(group('token', [output({ ft_value: '4', decimal: 2 }), output({ ft_value: '4', decimal: 3 })]), 'raw'), null);
	assert.equal(getUtxoGroupTotal(group('token', [output({ ft_value: '4', decimal: 256 })]), 'raw'), null);
	assert.equal(getUtxoGroupTotal(group('token', [output({ ft_value: '4' }), output({ ft_value: '6', decimal: 2 })]), 'raw'), '10');
});
