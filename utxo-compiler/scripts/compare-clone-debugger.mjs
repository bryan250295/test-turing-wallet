#!/usr/bin/env node
// Original release debugger only; no experimental binary mount or source changes.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const lab=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
if(process.argv.length===3&&process.argv[2]==='--help'){
  console.log('Usage: node utxo-compiler/scripts/compare-clone-debugger.mjs\nCompare five synthetic cases in SDK and ORIGINAL official release debugger. Existing pinned image only; sequential --rm no-network 1 CPU/128 MiB containers. Debug mode recompiles unchanged source; compare resulting bytecode identity. No patched binary, node, wallet, signing, broadcast, Compose or migration. CLI raw-group workaround is checked byte-for-byte, not a source change.');process.exit(0);
}
assert.equal(process.argv.length,2);assert(!lab.includes(','));
const require=createRequire(new URL('../../backend/package.json',import.meta.url));
assert.equal(require('tbc-lib-js/package.json').version,'1.0.31');
const tbc=require('tbc-lib-js'),sha=b=>createHash('sha256').update(b).digest('hex');
const sourceSHA='d209c57bd3ec942808d7938333fc572ba498bec611636a603075ac7c44df5233';
const binarySHA='30fd6514acb78ba944a9475865658b5796330942afcb97202c7b7d510ff2221c';
const codeSHA='edefd1d40eb26b5b2681cd4dcab8ede08ff95e3c581777cc260df4ba883c8a2c';
const sourcePath=path.join(lab,'contracts/official/clone.ct');
assert.equal(sha(await readFile(sourcePath)),sourceSHA);
assert.equal(sha(await readFile(path.join(lab,'.cache/utxo_compiler-v1.0.0/bin/utxo_compiler'))),binarySHA);
const artifact=JSON.parse(await readFile(path.join(lab,'output/official-clone/2026-12-18T09-39-38-659Z/clone.json'),'utf8'));
const code=Buffer.from(artifact.lock.hex,'hex');assert.equal(sha(code),codeSHA);
const original=tbc.Script.fromBuffer(code);
const oldDirectory=path.join(lab,'output/clone-vm/2026-12-18T10-02-29-110Z');
const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;};
const hash=b=>Buffer.from(sha(b),'hex');
const inputRecord=i=>Buffer.concat([Buffer.from(i.prevTxId).reverse(),u32(i.outputIndex),u32(i.sequenceNumber)]);
async function fixture(name,unsplit=false){
  const bytes=await readFile(path.join(oldDirectory,name+'.fixture.json'));const f=JSON.parse(bytes);
  if(unsplit){
    const parent=new tbc.Transaction(f.parentHex),tx=new tbc.Transaction(f.currentHex);
    for(const [fields,base,transaction] of [[f.pre,5,parent],[f.ctx,0,tx]])for(let i=0;i<transaction.outputs.length;i++){
      const j=base+i*4,script=transaction.outputs[i].script.toBuffer();
      fields[j+1]=script.toString('hex');fields[j+2]='';fields[j+3]=new tbc.crypto.BN(script.length).toScriptNumBuffer().toString('hex');
      assert.equal(sha(Buffer.from(fields[j+1],'hex')),sha(script));
    }
    f.partialOffset=0;
  }
  return {f,fixtureSource:name,fixtureSHA256:sha(bytes),descriptionTransformedToUnsplit:unsplit};
}
const inputs=[
  {name:'full-program-positive',goalAccepted:true,...await fixture('same-value-same-script-vout-0')},
  {name:'split-192-modified-suffix',goalAccepted:false,...await fixture('alternate-partition-changed-executable-suffix')},
  {name:'unsplit-positive-control',goalAccepted:true,...await fixture('same-value-same-script-vout-0',true)},
  {name:'unsplit-modified-suffix',goalAccepted:false,...await fixture('unsplit-description-changed-executable-suffix')},
  {name:'unsplit-wrong-value-control',goalAccepted:false,...await fixture('different-value',true)},
];
const inspected=spawnSync('docker',['image','inspect','learningmaterials-utxo-compiler:1.0.0','--format','{{.Id}}'],{encoding:'utf8',timeout:15000});
assert.equal(inspected.status,0,inspected.stderr||inspected.error?.message);const imageID=inspected.stdout.trim();assert.match(imageID,/^sha256:[0-9a-f]{64}$/);
const output=path.join(lab,'output/clone-debugger',new Date().toISOString().replace(/[:.]/g,'-'));await mkdir(output,{recursive:true});
const sandbox=['run','--rm','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--cpus','1','--memory','128m','--pids-limit','32'];
const identity=spawnSync('docker',[...sandbox,'--entrypoint','/usr/bin/sha256sum',imageID,'/opt/utxo-compiler/bin/utxo_compiler'],{encoding:'utf8',timeout:45000});
await writeFile(path.join(output,'compiler-identity.log'),(identity.stdout||'')+(identity.stderr||''));
assert.equal(identity.status,0);assert.equal(identity.stdout.trim().split(/\s+/)[0],binarySHA);
function canonicalPush(script,b){if(!b.length)script.add(tbc.Opcode.OP_0);else if(b.length===1&&b[0]>=1&&b[0]<=16)script.add(tbc.Opcode.OP_1+b[0]-1);else script.add(b);}
function readStack(section){assert(section,'Missing debugger stack section');return [...section.split('Alt stack')[0].matchAll(/\[(\d+)\] 0x([0-9a-f]*)/g)].sort((a,b)=>Number(a[1])-Number(b[1])).map(m=>m[2]);}
const results=[];
for(const item of inputs){
  const directory=path.join(output,item.name);await mkdir(directory);
  const {f}=item,tx=new tbc.Transaction(f.currentHex),parent=new tbc.Transaction(f.parentHex);
  assert.deepEqual(parent.outputs[0].script.toBuffer(),code);
  const raw=[...f.ctx,...f.pre];assert.equal(raw.length,29);
  const unlock=new tbc.Script();raw.forEach(h=>canonicalPush(unlock,Buffer.from(h,'hex')));tx.inputs[0].setScript(unlock);
  const vm=new tbc.Script.Interpreter(),eq=[];
  vm.stepListener=s=>{if(vm.script.toHex()===original.toHex()&&s.fExec&&s.opcode.toNumber()===tbc.Opcode.OP_EQUALVERIFY)eq.push(s.pc);};
  const sdkAccepted=vm.verify(unlock,original,tx,0,tbc.Script.Interpreter.DEFAULT_FLAGS,new tbc.crypto.BN(10000));
  const context={version:u32(tx.version),locktime:u32(tx.nLockTime),inputCount:u32(tx.inputs.length),outputCount:u32(tx.outputs.length),inputsHash:hash(Buffer.concat(tx.inputs.map(inputRecord))),unlockingInput:inputRecord(tx.inputs[0]),outputsHash:tx.newTxHeader().toBuffer().subarray(80)};
  const contextText=Object.entries(context).map(([key,value])=>key+': 0x'+value.toString('hex')).join('\n')+'\n';
  await writeFile(path.join(directory,'context.txt'),contextText);
  // Existing CLI appends all-function prompt groups literally. Feed the raw ABI
  // stack explicitly and verify every initial byte before interpreting results.
  const stdin=['en','',...raw.map(h=>h?'0x'+h:'""'),'stack','settxfile /output/context.txt','showtx','run','list','bytecode 1','stack','quit',''].join('\n');
  const run=spawnSync('docker',[...sandbox,'-i','--user',`${process.getuid()}:${process.getgid()}`,'--mount',`type=bind,source=${path.join(lab,'contracts/official')},target=/contracts,readonly`,'--mount',`type=bind,source=${directory},target=/output`,'--workdir','/output',imageID,'/contracts/clone.ct','--debug','--asa'],{input:stdin,encoding:'utf8',timeout:45000,maxBuffer:4*1024*1024});
  const log=((run.stdout||'')+(run.stderr||'')).replace(/\x1b\[[0-9;]*m/g,'');await writeFile(path.join(directory,'debugger.log'),log);
  await writeFile(path.join(directory,'fixture.json'),JSON.stringify({...f,syntheticUnsigned:true},null,2)+'\n');
  assert.equal(run.status,0,run.error?.message||log.slice(-1200));assert.match(log,/Transaction data loaded/);assert.match(log,/29 parameter\(s\) pushed to main stack/);
  const sections=log.split('Main stack (top to bottom):');assert(sections.length>=3);assert.deepEqual(readStack(sections[1]),raw,'CLI transport did not preserve ABI bytes');
  const fresh=JSON.parse(await readFile(path.join(directory,'clone.json'),'utf8'));assert.equal(sha(Buffer.from(fresh.lock.hex,'hex')),codeSHA,'Debug compilation changed lock');
  const executionError=log.match(/Error: Execution error:[^\n]*/)?.[0]??null;
  const completed=/execution (?:complete|finished)/i.test(log);
  const finalMain=readStack(sections.at(-1)),debuggerTrue=completed&&!executionError&&finalMain.length===1&&finalMain[0]==='01';
  const pc=log.match(/=>\s*\[?(\d+)\]?\s*[:|].*OP_/)?.[1]??null;
  const sdkMain=vm.stack.slice().map(b=>b.toString('hex'));
  const result={name:item.name,fixtureSource:item.fixtureSource,fixtureSHA256:item.fixtureSHA256,descriptionTransformedToUnsplit:item.descriptionTransformedToUnsplit,goalAccepted:item.goalAccepted,partialOffset:f.partialOffset,sdk:{accepted:sdkAccepted,error:vm.errstr||null,pc:vm.pc-1,equalityChecks:eq,finalMain:sdkMain},originalDebugger:{processExit:run.status,contextLoaded:true,initialStackMatchesABI:true,cliGroupTransportWorkaround:true,bytecodeUnchanged:true,completed,executionError,pc:pc===null?null:Number(pc),cursorPC:Number(log.match(/current PC = (\d+)/)?.[1]),finalMain,assertionPathCompleted:completed&&!executionError,completedWithSingleTrue:debuggerTrue},finalMainMatchesSDK:JSON.stringify(finalMain)===JSON.stringify(sdkMain),equivalentValidationNotEstablished:true,scope:'Completion, stack shape and SDK verify verdict are separate observations; neither debugger completion nor process exit establishes node acceptance.'};
  results.push(result);console.log(JSON.stringify(result));
  await writeFile(path.join(output,'results.partial.json'),JSON.stringify({imageID,results},null,2)+'\n');
}
assert.equal(sha(await readFile(sourcePath)),sourceSHA);
const summary={executedAt:new Date().toISOString(),sourceSHA256:sourceSHA,compilerSHA256:binarySHA,codeSHA256:codeSHA,imageID,originalReleaseUnchanged:true,experimentalBinaryUsed:false,comparisonCases:results.length,sdk:'tbc-lib-js 1.0.31',sdkFlags:tbc.Script.Interpreter.DEFAULT_FLAGS,results,scope:'Five local SDK replays and five original debugger sessions; debug mode recompiles unchanged source in each session and code identity is verified. Six sequential disposable restricted containers including binary identity. Not a repaired tool, official node, network test, security audit or new unique additions to the prior 14-case matrix. No patched binary, wallet, signing, API, deployment, broadcast, Compose or migration.'};
await writeFile(path.join(output,'results.json'),JSON.stringify(summary,null,2)+'\n');
console.log('Comparison evidence: '+output);
if(results.some(r=>r.sdk.accepted!==r.goalAccepted||r.originalDebugger.completedWithSingleTrue!==r.goalAccepted))process.exitCode=1;
