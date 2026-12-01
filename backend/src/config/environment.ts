import 'dotenv/config';
import { resolve } from 'node:path';

export interface Environment {
	port: number;
	origin: string;
	secureCookies: boolean;
	keyFile: string;
	custodyKeyFile: string;
	legacyDirectory: string;
	sessionHours: number;
	phase3RelayerKeyFile: string | null;
	v15MinterKeyFile: string | null;
	v15AdminSigner1KeyFile: string | null;
	v15AdminSigner2KeyFile: string | null;
	sepoliaRpcUrl: string;
	sepoliaAdminAddress: string;
	sepoliaWrappedTbcAddress: string;
	sepoliaDeployerAddress: string;
	mexcApiBaseUrl: string;
	mexcWsUrl: string;
	lbankWsV3Url: string;
	lbankWsV2Url: string;
}

function exactWebSocketUrl(name: string, value: string) {
	const url = new URL(value);
	if (url.protocol !== 'wss:' || url.username || url.password || url.search || url.hash) {
		throw new Error(`${name} must be an exact WSS URL without credentials, query parameters or a fragment.`);
	}
	return url.toString();
}

export function environment(): Environment {
	const origin = new URL(process.env.APP_ORIGIN ?? 'http://localhost:5173');
	if (!['http:', 'https:'].includes(origin.protocol) || origin.origin !== (process.env.APP_ORIGIN ?? 'http://localhost:5173')) throw new Error('APP_ORIGIN must be an exact HTTP(S) origin.');
	if (!process.env.DATABASE_URL?.startsWith('postgresql://')) throw new Error('DATABASE_URL must be configured for PostgreSQL.');
	const port = Number(process.env.PORT ?? '3001');
	const sessionHours = Number(process.env.SESSION_HOURS ?? '12');
	if (!Number.isInteger(port) || port < 1 || port > 65535 || !Number.isInteger(sessionHours) || sessionHours < 1 || sessionHours > 24) throw new Error('Invalid PORT or SESSION_HOURS.');
	if (process.env.NODE_ENV === 'production' && origin.protocol !== 'https:') throw new Error('Production requires an HTTPS APP_ORIGIN.');
	const sepoliaRpcUrl = new URL(process.env.SEPOLIA_RPC_URL ?? 'https://ethereum-sepolia-rpc.publicnode.com');
	if (sepoliaRpcUrl.protocol !== 'https:') throw new Error('SEPOLIA_RPC_URL must use HTTPS.');
	const mexcApiBaseUrl = new URL(process.env.MEXC_API_BASE_URL ?? 'https://api.mexc.com');
	if (mexcApiBaseUrl.protocol !== 'https:' || mexcApiBaseUrl.username || mexcApiBaseUrl.password || mexcApiBaseUrl.pathname !== '/' || mexcApiBaseUrl.search || mexcApiBaseUrl.hash) {
		throw new Error('MEXC_API_BASE_URL must be an exact HTTPS origin.');
	}
	const mexcWsUrl = exactWebSocketUrl('MEXC_WS_URL', process.env.MEXC_WS_URL ?? 'wss://wbs-api.mexc.com/ws');
	const lbankWsV3Url = exactWebSocketUrl('LBANK_WS_V3_URL', process.env.LBANK_WS_V3_URL ?? 'wss://openapi.lbank.com/wss/openapi/public');
	const lbankWsV2Url = exactWebSocketUrl('LBANK_WS_V2_URL', process.env.LBANK_WS_V2_URL ?? 'wss://api.lbank.info/ws/V2/');
	return {
		port, origin: origin.origin, secureCookies: origin.protocol === 'https:', keyFile: resolve(process.env.SECRET_KEY_FILE ?? '../.secrets/htlc.key'),
		custodyKeyFile: resolve(process.env.BRIDGE_CUSTODY_KEY_FILE ?? '../.secrets/bridge-custody.key'), legacyDirectory: resolve(process.env.LEGACY_STORAGE_DIR ?? '../wallet/storage/htlc'),
		sessionHours, phase3RelayerKeyFile: process.env.PHASE3_RELAYER_KEY_FILE ? resolve(process.env.PHASE3_RELAYER_KEY_FILE) : null,
		v15MinterKeyFile: process.env.V15_MINTER_KEY_FILE ? resolve(process.env.V15_MINTER_KEY_FILE) : null,
		v15AdminSigner1KeyFile: process.env.V15_ADMIN_SIGNER_1_KEY_FILE ? resolve(process.env.V15_ADMIN_SIGNER_1_KEY_FILE) : null,
		v15AdminSigner2KeyFile: process.env.V15_ADMIN_SIGNER_2_KEY_FILE ? resolve(process.env.V15_ADMIN_SIGNER_2_KEY_FILE) : null,
		sepoliaRpcUrl: sepoliaRpcUrl.toString(),
		sepoliaAdminAddress: process.env.SEPOLIA_BRIDGE_ADMIN_ADDRESS ?? '0x6B8108cEe1cF06e4bdceB58B5Eb0208E52Ae479b',
		sepoliaWrappedTbcAddress: process.env.SEPOLIA_WRAPPED_TBC_ADDRESS ?? '0x788dfe4DC76CAb6A746608660D87AE905fc2Ca7b',
		sepoliaDeployerAddress: process.env.SEPOLIA_DEPLOYER_ADDRESS ?? '0x8221fae04189f1f2f50268495ed95d1a9b220432',
		mexcApiBaseUrl: mexcApiBaseUrl.origin,
		mexcWsUrl,
		lbankWsV3Url,
		lbankWsV2Url,
	};
}
