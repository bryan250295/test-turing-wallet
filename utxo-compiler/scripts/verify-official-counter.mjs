#!/usr/bin/env node
// Offline fixtures: official boilerplate, or explicitly selected Tutorial 2 compatibility copy.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
const require = createRequire(new URL('../../backend/package.json', import.meta.url));
if (process.argv.includes('--help')) {
  console.log('Usage: node utxo-compiler/scripts/verify-official-counter.mjs <artifact.json> [--tutorial2-compat]\nDefault: original official boilerplate, 4 cases. Explicit compatibility mode: separately labelled Tutorial 2 adaptation, 6 cases including constructor values 0 and 5. Saves fixtures and actual results beside the artifact. No wallet, API or network.');
  process.exit(0);
}
const compatibilityMode = process.argv[3] === '--tutorial2-compat';
if (process.argv.length !== (compatibilityMode ? 4 : 3)) throw Error('Provide artifact path; use --help.');
assert.equal(require('tbc-lib-js/package.json').version, '1.0.31');
const tbc = require('tbc-lib-js');
const partial = require('tbc-lib-js/lib/util/partial-sha256');
const artifactPath = path.resolve(process.argv[2]);
const output = path.dirname(artifactPath);
const artifact = JSON.parse(await readFile(artifactPath, 'utf8'));
assert.equal(artifact.metadata.compiler_version, '1.0.0');
assert.equal(artifact.metadata.source_file, compatibilityMode ? 'tutorial-counter-hex8' : 'boilerplate-counter');
assert.deepEqual(artifact.abi.map(x => x.name), ['getCountFromPreTX', 'verifyCurrentTX']);
let lockHex = artifact.lock.hex;
if (compatibilityMode) {
  assert.deepEqual(artifact.constructorParams, [{ name: 'count', type: 'hex8' }]);
  assert.ok(lockHex.endsWith('<self.count8>'));
  // As in the existing compiler templates, the placeholder is the complete push,
  // including 08 for an eight-byte value; not just the payload bytes.
  lockHex = lockHex.replace('<self.count8>', '080100000000000000');
}
assert.match(lockHex, /^(?:[a-f\d]{2})+$/);
const code = Buffer.from(lockHex, 'hex');
const codeSHA256 = createHash('sha256').update(code).digest('hex');
assert.equal(codeSHA256, 'e90c6d8131e89b136c31bb757de9331573dae31633cdecd18a6e3b9c33bd4de9',
  'The rejection-location assertions apply only to this exact official artifact.');
assert.equal(code.subarray(-9).toString('hex'), '080100000000000000');
const prefix = code.subarray(0, -9);
assert.equal(prefix.length % 64, 0);
const hash = b => tbc.crypto.Hash.sha256(b);
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const u64 = n => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const stateScript = n => tbc.Script.fromBuffer(Buffer.concat([prefix, Buffer.from([8]), u64(n)]));
const inputRecord = i => Buffer.concat([Buffer.from(i.prevTxId).reverse(), u32(i.outputIndex), u32(i.sequenceNumber)]);
function descriptor(out) {
  const bytes = out.script.toBuffer();
  const offset = Math.floor((bytes.length - 1) / 64) * 64;
  const suffix = bytes.subarray(offset);
  const partialHash = offset ? Buffer.from(partial.calculate_partial_hash(bytes), 'hex') : Buffer.from([0]);
  // Size is a `number`, not a hex4 field: preserve canonical ScriptNum encoding.
  // Amounts and input-record vout/sequence remain fixed-width transaction bytes.
  const size = new tbc.crypto.BN(bytes.length).toScriptNumBuffer();
  assert.equal(partial.partial_hash(suffix, partialHash, size), hash(bytes).toString('hex'));
  return [u64(out.satoshis), suffix, partialHash, size];
}
function outputFields(tx) {
  assert.ok(tx.outputs.length <= 3);
  return Array.from({ length: 3 }, (_, i) => tx.outputs[i] ? descriptor(tx.outputs[i]) : Array.from({ length: 4 }, () => Buffer.alloc(0))).flat();
}
function parentFields(tx) {
  const header = tx.newTxHeader().toBuffer();
  assert.equal(header.length, 112);
  const inputs = Array.from({ length: 3 }, (_, i) => tx.inputs[i] ? inputRecord(tx.inputs[i]) : Buffer.alloc(0));
  assert.deepEqual(hash(Buffer.concat(inputs)), header.subarray(16, 48));
  assert.deepEqual(tbc.crypto.Hash.sha256sha256(header), tx._getHash());
  return [header.subarray(0, 16), ...inputs, header.subarray(48, 80), ...outputFields(tx)];
}
function fixture(nextCount, initialCount = 1) {
  const parent = new tbc.Transaction().from({ txId: 'ab'.repeat(32), outputIndex: 0,
    script: new tbc.Script().add(tbc.Opcode.OP_1).toHex(), satoshis: 10000 });
  parent.version = 10;
  parent.addOutput(new tbc.Transaction.Output({ script: stateScript(initialCount), satoshis: 10000 }));
  const tx = new tbc.Transaction().from({ txId: parent.id, outputIndex: 0,
    script: parent.outputs[0].script.toHex(), satoshis: 10000 });
  tx.version = 10;
  tx.addOutput(new tbc.Transaction.Output({ script: stateScript(nextCount), satoshis: 10000 }));
  return { parent, tx, pretx: parentFields(parent), ctx: outputFields(tx) };
}
const cases = [
  { name: 'increment-1-to-2', expected: true, data: fixture(2) },
  { name: 'jump-1-to-4', expected: false, data: fixture(4) },
  { name: 'forged-parent-state', expected: false, data: fixture(4) },
  { name: 'false-current-output-description', expected: false, data: fixture(4) },
];
// Claim old=3 so claimed new=4 advances correctly, but actual parent still has 1.
cases[2].data.pretx[6] = Buffer.concat([Buffer.from([8]), u64(3)]);
// Claim new=2 while actual transaction output is 4.
cases[3].data.ctx = outputFields(fixture(2).tx);
if (compatibilityMode) {
  cases.push({ name: 'constructor-zero-0-to-1', expected: true, data: fixture(1, 0) },
    { name: 'constructor-five-5-to-6', expected: true, data: fixture(6, 5) });
}
const results = [];
for (const { name, expected, data } of cases) {
  assert.equal(data.pretx.length, 17); assert.equal(data.ctx.length, 12);
  const unlock = new tbc.Script();
  // Official docs: later public-function parameter group is pushed first.
  for (const b of [...data.ctx, ...data.pretx]) unlock.add(b);
  data.tx.inputs[0].setScript(unlock);
  const vm = new tbc.Script.Interpreter();
  const equalityChecks = [];
  vm.stepListener = step => {
    if (step.fExec && step.opcode.toNumber() === tbc.Opcode.OP_EQUALVERIFY) equalityChecks.push(step.pc);
  };
  const actual = vm.verify(unlock, data.parent.outputs[0].script, data.tx, 0,
    tbc.Script.Interpreter.DEFAULT_FLAGS, new tbc.crypto.BN(10000));
  const result = { name, expectedAccepted: expected, actualAccepted: actual, error: vm.errstr,
    matchesExpectation: actual === expected && (expected || vm.errstr === 'SCRIPT_ERR_EQUALVERIFY'),
    flags: tbc.Script.Interpreter.DEFAULT_FLAGS, stoppedAtChunk: vm.pc - 1, equalityChecks };
  // These indices describe this exact compiled artifact, not a universal ABI.
  if (!expected) {
    const rejectionChunk = { 'jump-1-to-4': 245, 'forged-parent-state': 104,
      'false-current-output-description': 272 }[name];
    result.matchesExpectation &&= result.stoppedAtChunk === rejectionChunk;
  }
  results.push(result);
  console.log(JSON.stringify(result));
  const context = `version: ${u32(data.tx.version).toString('hex')}\nlocktime: ${u32(data.tx.nLockTime).toString('hex')}\ninputCount: ${u32(data.tx.inputs.length).toString('hex')}\noutputCount: ${u32(data.tx.outputs.length).toString('hex')}\ninputsHash: ${hash(Buffer.concat(data.tx.inputs.map(inputRecord))).toString('hex')}\nunlockingInput: ${inputRecord(data.tx.inputs[0]).toString('hex')}\noutputsHash: ${data.tx.newTxHeader().toBuffer().subarray(80).toString('hex')}\n`;
  const debuggerContext = context.replace(/: ([0-9a-f]+)/g, ': 0x$1');
  await writeFile(path.join(output, name + '.context.txt'), debuggerContext);
  await writeFile(path.join(output, name + '.fixture.json'), JSON.stringify({
    pretx: data.pretx.map(b => b.toString('hex')), ctx: data.ctx.map(b => b.toString('hex')),
    unlockingHex: unlock.toHex(), parentHex: data.parent.uncheckedSerialize(),
    currentHex: data.tx.uncheckedSerialize(), context: debuggerContext,
  }, null, 2) + '\n');
}
await writeFile(path.join(output, 'vm-results.json'), JSON.stringify({
  executedAt: new Date().toISOString(),
  contract: compatibilityMode ? 'Tutorial 2 minimal hex8 compatibility adaptation; NOT official original' : 'official boilerplate (not Tutorial 2)',
  compatibilityMode,
  vm: 'tbc-lib-js 1.0.31', codeSHA256,
  scope: 'synthetic, unsigned, fee-free; no broadcast', results,
}, null, 2) + '\n');
if (results.some(r => !r.matchesExpectation)) process.exitCode = 1;
