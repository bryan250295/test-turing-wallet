#!/usr/bin/env node
// User-authorized source adaptation; original .ct and original compiler preserved.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const lab=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const sha=b=>createHash('sha256').update(b).digest('hex');
if(process.argv.includes('--help')){console.log('Usage: node utxo-compiler/scripts/compile-multisig-compat.mjs\nCompile separately labelled minimal source adaptation with original v1.0.0 --asa. Existing image only; two sequential no-network disposable containers, 1 CPU/128 MiB. No binary patches, Compose, migration, wallet or broadcast.');process.exit(0);}
assert.equal(process.argv.length,2);assert(!lab.includes(','));
const original=await readFile(path.join(lab,'contracts/official/accumulatorMultiSig.ct'),'utf8');
assert.equal(sha(original),'52b288913433091a467432e5605e415e4c99f8207c684d4719cbbf5cce2fa31a');
const source=await readFile(path.join(lab,'contracts/compat/accumulator-multisig-minimal.ct'),'utf8');
const expected='# LOCAL compatibility copy; NOT the official original or an official patch.\n'+original.replace('                SetMain(total)\n','').replaceAll('                    total = total +','                    SetMain(total)\n                    total = total +').replaceAll('                    SetAlt(total)\n','                    SetAlt(total)\n                    Keep(total)\n')+'        Push(1)\n';
assert.equal(source,expected,'Only defer loading total until after signature/hash checks, retain it after SetAlt, and append a post-verification true value.');
const binarySHA='30fd6514acb78ba944a9475865658b5796330942afcb97202c7b7d510ff2221c';
assert.equal(sha(await readFile(path.join(lab,'.cache/utxo_compiler-v1.0.0/bin/utxo_compiler'))),binarySHA);
const image='learningmaterials-utxo-compiler:1.0.0';
const imageCheck=spawnSync('docker',['image','inspect',image,'--format','{{.Id}}'],{encoding:'utf8',timeout:15000});
assert.equal(imageCheck.status,0,'Existing image required; never pull/build: '+(imageCheck.stderr||imageCheck.error?.message));
const output=path.join(lab,'output/multisig-compat',new Date().toISOString().replace(/[:.]/g,'-'));
await mkdir(output,{recursive:true});await writeFile(path.join(output,'source.snapshot.ct'),source);
const sandbox=['run','--rm','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--cpus','1','--memory','128m','--pids-limit','32'];
const identity=spawnSync('docker',[...sandbox,'--entrypoint','/usr/bin/sha256sum',image,'/opt/utxo-compiler/bin/utxo_compiler'],{encoding:'utf8',timeout:55000});
await writeFile(path.join(output,'compiler-identity.log'),(identity.stdout||'')+(identity.stderr||''));
assert.equal(identity.status,0,identity.stderr||identity.error?.message);assert.equal(identity.stdout.trim().split(/\s+/)[0],binarySHA);
const run=spawnSync('docker',[...sandbox,'--user',`${process.getuid()}:${process.getgid()}`,'--mount',`type=bind,source=${path.join(lab,'contracts/compat')},target=/contracts,readonly`,'--mount',`type=bind,source=${output},target=/output`,'--workdir','/output',image,'/contracts/accumulator-multisig-minimal.ct','--asa'],{encoding:'utf8',timeout:55000,maxBuffer:1024*1024});
const log=(run.stdout||'')+(run.stderr||'');await writeFile(path.join(output,'compile.log'),log);
const bytes=await readFile(path.join(output,'accumulator-multisig-minimal.json')).catch(()=>null),artifact=bytes?JSON.parse(bytes):null;
const record={executedAt:new Date().toISOString(),sourceIdentity:'LOCAL minimal adaptation, not official original or official patch',sourceSHA256:sha(source),originalSourceSHA256:sha(original),compilerSHA256:binarySHA,imageID:imageCheck.stdout.trim(),arguments:['/contracts/accumulator-multisig-minimal.ct','--asa'],exitCode:run.status,signal:run.signal,error:run.error?.message??null,artifactCreated:!!artifact,artifactSHA256:bytes?sha(bytes):null,abi:artifact?.abi,unlock:artifact?.unlock,lock:artifact?.lock,scope:'Original compiler, separately labelled local source compatibility copy only. No rebuild, binary patch, Compose, migration, API, wallet or broadcast.'};
await writeFile(path.join(output,'compile-results.json'),JSON.stringify(record,null,2)+'\n');
console.log(JSON.stringify({output,...record},null,2));if(run.status!==0||!artifact)process.exitCode=1;
