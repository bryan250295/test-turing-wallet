#!/usr/bin/env node
// Diagnose the official original. Failure of intended positives exits 1, not a pass.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const lab = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(new URL('../../backend/package.json', import.meta.url));
if (process.argv.includes('--help')) {
  console.log('Usage: node utxo-compiler/scripts/diagnose-atomic-swap.mjs <atomicSwap.json>\nSDK VM only, original official artifact. Synthetic transactions and ephemeral in-memory test keys/preimage. No wallet, saved keys, broadcast, Docker or debugger. Saves diagnosis into a NEW child directory. Exit 1 if intended positive cases fail.');
  process.exit(0);
}
assert.equal(process.argv.length, 3);
const artifactPath = path.resolve(process.argv[2]);
assert(artifactPath.startsWith(path.join(lab, 'output/atomic-swap') + path.sep));
const sha = b => createHash('sha256').update(b).digest('hex');
assert.equal(sha(await readFile(path.join(lab, 'contracts/official/atomicSwap.ct'))), '3d3fd38df05ac1c6d4fc2abf74b9ad2cc52a65442691007d576db471a110d764');
const artifactBytes = await readFile(artifactPath), artifact = JSON.parse(artifactBytes);
assert.equal(sha(artifactBytes), 'bbe4f7acf4a90cb97ac9e1f8b0520e6dbeec1464122b3dca5eb754ec7d03cb54');
assert.deepEqual(artifact.abi, [{ type: 'function', name: 'main', index: 0, params: [
  { name: 'x', type: 'hex' }, { name: 'sig', type: 'hex' }, { name: 'path', type: 'number' },
] }]);
assert.equal(artifact.unlock.main, '<x><sig><path>');
assert.equal(require('tbc-lib-js/package.json').version, '1.0.31');
const tbc = require('tbc-lib-js');
// Neither keys nor the synthetic preimage nor signed transactions are persisted.
const receiver = tbc.PrivateKey.fromRandom('livenet');
const sender = tbc.PrivateKey.fromRandom('livenet');
const wrongKey = tbc.PrivateKey.fromRandom('livenet');
const secret = randomBytes(32), wrongSecret = randomBytes(32), deadline = 500;
const data = {
  hashX: tbc.crypto.Hash.sha256(secret), receiver: receiver.toPublicKey().toBuffer(),
  sender: sender.toPublicKey().toBuffer(), timeout: new tbc.crypto.BN(deadline).toScriptNumBuffer(),
};
let hex = artifact.lock.hex;
for (const [name, value] of Object.entries(data)) hex = hex.replace(`<self.${name}>`, new tbc.Script().add(value).toHex());
assert(!hex.includes('<'), 'Unresolved instance placeholder.');
const lock = tbc.Script.fromHex(hex);
const scenarios = [
  { name: 'claim-valid-before-deadline', path: 1, locktime: 499, key: receiver, x: secret, intended: true },
  { name: 'claim-wrong-preimage', path: 1, locktime: 499, key: receiver, x: wrongSecret, intended: false },
  { name: 'claim-wrong-signer', path: 1, locktime: 499, key: wrongKey, x: secret, intended: false },
  { name: 'claim-valid-at-deadline', path: 1, locktime: 500, key: receiver, x: secret, intended: true },
  { name: 'refund-valid-at-deadline', path: 0, locktime: 500, key: sender, x: Buffer.alloc(0), intended: true },
  { name: 'refund-too-early', path: 0, locktime: 499, key: sender, x: Buffer.alloc(0), intended: false },
  { name: 'refund-final-sequence', path: 0, locktime: 500, key: sender, x: Buffer.alloc(0), final: true, intended: false },
  { name: 'refund-path-two', path: 2, locktime: 500, key: sender, x: Buffer.alloc(0), intended: true },
];
const results = [];
for (const c of scenarios) {
  const tx = new tbc.Transaction().from({ txId: 'ab'.repeat(32), outputIndex: 0, script: lock.toHex(), satoshis: 10000 })
    .addOutput(new tbc.Transaction.Output({ script: new tbc.Script().add(tbc.Opcode.OP_1), satoshis: 9000 }));
  tx.version = 10; tx.nLockTime = c.locktime;
  tx.inputs[0].sequenceNumber = c.final ? 0xffffffff : 0xfffffffe;
  const amount = new tbc.crypto.BN(10000);
  const signature = tbc.Transaction.sighash.sign(tx, c.key, 0x41, 0, lock, amount).toTxFormat();
  const unlock = new tbc.Script().add(c.x).add(signature).add(tbc.Opcode.smallInt(c.path));
  tx.inputs[0].setScript(unlock);
  const vm = new tbc.Script.Interpreter(), trace = [];
  vm.stepListener = step => { if (step.fExec) trace.push({ pc: step.pc, opcode: step.opcode.toNumber(), stackItems: vm.stack.length }); };
  const actual = vm.verify(unlock, lock, tx, 0, tbc.Script.Interpreter.DEFAULT_FLAGS, amount);
  results.push({ name: c.name, path: c.path, locktime: c.locktime, nonFinalInput: !c.final,
    intendedAccepted: c.intended, actualAccepted: actual, matchesIntendedAcceptance: actual === c.intended,
    error: vm.errstr || null, stoppedAtChunk: vm.pc - 1, finalStackItems: vm.stack.length,
    lastExecutedOpcodes: trace.slice(-5),
    caveat: c.name.startsWith('refund') && vm.errstr === 'SCRIPT_ERR_INVALID_SPLIT_RANGE'
      ? 'Stopped before sequence, timeout and sender-signature checks; rejection does not validate those guards.' : null });
}
const output = path.join(path.dirname(artifactPath), 'diagnosis-' + new Date().toISOString().replace(/[:.]/g, '-'));
await mkdir(output);
const positives = results.filter(x => x.intendedAccepted);
const evidence = {
  executedAt: new Date().toISOString(), artifact: path.relative(lab, artifactPath), artifactSHA256: sha(artifactBytes),
  originalSourceUnmodified: true, sdk: 'tbc-lib-js 1.0.31', flags: tbc.Script.Interpreter.DEFAULT_FLAGS,
  instantiatedScriptSHA256: sha(lock.toBuffer()), abiChecksPassed: true, results,
  intendedPositives: positives.length, acceptedIntendedPositives: positives.filter(x => x.actualAccepted).length,
  scope: 'Original official source/artifact, fresh local SDK VM diagnosis only. No compiler/debugger modifications, Docker, API, real wallet, persisted keys/preimage/raw transactions, broadcast or migration. Synthetic signed test transactions only. No chain finality or full two-chain atomic exchange test.'
};
await writeFile(path.join(output, 'results.json'), JSON.stringify(evidence, null, 2) + '\n');
console.log(JSON.stringify({ output, intendedPositives: evidence.intendedPositives, acceptedIntendedPositives: evidence.acceptedIntendedPositives, results }, null, 2));
if (results.some(x => !x.matchesIntendedAcceptance)) process.exitCode = 1;
