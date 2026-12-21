#!/usr/bin/env node
// Audit saved evidence only: no VM execution, Docker, compiler, API or wallet.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const lab=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const relative='output/clone-debugger/2026-12-18T10-36-53-559Z';
const root=path.join(lab,relative),bytes=await readFile(path.join(root,'results.json'));
const data=JSON.parse(bytes),sha=b=>createHash('sha256').update(b).digest('hex');
assert.equal(data.results.length,5);assert.equal(data.experimentalBinaryUsed,false);
assert.equal(sha(await readFile(path.join(lab,'contracts/official/clone.ct'))),data.sourceSHA256);
assert.equal(sha(await readFile(path.join(lab,'.cache/utxo_compiler-v1.0.0/bin/utxo_compiler'))),data.compilerSHA256);
const expected=[
  ['full-program-positive',true,95,false],
  ['split-192-modified-suffix',true,95,false],
  ['unsplit-positive-control',true,247,true],
  ['unsplit-modified-suffix',true,247,true],
  ['unsplit-wrong-value-control',false,212,false],
];
const observations=[];
for(let i=0;i<expected.length;i++){
  const [name,sdkAccepted,cursorPC,completed]=expected[i],r=data.results[i];assert.equal(r.name,name);
  const logBytes=await readFile(path.join(root,name,'debugger.log')),log=logBytes.toString();
  const artifact=JSON.parse(await readFile(path.join(root,name,'clone.json'),'utf8'));
  assert.equal(sha(Buffer.from(artifact.lock.hex,'hex')),data.codeSHA256);
  assert.equal(r.sdk.accepted,sdkAccepted);assert.equal(r.originalDebugger.processExit,0);
  assert(r.originalDebugger.contextLoaded&&r.originalDebugger.initialStackMatchesABI&&r.originalDebugger.bytecodeUnchanged);
  assert.equal(Number(log.match(/current PC = (\d+)/)?.[1]),cursorPC);
  assert.equal(r.originalDebugger.completed,completed);
  const finalMain=[...log.split('Main stack (top to bottom):').at(-1).split('Alt stack')[0].matchAll(/\[(\d+)\] 0x([0-9a-f]*)/g)].sort((a,b)=>Number(a[1])-Number(b[1])).map(m=>m[2]);
  assert.deepEqual(finalMain,r.originalDebugger.finalMain);
  if(completed){assert(!r.originalDebugger.executionError);assert.deepEqual(finalMain,['01','ffffffffffffff']);assert.deepEqual(r.sdk.finalMain,['01']);}
  else{assert.match(r.originalDebugger.executionError,/OP_VERIFY failed/);assert.equal(r.originalDebugger.pc,cursorPC);}
  observations.push({name,partialOffset:r.partialOffset,goalAccepted:r.goalAccepted,sdkAccepted,
    debugger:{completedWithoutExecutionError:completed,cursorPC,finalMain,
      classification:cursorPC===95?'blocked_at_parent_binding_before_target_checks':completed?'assertion_path_completed_but_final_stack_differs_from_sdk':'rejected_at_candidate_value_check'},
    logSHA256:sha(logBytes)});
}
const summary={recordedOn:'2026-12-18',evidenceType:'automated local simulator comparison and saved-evidence audit',
  executionTimestamp:data.executedAt,sourceSHA256:data.sourceSHA256,compilerSHA256:data.compilerSHA256,codeSHA256:data.codeSHA256,
  imageID:data.imageID,rawEvidence:relative+'/results.json',rawEvidenceSHA256:sha(bytes),
  comparisonCommand:'node utxo-compiler/scripts/compare-clone-debugger.mjs',comparisonExit:1,
  executionCounts:{sdkReplays:5,originalDebuggerSessions:5,restrictedSequentialContainersIncludingIdentity:6,newUniqueCasesAddedToPrior14:0},
  auditCommand:'node utxo-compiler/scripts/audit-clone-debugger-evidence.mjs',auditChecks:5,auditResult:'saved evidence consistent; not a contract pass',
  observations,originalReleaseUnchanged:true,experimentalBinaryUsed:false,
  cliWorkaround:'All-function CLI prompt groups are fed the raw 29-field ABI sequence ctx12 then pre17. Initial debugger stack checked byte-for-byte; source and code unchanged. CLI itself not fixed.',
  interpretation:['The two partial-prefix sessions stop at parent binding PC 95; this is not evidence that target script-identity tampering was rejected.',
    'Both unsplit sessions complete without execution error, including the changed executable suffix, but finish with 01 plus a seven-byte ff item, unlike the SDK single 01 stack.',
    'The wrong-value control rejects at PC 212 in both runtimes.',
    'Raw historical runtimesAgree compares SDK verdict with a single-true-stack predicate, not equivalent runtime consensus; false must not be read as debugger security rejection.',
    'Original debugger terminal cursor 247 and trailing item differ from SDK OP_RETURN stop at PC 245. Exact runtime semantics and node acceptance remain unverified.'],
  limits:['Official debugger is documented as a local BVM simulator, not a node. SDK uses flags 870366 including CLEANSTACK; equivalent debugger policy is not established.',
    'No original source, binary or output program modification; only synthetic candidate-output tamper fixtures.',
    'No whole project, Compose, migration, node, API, wallet, signatures, deployment or broadcast.'],
  sources:['https://docs.utxocompiler.com/boilerplate-contracts/clone','https://docs.utxocompiler.com/how-to-debug-a-contract','https://docs.utxocompiler.com/how-to-deploy-and-call-a-contract']};
await writeFile(path.join(lab,'evidence/2026-12-18-clone-debugger.json'),JSON.stringify(summary,null,2)+'\n');
console.log('5/5 saved comparison cases audited; no new VM execution. Original run exit 1 retained. Summary: evidence/2026-12-18-clone-debugger.json');
