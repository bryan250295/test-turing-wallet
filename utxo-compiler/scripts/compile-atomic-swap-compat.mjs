#!/usr/bin/env node
// Authorized minimal SOURCE adaptation; original compiler and original .ct preserved.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const lab=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const sha=b=>createHash('sha256').update(b).digest('hex');
if(process.argv.includes('--help')){console.log('Usage: node utxo-compiler/scripts/compile-atomic-swap-compat.mjs\nCompiles a separately labelled minimal source adaptation with the original v1.0.0 image. Asserts exact allowed source changes, snapshots source and logs in a new output directory. No builds, Compose, migration, wallet or broadcast.');process.exit(0);}
assert.equal(process.argv.length,2);assert(!lab.includes(','));
const original=await readFile(path.join(lab,'contracts/official/atomicSwap.ct'),'utf8');
assert.equal(sha(original),'3d3fd38df05ac1c6d4fc2abf74b9ad2cc52a65442691007d576db471a110d764');
const source=await readFile(path.join(lab,'contracts/compat/atomic-swap-minimal.ct'),'utf8');
const expected='# LOCAL compatibility copy; NOT the official original or an official patch.\n'+original.replace('.Slice(36, 40)','.Slice(36, 4)').replace('            NumEqualVerify(GreaterOrEqual(BVM.locktime, self.timeout),1)',
 '            locktimeLow = BinToNum(Cat(BVM.locktime.Slice(-1, 3), 0x00))\n'+
 '            locktimeHigh = BinToNum(Cat(BVM.locktime.Slice(3, -1), 0x00))\n'+
 '            locktimeValue = locktimeLow + locktimeHigh * 16777216\n'+
 '            NumEqualVerify(GreaterOrEqual(locktimeValue, self.timeout),1)')+'        Push(1)\n';
assert.equal(source,expected,'Only the explicitly documented source edits are allowed.');
const output=path.join(lab,'output/atomic-swap-compat',new Date().toISOString().replace(/[:.]/g,'-'));
await mkdir(output,{recursive:true});await writeFile(path.join(output,'source.snapshot.ct'),source);
const binarySHA='30fd6514acb78ba944a9475865658b5796330942afcb97202c7b7d510ff2221c';
const sandbox=['run','--rm','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--cpus','1','--memory','128m','--pids-limit','32'];
const identity=spawnSync('docker',[...sandbox,'--entrypoint','/usr/bin/sha256sum','learningmaterials-utxo-compiler:1.0.0','/opt/utxo-compiler/bin/utxo_compiler'],{encoding:'utf8',timeout:55000});
assert.equal(identity.status,0,identity.stderr||identity.error?.message);assert.equal(identity.stdout.trim().split(/\s+/)[0],binarySHA);
const result=spawnSync('docker',[...sandbox,'--user',`${process.getuid()}:${process.getgid()}`,'--mount',`type=bind,source=${path.join(lab,'contracts/compat')},target=/contracts,readonly`,'--mount',`type=bind,source=${output},target=/output`,'--workdir','/output','learningmaterials-utxo-compiler:1.0.0','/contracts/atomic-swap-minimal.ct'],{encoding:'utf8',timeout:55000,maxBuffer:1024*1024});
await writeFile(path.join(output,'compile.log'),(result.stdout||'')+(result.stderr||''));
const bytes=await readFile(path.join(output,'atomic-swap-minimal.json')).catch(()=>null);
const record={executedAt:new Date().toISOString(),sourceSHA256:sha(source),originalSourceSHA256:sha(original),compilerSHA256:binarySHA,sourceIdentity:'LOCAL minimal adaptation, not official original',exitCode:result.status,artifactCreated:!!bytes,artifactSHA256:bytes?sha(bytes):null,scope:'Two limited no-network 1 CPU/128 MiB temporary containers; no rebuild, Compose, migration, wallet or broadcast.'};
await writeFile(path.join(output,'compile-results.json'),JSON.stringify(record,null,2)+'\n');console.log(JSON.stringify({output,...record},null,2));
if(result.status!==0||!bytes)process.exitCode=1;
