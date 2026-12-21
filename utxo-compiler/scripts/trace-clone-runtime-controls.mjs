#!/usr/bin/env node
// Functional compatibility diagnosis on unchanged positive fixtures only.
// No changed candidate script, binary patch, repair, node or broadcast.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const lab=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
if(process.argv.includes('--help')){console.log('Usage: node utxo-compiler/scripts/trace-clone-runtime-controls.mjs\nTwo unchanged positive fixtures; original debugger single steps versus local SDK. Existing pinned image, sequential no-network 1 CPU/128 MiB containers. Not a repair, modified contract, security test or node acceptance.');process.exit(0);}
assert.equal(process.argv.length,2);
const sha=b=>createHash('sha256').update(b).digest('hex');
const binarySHA='30fd6514acb78ba944a9475865658b5796330942afcb97202c7b7d510ff2221c';
const sourceSHA='d209c57bd3ec942808d7938333fc572ba498bec611636a603075ac7c44df5233';
const codeSHA='edefd1d40eb26b5b2681cd4dcab8ede08ff95e3c581777cc260df4ba883c8a2c';
assert.equal(sha(await readFile(path.join(lab,'contracts/official/clone.ct'))),sourceSHA);
assert.equal(sha(await readFile(path.join(lab,'.cache/utxo_compiler-v1.0.0/bin/utxo_compiler'))),binarySHA);
const require=createRequire(new URL('../../backend/package.json',import.meta.url));
assert.equal(require('tbc-lib-js/package.json').version,'1.0.31');
const tbc=require('tbc-lib-js'),artifact=JSON.parse(await readFile(path.join(lab,'output/official-clone/2026-12-18T09-39-38-659Z/clone.json'),'utf8'));
const code=Buffer.from(artifact.lock.hex,'hex');assert.equal(sha(code),codeSHA);
const inspected=spawnSync('docker',['image','inspect','learningmaterials-utxo-compiler:1.0.0','--format','{{.Id}}'],{encoding:'utf8',timeout:15000});
assert.equal(inspected.status,0,inspected.stderr);const imageID=inspected.stdout.trim();
assert.equal(imageID,'sha256:7829a57bb41b544e48275076de66d447e79be6cb16213f424cf71d3f9cb12d1c');
const output=path.join(lab,'output/clone-runtime-controls',new Date().toISOString().replace(/[:.]/g,'-'));await mkdir(output,{recursive:true});
const prior=path.join(lab,'output/clone-debugger/2026-12-18T10-36-53-559Z');
const results=[];
for(const [name,steps] of [['full-program-positive',96],['unsplit-positive-control',247]]){
 const directory=path.join(output,name);await mkdir(directory);
 const fixtureBytes=await readFile(path.join(prior,name,'fixture.json')),f=JSON.parse(fixtureBytes);
 const context=await readFile(path.join(prior,name,'context.txt'));await writeFile(path.join(directory,'context.txt'),context);
 const parent=new tbc.Transaction(f.parentHex),tx=new tbc.Transaction(f.currentHex),lock=tbc.Script.fromBuffer(code),unlock=new tbc.Script();
 assert.deepEqual(parent.outputs[0].script.toBuffer(),code);assert.deepEqual(tx.outputs[0].script.toBuffer(),code);
 const raw=[...f.ctx,...f.pre];assert.equal(raw.length,29);
 for(const h of raw){const b=Buffer.from(h,'hex');if(!b.length)unlock.add(tbc.Opcode.OP_0);else if(b.length===1&&b[0]>=1&&b[0]<=16)unlock.add(tbc.Opcode.OP_1+b[0]-1);else unlock.add(b);}
 tx.inputs[0].setScript(unlock);
 const vm=new tbc.Script.Interpreter(),sdkSnapshots=[];
 const snapshot=()=>({main:vm.stack.slice().map(b=>b.toString('hex')),alt:vm.altstack.slice().map(b=>b.toString('hex'))});
 sdkSnapshots.push({cursorPC:0,main:raw,alt:[]});
 vm.stepListener=s=>{if(vm.script===lock)sdkSnapshots.push({cursorPC:s.pc+1,executedPC:s.pc,active:s.fExec,opcode:lock.chunks[s.pc].buf?'PUSH_DATA':tbc.Opcode.reverseMap[s.opcode.toNumber()],...snapshot()});};
 assert(vm.verify(unlock,lock,tx,0,tbc.Script.Interpreter.DEFAULT_FLAGS,new tbc.crypto.BN(10000)),vm.errstr);
 const commands=['en','',...raw.map(h=>h?'0x'+h:'""'),'settxfile /output/context.txt','bytecode 1','stack'];
 for(let i=0;i<steps;i++)commands.push('step','bytecode 1','stack');commands.push('quit','');
 const run=spawnSync('docker',['run','--rm','-i','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--cpus','1','--memory','128m','--pids-limit','32','--user',`${process.getuid()}:${process.getgid()}`,'--mount',`type=bind,source=${path.join(lab,'contracts/official')},target=/contracts,readonly`,'--mount',`type=bind,source=${directory},target=/output`,'--workdir','/output',imageID,'/contracts/clone.ct','--debug','--asa'],{input:commands.join('\n'),encoding:'utf8',timeout:60000,maxBuffer:16*1024*1024});
 const log=((run.stdout||'')+(run.stderr||'')).replace(/\x1b\[[0-9;]*m/g,'');await writeFile(path.join(directory,'debugger.log'),log);
 assert.equal(run.status,0,run.error?.message||log.slice(-1000));assert.match(log,/Transaction data loaded/);
 const fresh=JSON.parse(await readFile(path.join(directory,'clone.json'),'utf8'));assert.equal(sha(Buffer.from(fresh.lock.hex,'hex')),codeSHA);
 const parseStack=text=>[...text.matchAll(/\[(\d+)\] 0x([0-9a-f]*)/g)].sort((a,b)=>Number(a[1])-Number(b[1])).map(m=>m[2]);
 const debuggerSnapshots=log.split('Bytecode list').slice(1).map(section=>{
  const cursorPC=Number(section.match(/current PC = (\d+)/)?.[1]);
  const main=section.split('Main stack (top to bottom):')[1]?.split('Alt stack')[0];
  const alt=section.split('Alt stack (top to bottom):')[1]?.split('(apc-debug)')[0];
  assert(main!==undefined&&alt!==undefined,'Missing single-step stack');return {cursorPC,main:parseStack(main),alt:parseStack(alt)};
 });
 assert.deepEqual(debuggerSnapshots[0],{cursorPC:0,main:raw,alt:[]});
 const result={name,fixtureSHA256:sha(fixtureBytes),contextSHA256:sha(context),stepsRequested:steps,sdkAccepted:true,sdkFinal:snapshot(),sdkSnapshots,debuggerSnapshots,debuggerErrors:[...log.matchAll(/Error: Execution error:[^\n]*/g)].map(m=>m[0]),logSHA256:sha(Buffer.from(log)),programUnchanged:true};
 results.push(result);await writeFile(path.join(output,'traces.partial.json'),JSON.stringify({imageID,results},null,2)+'\n');
 console.log(JSON.stringify({name,sdkSnapshots:sdkSnapshots.length,debuggerSnapshots:debuggerSnapshots.length,firstCursor:debuggerSnapshots[0].cursorPC,lastCursor:debuggerSnapshots.at(-1).cursorPC,errors:result.debuggerErrors}));
}
const summary={recordedOn:'2026-12-19',executedAt:new Date().toISOString(),sourceSHA256:sourceSHA,binarySHA256:binarySHA,codeSHA256:codeSHA,imageID,results,scope:'Two single-step original debugger sessions and two SDK positive replays. Functional compatibility only. No changed scripts, experimental binary, whole project, Compose, migration, API, node, signing, deployment or broadcast.'};
await writeFile(path.join(output,'traces.json'),JSON.stringify(summary,null,2)+'\n');console.log('Saved positive-control traces: '+output);
