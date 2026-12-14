#!/usr/bin/env node
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { access, mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const VERSION = '1.0.0';
const ARCHIVE_ROOT = `utxo_compiler-v${VERSION}`;
const ARCHIVE_URL = `https://docs.utxocompiler.com/downloads/${ARCHIVE_ROOT}.tar.gz`;
const ARCHIVE_SHA256 = '09fe5ed89e8334413464395a4f1eb872f51ee87b0ea0d8cb9be187e1ce8d6490';
const IMAGE = `learningmaterials-utxo-compiler:${VERSION}`;
const LAB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = path.join(LAB, '.cache');
const ARCHIVE = path.join(CACHE, `${ARCHIVE_ROOT}.tar.gz`);
const OUTPUT = path.join(LAB, 'output');

async function exists(filename) {
  try {
    await access(filename);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function sha256(filename) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest('hex');
}

function run(command, args, { capture = false, allowFailure = false } = {}) {
  const result = spawnSync(command, args, {
    cwd: LAB,
    encoding: 'utf8',
    stdio: capture ? 'pipe' : 'inherit',
    maxBuffer: 16 * 1024 * 1024,
    timeout: 5 * 60 * 1000,
  });
  if (result.error) throw result.error;
  if (!allowFailure && result.status !== 0) {
    throw new Error(`${command} failed (exit ${result.status ?? result.signal}).${capture ? `\n${result.stderr || result.stdout}` : ''}`);
  }
  return result;
}

async function prepareCompiler() {
  await mkdir(CACHE, { recursive: true });
  if (!(await exists(ARCHIVE))) {
    console.log(`Downloading official UTXO Compiler ${VERSION} archive…`);
    const temporary = path.join(CACHE, `download-${randomUUID()}.tar.gz`);
    try {
      const response = await fetch(ARCHIVE_URL, { signal: AbortSignal.timeout(120_000) });
      if (!response.ok || !response.body) throw new Error(`Compiler download failed: HTTP ${response.status}.`);
      const handle = await open(temporary, 'wx');
      try {
        let downloaded = 0;
        for await (const chunk of response.body) {
          downloaded += chunk.byteLength;
          if (downloaded > 100 * 1024 * 1024) throw new Error('Compiler archive exceeds the 100 MiB download limit.');
          await handle.writeFile(chunk);
        }
      } finally {
        await handle.close();
      }
      if (await sha256(temporary) !== ARCHIVE_SHA256) throw new Error('Downloaded compiler archive SHA-256 does not match the pinned value.');
      await rename(temporary, ARCHIVE);
    } finally {
      await rm(temporary, { force: true });
    }
  }
  if (await sha256(ARCHIVE) !== ARCHIVE_SHA256) {
    throw new Error(`Cached compiler archive SHA-256 does not match. Remove only ${ARCHIVE} and retry.`);
  }
  console.log(`Archive SHA-256 verified: ${ARCHIVE_SHA256}`);

  const names = run('tar', ['-tzf', ARCHIVE], { capture: true }).stdout.trim().split('\n');
  for (const original of names) {
    const name = original.replace(/^\.\//, '').replace(/\/$/, '');
    if (!name || /[\x00-\x1f\x7f\\]/u.test(name) || path.posix.isAbsolute(name)
      || name.split('/').includes('..') || !(name === ARCHIVE_ROOT || name.startsWith(`${ARCHIVE_ROOT}/`))) {
      throw new Error(`Unsafe or unexpected compiler archive path: ${JSON.stringify(original)}.`);
    }
  }
  const listing = run('tar', ['-tvzf', ARCHIVE], { capture: true }).stdout.trim().split('\n');
  if (listing.some((line) => !['-', 'd'].includes(line[0]))) {
    throw new Error('Compiler archive contains a link or another unsupported entry type.');
  }
  if (!names.includes(`${ARCHIVE_ROOT}/bin/utxo_compiler`)) throw new Error('Compiler archive is missing bin/utxo_compiler.');

  const staging = path.join(CACHE, `extract-${randomUUID()}`);
  try {
    await mkdir(staging);
    run('tar', ['-xzf', ARCHIVE, '-C', staging]);
    const extracted = path.join(staging, ARCHIVE_ROOT);
    if (!(await stat(path.join(extracted, 'bin', 'utxo_compiler'))).isFile()
      || !(await stat(path.join(extracted, 'share'))).isDirectory()) {
      throw new Error('Extracted compiler does not contain the expected bin and share directories.');
    }
    // Re-extract from the verified archive so edits to cached binaries cannot carry over.
    await rm(path.join(CACHE, ARCHIVE_ROOT), { recursive: true, force: true });
    await rename(extracted, path.join(CACHE, ARCHIVE_ROOT));
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

function compile(contract, options = {}) {
  return run('docker', [
    'run', '--rm', '--platform', 'linux/amd64', '--network', 'none', '--read-only',
    '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
    '--memory', '128m', '--cpus', '1', '--pids-limit', '32',
    '--user', `${process.getuid()}:${process.getgid()}`,
    '--mount', `type=bind,source=${path.join(LAB, 'contracts')},target=/contracts,readonly`,
    '--mount', `type=bind,source=${OUTPUT},target=/output`,
    '--workdir', '/output', IMAGE, contract,
  ], options);
}

async function main() {
  if (process.argv.includes('--help')) {
    console.log('Usage: node utxo-compiler/scripts/run-lab.mjs [--counter]\nDownloads and verifies the pinned compiler, builds its isolated Docker image, then checks the P2PKH examples (default) or compiles the restricted Counter lesson (--counter). No wallet or chain access is used.');
    return;
  }
  const counterMode = process.argv.length === 3 && process.argv[2] === '--counter';
  if (process.argv.length > 2 && !counterMode) throw new Error('Unexpected arguments. Use --help for usage.');
  if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('This lab requires Node.js 22 or newer.');
  if (LAB.includes(',')) throw new Error('Docker bind mounts require a lab directory without commas.');
  await prepareCompiler();
  await mkdir(OUTPUT, { recursive: true });
  run('docker', ['build', '--platform', 'linux/amd64', '-t', IMAGE, LAB]);
  compile('--version');

  if (counterMode) {
    const counterPath = path.join(OUTPUT, 'counter.json');
    await rm(counterPath, { force: true });
    compile('/contracts/counter.ct');
    const artifact = JSON.parse(await readFile(counterPath, 'utf8'));
    assert.equal(artifact.metadata?.compiler_version, VERSION);
    assert.deepEqual(artifact.abi, [{ type: 'function', name: 'advance', index: 0,
      params: [{ name: 'parent', type: 'Parent' }, { name: 'next', type: 'Next' }] }]);
    assert.equal(typeof artifact.lock?.hex, 'string');
    assert.ok(artifact.lock.hex.endsWith('<self.count8>'), 'Counter state must be the fixed-width script suffix.');
    assert.deepEqual(artifact.constructorParams, [{ name: 'count', type: 'hex8' }]);
    console.log(`PASS: Counter compiled with the expected ABI and state suffix. Artifact: ${counterPath}`);
    return;
  }

  const artifactPath = path.join(OUTPUT, 'p2pkh.json');
  await rm(artifactPath, { force: true });
  compile('/contracts/p2pkh.ct');
  const artifact = JSON.parse(await readFile(artifactPath, 'utf8'));
  if (!artifact || typeof artifact !== 'object' || Array.isArray(artifact)) throw new Error('Compiler output must be a JSON object.');
  assert.equal(artifact.lock?.asm, 'OP_DUP OP_HASH160 <self.pubKeyHash> OP_EQUALVERIFY OP_CHECKSIG', 'P2PKH locking opcodes and parameter placeholder');
  assert.equal(artifact.lock?.hex, '76a9<self.pubKeyHash>88ac', 'P2PKH locking hex template');
  assert.equal(artifact.unlock?.verify, '<sig><pubKey>', 'P2PKH unlocking argument order');
  assert.deepEqual(artifact.abi, [{
    type: 'function',
    name: 'verify',
    index: 0,
    params: [{ name: 'sig', type: 'hex' }, { name: 'pubKey', type: 'hex' }],
  }], 'P2PKH ABI');
  assert.equal(artifact.metadata?.compiler_name, 'utxo_compiler', 'Compiler metadata name');
  assert.equal(artifact.metadata?.compiler_version, VERSION, 'Compiler metadata version');
  console.log('PASS: fresh P2PKH artifact has the expected locking script, unlock arguments, ABI and compiler version.');

  const invalid = compile('/contracts/invalid/missing-clone.ct', { capture: true, allowFailure: true });
  const diagnostic = `${invalid.stdout}\n${invalid.stderr}`;
  if (invalid.status !== 1 || !diagnostic.includes("Variable 'pubKey' has been consumed and cannot be used again")) {
    throw new Error(`Expected the pubKey consumption diagnostic and exit 1.\n${diagnostic}`);
  }
  console.log('PASS: missing-clone contract was rejected with an ownership diagnostic.');
  console.log(diagnostic.trim());
  console.log(`Lab completed. Artifact: ${artifactPath}`);
}

main().catch((error) => {
  console.error(`UTXO Compiler lab failed: ${error.message}`);
  process.exitCode = 1;
});
