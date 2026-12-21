#!/usr/bin/env node
// Pinned original Clone bytecode; synthetic unsigned transactions only.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const lab=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
if(process.argv.length===3&&process.argv[2]==='--help'){
  console.log('Usage: node utxo-compiler/scripts/verify-official-clone.mjs\nOriginal pinned official Clone artifact in local tbc-lib-js 1.0.31 default flags. Synthetic unsigned version-10 transactions, raw-unit amounts, no fee/network/wallet/signing. Saves new timestamped fixtures/results/traces; never patches source or bytecode. Includes separately labelled adversarial alternate-partition probe. No Docker, compiler rerun, debugger, Compose or migration.');process.exit(0);
}
assert.equal(process.argv.length,2);
const require=createRequire(new URL('../../backend/package.json',import.meta.url));
assert.equal(require('tbc-lib-js/package.json').version,'1.0.31');
const tbc=require('tbc-lib-js'),partial=require('tbc-lib-js/lib/util/partial-sha256');
const sha=b=>createHash('sha256').update(b).digest('hex');
const source=await readFile(path.join(lab,'contracts/official/clone.ct'));
assert.equal(sha(source),'d209c57bd3ec942808d7938333fc572ba498bec611636a603075ac7c44df5233');
const artifactBytes=await readFile(path.join(lab,'output/official-clone/2026-12-18T09-39-38-659Z/clone.json'));
assert.equal(sha(artifactBytes),'e899349461d9767c9e137df13f1cda14738ad86f6db4b95b04d9bdea395d25c0');
const artifact=JSON.parse(artifactBytes),code=Buffer.from(artifact.lock.hex,'hex');
assert.equal(code.length,256);assert.equal(sha(code),'edefd1d40eb26b5b2681cd4dcab8ede08ff95e3c581777cc260df4ba883c8a2c');
const original=tbc.Script.fromBuffer(code),op=tbc.Opcode;
assert.deepEqual(artifact.abi.map(a=>a.name),['getCountFromPreTX','verifyCurrentTX']);
const hash=b=>tbc.crypto.Hash.sha256(b),double=b=>tbc.crypto.Hash.sha256sha256(b);
const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;};
const u64=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(n));return b;};
const inputRecord=i=>Buffer.concat([Buffer.from(i.prevTxId).reverse(),u32(i.outputIndex),u32(i.sequenceNumber)]);
const empty=()=>Buffer.alloc(0);
const originalOffset=code.length; // Entire immutable 256-byte program; no self-state placeholders.
const integrity=[];
function descriptor(out,contractOffset){
  const bytes=out.script.toBuffer();
  const offset=contractOffset??(bytes.length>=64?Math.floor(bytes.length/64)*64:0);
  assert(offset>=0&&offset<=bytes.length&&offset%64===0);
  const prefix=offset?Buffer.from(partial.calculate_partial_hash(bytes.subarray(0,offset)),'hex'):empty();
  const suffix=bytes.subarray(offset),size=new tbc.crypto.BN(bytes.length).toScriptNumBuffer();
  assert.equal(partial.partial_hash(suffix,prefix,size),hash(bytes).toString('hex'),'Descriptor must reconstruct full script hash');
  return [u64(out.satoshis),suffix,prefix,size];
}
function outputs(tx,contractOffset){
  assert(tx.outputs.length<=3);
  return Array.from({length:3},(_,i)=>tx.outputs[i]?descriptor(tx.outputs[i],tx.outputs[i].script.toBuffer().length===256?contractOffset:undefined):[empty(),empty(),empty(),empty()]).flat();
}
function outputDigest(fields){
  const records=[];
  for(let i=0;i<3;i++){
    const [value,suffix,prefix,size]=fields.slice(i*4,i*4+4);
    if(!size.length){assert([value,suffix,prefix].every(x=>!x.length));continue;}
    records.push(Buffer.concat([value,Buffer.from(partial.partial_hash(suffix,prefix,size),'hex')]));
  }
  return hash(Buffer.concat(records));
}
function parents(tx,contractOffset){
  assert(tx.inputs.length<=3);const header=tx.newTxHeader().toBuffer();assert.equal(header.length,112);
  const inputs=Array.from({length:3},(_,i)=>tx.inputs[i]?inputRecord(tx.inputs[i]):empty());
  const fields=[header.subarray(0,16),...inputs,header.subarray(48,80),...outputs(tx,contractOffset)];
  assert.deepEqual(hash(Buffer.concat(inputs)),header.subarray(16,48));
  const rebuilt=Buffer.concat([fields[0],hash(Buffer.concat(fields.slice(1,4))),fields[4],outputDigest(fields.slice(5))]);
  assert.deepEqual(rebuilt,header);assert.deepEqual(double(rebuilt),tx._getHash());
  return fields;
}
function fixture({vout=0,value=10000,script=original,offset=originalOffset}={}){
  const parent=new tbc.Transaction().from({txId:'ab'.repeat(32),outputIndex:0,script:new tbc.Script().add(op.OP_1).toHex(),satoshis:20000});
  parent.version=10;
  for(let i=0;i<vout;i++)parent.addOutput(new tbc.Transaction.Output({script:new tbc.Script().add(op.OP_1),satoshis:1}));
  parent.addOutput(new tbc.Transaction.Output({script:original,satoshis:10000}));
  const tx=new tbc.Transaction().from({txId:parent.id,outputIndex:vout,script:original.toHex(),satoshis:10000});tx.version=10;
  tx.addOutput(new tbc.Transaction.Output({script,satoshis:value}));
  const pre=parents(parent,offset),ctx=outputs(tx,offset);
  assert.equal(pre.length,17);assert.equal(ctx.length,12);
  assert.deepEqual(outputDigest(ctx),tx.newTxHeader().toBuffer().subarray(80));
  assert.deepEqual(inputRecord(tx.inputs[0]).subarray(0,32),parent._getHash());
  integrity.push({vout,contractOffset:offset,parentTXIDReconstructed:true,currentOutputsBound:true,allScriptHashesReconstructed:true});
  return {parent,tx,pre,ctx,vout,offset};
}
// Serialize all byte payloads canonically, including one-byte numeric fields.
function push(script,b){
  if(!b.length)script.add(op.OP_0);
  else if(b.length===1&&b[0]>=1&&b[0]<=16)script.add(op.OP_1+b[0]-1);
  else if(b.length===1&&b[0]===0x81)script.add(op.OP_1NEGATE);
  else script.add(b);
}
const cases=[];
function add(name,expected,data,pc,error='SCRIPT_ERR_EQUALVERIFY',category='baseline'){
  cases.push({name,expectedAccepted:expected,data,expectedPC:pc,expectedError:error,category});
}
for(const vout of [0,1,2])add('same-value-same-script-vout-'+vout,true,fixture({vout}));
add('different-value',false,fixture({value:9000}),212);
const changedPrefix=Buffer.from(code);changedPrefix[0]=op.OP_5;
add('same-size-different-partial-hash',false,fixture({script:tbc.Script.fromBuffer(changedPrefix)}),206);
const forgedParent=fixture();forgedParent.pre[5]=u64(9999);
add('forged-parent-description',false,forgedParent,95);
const forgedCurrent=fixture({value:9000});forgedCurrent.ctx[0]=u64(10000);
add('false-current-output-description',false,forgedCurrent,239);
add('no-matching-continuation',false,fixture({script:new tbc.Script().add(op.OP_1)}),245,'SCRIPT_ERR_EVAL_FALSE_IN_STACK');
const reversed=fixture();reversed.groupOrder='reversed';
add('wrong-function-group-order',false,reversed,95,'SCRIPT_ERR_EQUALVERIFY','ABI-negative');
const omitted=fixture();omitted.omitEmpty=true;
add('omitted-empty-array-slots',false,omitted,18,'SCRIPT_ERR_INVALID_STACK_OPERATION','ABI-negative');
// Adversarial probe: preserve a valid 192-byte prefix commitment, change executable suffix.
// Not the baseline whole-program partition; never described as canonical serialization.
const changedSuffix=Buffer.from(code);assert.equal(changedSuffix[245],op.OP_1);changedSuffix[245]=op.OP_0;
add('alternate-partition-unchanged-script-control',true,fixture({offset:192}),undefined,undefined,'partition-control');
add('whole-program-partition-changed-suffix-control',false,fixture({script:tbc.Script.fromBuffer(changedSuffix)}),206,'SCRIPT_ERR_EQUALVERIFY','partition-control');
add('alternate-partition-changed-executable-suffix',false,fixture({script:tbc.Script.fromBuffer(changedSuffix),offset:192}),undefined,undefined,'adversarial-partition-probe');
add('unsplit-description-changed-executable-suffix',false,fixture({script:tbc.Script.fromBuffer(changedSuffix),offset:0}),undefined,undefined,'adversarial-partition-probe');
const output=path.join(lab,'output/clone-vm',new Date().toISOString().replace(/[:.]/g,'-'));await mkdir(output,{recursive:true});
const results=[];
for(const c of cases){
  const {data}=c,fields=data.groupOrder==='reversed'?[...data.pre,...data.ctx]:[...data.ctx,...data.pre];
  const supplied=data.omitEmpty?fields.filter(b=>b.length):fields;
  const unlock=new tbc.Script();supplied.forEach(b=>push(unlock,b));data.tx.inputs[0].setScript(unlock);
  assert.deepEqual(outputDigest(outputs(data.tx,data.offset)),data.tx.newTxHeader().toBuffer().subarray(80));
  const vm=new tbc.Script.Interpreter(),trace=[];
  vm.stepListener=step=>{
    if(vm.script.toHex()!==original.toHex())return;
    trace.push({pc:step.pc,opcode:step.opcode.toSafeString(),branchActiveBefore:step.fExec,error:vm.errstr||null,stack:vm.stack.slice().map(b=>b.toString('hex')),altstack:vm.altstack.slice().map(b=>b.toString('hex'))});
  };
  const actual=vm.verify(unlock,original,data.tx,0,tbc.Script.Interpreter.DEFAULT_FLAGS,new tbc.crypto.BN(10000));
  trace.forEach((step,i)=>assert.equal(step.pc,i,'Trace must contain every visited instruction, including push data'));
  if(actual){assert.equal(trace.length,246);assert.equal(vm.stack.length,1);assert.equal(vm.stack.stacktop(-1).toString('hex'),'01');}
  const stoppedAtChunk=trace.at(-1)?.pc??null,error=vm.errstr||null;
  const result={name:c.name,category:c.category,expectedAccepted:c.expectedAccepted,actualAccepted:actual,error,stoppedAtChunk,expectedPC:c.expectedPC??null,expectedError:c.expectedAccepted?null:c.expectedError??null,suppliedPushes:supplied.length,partialOffset:data.offset,parentVout:data.vout,equalityChecks:trace.filter(s=>s.branchActiveBefore&&s.opcode==='OP_EQUALVERIFY').map(s=>({pc:s.pc,error:s.error})),stackItems:vm.stack.length,altstackItems:vm.altstack.length,finalTop:vm.stack.length?vm.stack.stacktop(-1).toString('hex'):null};
  result.matchesExpectation=actual===c.expectedAccepted&&(c.expectedAccepted||(!c.expectedError||error===c.expectedError)&&(c.expectedPC===undefined||stoppedAtChunk===c.expectedPC));
  result.traceComplete=true;
  result.oldNewScriptEqual=original.toHex()===data.tx.outputs[0].script.toHex();
  result.oldNewSizeEqual=data.pre[5+data.vout*4+3].equals(data.ctx[3]);
  result.oldNewPartialHashEqual=data.pre[5+data.vout*4+2].equals(data.ctx[2]);
  if(c.category==='adversarial-partition-probe')result.mutation={byteOffset:245,oldOpcode:'OP_1',newOpcode:'OP_0',oldScriptSHA256:sha(code),newScriptSHA256:sha(data.tx.outputs[0].script.toBuffer()),descriptionHashesMatchActualScripts:true};
  results.push(result);console.log(JSON.stringify(result));
  await writeFile(path.join(output,c.name+'.fixture.json'),JSON.stringify({syntheticUnsigned:true,pre:data.pre.map(b=>b.toString('hex')),ctx:data.ctx.map(b=>b.toString('hex')),partialOffset:data.offset,parentHex:data.parent.uncheckedSerialize(),currentHex:data.tx.uncheckedSerialize(),unlockingHex:unlock.toHex()},null,2)+'\n');
  await writeFile(path.join(output,c.name+'.trace.json'),JSON.stringify(trace,null,2)+'\n');
}
assert.equal(sha(await readFile(path.join(lab,'contracts/official/clone.ct'))),sha(source));
assert.equal(sha(await readFile(path.join(lab,'output/official-clone/2026-12-18T09-39-38-659Z/clone.json'))),sha(artifactBytes));
const baseline=results.filter(r=>['baseline','ABI-negative'].includes(r.category)),controls=results.filter(r=>r.category==='partition-control'),probes=results.filter(r=>r.category==='adversarial-partition-probe');
const record={executedAt:new Date().toISOString(),sourceURL:'https://docs.utxocompiler.com/boilerplate-contracts/clone',sourceSHA256:sha(source),artifactSHA256:sha(artifactBytes),codeSHA256:sha(code),vm:'tbc-lib-js 1.0.31',flags:tbc.Script.Interpreter.DEFAULT_FLAGS,syntheticAmountsRawUnits:true,unsigned:true,feesIncluded:false,integrityChecks:integrity,baseline:{cases:baseline.length,matches:baseline.filter(r=>r.matchesExpectation).length,accepted:baseline.filter(r=>r.actualAccepted).length},partitionControls:{cases:controls.length,matches:controls.filter(r=>r.matchesExpectation).length},adversarialProbe:{cases:probes.length,matches:probes.filter(r=>r.matchesExpectation).length,unexpectedAcceptances:probes.filter(r=>!r.expectedAccepted&&r.actualAccepted).length},results,scope:'Original source and bytecode unchanged. Local SDK script verification only, not full transaction/node/network verification or official debugger. Alternate 192-byte / unsplit descriptions are explicitly labelled adversarial input probes, not prescribed baseline encodings or a custom contract. No Docker, compiler rerun, signing, wallet, API, Compose, migration, deployment or broadcast.'};
await writeFile(path.join(output,'results.json'),JSON.stringify(record,null,2)+'\n');
console.log(JSON.stringify({output,baseline:record.baseline,partitionControls:record.partitionControls,adversarialProbe:record.adversarialProbe},null,2));
if(results.some(r=>!r.matchesExpectation))process.exitCode=1;
