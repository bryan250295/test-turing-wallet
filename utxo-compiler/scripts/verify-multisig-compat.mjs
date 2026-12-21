#!/usr/bin/env node
// Offline regression only. Expected rejections must reach their specific guard.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const lab=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const require=createRequire(new URL('../../backend/package.json',import.meta.url));
const sha=b=>createHash('sha256').update(b).digest('hex');
if(process.argv.includes('--help')){console.log('Usage: node utxo-compiler/scripts/verify-multisig-compat.mjs <artifact.json>\n208 SDK VM cases: all thresholds 1..3, all masks and empty/valid signature combinations, plus exact-error signature/hash/tamper/skip cases. Ephemeral synthetic keys only; no saved secrets/signed transactions, Docker, debugger, wallet, API or broadcast. New runtime directory, nonzero on any failure.');process.exit(0);}
assert.equal(process.argv.length,3);
const artifactPath=path.resolve(process.argv[2]);assert(artifactPath.startsWith(path.join(lab,'output/multisig-compat')+path.sep));
const dir=path.dirname(artifactPath),bytes=await readFile(artifactPath),artifact=JSON.parse(bytes);
const compile=JSON.parse(await readFile(path.join(dir,'compile-results.json')));
assert.equal(compile.exitCode,0);assert.equal(compile.sourceSHA256,sha(await readFile(path.join(dir,'source.snapshot.ct'))));assert.equal(compile.artifactSHA256,sha(bytes));
assert.equal(sha(await readFile(path.join(lab,'contracts/official/accumulatorMultiSig.ct'))),'52b288913433091a467432e5605e415e4c99f8207c684d4719cbbf5cce2fa31a');
assert.deepEqual(artifact.abi,[{type:'function',name:'main',index:0,params:[{name:'sigs',type:'hex[3]'},{name:'pubKeys',type:'hex[3]'},{name:'masks',type:'bool[3]'}]}]);
const fields=[...artifact.unlock.main.matchAll(/<([^>]+)>/g)].map(m=>m[1]);
assert.deepEqual(fields,['sigs[0x00]','sigs[0x51]','sigs[0x52]','pubKeys[0x00]','pubKeys[0x51]','pubKeys[0x52]','masks[0x00]','masks[0x51]','masks[0x52]']);
assert.equal(require('tbc-lib-js/package.json').version,'1.0.31');const tbc=require('tbc-lib-js');
const keys=Array.from({length:3},()=>tbc.PrivateKey.fromRandom('livenet')),wrong=tbc.PrivateKey.fromRandom('livenet');
const pubs=keys.map(k=>k.toPublicKey().toBuffer());assert.equal(new Set(pubs.map(p=>p.toString('hex'))).size,3);
const bitArray=n=>[0,1,2].map(i=>(n>>i)&1),count=n=>bitArray(n).reduce((a,b)=>a+b,0);
const cases=[];
for(const threshold of [1,2,3])for(let maskBits=0;maskBits<8;maskBits++)for(let validBits=0;validBits<8;validBits++){
 const expectedCount=count(maskBits&validBits),accepted=expectedCount>=threshold;
 cases.push({name:`threshold-${threshold}-masks-${bitArray(maskBits).join('')}-valid-${bitArray(validBits).join('')}`,threshold,masks:bitArray(maskBits),validBits,expectedCount,accepted,error:accepted?null:'SCRIPT_ERR_NUMEQUALVERIFY'});
}
for(let slot=0;slot<3;slot++){
 cases.push({name:`wrong-signer-slot-${slot}`,threshold:3,masks:[1,1,1],wrongSigner:slot,accepted:false,error:'SCRIPT_ERR_SIG_NULLFAIL'});
 cases.push({name:`wrong-hash-valid-signature-slot-${slot}`,threshold:3,masks:[1,1,1],wrongPub:slot,expectedCount:2,accepted:false,error:'SCRIPT_ERR_NUMEQUALVERIFY'});
 cases.push({name:`tampered-output-selected-slot-${slot}`,threshold:1,masks:[0,1,2].map(i=>i===slot?1:0),tamper:true,accepted:false,error:'SCRIPT_ERR_SIG_NULLFAIL'});
 cases.push({name:`two-of-three-despite-wrong-hash-slot-${slot}`,threshold:2,masks:[1,1,1],wrongPub:slot,expectedCount:2,accepted:true,error:null});
}
cases.push(
 {name:'swapped-public-key-slots',threshold:3,masks:[1,1,1],swapPub:true,accepted:false,error:'SCRIPT_ERR_SIG_NULLFAIL'},
 {name:'unselected-slot-garbage-ignored',threshold:2,masks:[1,1,0],garbageSlot:2,expectedCount:2,accepted:true,error:null},
 {name:'all-unselected-garbage-does-not-count',threshold:1,masks:[0,0,0],allGarbage:true,expectedCount:0,accepted:false,error:'SCRIPT_ERR_NUMEQUALVERIFY'},
 {name:'nonnull-invalid-signature-aborts-even-with-two-others',threshold:2,masks:[1,1,1],wrongSigner:2,accepted:false,error:'SCRIPT_ERR_SIG_NULLFAIL'}
);
assert.equal(cases.length,208);
function instantiate(threshold){
 assert(Number.isInteger(threshold)&&threshold>=1&&threshold<=3,'Local fixture range, not an added on-chain constraint.');
 let hex=artifact.lock.hex;
 for(let i=0;i<3;i++)hex=hex.replace(`<self.addr${i}>`,new tbc.Script().add(tbc.crypto.Hash.sha256ripemd160(pubs[i])).toHex());
 hex=hex.replace('<self.threshold>',new tbc.Script().add(tbc.Opcode.smallInt(threshold)).toHex());
 assert(!hex.includes('<'));return tbc.Script.fromHex(hex);
}
const results=[];
for(const c of cases){
 const lock=instantiate(c.threshold),amount=new tbc.crypto.BN(10000);
 const tx=new tbc.Transaction().from({txId:'ab'.repeat(32),outputIndex:0,script:lock.toHex(),satoshis:10000}).addOutput(new tbc.Transaction.Output({script:new tbc.Script().add(tbc.Opcode.OP_1),satoshis:9000}));
 tx.version=10;tx.nLockTime=0;
 const actualPubs=pubs.map(p=>Buffer.from(p));
 const sigs=keys.map((key,i)=>{
  const signer=(c.wrongSigner===i||c.wrongPub===i)?wrong:key;
  if(c.wrongPub===i)actualPubs[i]=wrong.toPublicKey().toBuffer();
  const s=tbc.Transaction.sighash.sign(tx,signer,0x41,0,lock,amount);
  assert(tbc.Transaction.sighash.verify(tx,s,signer.toPublicKey(),0,lock,amount,tbc.Script.Interpreter.DEFAULT_FLAGS),'Fixture signature invalid before optional mutation.');
  return c.validBits!==undefined&&!((c.validBits>>i)&1)?Buffer.alloc(0):s.toTxFormat();
 });
 if(c.swapPub)[actualPubs[0],actualPubs[1]]=[actualPubs[1],actualPubs[0]];
 for(let i=0;i<3;i++)if(c.allGarbage||c.garbageSlot===i){actualPubs[i]=Buffer.from([0xff]);sigs[i]=Buffer.from([0xff]);}
 const params={sigs,pubKeys:actualPubs,masks:c.masks},unlock=new tbc.Script();
 for(const field of fields){const m=/^(sigs|pubKeys|masks)\[(0x00|0x51|0x52)\]$/.exec(field);assert(m);const i=['0x00','0x51','0x52'].indexOf(m[2]),v=params[m[1]][i];unlock.add(m[1]==='masks'?tbc.Opcode.smallInt(v):v);}
 assert.equal(unlock.chunks.length,9);tx.inputs[0].setScript(unlock);if(c.tamper)tx.outputs[0].satoshis=8999;
 const vm=new tbc.Script.Interpreter();let observedCount=null;const altCounts=[];
 vm.stepListener=step=>{
  if(vm.script!==lock||!step.fExec)return;
  if(step.opcode.toNumber()===tbc.Opcode.OP_TOALTSTACK){const b=vm.altstack.stacktop(-1);if(b&&b.length<=1)altCounts.push(tbc.crypto.BN.fromScriptNumBuffer(b,true).toNumber());}
  if(vm.script.chunks[vm.pc]?.opcodenum===tbc.Opcode.OP_GREATERTHANOREQUAL&&vm.stack.length>=2)observedCount=tbc.crypto.BN.fromScriptNumBuffer(vm.stack.stacktop(-2),true).toNumber();
 };
 const accepted=vm.verify(unlock,lock,tx,0,tbc.Script.Interpreter.DEFAULT_FLAGS,amount),clean=accepted&&vm.stack.length===1&&vm.stack.stacktop(-1).toString('hex')==='01'&&vm.altstack.length===0;
 const countCorrect=c.expectedCount===undefined||observedCount===c.expectedCount;
 const passed=accepted===c.accepted&&countCorrect&&(c.accepted?clean:vm.errstr===c.error);
 results.push({name:c.name,threshold:c.threshold,masks:c.masks,validBits:c.validBits??null,expectedCount:c.expectedCount??null,observedCount,altCounts,expectedAccepted:c.accepted,actualAccepted:accepted,expectedError:c.error,error:vm.errstr||null,stoppedAtChunk:vm.pc-1,finalStackItems:vm.stack.length,finalAltItems:vm.altstack.length,cleanSuccess:!!clean,passed});
}
const output=path.join(dir,'runtime-'+new Date().toISOString().replace(/[:.]/g,'-'));await mkdir(output);
const record={executedAt:new Date().toISOString(),sourceIdentity:compile.sourceIdentity,sourceSHA256:compile.sourceSHA256,originalSourceSHA256:compile.originalSourceSHA256,compilerSHA256:compile.compilerSHA256,artifactSHA256:sha(bytes),sdk:'tbc-lib-js 1.0.31',flags:tbc.Script.Interpreter.DEFAULT_FLAGS,abiChecksPassed:true,expandedUnlockItems:9,scenarios:results.length,passed:results.filter(r=>r.passed).length,accepted:results.filter(r=>r.actualAccepted).length,expectedAccepted:results.filter(r=>r.expectedAccepted).length,results,scope:'Separate local source compatibility copy; synthetic signed version-10 transactions, ephemeral keys only. No raw signed transactions or secrets persisted, real wallet, API, broadcast, Docker, debugger, migration, binary patch or network acceptance verification. All expected errors and counts checked; not a production safety audit.'};
await writeFile(path.join(output,'results.json'),JSON.stringify(record,null,2)+'\n');
console.log(JSON.stringify({output,scenarios:record.scenarios,passed:record.passed,accepted:record.accepted,expectedAccepted:record.expectedAccepted,failed:results.filter(r=>!r.passed).slice(0,12),sampleThreeOfThree:results.find(r=>r.threshold===3&&r.masks.every(Boolean)&&r.validBits===7)},null,2));
if(record.passed!==record.scenarios)process.exitCode=1;
