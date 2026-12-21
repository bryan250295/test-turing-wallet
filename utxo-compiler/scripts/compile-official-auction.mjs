#!/usr/bin/env node
// Original source + release, template compilation only. Never fills/signs/deploys.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const lab=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
if(process.argv.includes('--help')){console.log('Usage: node utxo-compiler/scripts/compile-official-auction.mjs [--check]\n--check verifies saved official source and release identities without Docker. Default: original Auction --asa template compile, two sequential disposable no-network 1 CPU/128 MiB containers using existing pinned image. No --fill, source modifications, patch, Docker startup, image pull/build, project, migration, VM, wallet, signing or broadcast.');process.exit(0);}
assert(process.argv.length===2||(process.argv.length===3&&process.argv[2]==='--check'));
const sha=b=>createHash('sha256').update(b).digest('hex');
const sourceSHA='99cde869ed7f548bdb10d5d5bb2079645c7b09e8eba96fe435e62dde7744a0c6',compilerSHA='30fd6514acb78ba944a9475865658b5796330942afcb97202c7b7d510ff2221c';
const source=await readFile(path.join(lab,'contracts/official/auction.ct'));
assert.equal(sha(source),sourceSHA);assert.equal(sha(await readFile(path.join(lab,'.cache/utxo_compiler-v1.0.0/bin/utxo_compiler'))),compilerSHA);
if(process.argv[2]==='--check'){console.log('2/2 source/release identity assertions; compiler and Docker not executed.');process.exit(0);}
assert(!lab.includes(','));
const inspected=spawnSync('docker',['image','inspect','learningmaterials-utxo-compiler:1.0.0','--format','{{.Id}}'],{encoding:'utf8',timeout:15000});assert.equal(inspected.status,0,inspected.stderr||inspected.error?.message);
const imageID=inspected.stdout.trim();assert.equal(imageID,'sha256:7829a57bb41b544e48275076de66d447e79be6cb16213f424cf71d3f9cb12d1c');
const output=path.join(lab,'output/official-auction',new Date().toISOString().replace(/[:.]/g,'-'));await mkdir(output,{recursive:true});await writeFile(path.join(output,'source.snapshot.ct'),source);
const sandbox=['run','--rm','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--cpus','1','--memory','128m','--pids-limit','32'];
const identity=spawnSync('docker',[...sandbox,'--entrypoint','/usr/bin/sha256sum',imageID,'/opt/utxo-compiler/bin/utxo_compiler'],{encoding:'utf8',timeout:45000});
await writeFile(path.join(output,'compiler-identity.log'),(identity.stdout||'')+(identity.stderr||''));assert.equal(identity.status,0);assert.equal(identity.stdout.trim().split(/\s+/)[0],compilerSHA);
const args=['/contracts/auction.ct','--asa'];
const run=spawnSync('docker',[...sandbox,'--user',`${process.getuid()}:${process.getgid()}`,'--mount',`type=bind,source=${path.join(lab,'contracts/official')},target=/contracts,readonly`,'--mount',`type=bind,source=${output},target=/output`,'--workdir','/output',imageID,...args],{input:'',encoding:'utf8',timeout:55000,maxBuffer:4*1024*1024});
const log=(run.stdout||'')+(run.stderr||'');await writeFile(path.join(output,'compile.log'),log);const clean=log.replace(/\x1b\[[0-9;]*m/g,'');
const artifactBytes=await readFile(path.join(output,'auction.json')).catch(e=>{if(e.code!=='ENOENT')throw e;return null;});
let artifact=null,artifactParseError=null;if(artifactBytes){try{artifact=JSON.parse(artifactBytes);}catch(e){artifactParseError=e.message;}}
assert.equal(sha(await readFile(path.join(lab,'contracts/official/auction.ct'))),sourceSHA);
const record={recordedOn:'2026-12-19',executedAt:new Date().toISOString(),evidenceType:'original compiler execution; no VM or transaction verification',sourceURL:'https://docs.utxocompiler.com/boilerplate-contracts/auction',sourceSHA256:sourceSHA,compilerSHA256:compilerSHA,imageID,arguments:args,exitCode:run.status,signal:run.signal,error:run.error?.message??null,warningCount:(clean.match(/warning:/g)||[]).length,errorCount:(clean.match(/error:/g)||[]).length,diagnosticSummary:clean.match(/Errors: \d+\s+Warnings: \d+/)?.[0]??clean.match(/Compilation completed with \d+ warning\(s\)/)?.[0]??null,artifactCreated:!!artifact,artifactParseError,artifactSHA256:artifactBytes?sha(artifactBytes):null,abi:artifact?.abi??null,constructorParams:artifact?.constructorParams??null,unlock:artifact?.unlock??null,structs:artifact?.structs??null,lock:artifact?.lock??null,compilerMetadata:artifact?.metadata??null,outputDirectory:path.relative(lab,output),sourceUnmodified:true,releaseUnmodified:true,fillExecuted:false,vmExecuted:false,scope:'Two sequential --rm no-network read-only 1 CPU/128 MiB containers including release identity. Original --asa template compile only; no --fill, patched binary, source modifications, pull/build, project, Compose, migration, API, wallet, signing, debugger, deployment or broadcast.'};
await writeFile(path.join(output,'compile-results.json'),JSON.stringify(record,null,2)+'\n');
await writeFile(path.join(lab,'evidence/2026-12-19-auction-compile.json'),JSON.stringify(record,null,2)+'\n');
console.log(JSON.stringify({output,exitCode:record.exitCode,warningCount:record.warningCount,errorCount:record.errorCount,artifactCreated:record.artifactCreated,artifactSHA256:record.artifactSHA256,abi:record.abi,constructorParams:record.constructorParams,diagnosticSummary:record.diagnosticSummary},null,2));
if(run.status!==0||!artifact)process.exitCode=1;
