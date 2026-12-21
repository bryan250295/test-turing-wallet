#!/usr/bin/env node
// Official Coin Toss snapshot and original release only. No compatibility edits.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const lab=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const sha=b=>createHash('sha256').update(b).digest('hex');
if(process.argv.includes('--help')){console.log('Usage: node utxo-compiler/scripts/compile-official-coin-toss.mjs\nOfficial original source and original v1.0.0. Existing pinned image only, disposable sequential no-network containers limited to 1 CPU/128 MiB. No source/binary repair, rebuild, Compose, migration, wallet or broadcast.');process.exit(0);}
assert.equal(process.argv.length,2);assert(!lab.includes(','));
const source=await readFile(path.join(lab,'contracts/official/coinToss.ct'));
assert.equal(sha(source),'e4358ca3277a25f7a0de1e5feef8ac5c280265a58034e92d21c58e4bde9c42c9');
const binarySHA='30fd6514acb78ba944a9475865658b5796330942afcb97202c7b7d510ff2221c';
assert.equal(sha(await readFile(path.join(lab,'.cache/utxo_compiler-v1.0.0/bin/utxo_compiler'))),binarySHA);
const inspected=spawnSync('docker',['image','inspect','learningmaterials-utxo-compiler:1.0.0','--format','{{.Id}}'],{encoding:'utf8',timeout:15000});
assert.equal(inspected.status,0,'Existing image required; never build/pull: '+(inspected.stderr||inspected.error?.message));
const imageID=inspected.stdout.trim();
const output=path.join(lab,'output/official-coin-toss',new Date().toISOString().replace(/[:.]/g,'-'));
await mkdir(output,{recursive:true});await writeFile(path.join(output,'source.snapshot.ct'),source);
const sandbox=['run','--rm','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--cpus','1','--memory','128m','--pids-limit','32'];
const identity=spawnSync('docker',[...sandbox,'--entrypoint','/usr/bin/sha256sum',imageID,'/opt/utxo-compiler/bin/utxo_compiler'],{encoding:'utf8',timeout:55000});
await writeFile(path.join(output,'compiler-identity.log'),(identity.stdout||'')+(identity.stderr||''));
assert.equal(identity.status,0,identity.stderr||identity.error?.message);assert.equal(identity.stdout.trim().split(/\s+/)[0],binarySHA);
const run=spawnSync('docker',[...sandbox,'--user',`${process.getuid()}:${process.getgid()}`,'--mount',`type=bind,source=${path.join(lab,'contracts/official')},target=/contracts,readonly`,'--mount',`type=bind,source=${output},target=/output`,'--workdir','/output',imageID,'/contracts/coinToss.ct'],{encoding:'utf8',timeout:55000,maxBuffer:1024*1024});
const log=(run.stdout||'')+(run.stderr||'');await writeFile(path.join(output,'compile.log'),log);
const bytes=await readFile(path.join(output,'coinToss.json')).catch(()=>null),artifact=bytes?JSON.parse(bytes):null;
const record={executedAt:new Date().toISOString(),sourceURL:'https://docs.utxocompiler.com/boilerplate-contracts/coinToss',sourceIdentity:'Official original, final LF normalized only',sourceSHA256:sha(source),compilerSHA256:binarySHA,imageID,arguments:['/contracts/coinToss.ct'],exitCode:run.status,signal:run.signal,error:run.error?.message??null,artifactCreated:!!artifact,artifactSHA256:bytes?sha(bytes):null,abi:artifact?.abi,unlock:artifact?.unlock,lock:artifact?.lock,scope:'Official source and original release compiler unchanged. Two limited no-network disposable containers. No new business/entropy rule, source/binary patch, rebuild, Compose, migration, API, wallet, debugger or broadcast.'};
await writeFile(path.join(output,'compile-results.json'),JSON.stringify(record,null,2)+'\n');console.log(JSON.stringify({output,...record},null,2));
if(run.status!==0||!artifact)process.exitCode=1;
