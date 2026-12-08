import assert from 'node:assert/strict';
import test from 'node:test';
import { DEVNET_STABLECOINS } from '../../../shared/src/config/constants';
import { getStablecoinHistory } from '../../../shared/src/services/tbcApi';
import { TransactionHistoryService, type TransactionHistorySnapshot } from './transaction-history.service';

const ADDRESS = '1HistoryTestAddress';
const TXID = 'a'.repeat(64);

function jsonResponse(data: Record<string, unknown>, status = 200) {
	return new Response(JSON.stringify({ code: status, message: status === 200 ? 'OK' : 'upstream failed', data }), {
		status,
		headers: { 'Content-Type': 'application/json' },
	});
}

test('StableCoin history uses the registered Testnet identity and preserves exact large amounts', async (context) => {
	const originalFetch = globalThis.fetch;
	context.after(() => { globalThis.fetch = originalFetch; });
	let requestedUrl = '';
	globalThis.fetch = (async (input) => {
		requestedUrl = String(input);
		return new Response(`{"code":200,"message":"OK","data":{"decimal":6,"history_count":1,"history_list":[{"txid":"${TXID}","height":100,"vin":[{"address":"sender","value":9007199254740993}],"vout":[{"address":"receiver","value":9007199254740993}],"fee":80,"confirmations":2,"time":1796700000}]}}`, {
			status: 200,
			headers: { 'Content-Type': 'application/json' },
		});
	}) as typeof fetch;

	const [record] = await getStablecoinHistory(ADDRESS, DEVNET_STABLECOINS[0]);

	assert.match(requestedUrl, new RegExp(`/stablecoin/history/address/${ADDRESS}/stablecoinid/${DEVNET_STABLECOINS[0].stablecoinId}/start/0/end/100$`));
	assert.equal(record.contract_id, DEVNET_STABLECOINS[0].stablecoinId);
	assert.equal(record.name, 'TuringUSD');
	assert.equal(record.symbol, 'TUSD');
	assert.equal(record.decimal, 6);
	assert.equal(record.vin?.[0]?.value, '9007199254740993');
});

test('StableCoin history fails closed when the API decimal disagrees with the registry', async (context) => {
	const originalFetch = globalThis.fetch;
	context.after(() => { globalThis.fetch = originalFetch; });
	globalThis.fetch = (async () => jsonResponse({
		decimal: 8,
		history_count: 1,
		history_list: [{ txid: TXID, height: 100, vin: [], vout: [], confirmations: 1, fee: 80, time: 1796700000 }],
	})) as typeof fetch;

	await assert.rejects(
		getStablecoinHistory(ADDRESS, DEVNET_STABLECOINS[0]),
		/Unexpected TUSD decimal/,
	);
});

test('history snapshots include StableCoin rows and retain last-good rows only when every source fails', async (context) => {
	const originalFetch = globalThis.fetch;
	const service = new TransactionHistoryService();
	context.after(() => { globalThis.fetch = originalFetch; service.onModuleDestroy(); });
	let failAll = false;
	globalThis.fetch = (async (input) => {
		if (failAll) return jsonResponse({}, 500);
		const url = String(input);
		if (url.includes('/stablecoin/history/')) return jsonResponse({
			decimal: 6,
			history_count: 1,
			history_list: [{
				txid: TXID,
				height: 100,
				vin: [{ address: 'sender', value: 14_000_000 }],
				vout: [{ address: ADDRESS, value: 14_000_000 }],
				fee: 80,
				confirmations: 4,
				time: 1796700000,
			}],
		});
		if (url.includes('/ft/allhistory/')) return jsonResponse({ history_count: 0, history_list: [] });
		return jsonResponse({
			history_count: 1,
			history_list: [{ txid: TXID, height: 100, vin: [], vout: [], fee: 80, confirmations: 4, time: 1796700000 }],
		});
	}) as typeof fetch;

	const snapshots: TransactionHistorySnapshot[] = [];
	let resolveNext: ((snapshot: TransactionHistorySnapshot) => void) | undefined;
	const nextSnapshot = () => new Promise<TransactionHistorySnapshot>((resolve) => { resolveNext = resolve; });
	const first = nextSnapshot();
	const unsubscribe = service.subscribe(ADDRESS, (snapshot) => {
		snapshots.push(snapshot);
		resolveNext?.(snapshot);
		resolveNext = undefined;
	});
	context.after(unsubscribe);

	const initial = await first;
	assert.equal(initial.errors.length, 0);
	assert.deepEqual(initial.rows[0]?.records.map(({ source }) => source), ['Native TBC', 'StableCoin tokens']);
	assert.equal(initial.rows[0]?.records[1]?.data.symbol, 'TUSD');

	failAll = true;
	const failed = nextSnapshot();
	await (service as unknown as { poll(address: string): Promise<void> }).poll(ADDRESS);
	const fallback = await failed;
	assert.equal(fallback.errors.length, 3);
	assert.deepEqual(fallback.rows, initial.rows);
	assert.equal(snapshots.length, 2);
});
