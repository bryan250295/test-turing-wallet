#!/usr/bin/env node
// Local teaching/test adapter, not an official SDK integration or debugger repair.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const lab = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(new URL('../../backend/package.json', import.meta.url));
const sha = data => createHash('sha256').update(data).digest('hex');
const sourceURL = 'https://docs.utxocompiler.com/tutorials/tutorial-1-p2pkh';
const originalSHA = '30fd6514acb78ba944a9475865658b5796330942afcb97202c7b7d510ff2221c';
const expectedSource = `Contract P2PKH:
    def verify(sig: hex, pubKey: hex):
        pubKey_copy = pubKey.Clone()
        pubKeyHash = Hash160(pubKey_copy)
        EqualVerify(pubKeyHash, self.pubKeyHash)
        result = CheckSig(sig, pubKey)
`;
if (process.argv.includes('--help')) {
  console.log('Usage: node utxo-compiler/scripts/learn-p2pkh-abi.mjs\nCompiles verbatim official Tutorial 1 with the existing original v1.0.0 Docker image; then tests artifact mapping and synthetic spends in tbc-lib-js 1.0.31. No builds, downloads, Compose, migration, real wallet or broadcast. In-memory random test keys are never saved or logged.');
  process.exit(0);
}
assert.equal(process.argv.length, 2, 'Unexpected arguments; use --help.');
assert(!lab.includes(','), 'Unsupported Docker bind path.');
const source = await readFile(path.join(lab, 'contracts/official/tutorial-p2pkh.ct'), 'utf8');
assert.equal(source, expectedSource, 'Do not silently modify the official Tutorial 1 source.');
assert.equal(require('tbc-lib-js/package.json').version, '1.0.31');
const tbc = require('tbc-lib-js');
const output = path.join(lab, 'output/abi', new Date().toISOString().replace(/[:.]/g, '-'));
await mkdir(output, { recursive: true });
const sandbox = ['run', '--rm', '--network', 'none', '--read-only', '--cap-drop', 'ALL',
  '--security-opt', 'no-new-privileges', '--cpus', '1', '--memory', '128m', '--pids-limit', '32'];
function docker(args) {
  const result = spawnSync('docker', args, { encoding: 'utf8', timeout: 55_000, maxBuffer: 1024 * 1024 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `Docker failed: ${(result.stderr || result.stdout).slice(-2000)}`);
  return result;
}
const identity = docker([...sandbox, '--entrypoint', '/usr/bin/sha256sum',
  'learningmaterials-utxo-compiler:1.0.0', '/opt/utxo-compiler/bin/utxo_compiler']);
assert.equal(identity.stdout.trim().split(/\s+/)[0], originalSHA, 'Use the unmodified official binary, not the experimental copy.');
const compilation = docker([...sandbox, '--user', `${process.getuid()}:${process.getgid()}`,
  '--mount', `type=bind,source=${path.join(lab, 'contracts/official')},target=/contracts,readonly`,
  '--mount', `type=bind,source=${output},target=/output`, '--workdir', '/output',
  'learningmaterials-utxo-compiler:1.0.0', '/contracts/tutorial-p2pkh.ct']);
await writeFile(path.join(output, 'compile.log'), compilation.stdout + compilation.stderr);
const artifactText = await readFile(path.join(output, 'tutorial-p2pkh.json'), 'utf8');
const artifact = JSON.parse(artifactText);
const mapping = [];
function check(name, fn) { fn(); mapping.push({ name, passed: true }); }
check('official artifact public ABI and argument order', () => {
  const params = [{ name: 'sig', type: 'hex' }, { name: 'pubKey', type: 'hex' }];
  assert.deepEqual(artifact.abi, [{ type: 'function', name: 'verify', index: 0, params }]);
  assert.deepEqual(artifact.functions, [{ name: 'verify', type: 'public', params }]);
  assert.equal(artifact.unlock.verify, '<sig><pubKey>');
  assert.equal(artifact.lock.hex, '76a9<self.pubKeyHash>88ac');
});

// Constructor-style instance data is not an unlocking argument. This artifact
// has an implicit self placeholder, without an explicit __init__ declaration.
// P2PKH-only encoding adapter; no general constructor/type support is claimed.
function instantiate(hash) {
  assert(Buffer.isBuffer(hash) && hash.length === 20, 'Expected 20-byte HASH160.');
  const hex = artifact.lock.hex.replace('<self.pubKeyHash>', new tbc.Script().add(hash).toHex());
  assert(!hex.includes('<'), 'Unresolved placeholder.');
  return tbc.Script.fromHex(hex);
}
function encodeArguments(values) {
  const script = new tbc.Script();
  for (const param of artifact.abi[0].params) {
    assert(Buffer.isBuffer(values[param.name]), `Missing bytes for ${param.name}`);
    script.add(values[param.name]);
  }
  return script;
}
// Synthetic keys are fresh and remain private in this process; no real wallet.
const key = tbc.PrivateKey.fromRandom('livenet');
const otherKey = tbc.PrivateKey.fromRandom('livenet');
const pubKey = key.toPublicKey().toBuffer();
const hash = tbc.crypto.Hash.sha256ripemd160(pubKey);
const lock = instantiate(hash);
check('instance data encodes a full push and matches standard P2PKH', () => {
  assert.equal(lock.toHex(), `76a914${hash.toString('hex')}88ac`);
  assert.equal(lock.toBuffer().length, 25);
  assert.equal(lock.toHex(), tbc.Script.buildPublicKeyHashOut(key.toAddress()).toHex());
});
check('local adapter rejects a 19-byte instance hash', () => assert.throws(() => instantiate(hash.subarray(1)), /20-byte/));
check('local adapter rejects missing unlocking public key', () => assert.throws(() => encodeArguments({ sig: Buffer.from('01', 'hex') }), /pubKey/));
const inputValue = new tbc.crypto.BN(10000); // Synthetic raw units, not TBC-display amounts.
const tx = new tbc.Transaction()
  .from({ txId: 'ab'.repeat(32), outputIndex: 0, script: lock.toHex(), satoshis: 10000 })
  .addOutput(new tbc.Transaction.Output({ script: lock, satoshis: 9000 }));
const sig = tbc.Transaction.sighash.sign(tx, key, 0x41, 0, lock, inputValue).toTxFormat();
const unlock = encodeArguments({ pubKey, sig }); // Object order does not override ABI order.
check('ABI serializes signature then public key as separate pushes', () => {
  assert.deepEqual(unlock.chunks.map(chunk => chunk.buf), [sig, pubKey]);
});
const cases = [];
function verify(name, script, lockingScript, expected) {
  const vm = new tbc.Script.Interpreter();
  const accepted = vm.verify(script, lockingScript, tx, 0, tbc.Script.Interpreter.DEFAULT_FLAGS, inputValue);
  assert.equal(accepted, expected, name);
  if (!expected) assert(vm.errstr, `Expected a VM error: ${name}`);
  cases.push({ name, expectedAccepted: expected, accepted, error: vm.errstr || null, passed: true });
}
verify('correct instance hash and ABI unlocking arguments', unlock, lock, true);
verify('wrong public key', encodeArguments({ sig, pubKey: otherKey.toPublicKey().toBuffer() }), lock, false);
verify('swapped signature and public-key pushes', new tbc.Script().add(pubKey).add(sig), lock, false);
verify('different instance hash', unlock, instantiate(tbc.crypto.Hash.sha256ripemd160(otherKey.toPublicKey().toBuffer())), false);
tx.outputs[0].satoshis = 8999;
verify('output modified after synthetic signing', unlock, lock, false);
const evidence = {
  executedAt: new Date().toISOString(), sourceURL, sourceSHA256: sha(source),
  compilerSHA256: originalSHA, artifactSHA256: sha(artifactText), artifact: path.relative(lab, path.join(output, 'tutorial-p2pkh.json')),
  compileSummary: (compilation.stdout + compilation.stderr).match(/Errors: \d+\s+Warnings: \d+/)?.[0] ?? null,
  constructorParamsPresent: Object.hasOwn(artifact, 'constructorParams'),
  instancePlaceholder: '<self.pubKeyHash>', abi: artifact.abi, unlockTemplate: artifact.unlock.verify,
  mappingChecks: mapping, vm: { sdkVersion: '1.0.31', flags: tbc.Script.Interpreter.DEFAULT_FLAGS, cases },
  boundary: 'Local teaching adapter and SDK VM only. Verbatim official Tutorial 1 compiled by unmodified release. Synthetic raw-unit transaction and random in-memory test keys; no keys or raw transactions saved, no network, wallet, broadcast, Compose or migration. Adapter guards are local safeguards, not compiler errors. No experimental debugger used.'
};
await writeFile(path.join(output, 'results.json'), JSON.stringify(evidence, null, 2) + '\n');
console.log(JSON.stringify({ output, compileSummary: evidence.compileSummary, mapping: mapping.length, vmCases: cases.length, cases, constructorParamsPresent: evidence.constructorParamsPresent }, null, 2));
