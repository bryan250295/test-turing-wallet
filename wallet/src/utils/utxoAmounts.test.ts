import assert from 'node:assert/strict';
import test from 'node:test';
import type { Utxo } from '../types/api';
import type { UtxoGroup } from '../types/utxo';
import { getUtxoGroupTotal, getUtxoOutputAmount } from './utxoAmounts';

function output(data: Partial<Utxo>): Utxo { return { txid: 'a', index: 0, ...data }; }
function group(id: string, outputs: Utxo[]): UtxoGroup { return { id, name: id, outputs }; }

test('sums native satoshis precisely without attached token TBC', () => {
	const native = group('native', [output({ value: '203373257' }), output({ satoshis: 1618845 })]);
	assert.equal(getUtxoGroupTotal(native), '2.04992102');
	assert.equal(getUtxoOutputAmount(native, native.outputs[0]), '2.03373257');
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
