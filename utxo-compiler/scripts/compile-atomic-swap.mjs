#!/usr/bin/env node
// Compile the unmodified official boilerplate with the original release binary.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const lab = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sha = b => createHash('sha256').update(b).digest('hex');
if (process.argv.includes('--help')) {
  console.log('Usage: node utxo-compiler/scripts/compile-atomic-swap.mjs\nCompiles the official atomicSwap.ct in the existing original v1.0.0 image. Two temporary no-network containers, 1 CPU/128 MiB. No builds, Compose, migration, wallet or broadcast.');
  process.exit(0);
}
assert.equal(process.argv.length, 2);
assert(!lab.includes(','));
const source = await readFile(path.join(lab, 'contracts/official/atomicSwap.ct'));
assert.equal(sha(source), '3d3fd38df05ac1c6d4fc2abf74b9ad2cc52a65442691007d576db471a110d764', 'Official source changed; do not silently compile an adaptation as the original.');
const originalSHA = '30fd6514acb78ba944a9475865658b5796330942afcb97202c7b7d510ff2221c';
assert.equal(sha(await readFile(path.join(lab, '.cache/utxo_compiler-v1.0.0/bin/utxo_compiler'))), originalSHA);
const output = path.join(lab, 'output/atomic-swap', new Date().toISOString().replace(/[:.]/g, '-'));
await mkdir(output, { recursive: true });
const sandbox = ['run', '--rm', '--network', 'none', '--read-only', '--cap-drop', 'ALL',
  '--security-opt', 'no-new-privileges', '--cpus', '1', '--memory', '128m', '--pids-limit', '32'];
const identity = spawnSync('docker', [...sandbox, '--entrypoint', '/usr/bin/sha256sum',
  'learningmaterials-utxo-compiler:1.0.0', '/opt/utxo-compiler/bin/utxo_compiler'], { encoding: 'utf8', timeout: 55_000 });
assert.equal(identity.status, 0, identity.stderr || identity.error?.message);
assert.equal(identity.stdout.trim().split(/\s+/)[0], originalSHA);
const run = spawnSync('docker', [...sandbox, '--user', `${process.getuid()}:${process.getgid()}`,
  '--mount', `type=bind,source=${path.join(lab, 'contracts/official')},target=/contracts,readonly`,
  '--mount', `type=bind,source=${output},target=/output`, '--workdir', '/output',
  'learningmaterials-utxo-compiler:1.0.0', '/contracts/atomicSwap.ct'],
  { encoding: 'utf8', timeout: 55_000, maxBuffer: 1024 * 1024 });
const log = (run.stdout || '') + (run.stderr || '');
await writeFile(path.join(output, 'compile.log'), log);
const artifactBytes = await readFile(path.join(output, 'atomicSwap.json')).catch(() => null);
const artifact = artifactBytes ? JSON.parse(artifactBytes) : null;
const results = { executedAt: new Date().toISOString(), sourceURL: 'https://docs.utxocompiler.com/boilerplate-contracts/atomicSwap',
  sourceSHA256: sha(source), compilerSHA256: originalSHA, exitCode: run.status, signal: run.signal,
  error: run.error?.message ?? null, artifactCreated: !!artifact, artifactSHA256: artifactBytes ? sha(artifactBytes) : null,
  abi: artifact?.abi, unlock: artifact?.unlock, lock: artifact?.lock,
  scope: 'Original official source and compiler only; local compilation, not runtime or network verification.' };
await writeFile(path.join(output, 'compile-results.json'), JSON.stringify(results, null, 2) + '\n');
console.log(JSON.stringify({ output, ...results }, null, 2));
if (run.status !== 0 || !artifact) process.exitCode = 1;
