#!/usr/bin/env node
// Compile the unchanged official snapshot with the original release, not a repair.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const lab=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const sha=b=>createHash('sha256').update(b).digest('hex');
if(process.argv.includes('--help')){console.log('Usage: node utxo-compiler/scripts/compile-timed-commit.mjs\nOriginal official timedCommit.ct and v1.0.0; existing image only, sequential disposable no-network containers, 1 CPU/128 MiB. No Compose, migration, wallet, broadcast or patched binary.');process.exit(0);}
assert.equal(process.argv.length,2);assert(!lab.includes(','));
const source=await readFile(path.join(lab,'contracts/official/timedCommit.ct'));
assert.equal(sha(source),'6e1a3725c22b867c7f764e528f5578cfbbf424a6af851cc26da68ba21764a9c2');
const binarySHA='30fd6514acb78ba944a9475865658b5796330942afcb97202c7b7d510ff2221c';
assert.equal(sha(await readFile(path.join(lab,'.cache/utxo_compiler-v1.0.0/bin/utxo_compiler'))),binarySHA);
const image='learningmaterials-utxo-compiler:1.0.0';
const inspected=spawnSync('docker',['image','inspect',image,'--format','{{.Id}}'],{encoding:'utf8',timeout:15000});
assert.equal(inspected.status,0,'Existing image required; never pull/build: '+(inspected.stderr||inspected.error?.message));
// Pin the resolved existing image for both invocations.
const imageID=inspected.stdout.trim();
const output=path.join(lab,'output/timed-commit',new Date().toISOString().replace(/[:.]/g,'-'));
await mkdir(output,{recursive:true});await writeFile(path.join(output,'source.snapshot.ct'),source);
const sandbox=['run','--rm','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--cpus','1','--memory','128m','--pids-limit','32'];
const identity=spawnSync('docker',[...sandbox,'--entrypoint','/usr/bin/sha256sum',imageID,'/opt/utxo-compiler/bin/utxo_compiler'],{encoding:'utf8',timeout:55000});
await writeFile(path.join(output,'compiler-identity.log'),(identity.stdout||'')+(identity.stderr||''));
assert.equal(identity.status,0,identity.stderr||identity.error?.message);assert.equal(identity.stdout.trim().split(/\s+/)[0],binarySHA);
const run=spawnSync('docker',[...sandbox,'--user',`${process.getuid()}:${process.getgid()}`,'--mount',`type=bind,source=${path.join(lab,'contracts/official')},target=/contracts,readonly`,'--mount',`type=bind,source=${output},target=/output`,'--workdir','/output',imageID,'/contracts/timedCommit.ct'],{encoding:'utf8',timeout:55000,maxBuffer:1024*1024});
const log=(run.stdout||'')+(run.stderr||'');await writeFile(path.join(output,'compile.log'),log);
const bytes=await readFile(path.join(output,'timedCommit.json')).catch(()=>null);
const artifact=bytes?JSON.parse(bytes):null;
const record={executedAt:new Date().toISOString(),sourceURL:'https://docs.utxocompiler.com/boilerplate-contracts/timedCommit',sourceSHA256:sha(source),compilerSHA256:binarySHA,imageID,arguments:['/contracts/timedCommit.ct'],exitCode:run.status,signal:run.signal,error:run.error?.message??null,artifactCreated:!!artifact,artifactSHA256:bytes?sha(bytes):null,abi:artifact?.abi,unlock:artifact?.unlock,lock:artifact?.lock,scope:'Original official source and compiler. No source/binary patch, rebuild, Compose, migration, API, wallet or broadcast.'};
await writeFile(path.join(output,'compile-results.json'),JSON.stringify(record,null,2)+'\n');
console.log(JSON.stringify({output,...record},null,2));if(run.status!==0||!artifact)process.exitCode=1;
