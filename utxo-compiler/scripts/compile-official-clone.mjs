#!/usr/bin/env node
// Official page snapshot and original compiler only; never starts Docker/Compose.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const lab=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const sha=b=>createHash('sha256').update(b).digest('hex');
const sourceSHA='d209c57bd3ec942808d7938333fc572ba498bec611636a603075ac7c44df5233';
const compilerSHA='30fd6514acb78ba944a9475865658b5796330942afcb97202c7b7d510ff2221c';
const sourceURL='https://docs.utxocompiler.com/boilerplate-contracts/clone';
const args=process.argv.slice(2);
if(args.length===1&&args[0]==='--help'){
  console.log('Usage: node utxo-compiler/scripts/compile-official-clone.mjs [--check]\n--check verifies saved source and original binary hashes without Docker. Default requires Docker already running and the existing pinned image; runs two sequential disposable no-network containers limited to 1 CPU / 128 MiB with --asa. Records compile failure instead of patching source. No image pull/build, Docker startup, Compose, migration, API, wallet, VM tests or broadcast.');
  process.exit(0);
}
assert(args.length===0||(args.length===1&&args[0]==='--check'),'Unexpected arguments; use --help');
assert(!lab.includes(','),'Unsafe bind path');
const source=await readFile(path.join(lab,'contracts/official/clone.ct'));
assert.equal(sha(source),sourceSHA,'Source differs from verified official snapshot');
assert.equal(sha(await readFile(path.join(lab,'.cache/utxo_compiler-v1.0.0/bin/utxo_compiler'))),compilerSHA,'Original compiler identity changed');
if(args[0]==='--check'){
  console.log(JSON.stringify({sourceURL,sourceSHA256:sourceSHA,sourceBytes:source.length,compilerSHA256:compilerSHA,identityChecks:2,compilerExecuted:false,scope:'Hash checks only; no Docker calls or VM tests.'},null,2));
  process.exit(0);
}
const inspected=spawnSync('docker',['image','inspect','learningmaterials-utxo-compiler:1.0.0','--format','{{.Id}}'],{encoding:'utf8',timeout:15000});
assert.equal(inspected.status,0,'Docker must already be running and image must exist; never start/pull/build: '+(inspected.stderr||inspected.error?.message));
const imageID=inspected.stdout.trim();
assert.match(imageID,/^sha256:[0-9a-f]{64}$/);
const output=path.join(lab,'output/official-clone',new Date().toISOString().replace(/[:.]/g,'-'));
await mkdir(output,{recursive:true});await writeFile(path.join(output,'source.snapshot.ct'),source);
const sandbox=['run','--rm','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--cpus','1','--memory','128m','--pids-limit','32'];
const identity=spawnSync('docker',[...sandbox,'--entrypoint','/usr/bin/sha256sum',imageID,'/opt/utxo-compiler/bin/utxo_compiler'],{encoding:'utf8',timeout:55000});
await writeFile(path.join(output,'compiler-identity.log'),(identity.stdout||'')+(identity.stderr||''));
assert.equal(identity.status,0,identity.stderr||identity.error?.message);
assert.equal(identity.stdout.trim().split(/\s+/)[0],compilerSHA);
const run=spawnSync('docker',[...sandbox,'--user',`${process.getuid()}:${process.getgid()}`,'--mount',`type=bind,source=${path.join(lab,'contracts/official')},target=/contracts,readonly`,'--mount',`type=bind,source=${output},target=/output`,'--workdir','/output',imageID,'/contracts/clone.ct','--asa'],{encoding:'utf8',timeout:55000,maxBuffer:4*1024*1024});
const log=(run.stdout||'')+(run.stderr||'');await writeFile(path.join(output,'compile.log'),log);
const cleanLog=log.replace(/\x1b\[[0-9;]*m/g,'');
const warningCountMatch=cleanLog.match(/Compilation completed with (\d+) warning\(s\)/);
const bytes=await readFile(path.join(output,'clone.json')).catch(()=>null);
const artifact=bytes?JSON.parse(bytes):null;
const record={executedAt:new Date().toISOString(),sourceURL,sourceIdentity:'Official HTML code block; decoded markup/entities, LF and final LF normalized only',sourceSHA256:sourceSHA,compilerSHA256:compilerSHA,imageID,arguments:['/contracts/clone.ct','--asa'],exitCode:run.status,signal:run.signal,error:run.error?.message??null,diagnosticSummary:cleanLog.match(/Errors: \d+\s+Warnings: \d+/)?.[0]??warningCountMatch?.[0]??null,warningCount:warningCountMatch?Number(warningCountMatch[1]):null,artifactCreated:!!artifact,artifactSHA256:bytes?sha(bytes):null,abi:artifact?.abi,unlock:artifact?.unlock,structs:artifact?.structs,lock:artifact?.lock,scope:'Official rules and original release unchanged. Existing image only; two sequential no-network disposable containers limited to 1 CPU/128 MiB. No repair, rebuild, Compose, migration, chain API, wallet, VM, debugger or broadcast.'};
await writeFile(path.join(output,'compile-results.json'),JSON.stringify(record,null,2)+'\n');
console.log(JSON.stringify({output,...record},null,2));
if(run.status!==0||!artifact)process.exitCode=1;
