#!/usr/bin/env node
// Read-only release diagnosis. A nonconforming debugger is exit 1, not a fixed tool.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
if(process.argv.includes('--help')) {
  console.log('Usage: node utxo-compiler/scripts/diagnose-debugger-partial-hash.mjs\nRuns three offline builtin probes against the pinned official v1.0.0 binary. Exit 1 means the released debugger still fails hash conformance. No original contract changes, binary patches, Compose, migration, signing or network.');
  process.exit(0);
}
assert.equal(process.argv.length,2);
const lab=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const sha=b=>createHash('sha256').update(b).digest('hex');
const binarySHA256=sha(await readFile(path.join(lab,'.cache/utxo_compiler-v1.0.0/bin/utxo_compiler')));
assert.equal(binarySHA256,'30fd6514acb78ba944a9475865658b5796330942afcb97202c7b7d510ff2221c');
const source=await readFile(path.join(lab,'contracts/diagnostics/partial-hash-probe.ct'),'utf8');
const require=createRequire(new URL('../../backend/package.json',import.meta.url));
assert.equal(require('tbc-lib-js/package.json').version,'1.0.31');
const tbc=require('tbc-lib-js'), partial=require('tbc-lib-js/lib/util/partial-sha256');
const D0=Buffer.from(Array.from({length:64},(_,i)=>i)), D1=Buffer.alloc(32,0xaa);
// Exact known-answer constants from the pinned official node's partial_hash_tests.cpp.
const nodeCommit='6ddea88c57e9bc9390c1730657ac766b56c4a670';
const nodeMidstate='fc99a2df88f42a7a7bb9d18033cdc6a20256755f9d5b9a5044a9cc315abe84a7';
assert.equal(partial.calculate_partial_hash(Buffer.concat([D0,D1])),nodeMidstate);
assert.equal(sha(D0),'fdeab9acf3710362bd2658cdc9a29e8f9c757fcf9811603a8c447cd1d9151108');
assert.equal(sha(Buffer.concat([D0,D1])),'3ecabae1576397f850a214ef85a837d0abba935fc28c7366976a367b5b849c90');
const counter=JSON.parse(await readFile(path.join(lab,'output/official/2026-12-15T09-45-51-042Z/boilerplate-counter/boilerplate-counter.json'),'utf8'));
const counterCode=Buffer.from(counter.lock.hex,'hex');
assert.equal(sha(counterCode),'e90c6d8131e89b136c31bb757de9331573dae31633cdecd18a6e3b9c33bd4de9');
const vectors=[
  {name:'official-node-fresh-64',full:D0,suffix:D0,midstate:Buffer.alloc(0)},
  {name:'official-node-resume-96',full:Buffer.concat([D0,D1]),suffix:D1,midstate:Buffer.from(nodeMidstate,'hex')},
  {name:'official-counter-resume-329',full:counterCode,suffix:counterCode.subarray(320),midstate:Buffer.from(partial.calculate_partial_hash(counterCode),'hex')},
];
const folder=path.join(lab,'output/debugger-partial-hash',new Date().toISOString().replace(/[:.]/g,'-'));
await mkdir(folder,{recursive:true});
const disassembly=spawnSync('objdump',['--disassemble','--start-address=0x20ecb0','--stop-address=0x20f290','--demangle',path.join(lab,'.cache/utxo_compiler-v1.0.0/bin/utxo_compiler')],{encoding:'utf8',timeout:30_000,maxBuffer:1024*1024});
assert.equal(disassembly.status,0,'Cannot record release implementation evidence.');
await writeFile(path.join(folder,'op-partial-hash-disassembly.txt'),disassembly.stdout);
const results=[];
for(const v of vectors) {
  const size=new tbc.crypto.BN(v.full.length).toScriptNumBuffer();
  const expectedSHA256=sha(v.full);
  // SDK compatibility check, independently anchored by full-message Node SHA256.
  const sdkResult=partial.partial_hash(v.suffix,v.midstate,size);
  assert.equal(sdkResult,expectedSHA256);
  const processed=v.full.length-v.suffix.length;
  const prefixSizeLE=Buffer.alloc(8);prefixSizeLE.writeBigUInt64LE(BigInt(processed));
  const observedImplementationModel=v.midstate.length
    ? sha(Buffer.concat([v.midstate,prefixSizeLE,v.suffix])) : sha(v.suffix);
  const input=['en','1','0x'+v.suffix.toString('hex'),v.midstate.length?'0x'+v.midstate.toString('hex'):'""',String(v.full.length),'run','stack','quit',''].join('\n');
  const run=spawnSync('docker',['run','--rm','-i','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--memory','128m','--cpus','1','--pids-limit','32','--user',`${process.getuid()}:${process.getgid()}`,'--mount',`type=bind,source=${path.join(lab,'contracts/diagnostics')},target=/contracts,readonly`,'--mount',`type=bind,source=${folder},target=/output`,'--workdir','/output','learningmaterials-utxo-compiler:1.0.0','/contracts/partial-hash-probe.ct','--debug'],{input,encoding:'utf8',timeout:60_000,maxBuffer:2*1024*1024});
  const log=(run.stdout||'')+(run.stderr||'');
  await writeFile(path.join(folder,v.name+'.log'),log);
  assert.equal(run.status,0,run.error?.message||log.slice(-1500));
  assert.doesNotMatch(log,/Error: Execution error:/);
  assert.match(log,/execution (complete|finished)/i);
  const probeArtifact=JSON.parse(await readFile(path.join(folder,'partial-hash-probe.json'),'utf8'));
  assert.equal(probeArtifact.lock.hex,'bb','Probe must contain only OP_PARTIAL_HASH.');
  assert.equal(probeArtifact.metadata.git_commit_hash,'c77cbc151677cb16ddf96ae71457ff8e1ad49210');
  const main=log.split('Main stack (top to bottom):').at(-1)?.split('Alt stack')[0];
  const digest=[...(main||'').matchAll(/\[(\d+)\] 0x([0-9a-f]+)/g)].sort((a,b)=>Number(a[1])-Number(b[1])).at(-1)?.[2];
  assert.match(digest||'',/^[0-9a-f]{64}$/,'No actual debugger digest found.');
  assert.equal(digest,observedImplementationModel,'Release behaviour no longer matches diagnosed implementation; investigate, do not auto-patch.');
  const result={name:v.name,suffix:v.suffix.toString('hex'),midstate:v.midstate.toString('hex'),totalBytes:v.full.length,processedPrefixBytes:processed,expectedSHA256,sdkResult,debuggerResult:digest,conforms:digest===expectedSHA256,observedImplementationModel,modelMatches:true};
  results.push(result);console.log(JSON.stringify(result));
}
const summary={executedAt:new Date().toISOString(),binarySHA256,probeSourceSHA256:sha(source),probeBytecode:'bb',probeInstruction:'OP_PARTIAL_HASH only',compilerCommit:'c77cbc151677cb16ddf96ae71457ff8e1ad49210',nodeCommit,nodeSource:`https://github.com/TuringBitChain/TBCNODE/blob/${nodeCommit}/src/script/interpreter.cpp#L911`,nodeTestSource:`https://github.com/TuringBitChain/TBCNODE/blob/${nodeCommit}/src/test/partial_hash_tests.cpp`,results,conforming:results.filter(r=>r.conforms).length,total:results.length,rootCause:'For nonempty midstate, the released debugger hashes midstate bytes || LE64(total-suffix.length) || suffix instead of resuming SHA256 from the midstate.',repairStatus:'Not repaired: official compiler/debugger source for this release not located; release binary unmodified.',scope:'Local builtin diagnostic, not an official contract example; no wallet, API, signing or broadcast.'};
await writeFile(path.join(folder,'results.json'),JSON.stringify(summary,null,2)+'\n');
console.log('Evidence directory: '+folder);
console.log(`${summary.conforming}/${summary.total} debugger hash vectors conform. Binary unchanged; diagnosis is not a fix.`);
if(results.some(r=>!r.conforms))process.exitCode=1;
