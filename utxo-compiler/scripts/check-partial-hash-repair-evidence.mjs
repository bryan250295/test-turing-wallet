#!/usr/bin/env node
// Validate SAVED actual runtime evidence, not a new debugger run.
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
assert.equal(process.argv.length,3,'Usage: node check-partial-hash-repair-evidence.mjs <runtime-results.json>');
const lab=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const file=path.resolve(process.argv[2]);assert(file.startsWith(path.join(lab,'output/partial-hash-repair/')));
const read=async p=>JSON.parse(await readFile(p));
const hash=b=>createHash('sha256').update(b).digest('hex');
const result=await read(file),runtime=path.dirname(file),manifest=await read(path.join(lab,result.manifest));
assert.equal(result.results.length,28);assert.equal(result.counterMatches,4);
assert.equal(result.originalOpcodeConforms,1);assert.equal(result.candidateOpcodeConforms,3);
assert.equal(hash(await readFile(path.join(lab,manifest.candidate))),manifest.patchedSHA256);
assert.equal(hash(await readFile(path.join(lab,'.cache/utxo_compiler-v1.0.0/bin/utxo_compiler'))),manifest.originalSHA256);
assert.equal(manifest.originalSHA256,'30fd6514acb78ba944a9475865658b5796330942afcb97202c7b7d510ff2221c');
assert.equal(hash(await readFile(path.join(lab,'repairs/partial-hash-v1/resume-sha256.c'))),manifest.sourceSHA256);
const native=await read(path.join(path.dirname(path.join(lab,result.manifest)),'native-results.json'));
const numeric=await read(path.join(path.dirname(path.join(lab,result.manifest)),'native-bin2num-results.json'));
assert.equal(native.passed,68);assert(native.vectors.every(v=>v.actual===v.expected));
assert.equal(numeric.passed,18);assert(numeric.tests.every(v=>v.actual===v.expected));
const numericOriginal=result.results.filter(v=>v.kind.startsWith('BIN2NUM')&&!v.patched);
const numericPatched=result.results.filter(v=>v.kind.startsWith('BIN2NUM')&&v.patched);
assert.equal(numericOriginal.length,9);assert.equal(numericOriginal.filter(v=>v.conforms).length,1);
assert.equal(numericPatched.length,9);assert(numericPatched.every(v=>v.conforms));
for(const r of result.results.filter(v=>v.kind==='all-public-functions debugger execution')){
  const folder=path.join(runtime,'candidate-counter-'+r.name);
  const log=await readFile(path.join(folder,'debugger.log'),'utf8');
  assert(r.initialStackMatchesCanonicalABI&&r.cliGroupOrderWorkaround&&r.sourceUnmodified&&r.compiledBytecodeUnchanged&&r.matchesExpectation);
  const artifact=await read(path.join(folder,'boilerplate-counter.json'));
  assert.equal(hash(Buffer.from(artifact.lock.hex,'hex')),'e90c6d8131e89b136c31bb757de9331573dae31633cdecd18a6e3b9c33bd4de9');
  if(r.expectedAccepted){
    assert(!r.executionError&&r.actualAccepted);assert.match(log,/Program execution finished/);
    const main=log.split('Main stack (top to bottom):').at(-1)?.split('Alt stack')[0];
    assert.deepEqual([...main.matchAll(/\[(\d+)\] 0x([0-9a-f]*)/g)].map(m=>m[2]),['01']);
  }else{
    assert(!r.actualAccepted);assert.match(r.executionError,/OP_VERIFY failed/);
    assert.equal(Number(r.pc),{'jump-1-to-4':245,'forged-parent-state':104,'false-current-output-description':272}[r.name]);
  }
}
const sdk=await read(path.join(runtime,'candidate-counter-increment-1-to-2/vm-results.json'));
assert.equal(sdk.results.length,4);assert(sdk.results.every(v=>v.matchesExpectation&&v.flags===870366));
assert.equal(hash(await readFile(path.join(lab,'contracts/official/boilerplate-counter.ct'))),'cbb4ea81732128ede3e19542b8e54d6fe5a6d9de39b2fa8cff44d7b35e33cfc9');
const summary={verifiedAt:new Date().toISOString(),status:'LOCAL EXPERIMENTAL REPAIR verified for the listed cases; not official, installed or production-ready',runtimeEvidence:path.relative(lab,file),originalBinaryUnchanged:true,officialContractUnchanged:true,candidateSHA256:manifest.patchedSHA256,nativeHash:'68/68',nativeNumeric:'18/18',liveOriginalHash:'1/3',liveCandidateHash:'3/3',liveOriginalNumeric:'1/9',liveCandidateNumeric:'9/9',liveCounter:'4/4',freshSDKVM:'4/4, flags 870366',liveDebuggerProcesses:28,canonicalABIStackVerified:true,cliPromptOrderBugNotFixed:true,positiveFinalMainStack:['01'],negativeRejectionPCs:[245,104,272],limitations:manifest.limitations};
await writeFile(path.join(runtime,'verified-repair-results.json'),JSON.stringify(summary,null,2)+'\n');
console.log(JSON.stringify(summary,null,2));
