#!/usr/bin/env node
// Diagnostic only: compare unmodified official bytecode in two local runtimes.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const typedSize = process.argv[3] === '--typed-size';
if (process.argv.length !== (typedSize ? 4 : 3)) throw Error('Usage: node utxo-compiler/scripts/trace-official-counter.mjs <boilerplate-counter.json> [--typed-size]');
const lab = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const artifactPath = path.resolve(process.argv[2]), folder = path.dirname(artifactPath);
assert.ok(folder.startsWith(path.join(lab, 'output', 'official') + path.sep));
const artifact = JSON.parse(await readFile(artifactPath, 'utf8'));
assert.equal(createHash('sha256').update(await readFile(path.join(lab, 'contracts', 'official', 'boilerplate-counter.ct'))).digest('hex'),
  'cbb4ea81732128ede3e19542b8e54d6fe5a6d9de39b2fa8cff44d7b35e33cfc9', 'Do not trace modified source as the official original.');
assert.equal(createHash('sha256').update(Buffer.from(artifact.lock.hex, 'hex')).digest('hex'),
  'e90c6d8131e89b136c31bb757de9331573dae31633cdecd18a6e3b9c33bd4de9');
const fixture = JSON.parse(await readFile(path.join(folder, 'increment-1-to-2.fixture.json'), 'utf8'));
const commands = ['settxfile /output/increment-1-to-2.context.txt', 'showtx', 'bytecode', 'stack'];
for (const line of [34, 35, 49, 50, 62, 64, 70, 75, 77]) commands.push('break ' + line);
commands.push('run', 'stack');
for (let i = 0; i < 9; i++) commands.push('continue', 'stack');
commands.push('quit', '');
const require = createRequire(new URL('../../backend/package.json', import.meta.url));
assert.equal(require('tbc-lib-js/package.json').version, '1.0.31');
const tbc = require('tbc-lib-js');
const input = ['en', '1', ...fixture.pretx.map((h, i) => typedSize && [8, 12, 16].includes(i)
  ? (h ? tbc.crypto.BN.fromScriptNumBuffer(Buffer.from(h, 'hex')).toString(10) : '0')
  : h ? '0x' + h : '""'), ...commands].join('\n');
const result = spawnSync('docker', ['run', '--rm', '-i', '--network', 'none', '--read-only',
  '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--memory', '128m', '--cpus', '1',
  '--pids-limit', '32', '--user', `${process.getuid()}:${process.getgid()}`,
  '--mount', `type=bind,source=${path.join(lab, 'contracts', 'official')},target=/contracts,readonly`,
  '--mount', `type=bind,source=${folder},target=/output`, '--workdir', '/output',
  'learningmaterials-utxo-compiler:1.0.0', '/contracts/boilerplate-counter.ct', '--debug', '--asa'],
{ input, encoding: 'utf8', timeout: 60_000, maxBuffer: 4 * 1024 * 1024 });
const log = (result.stdout || '') + (result.stderr || '');
const tag = typedSize ? '-typed-size' : '';
await writeFile(path.join(folder, 'debug-parent-trace' + tag + '.log'), log);
assert.equal(result.status, 0, result.error?.message);
assert.match(log, /Transaction data loaded/);
const parent = new tbc.Transaction(fixture.parentHex), tx = new tbc.Transaction(fixture.currentHex);
const unlock = new tbc.Script();
for (const h of fixture.pretx) unlock.add(Buffer.from(h, 'hex'));
const vm = new tbc.Script.Interpreter(), snapshots = [];
vm.stepListener = step => {
  if (vm.script.toHex() === parent.outputs[0].script.toHex() && step.pc <= 104 && step.fExec) {
    snapshots.push({ pc: step.pc, opcode: step.opcode.toNumber(),
      stack: vm.stack.rawstack.map(b => b.toString('hex')),
      altstack: vm.altstack.rawstack.map(b => b.toString('hex')) });
  }
};
// Parent parameters only intentionally omit CurrentTX. Trace stops being relevant
// after the parent comparison, not a complete spend-validation test.
vm.verify(unlock, parent.outputs[0].script, tx, 0,
  tbc.Script.Interpreter.DEFAULT_FLAGS, new tbc.crypto.BN(10000));
await writeFile(path.join(folder, 'js-parent-trace.json'), JSON.stringify({
  executedAt: new Date().toISOString(), scope: 'getCountFromPreTX prefix only',
  expectedParentTXIDBytes: parent._getHash().toString('hex'), snapshots,
}, null, 2) + '\n');
function breakpointStack(pc) {
  const section = log.split(`Breakpoint hit at PC ${pc}\n`)[1]?.split(/Breakpoint hit at PC|Error: Execution error:/)[0];
  assert.ok(section, 'Missing breakpoint ' + pc);
  const main = section.split('Main stack (top to bottom):')[1]?.split('Alt stack')[0];
  assert.ok(main);
  return [...main.matchAll(/\[(\d+)\] 0x([0-9a-f]*)/g)]
    .map(m => [Number(m[1]), m[2]]).sort((a, b) => a[0] - b[0]).map(x => x[1]);
}
const debuggerBefore = breakpointStack(77), debuggerAfter = breakpointStack(78);
const jsBefore = snapshots.find(x => x.pc === 76).stack;
const jsAfter = snapshots.find(x => x.pc === 77).stack;
assert.deepEqual(debuggerBefore, jsBefore, 'All main-stack bytes must agree before OP_PARTIAL_HASH.');
const fullScriptSHA256 = createHash('sha256').update(parent.outputs[0].script.toBuffer()).digest('hex');
assert.equal(jsAfter.at(-1), fullScriptSHA256, 'JS partial hash must equal independent Node crypto hash of full script.');
assert.notEqual(debuggerAfter.at(-1), fullScriptSHA256, 'Expected diagnostic mismatch not reproduced.');
assert.deepEqual(debuggerAfter.slice(0, -1), jsAfter.slice(0, -1));
const summary = { executedAt: new Date().toISOString(), typedSizeInput: typedSize,
  sourceUnmodified: true, fixture: 'increment-1-to-2', function: 'getCountFromPreTX',
  codeSHA256: 'e90c6d8131e89b136c31bb757de9331573dae31633cdecd18a6e3b9c33bd4de9',
  operation: 'OP_PARTIAL_HASH', chunkIndex: 77, sourceLine: 49,
  inputMainStackIdentical: true, input: { suffix: debuggerBefore.at(-3), partialHash: debuggerBefore.at(-2),
    sizeScriptNum: debuggerBefore.at(-1), scriptByteLength: parent.outputs[0].script.toBuffer().length },
  independentFullScriptSHA256: fullScriptSHA256, jsVMPartialHash: jsAfter.at(-1),
  debuggerPartialHash: debuggerAfter.at(-1), reproducedMismatch: true,
  debuggerReconstructedParentTXID: breakpointStack(104)[0], actualParentTXIDBytes: parent._getHash().toString('hex'),
  limitations: ['Observed release binary discrepancy; internal C++ cause not established',
    'No change to official contract or runtime binary', 'Not a network acceptance or deployment test'] };
await writeFile(path.join(folder, 'runtime-comparison' + tag + '.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify(summary, null, 2));
console.log('Diagnostic traces saved; mismatch reproduced, not a successful debugger validation.');
