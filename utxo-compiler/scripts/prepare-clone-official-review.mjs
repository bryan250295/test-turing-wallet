#!/usr/bin/env node
// Allowlisted, local-only package preparation from saved positive controls.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const lab=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
if(process.argv.includes('--help')){console.log('Usage: node utxo-compiler/scripts/prepare-clone-official-review.mjs\nPrepare 10-file allowlisted ZIP from two unchanged positive fixtures and saved traces. Local filesystem/checksums/zip only. No Docker, compiler, VM, network, messaging, patched binaries or real wallet data.');process.exit(0);}
assert.equal(process.argv.length,2);
const sha=b=>createHash('sha256').update(b).digest('hex');
const diagnosisBytes=await readFile(path.join(lab,'evidence/2026-12-19-clone-runtime-controls.json')),diagnosis=JSON.parse(diagnosisBytes);
const tracesBytes=await readFile(path.join(lab,diagnosis.traceEvidence));assert.equal(sha(tracesBytes),diagnosis.traceEvidenceSHA256);
const traces=JSON.parse(tracesBytes),source=await readFile(path.join(lab,'contracts/official/clone.ct'));
assert.equal(sha(source),diagnosis.sourceSHA256);
assert.equal(sha(await readFile(path.join(lab,'.cache/utxo_compiler-v1.0.0/bin/utxo_compiler'))),diagnosis.binarySHA256);
const require=createRequire(new URL('../../backend/package.json',import.meta.url)),tbc=require('tbc-lib-js');
assert.equal(require('tbc-lib-js/package.json').version,'1.0.31');
const output=path.join(lab,'output/clone-official-review',new Date().toISOString().replace(/[:.]/g,'-'));await mkdir(output,{recursive:true});
const files=new Map([['README.md',await readFile(path.join(lab,'CLONE-OFFICIAL-REVIEW.md'))],['clone.ct',source],['diagnosis.json',diagnosisBytes]]);
const checks=['source, release binary and saved trace identities'];
const prior=path.join(lab,'output/clone-debugger/2026-12-18T10-36-53-559Z');
for(const [name,steps] of [['full-program-positive',96],['unsplit-positive-control',247]]){
 const fBytes=await readFile(path.join(prior,name,'fixture.json')),f=JSON.parse(fBytes);
 const r=traces.results.find(r=>r.name===name);assert(r&&r.sdkAccepted&&r.programUnchanged);assert.equal(sha(fBytes),r.fixtureSHA256);
 const parent=new tbc.Transaction(f.parentHex),current=new tbc.Transaction(f.currentHex);
 assert.equal(parent.outputs.length,1);assert.equal(current.outputs.length,1);
 for(const tx of [parent,current]){assert.equal(sha(tx.outputs[0].script.toBuffer()),diagnosis.codeSHA256);assert.equal(tx.outputs[0].satoshis,10000);}
 const raw=[...f.ctx,...f.pre];assert.equal(raw.length,29);assert(raw.every(h=>typeof h==='string'&&/^(?:[a-f0-9]{2})*$/.test(h)));
 assert.deepEqual(raw,r.sdkSnapshots[0].main);assert.deepEqual(raw,r.debuggerSnapshots[0].main);
 const context=await readFile(path.join(prior,name,'context.txt'));assert.equal(sha(context),r.contextSHA256);
 const commands=['en','',...raw.map(h=>h?'0x'+h:'""'),'settxfile context.txt','bytecode 1','stack'];
 for(let i=0;i<steps;i++)commands.push('step','bytecode 1','stack');commands.push('quit','');
 assert.deepEqual(commands.slice(2,31).map(h=>h==='""'?'':h.slice(2)),raw);
 const interesting=name==='full-program-positive'?[68,69,95]:[246,247];
 const observed={name,historicalExecutionDate:'2026-12-19',newPackageNotIndependentlyExecuted:true,synthetic:true,newAndOldProgramIdentical:true,amountRaw:10000,
  sdkAccepted:r.sdkAccepted,debuggerErrors:r.debuggerErrors,
  sdkSnapshots:r.sdkSnapshots.filter(s=>interesting.includes(s.cursorPC)),
  debuggerSnapshots:interesting.map(pc=>r.debuggerSnapshots.find(s=>s.cursorPC===pc)).filter(Boolean),
  expectedReview:'Compare original simulator behavior with these saved observations; this is not a node or repaired-tool verdict.'};
 files.set(name+'/context.txt',context);files.set(name+'/stdin.txt',Buffer.from(commands.join('\n')));files.set(name+'/observed.json',Buffer.from(JSON.stringify(observed,null,2)+'\n'));
}
checks.push('both fixtures keep original program and 10000 raw-unit value','29-field CLI transcripts and contexts match saved positive controls');
assert.equal(files.size,9);
files.set('SHA256SUMS',Buffer.from([...files].map(([name,bytes])=>sha(bytes)+'  '+name).join('\n')+'\n'));
for(const [name,bytes] of files){assert(!name.includes('..')&&!path.isAbsolute(name));await mkdir(path.dirname(path.join(output,name)),{recursive:true});await writeFile(path.join(output,name),bytes);}
for(const [name,bytes] of files)assert.deepEqual(await readFile(path.join(output,name)),bytes);
checks.push('all nine payload checksums and ten written allowlisted files');
const archive=path.join(output,'clone-original-debugger-review.zip');
const zipped=spawnSync('/usr/bin/zip',['-q',archive,...files.keys()],{cwd:output,encoding:'utf8',timeout:15000});assert.equal(zipped.status,0,zipped.stderr);
const listed=spawnSync('/usr/bin/unzip',['-Z1',archive],{encoding:'utf8',timeout:15000});assert.equal(listed.status,0);assert.deepEqual(listed.stdout.trim().split('\n').sort(),[...files.keys()].sort());
for(const [name,bytes] of files){const extracted=spawnSync('/usr/bin/unzip',['-p',archive,name],{timeout:15000,maxBuffer:1024*1024});assert.equal(extracted.status,0);assert.deepEqual(extracted.stdout,bytes);}
checks.push('ZIP exact allowlist and extracted bytes, without whole-repository inclusion');
const archiveBytes=await readFile(archive),summary={preparedOn:'2026-12-19',preparedAt:new Date().toISOString(),evidenceType:'local packaging and content verification; no new compiler or VM execution',
 sourceEvidence:'evidence/2026-12-19-clone-runtime-controls.json',sourceEvidenceSHA256:sha(diagnosisBytes),archive:path.relative(lab,archive),archiveSHA256:sha(archiveBytes),archiveBytes:archiveBytes.length,
 files:[...files].map(([name,bytes])=>({name,bytes:bytes.length,sha256:sha(bytes)})),checks,checkGroupsPassed:checks.length,checkGroupsTotal:5,
 transmitted:false,newRuntimeExecution:false,limits:['Original binary not included; recipient obtains and verifies official Linux release.','Only two unchanged synthetic positive fixtures, no adversarial script variants.','Package generated from saved traces; packaged stdin not independently executed this turn.','No private keys, signatures, real wallet data, experimental patch or unrelated repository files selected.','No Docker, compiler, VM, network calls, external messages, project startup, migration or broadcast.']};
assert.equal(checks.length,5);
await writeFile(path.join(lab,'evidence/2026-12-19-clone-official-review.json'),JSON.stringify(summary,null,2)+'\n');
console.log(JSON.stringify({archive,archiveSHA256:summary.archiveSHA256,archiveBytes:archiveBytes.length,files:files.size,checkGroups:'5/5 packaging only',transmitted:false,newRuntimeExecution:false},null,2));
