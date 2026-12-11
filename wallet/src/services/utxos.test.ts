import assert from 'node:assert/strict';
import test from 'node:test';
import { fetchUtxos } from './utxos';
import { DEVNET_STABLECOINS } from '../../../shared/src/config/constants';

const address = 'test-address';
const asset = DEVNET_STABLECOINS[0];
const output = { txid: 'a'.repeat(64), index: 0, ft_value: 2572580, tbc_value: 500, decimal: 6, height: 10 };
const reply = (data: unknown, status = 200) => new Response(JSON.stringify({ code: status === 200 ? '200' : '500', data }), { status });

test('includes TUSD from the stablecoin endpoint, following cursors without duplicate FT lookup', async () => {
	const original = globalThis.fetch;
	const urls: string[] = [];
	globalThis.fetch = async (input) => {
		const url = new URL(String(input)); urls.push(url.toString());
		if (url.pathname.includes('/stablecoin/utxo/')) return reply(url.searchParams.has('after')
			? { utxos: [{ ...output, index: 1, ft_value: 11423717 }], next_cursor: '' }
			: { utxos: [output], next_cursor: 'next' });
		if (url.pathname.includes('/ft/tokenlist/')) return reply({ token_list: [{ contract_id: asset.stablecoinId, symbol: 'TUSD' }] });
		if (url.pathname.includes('/utxo/address/')) return reply({ utxos: [], next_cursor: '' });
		throw new Error('Unexpected endpoint');
	};
	try {
		const result = await fetchUtxos(address, new AbortController().signal);
		const tusd = result.groups.find((group) => group.id === asset.stablecoinId);
		assert.equal(tusd?.symbol, 'TUSD');
		assert.deepEqual(tusd?.outputs.map((item) => item.ft_value), [2572580, 11423717]);
		assert.equal(result.errors.length, 0);
		assert.equal(urls.filter((url) => url.includes('/stablecoin/utxo/')).length, 2);
		assert.equal(urls.filter((url) => url.includes('/ft/utxo/')).length, 0);
	} finally { globalThis.fetch = original; }
});

test('marks bad TUSD metadata or a failed stablecoin request as incomplete without hiding native data', async () => {
	const original = globalThis.fetch;
	try {
		for (const badData of [{ utxos: [{ ...output, decimal: 8 }], next_cursor: '' }, null]) {
			globalThis.fetch = async (input) => {
				const url = String(input);
				if (url.includes('/stablecoin/utxo/')) return badData ? reply(badData) : reply({}, 500);
				if (url.includes('/ft/tokenlist/')) return reply({ token_list: [] });
				return reply({ utxos: [], next_cursor: '' });
			};
			const result = await fetchUtxos(address, new AbortController().signal);
			assert.equal(result.groups[0]?.id, 'native');
			assert.equal(result.groups.some((group) => group.symbol === 'TUSD'), false);
			assert.match(result.errors[0], /^TUSD StableCoin:/);
		}
	} finally { globalThis.fetch = original; }
});

test('does not invent a TUSD holding when no stablecoin UTXOs are returned', async () => {
	const original = globalThis.fetch;
	globalThis.fetch = async (input) => String(input).includes('/ft/tokenlist/')
		? reply({ token_list: [] }) : reply({ utxos: [], next_cursor: '' });
	try {
		const result = await fetchUtxos(address, new AbortController().signal);
		assert.deepEqual(result.groups.map((group) => group.id), ['native']);
		assert.deepEqual(result.errors, []);
	} finally { globalThis.fetch = original; }
});

test('rejects a duplicated stablecoin output rather than double-counting it', async () => {
	const original = globalThis.fetch;
	globalThis.fetch = async (input) => {
		const url = String(input);
		if (url.includes('/stablecoin/utxo/')) return reply({ utxos: [output, output], next_cursor: '' });
		if (url.includes('/ft/tokenlist/')) return reply({ token_list: [] });
		return reply({ utxos: [], next_cursor: '' });
	};
	try {
		const result = await fetchUtxos(address, new AbortController().signal);
		assert.equal(result.groups.some((group) => group.symbol === 'TUSD'), false);
		assert.match(result.errors[0], /Duplicate TUSD/);
	} finally { globalThis.fetch = original; }
});

test('uses the pinned stablecoin precision when a UTXO row omits decimal', async () => {
	const original = globalThis.fetch;
	const { decimal: _decimal, ...withoutDecimal } = output;
	globalThis.fetch = async (input) => {
		const url = String(input);
		if (url.includes('/stablecoin/utxo/')) return reply({ utxos: [withoutDecimal], next_cursor: '' });
		if (url.includes('/ft/tokenlist/')) return reply({ token_list: [] });
		return reply({ utxos: [], next_cursor: '' });
	};
	try {
		const result = await fetchUtxos(address, new AbortController().signal);
		assert.equal(result.groups.find((group) => group.symbol === 'TUSD')?.outputs[0]?.decimal, asset.decimal);
		assert.deepEqual(result.errors, []);
	} finally { globalThis.fetch = original; }
});
