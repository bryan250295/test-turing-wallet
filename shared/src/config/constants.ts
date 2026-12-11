

// Shared by the browser application and NestJS. Keep browser globals and secrets out.
export const DEVNET_DOMAIN = 'api.tbcdev.org';
export const DEVNET_API_BASE = `https://${DEVNET_DOMAIN}/api/tbc`;
export const HTLC_INSPECTION_BATCH_LIMIT = 25;

// StableCoin balances are not a safe discovery mechanism for history: after an
// account sends its full balance, the public stablecoin list can become empty
// while outgoing history still exists. Track public Testnet asset identities
// explicitly so both senders and receivers retain complete history coverage.
export const DEVNET_STABLECOINS = [{
	stablecoinId: '3c4e57b4fab9738367cd6b027ee99642a277ac0e76082d8e3369563f6493511c',
	name: 'TuringUSD',
	symbol: 'TUSD',
	decimal: 6,
}] as const;

export const API_URLS = {
	htlcSecretChallenge: '/__htlc/secret/challenge',
	htlcSecretRetrieve: '/__htlc/secret/retrieve',
	htlcHistory: '/__htlc/locks',
	htlcWalletStatus: '/__htlc/locks/status',
	nodeInfo: `${DEVNET_API_BASE}/nodeinfo`,
	unsignedTokenHtlc: '/__htlc/token/unsigned',
	tokenHtlcSigningRequest: '/__htlc/token/signing-request',
	finalizeTokenHtlc: '/__htlc/token/finalize',
	broadcastTokenHtlc: '/__htlc/token/broadcast',
	inspectTokenHtlc: '/__htlc/token/inspect',
	settleTokenHtlc: '/__htlc/token/settle',
	phase3TestnetDepositBuild: '/api/bridge/phase3/testnet-deposit/build',
	phase3TestnetDepositSigningRequest: '/api/bridge/phase3/testnet-deposit/signing-request',
	phase3TestnetDepositFinalize: '/api/bridge/phase3/testnet-deposit/finalize',
	phase3TestnetDepositBroadcast: '/api/bridge/phase3/testnet-deposit/broadcast',
	phase3TestnetV3Route: '/api/bridge/phase3/testnet-v3/route',
	phase3TestnetV3Progress: '/api/bridge/phase3/testnet-v3/progress',
	phase3TestnetV3Preflight: '/api/bridge/phase3/testnet-v3/preflight',
	scriptUtxos: (hash: string) => `${DEVNET_API_BASE}/utxo/scriptpubkeyhash/${encodeURIComponent(hash)}`,
	contractTokenUtxos: (hash: string, contractId: string) => `${DEVNET_API_BASE}/ft/utxo/combinescript/${encodeURIComponent(hash)}01/contract/${encodeURIComponent(contractId)}`,
	testnetBroadcast: `${DEVNET_API_BASE}/broadcasttx`,
	rawTransaction: (txid: string) => `${DEVNET_API_BASE}/txraw/txid/${encodeURIComponent(txid)}`,
	actionLog: '/__wallet-log',
	tokenTransaction: (txid: string) =>
		`${DEVNET_API_BASE}/ft/decode/txid/${encodeURIComponent(txid)}`,
	tokenInfo: (contractId: string) =>
		`${DEVNET_API_BASE}/ft/info/contract/${encodeURIComponent(contractId)}`,
	nativeHistory: (address: string, start: number, end: number) =>
		`${DEVNET_API_BASE}/history/address/${encodeURIComponent(address)}/start/${start}/end/${end}`,
	tokenHistory: (address: string, start: number, end: number) =>
		`${DEVNET_API_BASE}/ft/allhistory/address/${encodeURIComponent(address)}/start/${start}/end/${end}`,
	stablecoinHistory: (address: string, stablecoinId: string, start: number, end: number) =>
		`${DEVNET_API_BASE}/stablecoin/history/address/${encodeURIComponent(address)}/stablecoinid/${encodeURIComponent(stablecoinId)}/start/${start}/end/${end}`,
	transaction: (txid: string) =>
		`${DEVNET_API_BASE}/decode/txid/${encodeURIComponent(txid)}`,
	nativeUtxos: (address: string) =>
		`${DEVNET_API_BASE}/utxo/address/${encodeURIComponent(address)}`,
	tokenList: (address: string) =>
		`${DEVNET_API_BASE}/ft/tokenlist/address/${encodeURIComponent(address)}`,
	tokenUtxos: (address: string, contractId: string) =>
		`${DEVNET_API_BASE}/ft/utxo/address/${encodeURIComponent(address)}/contract/${encodeURIComponent(contractId)}`,
	stablecoinUtxos: (address: string, stablecoinId: string) =>
		`${DEVNET_API_BASE}/stablecoin/utxo/address/${encodeURIComponent(address)}/stablecoinid/${encodeURIComponent(stablecoinId)}`,
};
