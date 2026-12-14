#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const artifactUrl = new URL('../output/p2pkh.json', import.meta.url);
const require = createRequire(new URL('../../backend/package.json', import.meta.url));
const expectedParams = [{ name: 'sig', type: 'hex' }, { name: 'pubKey', type: 'hex' }];

async function main() {
  if (process.argv.includes('--help')) {
    console.log('Usage: node utxo-compiler/scripts/verify-spend.mjs\nVerifies output/p2pkh.json using the installed backend tbc-lib-js 1.0.31 VM and random, in-memory test keys. Requires the compiled artifact. Uses synthetic transactions only; no network or broadcast.');
    return;
  }
  if (process.argv.length > 2) throw new Error('Unexpected arguments. Use --help for usage.');

  let tbc;
  try {
    assert.equal(require('tbc-lib-js/package.json').version, '1.0.31', 'This lab expects backend tbc-lib-js 1.0.31.');
    tbc = require('tbc-lib-js');
  } catch (error) {
    if (error.code === 'MODULE_NOT_FOUND') throw new Error('Install the backend dependencies before running offline spend verification.');
    throw error;
  }

  let artifact;
  try {
    artifact = JSON.parse(await readFile(artifactUrl, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('Missing output/p2pkh.json. Run the compiler lab first.');
    throw new Error('Could not read a valid output/p2pkh.json artifact.');
  }
  assert.equal(artifact?.metadata?.compiler_name, 'utxo_compiler', 'Unexpected artifact compiler.');
  assert.equal(artifact?.metadata?.compiler_version, '1.0.0', 'Unexpected artifact compiler version.');
  assert.deepEqual(artifact.abi, [{ type: 'function', name: 'verify', index: 0, params: expectedParams }], 'Unexpected P2PKH ABI.');
  assert.deepEqual(artifact.functions, [{ name: 'verify', type: 'public', params: expectedParams }], 'Unexpected public function declaration.');
  assert.equal(artifact?.unlock?.verify, '<sig><pubKey>', 'Unexpected unlocking argument order.');
  assert.equal(artifact?.lock?.hex, '76a9<self.pubKeyHash>88ac', 'Unexpected P2PKH locking template.');

  // These fresh keys exist only in this process. They never access wallet data,
  // enter output files, or appear in console output.
  const key = tbc.PrivateKey.fromRandom('livenet');
  const otherKey = tbc.PrivateKey.fromRandom('livenet');
  const publicKey = key.toPublicKey().toBuffer();
  const publicKeyHash = tbc.crypto.Hash.sha256ripemd160(publicKey);

  // The placeholder represents the entire pushed value: 0x14 (20 bytes)
  // followed by HASH160, rather than the HASH160 bytes alone.
  const pushedHash = new tbc.Script().add(publicKeyHash).toHex();
  assert.equal(pushedHash, `14${publicKeyHash.toString('hex')}`, 'HASH160 must use a 20-byte push.');
  const lockingScript = new tbc.Script(artifact.lock.hex.replace('<self.pubKeyHash>', pushedHash));
  const standardScript = tbc.Script.buildPublicKeyHashOut(key.toAddress('livenet'));
  assert.equal(lockingScript.toHex(), standardScript.toHex(), 'The instantiated compiled artifact must match standard P2PKH bytes.');
  console.log('PASS: instantiated compiler artifact matches standard P2PKH locking bytes.');

  const inputAmount = new tbc.crypto.BN(10000);
  const transaction = new tbc.Transaction()
    .from({ txId: 'ab'.repeat(32), outputIndex: 0, script: lockingScript.toHex(), satoshis: 10000 })
    .addOutput(new tbc.Transaction.Output({ script: standardScript, satoshis: 9000 }));
  const signature = tbc.Transaction.sighash.sign(transaction, key, 0x41, 0, lockingScript, inputAmount);
  const unlockingScript = new tbc.Script().add(signature.toTxFormat()).add(publicKey);
  transaction.inputs[0].setScript(unlockingScript);

  function verify(unlock) {
    const interpreter = new tbc.Script.Interpreter();
    const success = interpreter.verify(unlock, lockingScript, transaction, 0, tbc.Script.Interpreter.DEFAULT_FLAGS, inputAmount);
    return { success, error: interpreter.errstr };
  }

  assert.equal(verify(unlockingScript).success, true, 'The valid synthetic spend must pass the VM.');
  console.log('PASS: valid synthetic spend.');

  const wrongPublicKey = new tbc.Script().add(signature.toTxFormat()).add(otherKey.toPublicKey().toBuffer());
  assert.deepEqual(verify(wrongPublicKey), { success: false, error: 'SCRIPT_ERR_EQUALVERIFY' }, 'A different public key must fail hash comparison.');
  console.log('PASS: wrong public key rejected (SCRIPT_ERR_EQUALVERIFY).');

  transaction.outputs[0].satoshis = 8999;
  assert.deepEqual(verify(unlockingScript), { success: false, error: 'SCRIPT_ERR_SIG_NULLFAIL' }, 'Changing an output after signing must fail signature verification.');
  console.log('PASS: modified signed output rejected (SCRIPT_ERR_SIG_NULLFAIL).');
  console.log('Offline spend verification: 3/3 VM cases passed. No transaction was broadcast.');
}

main().catch((error) => {
  console.error(`Offline spend verification failed: ${error.message}`);
  process.exitCode = 1;
});
