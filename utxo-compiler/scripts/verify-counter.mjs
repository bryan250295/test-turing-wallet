#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

const require = createRequire(new URL('../../backend/package.json', import.meta.url));

async function main() {
  if (process.argv.includes('--help')) {
    console.log('Usage: node utxo-compiler/scripts/verify-counter.mjs\nChecks the restricted compiled Counter in the installed JS VM with synthetic transactions. Run run-lab.mjs --counter first. No network or wallet access.');
    return;
  }
  if (process.argv.length > 2) throw new Error('Unexpected arguments. Use --help.');
  assert.equal(require('tbc-lib-js/package.json').version, '1.0.31');
  const tbc = require('tbc-lib-js');
  const partial = require('tbc-lib-js/lib/util/partial-sha256');
  const artifact = JSON.parse(await readFile(new URL('../output/counter.json', import.meta.url), 'utf8'));
  assert.equal(artifact.metadata?.compiler_version, '1.0.0');
  assert.deepEqual(artifact.abi, [{ type: 'function', name: 'advance', index: 0,
    params: [{ name: 'parent', type: 'Parent' }, { name: 'next', type: 'Next' }] }]);
  assert.deepEqual(artifact.constructorParams, [{ name: 'count', type: 'hex8' }]);
  const token = '<self.count8>';
  assert.ok(artifact.lock.hex.endsWith(token));
  const prefixHex = artifact.lock.hex.slice(0, -token.length);
  assert.match(prefixHex, /^(?:[0-9a-f]{2})+$/);
  const prefix = Buffer.from(prefixHex, 'hex');
  assert.equal(prefix.length % 64, 0, 'Compiler code prefix must end at a SHA-256 block boundary.');
  const prefixScript = tbc.Script.fromBuffer(prefix);
  assert.ok(prefixScript.chunks.some((chunk) => chunk.opcodenum === tbc.Opcode.OP_RETURN), 'State follows a terminating OP_RETURN.');
  const fields = artifact.unlock.advance.match(/<([^>]+)>/g)?.map((entry) => entry.slice(1, -1));
  assert.deepEqual(fields, ['parent.header', 'parent.inputRecord', 'parent.unlockingHash', 'parent.value',
    'parent.suffix', 'parent.prefixHash', 'parent.scriptSize', 'next.value', 'next.suffix', 'next.prefixHash', 'next.scriptSize']);

  function u32(value) { const bytes = Buffer.alloc(4); bytes.writeUInt32LE(value); return bytes; }
  function u64(value) { const bytes = Buffer.alloc(8); bytes.writeBigUInt64LE(BigInt(value)); return bytes; }
  function stateScript(count, logicPrefix = prefix) {
    return tbc.Script.fromBuffer(Buffer.concat([logicPrefix, Buffer.from([8]), u64(count)]));
  }
  function describeScript(script, value) {
    const bytes = script.toBuffer();
    assert.equal(bytes.length, prefix.length + 9);
    const suffix = bytes.subarray(prefix.length);
    const prefixHash = Buffer.from(partial.calculate_partial_hash(bytes), 'hex');
    const scriptSize = u32(bytes.length);
    assert.equal(partial.partial_hash(suffix, prefixHash, scriptSize), tbc.crypto.Hash.sha256(bytes).toString('hex'), 'Partial hash must reproduce the full script hash.');
    return { value: u64(value), suffix, prefixHash, scriptSize };
  }
  function inputRecord(input) {
    return Buffer.concat([Buffer.from(input.prevTxId).reverse(), u32(input.outputIndex), u32(input.sequenceNumber)]);
  }
  function parentWitness(parent) {
    assert.equal(parent.inputs.length, 1); assert.equal(parent.outputs.length, 1);
    const header = parent.newTxHeader().toBuffer();
    assert.equal(header.length, 112);
    assert.deepEqual(tbc.crypto.Hash.sha256(inputRecord(parent.inputs[0])), header.subarray(16, 48));
    const descriptor = describeScript(parent.outputs[0].script, parent.outputs[0].satoshis);
    const outputsHash = tbc.crypto.Hash.sha256(Buffer.concat([descriptor.value, tbc.crypto.Hash.sha256(parent.outputs[0].script.toBuffer())]));
    assert.deepEqual(outputsHash, header.subarray(80));
    const proof = { header: header.subarray(0, 16), inputRecord: inputRecord(parent.inputs[0]),
      unlockingHash: header.subarray(48, 80), ...descriptor };
    const rebuilt = tbc.crypto.Hash.sha256sha256(Buffer.concat([proof.header,
      tbc.crypto.Hash.sha256(proof.inputRecord), proof.unlockingHash, outputsHash]));
    assert.deepEqual(rebuilt, parent._getHash(), 'Parent witness must reconstruct the actual version-10 TXID.');
    return proof;
  }
  function makeParent(count) {
    const parent = new tbc.Transaction().from({ txId: 'ab'.repeat(32), outputIndex: 0,
      script: new tbc.Script().add(tbc.Opcode.OP_1).toHex(), satoshis: 10000 });
    parent.version = 10;
    parent.addOutput(new tbc.Transaction.Output({ script: stateScript(count), satoshis: 10000 }));
    return parent;
  }
  function spend(parent, count) {
    const locking = parent.outputs[0].script;
    const transaction = new tbc.Transaction().from({ txId: Buffer.from(parent._getHash()).reverse().toString('hex'), outputIndex: 0,
      script: locking.toHex(), satoshis: parent.outputs[0].satoshis });
    transaction.version = 10;
    transaction.addOutput(new tbc.Transaction.Output({ script: stateScript(count), satoshis: 10000 }));
    return { transaction, locking, parent: parentWitness(parent), next: describeScript(transaction.outputs[0].script, 10000) };
  }
  function check(example) {
    const unlock = new tbc.Script();
    for (const field of fields) {
      const [group, key] = field.split('.');
      assert.ok(Buffer.isBuffer(example[group][key]));
      unlock.add(example[group][key]);
    }
    example.transaction.inputs[0].setScript(unlock);
    const vm = new tbc.Script.Interpreter();
    const success = vm.verify(unlock, example.locking, example.transaction, 0,
      tbc.Script.Interpreter.DEFAULT_FLAGS, new tbc.crypto.BN(10000));
    return { success, error: vm.errstr };
  }
  let passed = 0;
  function expect(name, example, accepted) {
    const result = check(example);
    assert.equal(result.success, accepted, `${name}: ${JSON.stringify(result)}`);
    if (!accepted) assert.equal(result.error, 'SCRIPT_ERR_EQUALVERIFY', `${name} must reach a contract equality rejection.`);
    console.log(`PASS: ${name}${accepted ? '' : ' (rejected: SCRIPT_ERR_EQUALVERIFY)'}`);
    passed++;
    return example;
  }

  const first = expect('state 1 -> 2', spend(makeParent(1), 2), true);
  expect('chained state 2 -> 3', spend(first.transaction, 3), true);
  expect('zero boundary 0 -> 1', spend(makeParent(0), 1), true);
  expect('upper boundary 999999 -> 1000000', spend(makeParent(999999), 1000000), true);
  expect('counter exhausted at 1000000', spend(makeParent(1000000), 1000001), false);
  expect('non-canonical negative-zero old encoding', spend(makeParent(1n << 63n), 1), false);
  expect('unchanged state 1 -> 1', spend(makeParent(1), 1), false);
  expect('skipped state 1 -> 3', spend(makeParent(1), 3), false);

  const forgedOld = spend(makeParent(1), 11);
  forgedOld.parent.suffix = Buffer.concat([Buffer.from([8]), u64(10)]);
  expect('forged old state despite matching claimed increment', forgedOld, false);

  const falseOutput = spend(makeParent(1), 3);
  falseOutput.next = describeScript(stateScript(2), 10000);
  expect('claimed state 2 but actual output state 3', falseOutput, false);

  const wrongCode = spend(makeParent(1), 2);
  const changedPrefix = Buffer.from(prefix); changedPrefix[0] = tbc.Opcode.OP_2;
  wrongCode.transaction.outputs[0].setScript(stateScript(2, changedPrefix));
  wrongCode.next = describeScript(wrongCode.transaction.outputs[0].script, 10000);
  expect('replacement contract code', wrongCode, false);

  const wrongValue = spend(makeParent(1), 2);
  wrongValue.transaction.outputs[0].satoshis = 9000;
  wrongValue.next.value = u64(9000);
  expect('changed contract value', wrongValue, false);

  const extraOutput = spend(makeParent(1), 2);
  extraOutput.transaction.addOutput(new tbc.Transaction.Output({ script: new tbc.Script().add(tbc.Opcode.OP_1), satoshis: 0 }));
  expect('extra transaction output', extraOutput, false);

  const extraInput = spend(makeParent(1), 2);
  extraInput.transaction.from({ txId: 'ef'.repeat(32), outputIndex: 0,
    script: new tbc.Script().add(tbc.Opcode.OP_1).toHex(), satoshis: 1000 });
  expect('extra transaction input', extraInput, false);

  const wrongIndex = spend(makeParent(1), 2);
  wrongIndex.transaction.inputs[0].outputIndex = 1;
  expect('unsupported nonzero output index', wrongIndex, false);

  const wrongOutpoint = spend(makeParent(1), 2);
  wrongOutpoint.transaction.inputs[0].prevTxId = Buffer.alloc(32, 0xcd);
  expect('wrong parent outpoint', wrongOutpoint, false);
  console.log(`Counter verification: ${passed}/${passed} VM cases passed. Synthetic, fee-free transactions only; no broadcast.`);
}

main().catch((error) => {
  console.error(`Counter verification failed: ${error.message}`);
  process.exitCode = 1;
});
