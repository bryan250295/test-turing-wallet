#!/usr/bin/env node
// Read-only static reconstruction + replay of PREVIOUS runtime evidence.
// Does not execute the release, Docker, a node, a wallet or any network request.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {messages, releaseSize, reconstructedPartialHash} from '../analysis/partial-hash-reconstruction.mjs';

if (process.argv.includes('--help')) {
  console.log('Usage: node utxo-compiler/scripts/reconstruct-debugger-partial-hash.mjs\nStatic objdump/ELF inspection, 3 historical runtime replays, and local-model checks. No new debugger execution or repair.');
  process.exit(0);
}
assert.equal(process.argv.length, 2);
const lab = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const binaryPath = path.join(lab, '.cache/utxo_compiler-v1.0.0/bin/utxo_compiler');
const sha = b => createHash('sha256').update(b).digest('hex');
const binary = await readFile(binaryPath);
const binarySHA256 = sha(binary);
assert.equal(binarySHA256, '30fd6514acb78ba944a9475865658b5796330942afcb97202c7b7d510ff2221c');
assert.equal(binary.subarray(0, 6).toString('hex'), '7f454c460201', 'Requires ELF64 little endian');
const out = path.join(lab, 'output/binary-reconstruction', new Date().toISOString().replace(/[:.]/g, '-'));
await mkdir(out, {recursive: true});
function command(args) {
  const result = spawnSync('objdump', args, {encoding: 'utf8', timeout: 30_000, maxBuffer: 4 * 1024 * 1024});
  assert.equal(result.status, 0, result.error?.message || result.stderr);
  return result.stdout;
}
const tool = command(['--version']);
const headers = command(['--section-headers', binaryPath]);
const symbols = command(['--syms', '--demangle', binaryPath]);
await writeFile(path.join(out, 'tool-version.txt'), tool);
await writeFile(path.join(out, 'elf-section-headers.txt'), headers);
await writeFile(path.join(out, 'relevant-symbols.txt'), symbols.split('\n').filter(s => /op_partial_hash|sha256Digest|StackState::(push|pop)/.test(s)).join('\n') + '\n');
const regions = [
  {name: 'op-partial-hash', start: '0x20ecb0', end: '0x20f300', size: '0000000000000650'},
  {name: 'op-partial-hash-cold', start: '0x429de', end: '0x42bf0', size: '0000000000000212'},
  {name: 'sha256-digest', start: '0x209170', end: '0x2096bf', size: '000000000000054f'},
];
const dumps = {};
for (const region of regions) {
  assert(symbols.includes(region.size));
  dumps[region.name] = command(['--disassemble', '--demangle', '--start-address=' + region.start, '--stop-address=' + region.end, binaryPath]);
  await writeFile(path.join(out, region.name + '.asm.txt'), dumps[region.name]);
}
const hot = dumps['op-partial-hash'];
const anchors = [
  ['20ece2', /jbe.*0x42b49/, 'stack-size guard'],
  ['20ecfc', /callq.*StackState::pop/, 'pop size'],
  ['20ed07', /callq.*StackState::pop/, 'pop midstate'],
  ['20ed1c', /callq.*StackState::pop/, 'pop suffix'],
  ['20edaa', /movzbl.*7\(%rax\)/, 'last byte read for unsigned LE64 size'],
  ['20ee19', /je.*0x20f0d8/, 'empty-midstate branch'],
  ['20ee25', /cmpq.*\$32/, '32-byte midstate check'],
  ['20ee32', /jb.*0x42a3a/, 'total < suffix length guard'],
  ['20ee42', /subq.*%rbp, %r12/, 'processed = total - suffix length'],
  ['20ee80', /callq.*range_insert/, 'insert midstate'],
  ['20eead', /movq.*%rax, -8\(%rbp\)/, 'append native x86-64 LE64 length'],
  ['20eec9', /callq.*range_insert/, 'append suffix'],
  ['20eeec', /callq.*0x209170/, 'fresh SHA256 over concatenated message'],
  ['20f0db', /jne.*0x42af8/, 'empty-state total == suffix length guard'],
  ['20f0fe', /callq.*0x209170/, 'fresh SHA256 for empty-state branch'],
  ['20ef60', /callq.*StackState::push/, 'push digest'],
];
const addressChecks = anchors.map(([address, pattern, meaning]) => {
  const line = hot.split('\n').find(s => s.trimStart().startsWith(address + ':'));
  assert(line && pattern.test(line), 'Missing instruction anchor ' + address);
  return {address: '0x' + address, meaning, instruction: line.trim()};
});
// Resolve virtual addresses through the ELF section table, not assumed file offsets.
const shoff = Number(binary.readBigUInt64LE(0x28));
const entsize = binary.readUInt16LE(0x3a), count = binary.readUInt16LE(0x3c);
const shstr = shoff + binary.readUInt16LE(0x3e) * entsize;
const names = Number(binary.readBigUInt64LE(shstr + 0x18));
const cstring = offset => binary.subarray(offset, binary.indexOf(0, offset)).toString();
const sections = Array.from({length: count}, (_, i) => {
  const p = shoff + i * entsize;
  return {name: cstring(names + binary.readUInt32LE(p)), address: Number(binary.readBigUInt64LE(p + 0x10)), offset: Number(binary.readBigUInt64LE(p + 0x18)), size: Number(binary.readBigUInt64LE(p + 0x20))};
});
assert(sections.some(s => s.name === '.symtab'));
const debugSections = sections.filter(s => /^\.(z?debug_|gnu_debug)/.test(s.name));
assert.equal(debugSections.length, 0, 'Debug metadata changed; re-evaluate reconstruction scope');
function at(address) {
  const s = sections.find(s => s.name === '.rodata' && address >= s.address && address < s.address + s.size);
  assert(s); return s.offset + address - s.address;
}
const errorLocations = {stack: 0x2598c8, empty: 0x259900, present: 0x259940, state: 0x259980};
const errorChecks = Object.entries(errorLocations).map(([key, address]) => {
  const text = cstring(at(address)); assert.equal(text, messages[key]);
  return {address: '0x' + address.toString(16), text};
});
// Fresh SHA256 IV constants loaded by helper; not a recovered full SHA implementation.
assert.equal(binary.subarray(at(0x25d470), at(0x25d470) + 16).toString('hex'), '67e6096a85ae67bb72f36e3c3af54fa5');
assert.equal(binary.subarray(at(0x25d480), at(0x25d480) + 16).toString('hex'), '7f520e518c68059babd9831f19cde05b');
const historicalDir = 'output/debugger-partial-hash/2026-12-16T03-34-01-669Z';
const priorBytes = await readFile(path.join(lab, historicalDir, 'results.json'));
const prior = JSON.parse(priorBytes);
assert.equal(prior.binarySHA256, binarySHA256);
const replay = [];
for (const v of prior.results) {
  const log = await readFile(path.join(lab, historicalDir, v.name + '.log'), 'utf8');
  assert(log.includes('[0] 0x' + v.debuggerResult), 'Historical log does not support recorded digest');
  const size = Buffer.alloc(8); size.writeBigUInt64LE(BigInt(v.totalBytes));
  const stack = [Buffer.from('99', 'hex'), Buffer.from(v.suffix, 'hex'), Buffer.from(v.midstate, 'hex'), size];
  const actual = reconstructedPartialHash(stack).toString('hex');
  assert.equal(actual, v.debuggerResult);
  assert.equal(stack.length, 2); assert.equal(stack[0].toString('hex'), '99');
  replay.push({name: v.name, reconstructed: actual, historicalDebugger: v.debuggerResult, matchesHistoricalRuntime: true, conformsToExpectedHash: actual === v.expectedSHA256, logSHA256: sha(log)});
}
const checks = [];
function check(name, fn) { fn(); checks.push({name, passed: true, evidenceType: 'LOCAL MODEL ONLY; no fresh debugger execution'}); }
const b = hex => Buffer.from(hex, 'hex');
const run = (suffix, state, size) => reconstructedPartialHash([b(suffix), b(state), b(size)]).toString('hex');
check('size empty decodes zero', () => assert.equal(releaseSize(b('')), 0n));
check('size 4901 decodes 329', () => assert.equal(releaseSize(b('4901')), 329n));
check('size first eight bytes only', () => assert.equal(releaseSize(b('0100000000000000ff')), 1n));
check('size unsigned, not signed ScriptNum', () => assert.equal(releaseSize(b('81')), 129n));
check('stack underflow before pops', () => { const s = [b('00')]; assert.throws(() => reconstructedPartialHash(s), {message: messages.stack}); assert.equal(s.length, 1); });
check('empty message full SHA256', () => assert.equal(run('', '', ''), sha(Buffer.alloc(0))));
check('one-byte full SHA256', () => assert.equal(run('ab', '', '01'), sha(b('ab'))));
check('empty midstate total mismatch', () => assert.throws(() => run('ab', '', '02'), {message: messages.empty}));
check('31-byte midstate rejected', () => assert.throws(() => run('', '00'.repeat(31), ''), {message: messages.state}));
check('33-byte midstate rejected', () => assert.throws(() => run('', '00'.repeat(33), ''), {message: messages.state}));
check('nonempty midstate total shorter than suffix rejected', () => assert.throws(() => run('aabb', '00'.repeat(32), '01'), {message: messages.present}));
check('recovered branch has no 64-byte alignment guard', () => {
  const size = Buffer.alloc(8); size.writeBigUInt64LE(1n);
  assert.equal(run('', '00'.repeat(32), '01'), sha(Buffer.concat([Buffer.alloc(32), size])));
});
const pseudo = await readFile(path.join(lab, 'analysis/op-partial-hash.pseudo.cpp'));
const model = await readFile(path.join(lab, 'analysis/partial-hash-reconstruction.mjs'));
const binaryUnchanged = sha(await readFile(binaryPath)) === binarySHA256;
assert(binaryUnchanged);
const result = {
  executedAt: new Date().toISOString(), evidenceType: 'read-only binary inspection + historical runtime replay + local-model tests',
  release: {version: '1.0.0', selfReportedCommit: 'c77cbc151677cb16ddf96ae71457ff8e1ad49210', commitRepositoryVerified: false, binarySHA256, binaryUnchanged},
  method: 'Manual assembly-to-pseudocode reconstruction with Apple LLVM objdump; no Ghidra/automatic decompiler installed or run',
  symbol: 'apc_debug::BVMSimulator::op_partial_hash()', regions, debugSections, addressChecks, errorChecks,
  shaHelper: {address: '0x209170', standardInitialStateConstantsVerified: true, fullHelperRecovered: false},
  pseudoSHA256: sha(pseudo), modelSHA256: sha(model), priorEvidence: {path: historicalDir, sha256: sha(priorBytes)},
  historicalRuntimeReplay: replay, replayMatches: replay.length, replayHashConformance: replay.filter(r => r.conformsToExpectedHash).length,
  localModelTests: checks, localModelPass: checks.length, freshDebuggerTests: 0,
  freshDebuggerUnavailable: 'Docker daemon unavailable; no attempt to start Docker Desktop, Compose or migration',
  repairStatus: 'NOT FIXED; no binary patch, full source recovery or rebuild',
  limitations: ['Not official source; variable names and structured control flow assigned by analyst', 'Memory allocation/unwinding/ABI not reconstructed', 'Additional size-decoding/guard observations are static inference plus model tests, not fresh runtime confirmation', 'Matching 3 prior logs is not exhaustive equivalence proof', 'No node/network acceptance or deployment test'],
  rawEvidenceDirectory: path.relative(lab, out),
};
await writeFile(path.join(out, 'reconstruction-results.json'), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify({rawEvidenceDirectory: result.rawEvidenceDirectory, instructionAnchors: addressChecks.length, errorsRecovered: errorChecks.length, historicalRuntimeReplay: `${replay.length}/${prior.results.length}`, historicalHashConformance: `${result.replayHashConformance}/${replay.length}`, localModelTests: `${checks.length}/${checks.length}`, freshDebuggerTests: 0, binaryUnchanged, repairStatus: result.repairStatus}, null, 2));
