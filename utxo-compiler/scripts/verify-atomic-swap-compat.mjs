#!/usr/bin/env node
// Local regression harness. Never turn unexpected failures into passing rejections.
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const lab=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const require=createRequire(new URL('../../backend/package.json',import.meta.url));
const sha=b=>createHash('sha256').update(b).digest('hex');
if(process.argv.includes('--help')){console.log('Usage: node utxo-compiler/scripts/verify-atomic-swap-compat.mjs <artifact.json>\nTests the separately labelled source adaptation in SDK VM using in-memory synthetic keys/preimage. No Docker, real wallet, stored secrets or signed transactions, API or broadcast. Saves a new runtime record; exit 1 on any unexpected result.');process.exit(0);}
assert.equal(process.argv.length,3);
const artifactPath=path.resolve(process.argv[2]);assert(artifactPath.startsWith(path.join(lab,'output/atomic-swap-compat')+path.sep));
const dir=path.dirname(artifactPath), bytes=await readFile(artifactPath), artifact=JSON.parse(bytes);
const compiled=JSON.parse(await readFile(path.join(dir,'compile-results.json')));
assert.equal(compiled.sourceSHA256,sha(await readFile(path.join(dir,'source.snapshot.ct'))));
assert.equal(compiled.artifactSHA256,sha(bytes));assert.equal(compiled.exitCode,0);
assert.equal(sha(await readFile(path.join(lab,'contracts/official/atomicSwap.ct'))),'3d3fd38df05ac1c6d4fc2abf74b9ad2cc52a65442691007d576db471a110d764');
assert.deepEqual(artifact.abi,[{type:'function',name:'main',index:0,params:[{name:'x',type:'hex'},{name:'sig',type:'hex'},{name:'path',type:'number'}]}]);
assert.equal(artifact.unlock.main,'<x><sig><path>');
assert.equal(require('tbc-lib-js/package.json').version,'1.0.31');const tbc=require('tbc-lib-js');
const receiver=tbc.PrivateKey.fromRandom('livenet'),sender=tbc.PrivateKey.fromRandom('livenet'),wrong=tbc.PrivateKey.fromRandom('livenet');
const secret=randomBytes(32),wrongSecret=randomBytes(32),deadline=500;
function instantiate(timeout){
 assert(Number.isInteger(timeout)&&timeout>=0&&timeout<=0xffffffff);
 let hex=artifact.lock.hex;
 const values={hashX:tbc.crypto.Hash.sha256(secret),receiver:receiver.toPublicKey().toBuffer(),sender:sender.toPublicKey().toBuffer(),timeout:new tbc.crypto.BN(timeout).toScriptNumBuffer()};
 for(const[name,value]of Object.entries(values))hex=hex.replace(`<self.${name}>`,new tbc.Script().add(value).toHex());assert(!hex.includes('<'));
 return tbc.Script.fromHex(hex);
}
const cases=[
 {name:'claim-before-deadline',path:1,time:499,key:receiver,x:secret,accept:true},
 {name:'claim-wrong-preimage',path:1,time:499,key:receiver,x:wrongSecret,accept:false,error:'SCRIPT_ERR_EQUALVERIFY'},
 {name:'claim-wrong-signer',path:1,time:499,key:wrong,x:secret,accept:false,error:'SCRIPT_ERR_SIG_NULLFAIL'},
 {name:'claim-at-deadline',path:1,time:500,key:receiver,x:secret,accept:true},
 {name:'claim-after-deadline',path:1,time:501,key:receiver,x:secret,accept:true},
 {name:'claim-final-sequence',path:1,time:500,key:receiver,x:secret,final:true,accept:true},
 {name:'refund-at-deadline',path:0,time:500,key:sender,x:Buffer.alloc(0),accept:true},
 {name:'refund-before-deadline',path:0,time:499,key:sender,x:Buffer.alloc(0),accept:false,error:'SCRIPT_ERR_NUMEQUALVERIFY'},
 {name:'refund-final-sequence',path:0,time:500,key:sender,x:Buffer.alloc(0),final:true,accept:false,error:'SCRIPT_ERR_NUMEQUALVERIFY'},
 {name:'refund-path-two',path:2,time:500,key:sender,x:Buffer.alloc(0),accept:true},
 {name:'refund-wrong-signer',path:0,time:500,key:receiver,x:Buffer.alloc(0),accept:false,error:'SCRIPT_ERR_SIG_NULLFAIL'},
 {name:'refund-after-deadline-ignores-secret',path:0,time:501,key:sender,x:wrongSecret,accept:true},
 {name:'claim-output-tampered-after-signing',path:1,time:499,key:receiver,x:secret,tamper:true,accept:false,error:'SCRIPT_ERR_SIG_NULLFAIL'},
 {name:'refund-output-tampered-after-signing',path:0,time:500,key:sender,x:Buffer.alloc(0),tamper:true,accept:false,error:'SCRIPT_ERR_SIG_NULLFAIL'},
 {name:'refund-zero-locktime-boundary',path:0,time:0,deadline:0,key:sender,x:Buffer.alloc(0),accept:true},
 {name:'refund-timestamp-boundary',path:0,time:1800000000,deadline:1800000000,key:sender,x:Buffer.alloc(0),accept:true},
 {name:'refund-timestamp-before-boundary',path:0,time:1799999999,deadline:1800000000,key:sender,x:Buffer.alloc(0),accept:false,error:'SCRIPT_ERR_NUMEQUALVERIFY'},
 {name:'refund-unsigned-high-bit-boundary',path:0,time:0x80000000,deadline:0x80000000,key:sender,x:Buffer.alloc(0),accept:true},
 {name:'refund-unsigned-high-bit-before-boundary',path:0,time:0x7fffffff,deadline:0x80000000,key:sender,x:Buffer.alloc(0),accept:false,error:'SCRIPT_ERR_NUMEQUALVERIFY'},
 {name:'refund-uint32-maximum-boundary',path:0,time:0xffffffff,deadline:0xffffffff,key:sender,x:Buffer.alloc(0),accept:true},
];
const results=[];
for(const c of cases){
 const timeout=c.deadline??deadline,lock=instantiate(timeout);
 const tx=new tbc.Transaction().from({txId:'ab'.repeat(32),outputIndex:0,script:lock.toHex(),satoshis:10000}).addOutput(new tbc.Transaction.Output({script:new tbc.Script().add(tbc.Opcode.OP_1),satoshis:9000}));
 tx.version=10;tx.nLockTime=c.time;tx.inputs[0].sequenceNumber=c.final?0xffffffff:0xfffffffe;
 const amount=new tbc.crypto.BN(10000),signature=tbc.Transaction.sighash.sign(tx,c.key,0x41,0,lock,amount);
 assert(tbc.Transaction.sighash.verify(tx,signature,c.key.toPublicKey(),0,lock,amount,tbc.Script.Interpreter.DEFAULT_FLAGS),'Test signature must be valid before optional mutation.');
 const unlock=new tbc.Script().add(c.x).add(signature.toTxFormat()).add(tbc.Opcode.smallInt(c.path));tx.inputs[0].setScript(unlock);
 if(c.tamper)tx.outputs[0].satoshis=8999;
 const vm=new tbc.Script.Interpreter();const actual=vm.verify(unlock,lock,tx,0,tbc.Script.Interpreter.DEFAULT_FLAGS,amount);
 const clean=actual&&vm.stack.length===1&&vm.stack.stacktop(-1).toString('hex')==='01';
 results.push({name:c.name,path:c.path,locktime:c.time,timeout,nonFinalInput:!c.final,expectedAccepted:c.accept,actualAccepted:actual,expectedError:c.error??null,error:vm.errstr||null,stoppedAtChunk:vm.pc-1,finalStackItems:vm.stack.length,passed:actual===c.accept&&(c.accept?clean:vm.errstr===c.error)});
}
const output=path.join(dir,'runtime-'+new Date().toISOString().replace(/[:.]/g,'-'));await mkdir(output);
const evidence={executedAt:new Date().toISOString(),sourceIdentity:compiled.sourceIdentity,sourceSHA256:compiled.sourceSHA256,artifactSHA256:sha(bytes),sdk:'tbc-lib-js 1.0.31',flags:tbc.Script.Interpreter.DEFAULT_FLAGS,results,passed:results.filter(x=>x.passed).length,total:results.length,scope:'Synthetic signed transactions only, random in-memory test keys/preimage, no stored secrets or raw signed transactions, real wallet, API, broadcast, Docker, debugger or migration. No network finality or complete two-chain swap verified.'};
await writeFile(path.join(output,'results.json'),JSON.stringify(evidence,null,2)+'\n');console.log(JSON.stringify({output,...evidence},null,2));if(evidence.passed!==evidence.total)process.exitCode=1;
