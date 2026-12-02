import assert from 'node:assert/strict';
import test from 'node:test';
import { environment } from './environment';

const ORACLE_ENV_KEYS = [
	'ORACLE_REPORT_CHAIN_ID',
	'ORACLE_REPORT_VERIFYING_CONTRACT',
	'ORACLE_SIGNER_TIMEOUT_MS',
	...([1, 2, 3] as const).flatMap((index) => [
		`ORACLE_SIGNER_${index}_KEY_ID`,
		`ORACLE_SIGNER_${index}_ADDRESS`,
		`ORACLE_SIGNER_${index}_URL`,
	]),
] as const;

const MANAGED_ENV_KEYS = [
	'DATABASE_URL',
	'APP_ORIGIN',
	'NODE_ENV',
	...ORACLE_ENV_KEYS,
] as const;

const ORIGINAL_ENV = new Map(MANAGED_ENV_KEYS.map((key) => [key, process.env[key]] as const));

function restoreEnvironment() {
	for (const [key, value] of ORIGINAL_ENV) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
}

function resetOracleEnvironment() {
	process.env.DATABASE_URL = 'postgresql://oracle-env-test:oracle-env-test@127.0.0.1:5432/oracle-env-test';
	process.env.APP_ORIGIN = 'http://localhost:5173';
	process.env.NODE_ENV = 'test';
	for (const key of ORACLE_ENV_KEYS) delete process.env[key];
}

function configureOracleEnvironment() {
	process.env.ORACLE_REPORT_CHAIN_ID = '11155111';
	process.env.ORACLE_REPORT_VERIFYING_CONTRACT = '0x4444444444444444444444444444444444444444';
	process.env.ORACLE_SIGNER_TIMEOUT_MS = '1500';
	for (const [index, address] of [
		'0x1111111111111111111111111111111111111111',
		'0x2222222222222222222222222222222222222222',
		'0x3333333333333333333333333333333333333333',
	].entries()) {
		const number = index + 1;
		process.env[`ORACLE_SIGNER_${number}_KEY_ID`] = `oracle-env-test-${number}`;
		process.env[`ORACLE_SIGNER_${number}_ADDRESS`] = address;
		process.env[`ORACLE_SIGNER_${number}_URL`] = `http://oracle-signer-${number}:401${number}`;
	}
}

test.after(restoreEnvironment);

test('Oracle report environment stays disabled only when every activation field is absent', () => {
	resetOracleEnvironment();
	assert.deepEqual(environment().oracleReport, { enabled: false });

	process.env.ORACLE_SIGNER_1_KEY_ID = 'partial-signer';
	assert.throws(
		() => environment(),
		/chain, verifier and all three signer identities and URLs together/,
	);
});

test('Oracle report environment accepts one complete distinct 3-signer set', () => {
	resetOracleEnvironment();
	configureOracleEnvironment();
	const value = environment().oracleReport;

	assert.equal(value.enabled, true);
	if (!value.enabled) return;
	assert.equal(value.chainId, 11_155_111);
	assert.equal(value.signerTimeoutMs, 1_500);
	assert.deepEqual(value.signers.map((signer) => signer.keyId), [
		'oracle-env-test-1',
		'oracle-env-test-2',
		'oracle-env-test-3',
	]);
	assert.deepEqual(value.signers.map((signer) => signer.url), [
		'http://oracle-signer-1:4011/',
		'http://oracle-signer-2:4012/',
		'http://oracle-signer-3:4013/',
	]);
});

test('Oracle report environment rejects duplicate identities and unsafe endpoint shapes', () => {
	resetOracleEnvironment();
	configureOracleEnvironment();
	process.env.ORACLE_SIGNER_2_ADDRESS = process.env.ORACLE_SIGNER_1_ADDRESS;
	assert.throws(() => environment(), /identities, addresses and URLs must be distinct/);

	configureOracleEnvironment();
	process.env.ORACLE_SIGNER_3_URL = 'http://oracle-signer-3:4013/sign?token=secret';
	assert.throws(() => environment(), /exact internal HTTP\(S\) origin/);

	configureOracleEnvironment();
	process.env.ORACLE_SIGNER_TIMEOUT_MS = '5001';
	assert.throws(() => environment(), /between 100 and 5000 milliseconds/);
});
