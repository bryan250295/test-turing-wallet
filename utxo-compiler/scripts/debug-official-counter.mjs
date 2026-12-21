#!/usr/bin/env node
// Probe the official boilerplate's first function; failure is NOT a passing test.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
if (process.argv.includes('--help')) {
  console.log('Usage: node utxo-compiler/scripts/debug-official-counter.mjs <boilerplate-counter.json>\nProbes getCountFromPreTX with the existing increment fixture. Exit 1 means the debugger did NOT validate the fixture; inspect debug-parent.log. This is separate from full-script JS-VM verification. Offline, limited Docker; no Compose or broadcast.');
  process.exit(0);
}
if (process.argv.length !== 3) throw Error('Provide artifact path; use --help.');
const lab = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const folder = path.dirname(path.resolve(process.argv[2]));
assert.ok(folder.startsWith(path.join(lab, 'output', 'official') + path.sep));
const fixture = JSON.parse(await readFile(path.join(folder, 'increment-1-to-2.fixture.json'), 'utf8'));
assert.equal(fixture.pretx.length, 17);
const input = ['en', '1', ...fixture.pretx.map(h => h ? '0x' + h : '""'),
  'settxfile /output/increment-1-to-2.context.txt', 'showtx', 'run', 'list', 'bytecode 2', 'stack', 'quit', ''].join('\n');
const result = spawnSync('docker', ['run', '--rm', '-i', '--network', 'none', '--read-only',
  '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--memory', '128m', '--cpus', '1',
  '--pids-limit', '32', '--user', `${process.getuid()}:${process.getgid()}`,
  '--mount', `type=bind,source=${path.join(lab, 'contracts', 'official')},target=/contracts,readonly`,
  '--mount', `type=bind,source=${folder},target=/output`, '--workdir', '/output',
  'learningmaterials-utxo-compiler:1.0.0', '/contracts/boilerplate-counter.ct', '--debug', '--asa'],
{ input, encoding: 'utf8', timeout: 60_000, maxBuffer: 4 * 1024 * 1024 });
const log = (result.stdout || '') + (result.stderr || '');
await writeFile(path.join(folder, 'debug-parent.log'), log);
const summary = { executedAt: new Date().toISOString(), function: 'getCountFromPreTX',
  processExit: result.status, contextLoaded: /Transaction data loaded/.test(log),
  executionError: log.match(/Error: Execution error:[^\n]*/)?.[0] ?? null,
  completed: /execution (?:complete|finished)/i.test(log),
  scope: 'built-in debugger observation only; independent of JS VM' };
await writeFile(path.join(folder, 'debug-parent-result.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify(summary, null, 2));
console.log('Full transcript: ' + path.join(folder, 'debug-parent.log'));
if (result.status !== 0 || !summary.contextLoaded || summary.executionError || !summary.completed) process.exitCode = 1;
