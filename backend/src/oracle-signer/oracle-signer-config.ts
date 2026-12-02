import { readFile } from 'node:fs/promises';
import { getAddress, isAddress, isAddressEqual, zeroAddress, type Address, type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import type { MarketOracleSigner, MarketReportV1Context } from '../market/market-report-v1';

export interface LoadedOracleSignerConfig {
	host: string;
	port: number;
	context: MarketReportV1Context;
	allowedSigners: readonly MarketOracleSigner[];
	keyId: string;
	expectedAddress: Address;
	account: ReturnType<typeof privateKeyToAccount>;
	stateDirectory: string;
}

function required(env: NodeJS.ProcessEnv, key: string) {
	const value = env[key]?.trim();
	if (!value) throw new Error(`${key} is required.`);
	return value;
}

function positiveInteger(value: string, field: string) {
	if (!/^[1-9]\d*$/.test(value)) throw new Error(`${field} must be a positive integer.`);
	const parsed = Number(value);
	if (!Number.isSafeInteger(parsed)) throw new Error(`${field} must be a positive safe integer.`);
	return parsed;
}

function address(value: string, field: string) {
	if (!isAddress(value, { strict: true }) || isAddressEqual(value, zeroAddress)) throw new Error(`${field} is invalid.`);
	return getAddress(value);
}

function signerSet(value: string) {
	let parsed: unknown;
	try {
		parsed = JSON.parse(value) as unknown;
	} catch {
		throw new Error('ORACLE_SIGNER_SET_JSON must contain valid JSON.');
	}
	if (!Array.isArray(parsed)) throw new Error('ORACLE_SIGNER_SET_JSON must contain an array.');
	return parsed.map((entry, index): MarketOracleSigner => {
		if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error(`Oracle signer ${index + 1} is invalid.`);
		const record = entry as Record<string, unknown>;
		if (Object.keys(record).sort().join(',') !== 'address,keyId') throw new Error(`Oracle signer ${index + 1} contains missing or unsupported fields.`);
		if (typeof record.keyId !== 'string' || typeof record.address !== 'string') throw new Error(`Oracle signer ${index + 1} is invalid.`);
		return { keyId: record.keyId, address: address(record.address, `Oracle signer ${index + 1} address`) };
	});
}

/** Load one key file and bind it to one configured public signer identity. */
export async function loadOracleSignerConfig(env: NodeJS.ProcessEnv = process.env): Promise<LoadedOracleSignerConfig> {
	const keyId = required(env, 'ORACLE_SIGNER_KEY_ID');
	const expectedAddress = address(required(env, 'ORACLE_SIGNER_EXPECTED_ADDRESS'), 'ORACLE_SIGNER_EXPECTED_ADDRESS');
	const keyFile = required(env, 'ORACLE_SIGNER_PRIVATE_KEY_FILE');
	const stateDirectory = required(env, 'ORACLE_SIGNER_STATE_DIR');
	const allowedSigners = signerSet(required(env, 'ORACLE_SIGNER_SET_JSON'));
	const context = {
		chainId: positiveInteger(required(env, 'ORACLE_REPORT_CHAIN_ID'), 'ORACLE_REPORT_CHAIN_ID'),
		verifyingContract: address(required(env, 'ORACLE_REPORT_VERIFYING_CONTRACT'), 'ORACLE_REPORT_VERIFYING_CONTRACT'),
	};
	const rawKey = (await readFile(keyFile, 'utf8')).trim();
	if (!/^(?:0x)?[0-9a-fA-F]{64}$/.test(rawKey)) throw new Error('Oracle signer key file must contain exactly one 32-byte hex private key.');
	const account = privateKeyToAccount(`0x${rawKey.replace(/^0x/i, '')}` as Hex);
	if (!isAddressEqual(account.address, expectedAddress)) throw new Error('Oracle signer key does not match ORACLE_SIGNER_EXPECTED_ADDRESS.');
	const configured = allowedSigners.find((signer) => signer.keyId === keyId);
	if (!configured || !isAddressEqual(configured.address, expectedAddress)) throw new Error('Oracle signer identity does not match ORACLE_SIGNER_SET_JSON.');
	const host = env.ORACLE_SIGNER_HOST?.trim() || '127.0.0.1';
	const port = positiveInteger(env.ORACLE_SIGNER_PORT?.trim() || '3101', 'ORACLE_SIGNER_PORT');
	if (port > 65_535) throw new Error('ORACLE_SIGNER_PORT is outside the TCP port range.');
	return { host, port, context, allowedSigners, keyId, expectedAddress, account, stateDirectory };
}
