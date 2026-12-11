import { getNativeUtxos, getTokens, getTokenUtxos, getStablecoinUtxos } from './tbcApi';
import { DEVNET_STABLECOINS } from '../../../shared/src/config/constants';
import type { UtxoGroup } from '../types/utxo';
import { getErrorMessage } from '../utils/errors';

export async function fetchUtxos(address: string, signal: AbortSignal) {
	const groups: UtxoGroup[] = [];
	const errors: string[] = [];
	const [results, stableResults] = await Promise.all([
		Promise.allSettled([getNativeUtxos(address, { signal }), getTokens(address, { signal })] as const),
		Promise.allSettled(DEVNET_STABLECOINS.map((asset) => getStablecoinUtxos(address, asset, { signal }))),
	]);
	signal.throwIfAborted();

	if (results[0].status === 'fulfilled') {
		groups.push({ id: 'native', name: 'Native TBC', outputs: results[0].value });
	} else {
		errors.push(`Native TBC: ${getErrorMessage(results[0].reason)}`);
	}

	if (results[1].status === 'fulfilled') {
		// Fetch token groups in sequence to avoid flooding the public API.
		for (const token of results[1].value) {
			signal.throwIfAborted();
			// A stablecoin is fetched from its own endpoint, not again via FT.
			if (DEVNET_STABLECOINS.some((asset) => asset.stablecoinId.toLowerCase() === token.contract_id.toLowerCase())) continue;
			try {
				const outputs = await getTokenUtxos(address, token.contract_id, { signal });
				groups.push({
					id: token.contract_id,
					name: token.name || token.symbol || 'Unnamed token',
					symbol: token.symbol,
					outputs,
				});
			} catch (error) {
				signal.throwIfAborted();
				errors.push(`${token.name || token.contract_id}: ${getErrorMessage(error)}`);
			}
		}
	} else {
		errors.push(`Token list: ${getErrorMessage(results[1].reason)}`);
	}

	for (const [index, asset] of DEVNET_STABLECOINS.entries()) {
		const result = stableResults[index];
		if (result.status === 'fulfilled') {
			if (result.value.length) groups.push({ id: asset.stablecoinId, name: asset.name, symbol: asset.symbol, outputs: result.value });
		} else {
			errors.push(`${asset.symbol} StableCoin: ${getErrorMessage(result.reason)}`);
		}
	}

	return { groups, errors };
}
