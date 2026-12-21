#!/usr/bin/env node
// Actual restricted Docker execution, opt-in by passing a candidate manifest.
// Tests the LOCAL binary copy; never overwrites the official executable or fixtures.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
if(process.argv.includes('--help')){console.log('Usage: node utxo-compiler/scripts/test-partial-hash-repair.mjs <repair-manifest.json>\nRuns original/candidate builtin vectors and complete unmodified official Counter scenarios in sequential --rm containers, 1 CPU / 128 MiB, no network. Synthetic transactions only; no Compose/migration/wallet/broadcast.');process.exit(0);}
assert.equal(process.argv.length,3);
const lab=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const manifestPath=path.resolve(process.argv[2]);
assert(manifestPath.startsWith(path.join(lab,'output/partial-hash-repair/') ));
const manifest=JSON.parse(await readFile(manifestPath));
const candidate=path.join(lab,manifest.candidate),original=path.join(lab,'.cache/utxo_compiler-v1.0.0/bin/utxo_compiler');
assert(candidate.startsWith(path.dirname(manifestPath)+path.sep));
assert.equal(manifest.originalSHA256,'30fd6514acb78ba944a9475865658b5796330942afcb97202c7b7d510ff2221c');
const hash=b=>createHash('sha256').update(b).digest('hex');
const require=createRequire(new URL('../../backend/package.json',import.meta.url));
const tbc=require('tbc-lib-js');
assert.equal(hash(await readFile(original)),manifest.originalSHA256);
assert.equal(hash(await readFile(candidate)),manifest.patchedSHA256);
const out=path.join(path.dirname(manifestPath),'runtime-'+new Date().toISOString().replace(/[:.]/g,'-'));
await mkdir(out,{recursive:true});
const prior=JSON.parse(await readFile(path.join(lab,'output/debugger-partial-hash/2026-12-16T03-34-01-669Z/results.json')));
const baseFixtures=path.join(lab,'output/official/2026-12-15T09-45-51-042Z/boilerplate-counter');
assert.equal(hash(await readFile(path.join(lab,'contracts/official/boilerplate-counter.ct'))),'cbb4ea81732128ede3e19542b8e54d6fe5a6d9de39b2fa8cff44d7b35e33cfc9');
const results=[];
async function execute(name,patched,source,input,asa=false,context=null) {
  const folder=path.join(out,name);await mkdir(folder);
  if(context!==null)await writeFile(path.join(folder,'context.txt'),context);
  const args=['run','--rm','-i','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--memory','128m','--cpus','1','--pids-limit','32','--user',`${process.getuid()}:${process.getgid()}`,
    '--mount',`type=bind,source=${path.join(lab,'contracts')},target=/contracts,readonly`,
    '--mount',`type=bind,source=${folder},target=/output`];
  if(patched)args.push('--mount',`type=bind,source=${candidate},target=/opt/utxo-compiler/bin/utxo_compiler,readonly`);
  args.push('--workdir','/output','learningmaterials-utxo-compiler:1.0.0',source,'--debug');if(asa)args.push('--asa');
  const r=spawnSync('docker',args,{input,encoding:'utf8',timeout:45_000,maxBuffer:3*1024*1024});
  const log=(r.stdout||'')+(r.stderr||'');await writeFile(path.join(folder,'debugger.log'),log);
  assert.equal(r.status,0,r.error?.message||log.slice(-1000)||`Process ${name} exited ${r.status}`);
  const error=log.match(/Error: Execution error:[^\n]*/)?.[0]||null;
  const completed=/execution (?:complete|finished)/i.test(log);
  return {folder,log,error,completed,processExit:r.status};
}
for(const patched of [false,true])for(const v of prior.results){
  const name=(patched?'candidate-':'original-')+v.name;
  const input=['en','1',v.suffix?'0x'+v.suffix:'""',v.midstate?'0x'+v.midstate:'""',String(v.totalBytes),'run','stack','quit',''].join('\n');
  const r=await execute(name,patched,'/contracts/diagnostics/partial-hash-probe.ct',input);
  assert(!r.error&&r.completed,name+' did not complete');
  const section=r.log.split('Main stack (top to bottom):').at(-1)?.split('Alt stack')[0];
  const actual=section?.match(/\[0\] 0x([0-9a-f]{64})/)?.[1];assert(actual,name+' missing digest');
  assert.equal(actual,patched?v.expectedSHA256:v.debuggerResult,name+' unexpected digest');
  const artifact=JSON.parse(await readFile(path.join(r.folder,'partial-hash-probe.json')));assert.equal(artifact.lock.hex,'bb');
  const result={name,kind:'single-opcode debugger execution',patched,expectedHash:v.expectedSHA256,actualHash:actual,hashConforms:actual===v.expectedSHA256,compiledBytecodeUnchanged:true};
  results.push(result);console.log(JSON.stringify(result));
}
if(manifest.bin2numPatch)for(const patched of [false,true])for(const raw of ['','80','0100000000000000','0200000000000000','81','8000','0180','ff00','ffffffffffffff7f']){
  const name=(patched?'candidate-':'original-')+'bin2num-'+(raw||'empty');
  const r=await execute(name,patched,'/contracts/diagnostics/bin2num-probe.ct',['en','1',raw?'0x'+raw:'""','run','stack','quit',''].join('\n'));
  assert(!r.error&&r.completed,name+' did not complete');
  const section=r.log.split('Main stack (top to bottom):').at(-1)?.split('Alt stack')[0];
  const actual=section?.match(/\[0\] 0x([0-9a-f]*)/)?.[1];assert.notEqual(actual,undefined);
  const expected=tbc.crypto.BN.fromScriptNumBuffer(Buffer.from(raw,'hex')).toScriptNumBuffer().toString('hex');
  const artifact=JSON.parse(await readFile(path.join(r.folder,'bin2num-probe.json')));assert.equal(artifact.lock.hex,'81');
  if(patched)assert.equal(actual,expected,name+' numerical conversion still wrong');
  const result={name,kind:'BIN2NUM single-opcode debugger execution',patched,raw,expected,actual,conforms:actual===expected};results.push(result);console.log(JSON.stringify(result));
}
const cases=[['increment-1-to-2',true],['jump-1-to-4',false],['forged-parent-state',false],['false-current-output-description',false]];
for(const [name,expected] of cases){
  const fixture=JSON.parse(await readFile(path.join(baseFixtures,name+'.fixture.json')));
  assert.equal(fixture.pretx.length,17);assert.equal(fixture.ctx.length,12);
  // CLI all-functions appends prompt groups literally, instead of reversing groups.
  // Supply the official raw ABI stack (later function's params first) and assert
  // every initial byte below. This is an explicit transport workaround, NOT a
  // fix to that CLI prompt-order bug or a change to either contract function.
  const rawStack=[...fixture.ctx,...fixture.pretx];
  const input=['en','',...rawStack.map(h=>h?'0x'+h:'""'),'stack','settxfile /output/context.txt','showtx','run','list','bytecode 1','stack','quit',''].join('\n');
  const r=await execute('candidate-counter-'+name,true,'/contracts/official/boilerplate-counter.ct',input,true,fixture.context);
  assert.match(r.log,/Transaction data loaded/);assert.match(r.log,/29 parameter\(s\) pushed to main stack/);
  const initial=r.log.split('Main stack (top to bottom):')[1]?.split('Alt stack')[0];assert(initial);
  const observedStack=[...initial.matchAll(/\[(\d+)\] 0x([0-9a-f]*)/g)].sort((a,b)=>Number(a[1])-Number(b[1])).map(m=>m[2]);
  assert.deepEqual(observedStack,rawStack,'CLI parsing changed actual ABI stack bytes');
  const artifact=JSON.parse(await readFile(path.join(r.folder,'boilerplate-counter.json')));
  assert.equal(hash(Buffer.from(artifact.lock.hex,'hex')),'e90c6d8131e89b136c31bb757de9331573dae31633cdecd18a6e3b9c33bd4de9');
  const observedLine=r.log.match(/=>\s+(\d+)\s*\|/)?.[1]||null;
  const observedPC=r.log.match(/=>\s*\[?(\d+)\]?\s*[:|].*OP_/)?.[1]||null;
  const result={name,kind:'all-public-functions debugger execution',patched:true,expectedAccepted:expected,actualAccepted:r.completed&&!r.error,executionError:r.error,sourceLine:observedLine,pc:observedPC,compiledBytecodeUnchanged:true,sourceUnmodified:true,initialStackMatchesCanonicalABI:true,cliGroupOrderWorkaround:true};
  if(expected) {
    const finalMain=r.log.split('Main stack (top to bottom):').at(-1)?.split('Alt stack')[0];
    assert(finalMain);
    assert.deepEqual([...finalMain.matchAll(/\[(\d+)\] 0x([0-9a-f]*)/g)].map(m=>m[2]),['01'],'Successful full execution must leave exactly true on main stack');
  }
  const rejectionPC={'jump-1-to-4':245,'forged-parent-state':104,'false-current-output-description':272}[name];
  result.matchesExpectation=result.actualAccepted===expected&&(expected||(/OP_VERIFY failed/.test(r.error||'')&&Number(observedPC)===rejectionPC));
  results.push(result);console.log(JSON.stringify(result));
  await writeFile(path.join(out,'runtime-results.partial.json'),JSON.stringify({results},null,2)+'\n');
  assert(result.matchesExpectation,'Counter mismatch: '+name+'; inspect '+r.folder);
}
assert.equal(hash(await readFile(original)),manifest.originalSHA256);
assert.equal(hash(await readFile(candidate)),manifest.patchedSHA256);
const sdkArtifact=path.join(out,'candidate-counter-increment-1-to-2/boilerplate-counter.json');
const sdkRun=spawnSync(process.execPath,[path.join(lab,'scripts/verify-official-counter.mjs'),sdkArtifact],{encoding:'utf8',timeout:15_000,maxBuffer:1024*1024});
await writeFile(path.join(out,'fresh-sdk-comparison.log'),(sdkRun.stdout||'')+(sdkRun.stderr||''));
assert.equal(sdkRun.status,0,sdkRun.stderr);
const sdk=JSON.parse(await readFile(path.join(path.dirname(sdkArtifact),'vm-results.json')));
assert.equal(sdk.results.length,4);assert(sdk.results.every(r=>r.matchesExpectation&&r.flags===870366));
const summary={executedAt:new Date().toISOString(),scope:'LOCAL experimental binary, actual offline debugger; synthetic unsigned fixtures, NOT node/network validation',manifest:path.relative(lab,manifestPath),candidateSHA256:manifest.patchedSHA256,originalUnchanged:true,limits:{cpus:1,memory:'128m',network:'none',containers:'sequential --rm'},results,originalOpcodeConforms:results.filter(r=>r.kind==='single-opcode debugger execution'&&!r.patched&&r.hashConforms).length,candidateOpcodeConforms:results.filter(r=>r.kind==='single-opcode debugger execution'&&r.patched&&r.hashConforms).length,counterMatches:results.filter(r=>r.kind==='all-public-functions debugger execution'&&r.matchesExpectation).length,installed:false,limitations:manifest.limitations};
await writeFile(path.join(out,'runtime-results.json'),JSON.stringify(summary,null,2)+'\n');
console.log('Runtime evidence: '+path.relative(lab,out));
