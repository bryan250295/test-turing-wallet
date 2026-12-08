import assert from 'node:assert/strict';
import test from 'node:test';
import type { TransactionRow } from '../types/transaction';
import { transactionAmount, transactionParties, transactionTokenName } from './transactions';

const TXID = 'b'.repeat(64);
const SENDER = 'sender-address';
const RECEIVER = 'receiver-address';

function stablecoinRow(decimal: number | string | null = 6): TransactionRow {
	return {
		txid: TXID,
		records: [{
			source: 'StableCoin tokens',
			data: {
				txid: TXID,
				name: 'TuringUSD',
				symbol: 'TUSD',
				decimal: decimal ?? undefined,
				vin: [{ address: SENDER, value: 14_000_000 }],
				vout: [{ address: RECEIVER, value: 14_000_000 }],
			},
		}],
	};
}

test('formats opposite TUSD net amounts for receiver and sender', () => {
	const row = stablecoinRow();
	assert.equal(transactionAmount(row, RECEIVER), '+14 TUSD');
	assert.equal(transactionAmount(row, SENDER), '−14 TUSD');
	assert.equal(transactionTokenName(row), 'TuringUSD');
});

test('prefers StableCoin data when the same TXID also has a Native TBC record', () => {
	const row = stablecoinRow();
	row.records.unshift({
		source: 'Native TBC',
		data: {
			txid: TXID,
			vin: [{ address: SENDER, value: 80 }],
			vout: [{ address: RECEIVER, value: 1 }],
		},
	});
	assert.equal(transactionAmount(row, RECEIVER), '+14 TUSD');
	assert.deepEqual(transactionParties(row).inputs, [{ address: SENDER, value: 14_000_000 }]);
});

test('does not apply FT details to a StableCoin record sharing the same TXID', () => {
	const row = stablecoinRow();
	row.records.push({
		source: 'FT tokens',
		data: { txid: TXID, name: 'Other token', symbol: 'OTHER', decimal: 2 },
	});
	row.tokenInfo = { contract_id: 'c'.repeat(64), name: 'Other token', symbol: 'OTHER', decimal: 2 };
	row.tokenDetails = {
		name: 'Other token',
		decimal: 2,
		input: [{ address: SENDER, value: 999 }],
		output: [{ address: RECEIVER, value: 999 }],
	};
	assert.equal(transactionAmount(row, RECEIVER), '+14 TUSD');
	assert.equal(transactionTokenName(row), 'TuringUSD');
	assert.deepEqual(transactionParties(row).inputs, [{ address: SENDER, value: 14_000_000 }]);
});

test('does not display unscaled StableCoin units when precision is invalid', () => {
	assert.equal(transactionAmount(stablecoinRow(null), RECEIVER), 'Unavailable');
	assert.equal(transactionAmount(stablecoinRow(256), RECEIVER), 'Unavailable');
});
