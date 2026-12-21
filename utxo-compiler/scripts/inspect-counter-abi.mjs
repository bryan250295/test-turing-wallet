#!/usr/bin/env node
// Local teaching inspector: reads existing synthetic fixtures; no Compiler/Docker/API.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const lab = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(new URL('../../backend/package.json', import.meta.url));
const sourceDir = path.join(lab, 'output/official/2026-12-15T09-45-51-042Z/boilerplate-counter');
const sha = b => createHash('sha256').update(b).digest('hex');
if (process.argv.includes('--help')) {
  console.log('Usage: node utxo-compiler/scripts/inspect-counter-abi.mjs\nReads the pinned official boilerplate artifact and existing synthetic fixtures, records ABI field mappings and fresh SDK VM replays into a NEW timestamped directory. No compilation, Docker, API, wallet, signing or broadcast. Not a universal ABI encoder or network test.');
  process.exit(0);
}
assert.equal(process.argv.length, 2, 'Unexpected arguments; use --help.');
assert.equal(require('tbc-lib-js/package.json').version, '1.0.31');
const tbc = require('tbc-lib-js');
const partial = require('tbc-lib-js/lib/util/partial-sha256');
const sourceFile = path.join(lab, 'contracts/official/boilerplate-counter.ct');
const sourceSHA = sha(await readFile(sourceFile));
assert.equal(sourceSHA, 'cbb4ea81732128ede3e19542b8e54d6fe5a6d9de39b2fa8cff44d7b35e33cfc9');
const artifactBytes = await readFile(path.join(sourceDir, 'boilerplate-counter.json'));
const artifact = JSON.parse(artifactBytes);
const codeSHA = sha(Buffer.from(artifact.lock.hex, 'hex'));
assert.equal(codeSHA, 'e90c6d8131e89b136c31bb757de9331573dae31633cdecd18a6e3b9c33bd4de9');
const checks = [];
function check(name, fn) { fn(); checks.push({ name, passed: true }); }
check('public ABI order and struct signatures', () => {
  assert.deepEqual(artifact.abi.map(x => [x.name, x.index, x.params]), [
    ['getCountFromPreTX', 0, [{ name: 'pretx', type: 'PreTX' }]],
    ['verifyCurrentTX', 1, [{ name: 'ctx', type: 'CurrentTX' }]],
  ]);
  const structs = Object.fromEntries(artifact.structs.map(s => [s.name, s.fields]));
  assert.deepEqual(structs.PreTX, [
    { name: 'VLIO', type: 'string' }, { name: 'Inputs', type: 'Input[3]' },
    { name: 'UnlockingScriptHash', type: 'string' }, { name: 'Outputs', type: 'Output[3]' },
  ]);
  assert.deepEqual(structs.CurrentTX, [{ name: 'Outputs', type: 'Output[3]' }]);
  assert.deepEqual(structs.Input, [{ name: 'Data', type: '__compound__' }]);
});
// This release prints small script-integer opcode tokens as array indices.
// Only the three observed tokens are mapped; arbitrary ABI formats are rejected.
function labels(name) {
  const template = artifact.unlock[name];
  const tokens = [...template.matchAll(/<([^<>]+)>/g)].map(m => m[1]);
  assert.equal(tokens.map(x => '<' + x + '>').join(''), template);
  return tokens.map(s => s.replace(/\[(0x[0-9a-f]+)\]/g, (_, n) => {
    const i = { '0x00': 0, '0x51': 1, '0x52': 2 }[n];
    assert.notEqual(i, undefined, 'Unsupported array token: ' + n);
    return '[' + i + ']';
  }));
}
const outputLabels = base => Array.from({ length: 3 }, (_, i) =>
  [`${base}.Outputs[${i}].Value`, ...['SuffixData', 'PartialHash', 'Size'].map(k => `${base}.Outputs[${i}].LockingScript.${k}`)]).flat();
const preLabels = labels('getCountFromPreTX'), ctxLabels = labels('verifyCurrentTX');
check('17 parent and 12 current fields match compiler unlock templates', () => {
  assert.deepEqual(preLabels, ['pretx.VLIO', ...[0, 1, 2].map(i => `pretx.Inputs[${i}].Data`), 'pretx.UnlockingScriptHash', ...outputLabels('pretx')]);
  assert.deepEqual(ctxLabels, outputLabels('ctx'));
});
const fixtureNames = ['increment-1-to-2', 'jump-1-to-4', 'forged-parent-state', 'false-current-output-description'];
const fixtures = {};
const inputHashes = [];
for (const name of fixtureNames) {
  const filename = name + '.fixture.json';
  const bytes = await readFile(path.join(sourceDir, filename));
  inputHashes.push({ file: filename, sha256: sha(bytes) });
  const f = JSON.parse(bytes);
  assert.equal(f.pretx.length, 17); assert.equal(f.ctx.length, 12);
  for (const x of [...f.pretx, ...f.ctx]) assert.match(x, /^(?:[a-f0-9]{2})*$/);
  fixtures[name] = f;
}
const good = fixtures['increment-1-to-2'];
const pre = good.pretx.map(x => Buffer.from(x, 'hex')), ctx = good.ctx.map(x => Buffer.from(x, 'hex'));
const parent = new tbc.Transaction(good.parentHex), current = new tbc.Transaction(good.currentHex);
const hash = b => tbc.crypto.Hash.sha256(b);
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const inputRecord = input => Buffer.concat([Buffer.from(input.prevTxId).reverse(), u32(input.outputIndex), u32(input.sequenceNumber)]);
function outputsCommitment(fields) {
  const records = [];
  for (let i = 0; i < 3; i++) {
    const [value, suffix, state, size] = fields.slice(i * 4, i * 4 + 4);
    if (!size.length) { assert([value, suffix, state].every(x => !x.length)); continue; }
    const fullScriptHash = Buffer.from(partial.partial_hash(suffix, state, size), 'hex');
    records.push(Buffer.concat([value, fullScriptHash]));
  }
  return hash(Buffer.concat(records));
}
check('valid fixture encodings and empty fixed-array slots', () => {
  assert.deepEqual(pre.map(x => x.length), [16, 40, 0, 0, 32, 8, 9, 32, 2, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(ctx.map(x => x.length), [8, 9, 32, 2, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(pre[5].readBigUInt64LE(), 10000n); assert.equal(ctx[0].readBigUInt64LE(), 10000n);
  assert.equal(pre[6].subarray(1).readBigUInt64LE(), 1n); assert.equal(ctx[1].subarray(1).readBigUInt64LE(), 2n);
  assert.equal(tbc.crypto.BN.fromScriptNumBuffer(pre[8]).toNumber(), 329);
  assert.equal(pre[8].toString('hex'), '4901');
});
check('parent description reconstructs actual parent TXID bytes', () => {
  const header = Buffer.concat([pre[0], hash(Buffer.concat(pre.slice(1, 4))), pre[4], outputsCommitment(pre.slice(5))]);
  assert.equal(header.length, 112);
  assert.deepEqual(header, parent.newTxHeader().toBuffer());
  assert.deepEqual(tbc.crypto.Hash.sha256sha256(header), Buffer.from(current.inputs[0].prevTxId).reverse());
  assert.equal(current.inputs[0].outputIndex, 0);
});
check('current outputs and BVM context derive from the actual SDK transaction', () => {
  assert.deepEqual(outputsCommitment(ctx), current.newTxHeader().toBuffer().subarray(80));
  const saved = Object.fromEntries(good.context.trim().split('\n').map(line => line.split(': ')));
  assert.equal(saved.unlockingInput, '0x' + inputRecord(current.inputs[0]).toString('hex'));
  assert.equal(saved.outputsHash, '0x' + outputsCommitment(ctx).toString('hex'));
});
const vmResults = [];
function run(name, fixture, fields, accepted, expectedChunk) {
  const tx = new tbc.Transaction(fixture.currentHex);
  const p = new tbc.Transaction(fixture.parentHex);
  const unlock = new tbc.Script();
  for (const hex of fields) unlock.add(Buffer.from(hex, 'hex'));
  tx.inputs[0].setScript(unlock);
  const vm = new tbc.Script.Interpreter();
  const equalityChecks = [];
  vm.stepListener = step => { if (step.fExec && step.opcode.toNumber() === tbc.Opcode.OP_EQUALVERIFY) equalityChecks.push(step.pc); };
  const actual = vm.verify(unlock, p.outputs[0].script, tx, 0, tbc.Script.Interpreter.DEFAULT_FLAGS, new tbc.crypto.BN(10000));
  assert.equal(actual, accepted, name);
  if (!accepted) assert(vm.errstr, 'Expected VM rejection: ' + name);
  if (expectedChunk !== undefined) {
    assert.equal(vm.pc - 1, expectedChunk, name);
    assert.equal(vm.errstr, 'SCRIPT_ERR_EQUALVERIFY');
  }
  if (accepted) assert.equal(unlock.toHex(), fixture.unlockingHex);
  vmResults.push({ name, expectedAccepted: accepted, actualAccepted: actual, error: vm.errstr || null,
    stoppedAtChunk: vm.pc - 1, equalityChecks, suppliedPushes: fields.length, passed: true });
}
for (const name of fixtureNames) {
  const f = fixtures[name];
  run(name, f, [...f.ctx, ...f.pretx], name === 'increment-1-to-2',
    { 'jump-1-to-4': 245, 'forged-parent-state': 104, 'false-current-output-description': 272 }[name]);
}
run('wrong-function-group-order', good, [...good.pretx, ...good.ctx], false);
run('omitted-empty-array-slots', good, [...good.ctx, ...good.pretx].filter(Boolean), false);
const output = path.join(lab, 'output/counter-abi', new Date().toISOString().replace(/[:.]/g, '-'));
await mkdir(output, { recursive: true });
const fields = [
  ...ctxLabels.map((field, i) => ({ push: i + 1, group: 'CurrentTX', field, payloadBytes: ctx[i].length, emptyPadding: !ctx[i].length })),
  ...preLabels.map((field, i) => ({ push: i + 13, group: 'PreTX', field, payloadBytes: pre[i].length, emptyPadding: !pre[i].length })),
];
const evidence = {
  executedAt: new Date().toISOString(), sourceSHA256: sourceSHA, artifactSHA256: sha(artifactBytes), codeSHA256: codeSHA,
  fixtureDirectory: path.relative(lab, sourceDir), inputHashes, sdk: 'tbc-lib-js 1.0.31', flags: tbc.Script.Interpreter.DEFAULT_FLAGS,
  abiOrder: artifact.abi.map(x => x.name), pushGroupOrder: ['CurrentTX', 'PreTX'], fields,
  mappingChecks: checks, vmResults,
  scope: 'Fresh local structural checks and SDK VM replays of existing synthetic unsigned fixtures. No new compilation or debugger run; no Docker, API, wallet, signing, broadcast or migration. Index-token normalization and field encodings are pinned to this exact artifact, not a universal ABI serializer. BVM context comes from the SDK Transaction, not the saved context text. No production or network acceptance claimed.'
};
await writeFile(path.join(output, 'results.json'), JSON.stringify(evidence, null, 2) + '\n');
await writeFile(path.join(output, 'field-map.md'), '# Observed Counter ABI field map\n\nSynthetic fixture, not wallet data. Payload length excludes push opcode bytes.\n\n| Push | Group | Field | Payload bytes |\n| --- | --- | --- | --- |\n' + fields.map(f => `| ${f.push} | ${f.group} | ${f.field} | ${f.payloadBytes} |`).join('\n') + '\n');
// Verify that the old fixtures remain untouched.
for (const item of inputHashes) assert.equal(sha(await readFile(path.join(sourceDir, item.file))), item.sha256);
console.log(JSON.stringify({ output, mappingChecks: checks.length, vmCases: vmResults.length, vmResults }, null, 2));
