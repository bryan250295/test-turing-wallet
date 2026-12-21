#!/usr/bin/env node
// Diagnose the untouched official artifact; failed intended positives must exit 1.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const lab=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const require=createRequire(new URL('../../backend/package.json',import.meta.url));
const sha=b=>createHash('sha256').update(b).digest('hex');
if(process.argv.includes('--help')){console.log('Usage: node utxo-compiler/scripts/diagnose-official-multisig.mjs <artifact.json>\nOriginal official artifact, SDK 1.0.31 default flags. Synthetic signed transactions, in-memory ephemeral keys only. No persisted signed transactions/secrets, Docker, debugger, wallet, API or broadcast. New output directory; nonzero on any intended-acceptance mismatch.');process.exit(0);}
assert.equal(process.argv.length,3);
const artifactPath=path.resolve(process.argv[2]);assert(artifactPath.startsWith(path.join(lab,'output/official-multisig')+path.sep));
const dir=path.dirname(artifactPath),bytes=await readFile(artifactPath),artifact=JSON.parse(bytes);
const compile=JSON.parse(await readFile(path.join(dir,'compile-results.json')));
assert.equal(compile.exitCode,0);assert.equal(compile.sourceSHA256,sha(await readFile(path.join(dir,'source.snapshot.ct'))));
assert.equal(compile.sourceSHA256,'52b288913433091a467432e5605e415e4c99f8207c684d4719cbbf5cce2fa31a');
assert.equal(sha(await readFile(path.join(lab,'contracts/official/accumulatorMultiSig.ct'))),compile.sourceSHA256);
assert.equal(sha(bytes),compile.artifactSHA256);
assert.deepEqual(artifact.abi,[{type:'function',name:'main',index:0,params:[{name:'sigs',type:'hex[3]'},{name:'pubKeys',type:'hex[3]'},{name:'masks',type:'bool[3]'}]}]);
const fields=[...artifact.unlock.main.matchAll(/<([^>]+)>/g)].map(m=>m[1]);
assert.deepEqual(fields,['sigs[0x00]','sigs[0x51]','sigs[0x52]','pubKeys[0x00]','pubKeys[0x51]','pubKeys[0x52]','masks[0x00]','masks[0x51]','masks[0x52]']);
assert.equal(require('tbc-lib-js/package.json').version,'1.0.31');const tbc=require('tbc-lib-js');
const keys=Array.from({length:3},()=>tbc.PrivateKey.fromRandom('livenet')),wrong=tbc.PrivateKey.fromRandom('livenet');
const pubs=keys.map(k=>k.toPublicKey().toBuffer());
assert.equal(new Set(pubs.map(p=>p.toString('hex'))).size,3);
function instantiate(threshold){
 assert(Number.isInteger(threshold)&&threshold>=1&&threshold<=3,'Local fixture supports only thresholds 1..3, not an extra on-chain constraint.');
 let hex=artifact.lock.hex;
 const values=Object.fromEntries(pubs.map((p,i)=>['addr'+i,tbc.crypto.Hash.sha256ripemd160(p)]));
 values.threshold=new tbc.crypto.BN(threshold).toScriptNumBuffer();
 assert.deepEqual([...hex.matchAll(/<([^>]+)>/g)].map(m=>m[1]).sort(),['self.addr0','self.addr1','self.addr2','self.threshold']);
 for(const[name,value]of Object.entries(values))hex=hex.replace(`<self.${name}>`,new tbc.Script().add(name==='threshold'?tbc.Opcode.smallInt(threshold):value).toHex());
 assert(!hex.includes('<'));return tbc.Script.fromHex(hex);
}
const cases=[];
for(const threshold of [1,2,3])for(let bits=0;bits<8;bits++){
 const masks=[0,1,2].map(i=>(bits>>i)&1);
 cases.push({name:`threshold-${threshold}-masks-${masks.join('')}`,threshold,masks,intended:masks.reduce((a,b)=>a+b,0)>=threshold});
}
cases.push(
 {name:'wrong-signer-in-selected-slot',threshold:3,masks:[1,1,1],wrongSigner:1,intended:false},
 {name:'wrong-pubkey-hash-with-valid-signature',threshold:3,masks:[1,1,1],wrongPub:1,intended:false},
 {name:'empty-signature-in-selected-slot',threshold:3,masks:[1,1,1],emptySig:1,intended:false},
 {name:'outputs-tampered-after-signing',threshold:3,masks:[1,1,1],tamper:true,intended:false},
 {name:'pubkey-slots-reordered',threshold:3,masks:[1,1,1],swapPub:true,intended:false}
);
const results=[];
for(const c of cases){
 const lock=instantiate(c.threshold);
 const tx=new tbc.Transaction().from({txId:'ab'.repeat(32),outputIndex:0,script:lock.toHex(),satoshis:10000}).addOutput(new tbc.Transaction.Output({script:new tbc.Script().add(tbc.Opcode.OP_1),satoshis:9000}));
 tx.version=10;tx.nLockTime=0;
 const amount=new tbc.crypto.BN(10000),actualPubs=pubs.map(p=>Buffer.from(p));
 const sigs=keys.map((key,i)=>{
  const signer=(c.wrongSigner===i||c.wrongPub===i)?wrong:key;
  if(c.wrongPub===i)actualPubs[i]=wrong.toPublicKey().toBuffer();
  const s=tbc.Transaction.sighash.sign(tx,signer,0x41,0,lock,amount);
  assert(tbc.Transaction.sighash.verify(tx,s,signer.toPublicKey(),0,lock,amount,tbc.Script.Interpreter.DEFAULT_FLAGS));
  return s.toTxFormat();
 });
 if(c.emptySig!==undefined)sigs[c.emptySig]=Buffer.alloc(0);
 if(c.swapPub)[actualPubs[0],actualPubs[1]]=[actualPubs[1],actualPubs[0]];
 const params={sigs,pubKeys:actualPubs,masks:c.masks};
 const unlock=new tbc.Script();
 for(const field of fields){const m=/^(sigs|pubKeys|masks)\[(0x00|0x51|0x52)\]$/.exec(field);assert(m);const i=['0x00','0x51','0x52'].indexOf(m[2]);const value=params[m[1]][i];unlock.add(m[1]==='masks'?tbc.Opcode.smallInt(value):value);}
 assert.equal(unlock.chunks.length,9);tx.inputs[0].setScript(unlock);if(c.tamper)tx.outputs[0].satoshis=8999;
 const vm=new tbc.Script.Interpreter(),trace=[];
 const describe=b=>{for(let i=0;i<3;i++){if(b.equals(sigs[i])&&b.length>0)return 'sig['+i+']';if(b.equals(actualPubs[i]))return 'pubKey['+i+']';}if(b.length===0)return 'empty/zero';if(b.length===1&&b[0]<=16)return 'small-number-'+b[0];return 'other-data-'+b.length+'-bytes';};
 vm.stepListener=step=>{if(step.fExec&&vm.script===lock)trace.push({pc:step.pc,opcode:step.opcode.toNumber(),mainItems:vm.stack.length,altItems:vm.altstack.length,...((c.name==='threshold-3-masks-111'||c.name==='threshold-1-masks-000')?{mainShape:vm.stack.rawstack.map(describe),altShape:vm.altstack.rawstack.map(describe)}:{})});};
 const actual=vm.verify(unlock,lock,tx,0,tbc.Script.Interpreter.DEFAULT_FLAGS,amount);
 results.push({name:c.name,threshold:c.threshold,masks:c.masks,unlockItems:9,intendedAccepted:c.intended,actualAccepted:actual,matchesIntendedAcceptance:actual===c.intended,error:vm.errstr||null,stoppedAtChunk:vm.pc-1,finalStackItems:vm.stack.length,finalAltItems:vm.altstack.length,lastExecutedOpcodes:trace.slice(-8),...((c.name==='threshold-3-masks-111'||c.name==='threshold-1-masks-000')?{labelledTrace:trace}:{}),caveat:actual===false?'A rejection alone does not prove the intended guard ran; inspect its error and trace.':null});
}
const output=path.join(dir,'diagnosis-'+new Date().toISOString().replace(/[:.]/g,'-'));await mkdir(output);
const positives=results.filter(r=>r.intendedAccepted);
const record={executedAt:new Date().toISOString(),adapterVersion:'2: canonical threshold small-integer push, nine ABI fields unchanged',sourceURL:compile.sourceURL,sourceSHA256:compile.sourceSHA256,compilerSHA256:compile.compilerSHA256,artifactSHA256:sha(bytes),originalSourceUnmodified:true,sdk:'tbc-lib-js 1.0.31',flags:tbc.Script.Interpreter.DEFAULT_FLAGS,abiChecksPassed:true,unlockFields:fields,scenarios:results.length,intendedPositives:positives.length,acceptedIntendedPositives:positives.filter(r=>r.actualAccepted).length,acceptanceMatches:results.filter(r=>r.matchesIntendedAcceptance).length,results,scope:'Local diagnostic adapter and synthetic signed transactions only; no saved keys or full signed transactions, real wallet, API, broadcast, Docker, debugger, migration or source/binary repair. No network acceptance, finality or production safety verified.'};
await writeFile(path.join(output,'results.json'),JSON.stringify(record,null,2)+'\n');
console.log(JSON.stringify({output,scenarios:record.scenarios,intendedPositives:record.intendedPositives,acceptedIntendedPositives:record.acceptedIntendedPositives,acceptanceMatches:record.acceptanceMatches,results:results.map(({lastExecutedOpcodes,labelledTrace,...r})=>r)},null,2));
if(results.some(r=>!r.matchesIntendedAcceptance))process.exitCode=1;
