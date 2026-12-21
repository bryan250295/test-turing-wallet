#!/usr/bin/env node
// Compile unmodified official examples, never the archived custom Counter.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const lab = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const examples = [
  ['tutorial-counter', 'https://docs.utxocompiler.com/tutorials/tutorial-2-counter',
    '0f1ad6a6ec29dfe42aa9632223a8ac71df359b5f669f33d5ea335980ee7fe459'],
  ['boilerplate-counter', 'https://docs.utxocompiler.com/boilerplate-contracts/counter',
    'cbb4ea81732128ede3e19542b8e54d6fe5a6d9de39b2fa8cff44d7b35e33cfc9'],
];
if (process.argv.includes('--help')) {
  console.log('Usage: node utxo-compiler/scripts/compile-official-counter.mjs\nRequires the existing learningmaterials-utxo-compiler:1.0.0 Docker image. Compiles both unmodified official examples with --asa in separate, timestamped output directories. No build, Compose, network, wallet or broadcast. A compilation failure is recorded, not treated as a passing test.');
  process.exit(0);
}
if (process.argv.length !== 2) throw Error('Unexpected arguments; use --help.');
if (lab.includes(',')) throw Error('Docker bind-mount path cannot contain commas.');
const output = path.join(lab, 'output', 'official', new Date().toISOString().replace(/[:.]/g, '-'));
await mkdir(output, { recursive: true });
const results = [];
for (const [name, sourceURL, expectedSourceSHA256] of examples) {
  const source = await readFile(path.join(lab, 'contracts', 'official', name + '.ct'));
  if (createHash('sha256').update(source).digest('hex') !== expectedSourceSHA256) {
    throw Error(`${name}: source differs from the verified 15 Dec official copy; do not silently compile it as the original.`);
  }
  const folder = path.join(output, name);
  await mkdir(folder);
  const args = ['run', '--rm', '--network', 'none', '--read-only', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges', '--memory', '128m', '--cpus', '1', '--pids-limit', '32',
    '--user', `${process.getuid()}:${process.getgid()}`,
    '--mount', `type=bind,source=${path.join(lab, 'contracts', 'official')},target=/contracts,readonly`,
    '--mount', `type=bind,source=${folder},target=/output`, '--workdir', '/output',
    'learningmaterials-utxo-compiler:1.0.0', `/contracts/${name}.ct`, '--asa'];
  const run = spawnSync('docker', args, { encoding: 'utf8', timeout: 60_000, maxBuffer: 4 * 1024 * 1024 });
  const diagnostic = (run.stdout || '') + (run.stderr || '');
  await writeFile(path.join(folder, 'compile.log'), diagnostic);
  const artifact = await readFile(path.join(folder, name + '.json'), 'utf8').catch(() => null);
  const result = { name, sourceURL, sourceSHA256: createHash('sha256').update(source).digest('hex'),
    exitCode: run.status, signal: run.signal, error: run.error?.message ?? null,
    artifactCreated: artifact !== null, command: ['docker', ...args],
    summary: diagnostic.match(/Errors: \d+\s+Warnings: \d+/)?.[0] ?? null };
  if (artifact !== null) {
    const parsed = JSON.parse(artifact);
    result.compiler = parsed.metadata;
    result.abi = parsed.abi;
    result.artifactSHA256 = createHash('sha256').update(artifact).digest('hex');
  }
  results.push(result);
  console.log(JSON.stringify(result, null, 2));
}
await writeFile(path.join(output, 'results.json'), JSON.stringify({ executedAt: new Date().toISOString(), results }, null, 2) + '\n');
console.log('Evidence directory: ' + output);
if (results.some(r => r.exitCode !== 0 || !r.artifactCreated)) process.exitCode = 1;
