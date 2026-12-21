#!/usr/bin/env node
// Compile a separately labelled, minimal adaptation; never replace official source.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const lab = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const header = '# LOCAL COMPATIBILITY ADAPTATION — 16 Dec 2026; not the official original.\n# Only addition: fixed-width constructor declaration. Original: ../official/tutorial-counter.ct\n';
const declaration = '    def __init__(count: hex8):\n        self.count = count\n\n';
if (process.argv.includes('--help')) {
  console.log('Usage: node utxo-compiler/scripts/compile-tutorial2-compat.mjs\nValidates that only a typed constructor was added to the official Tutorial 2 copy. Compiles original and compatibility copy separately in offline 1 CPU / 128 MiB containers, checks artifact shape, and preserves actual logs. No Compose, build, wallet, migration or broadcast.');
  process.exit(0);
}
if (process.argv.length !== 2) throw Error('Unexpected arguments; use --help.');
const original = await readFile(path.join(lab, 'contracts/official/tutorial-counter.ct'), 'utf8');
const compat = await readFile(path.join(lab, 'contracts/compat/tutorial-counter-hex8.ct'), 'utf8');
const sha = s => createHash('sha256').update(s).digest('hex');
assert.equal(sha(original), '0f1ad6a6ec29dfe42aa9632223a8ac71df359b5f669f33d5ea335980ee7fe459');
assert.equal(compat, header + original.replace('    def getCountFromPreTX(pretx: PreTX):',
  declaration + '    def getCountFromPreTX(pretx: PreTX):'), 'Only the documented constructor declaration may differ.');
const output = path.join(lab, 'output', 'tutorial2-compat', new Date().toISOString().replace(/[:.]/g, '-'));
await mkdir(output, { recursive: true });
const results = [];
for (const [name, contract, source] of [
  ['original', '/contracts/official/tutorial-counter.ct', original],
  ['compat', '/contracts/compat/tutorial-counter-hex8.ct', compat],
]) {
  const folder = path.join(output, name);
  await mkdir(folder);
  const run = spawnSync('docker', ['run', '--rm', '--network', 'none', '--read-only', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges', '--memory', '128m', '--cpus', '1', '--pids-limit', '32',
    '--user', `${process.getuid()}:${process.getgid()}`,
    '--mount', `type=bind,source=${path.join(lab, 'contracts')},target=/contracts,readonly`,
    '--mount', `type=bind,source=${folder},target=/output`, '--workdir', '/output',
    'learningmaterials-utxo-compiler:1.0.0', contract, '--asa'],
  { encoding: 'utf8', timeout: 60_000, maxBuffer: 4 * 1024 * 1024 });
  const log = (run.stdout || '') + (run.stderr || '');
  await writeFile(path.join(folder, 'compile.log'), log);
  const result = { name, sourceSHA256: sha(source), exitCode: run.status,
    error: run.error?.message ?? null, signal: run.signal,
    warningCount: Number(log.match(/Warnings: (\d+)/)?.[1] ?? log.match(/completed with (\d+) warning/)?.[1] ?? 0),
    errorCount: Number(log.match(/Errors: (\d+)/)?.[1] ?? 0),
    missingFixedLengthDiagnostic: log.includes('has no fixed byte length declaration') };
  results.push(result);
  console.log(JSON.stringify(result));
}
await writeFile(path.join(output, 'compile-results.json'), JSON.stringify({ executedAt: new Date().toISOString(),
  originalPreserved: true, validationFunctionsTextIdentical: true, changes: declaration.trimEnd(), results }, null, 2) + '\n');
console.log('Evidence directory: ' + output);
assert.equal(results[0].exitCode, 1, 'Original must reproduce the observed compilation failure.');
assert.ok(results[0].missingFixedLengthDiagnostic, 'Original failure must be the expected fixed-length diagnostic.');
assert.equal(results[1].exitCode, 0, 'Compatibility source must actually compile.');
const artifact = JSON.parse(await readFile(path.join(output, 'compat/tutorial-counter-hex8.json'), 'utf8'));
assert.equal(artifact.metadata.compiler_version, '1.0.0');
assert.deepEqual(artifact.abi.map(f => f.name), ['getCountFromPreTX', 'verifyCurrentTX']);
assert.deepEqual(artifact.constructorParams, [{ name: 'count', type: 'hex8' }]);
assert.ok(artifact.lock.hex.includes('<self.count8>'));
const instantiated = artifact.lock.hex.replace('<self.count8>', '080100000000000000');
assert.match(instantiated, /^(?:[0-9a-f]{2})+$/);
const instantiatedCodeSHA256 = sha(Buffer.from(instantiated, 'hex'));
assert.equal(instantiatedCodeSHA256, 'e90c6d8131e89b136c31bb757de9331573dae31633cdecd18a6e3b9c33bd4de9',
  'At count=1 the full bytecode must match the separately verified official boilerplate.');
await writeFile(path.join(output, 'compat-artifact-checks.json'), JSON.stringify({
  executedAt: new Date().toISOString(), compiler: artifact.metadata, abi: artifact.abi,
  constructorParams: artifact.constructorParams, instantiatedCount: 1,
  instantiatedScriptBytes: instantiated.length / 2, instantiatedCodeSHA256,
  sameCodeAsOfficialBoilerplateAtCount1: true,
}, null, 2) + '\n');
console.log('PASS: minimal adaptation compiled; spending ABI unchanged; constructor is hex8.');
