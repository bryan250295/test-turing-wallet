#!/usr/bin/env node
// Original artifact only. A failed positive is a failure, never a passing suite.
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const lab=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const require=createRequire(new URL('../../backend/package.json',import.meta.url));
const sha=b=>createHash('sha256').update(b).digest('hex');
if(process.argv.includes('--help')){console.log('Usage: node utxo-compiler/scripts/diagnose-timed-commit.mjs <timedCommit.json>\nOriginal artifact + SDK 1.0.31, synthetic transactions and ephemeral keys only; no Docker/API/wallet/broadcast. Saves fresh diagnosis. Exit 1 when any source-intended acceptance or specific negative error fails. No compatibility changes.');process.exit(0);}
assert.equal(process.argv.length,3);
const artifactPath=path.resolve(process.argv[2]);
assert(artifactPath.startsWith(path.join(lab,'output/timed-commit')+path.sep));
const source=await readFile(path.join(lab,'contracts/official/timedCommit.ct'));
assert.equal(sha(source),'6e1a3725c22b867c7f764e528f5578cfbbf424a6af851cc26da68ba21764a9c2');
const bytes=await readFile(artifactPath), artifact=JSON.parse(bytes);
assert.equal(sha(bytes),'0e1e5e54230300a882ac405260b8d7101106a7160d07543903c4b30410a40500');
assert.deepEqual(artifact.abi,[{type:'function',name:'main',index:0,params:[{name:'aliceNonce',type:'hex'},{name:'aliceSig',type:'hex'},{name:'bobSig',type:'hex'},{name:'path',type:'number'}]}]);
assert.equal(artifact.unlock.main,'<aliceNonce><aliceSig><bobSig><path>');
assert.equal(require('tbc-lib-js/package.json').version,'1.0.31');
const tbc=require('tbc-lib-js'),flags=tbc.Script.Interpreter.DEFAULT_FLAGS;
const alice=tbc.PrivateKey.fromRandom('livenet'), bob=tbc.PrivateKey.fromRandom('livenet'), wrong=tbc.PrivateKey.fromRandom('livenet');
const nonce=randomBytes(32), wrongNonce=randomBytes(32);
let hex=artifact.lock.hex;
for(const [name,value] of Object.entries({aliceHash:tbc.crypto.Hash.sha256(nonce),alice:alice.toPublicKey().toBuffer(),bob:bob.toPublicKey().toBuffer()})){
  assert(hex.includes(`<self.${name}>`));
  hex=hex.replaceAll(`<self.${name}>`,new tbc.Script().add(value).toHex());
}
assert(!hex.includes('<'));
const lock=tbc.Script.fromHex(hex),amount=new tbc.crypto.BN(10000);
const noResult='SCRIPT_ERR_EVAL_FALSE_NO_RESULT',badSig='SCRIPT_ERR_SIG_NULLFAIL',emptySig='SCRIPT_ERR_CHECKSIGVERIFY';
// locktime is merely varied input data here. No source deadline exists and this VM is not a finality test.
const cases=[
  {name:'open-valid-locktime-0',path:1,time:0,intended:true},
  {name:'open-valid-locktime-500-empty-bob',path:1,time:500,b:'empty',intended:true},
  {name:'open-valid-locktime-max-garbage-bob',path:1,time:0xffffffff,b:'garbage',intended:true},
  {name:'open-wrong-nonce',path:1,nonce:wrongNonce,intended:false,error:'SCRIPT_ERR_EQUALVERIFY'},
  {name:'open-wrong-alice',path:1,a:'wrong',intended:false,error:badSig},
  {name:'open-empty-alice',path:1,a:'empty',intended:false,error:emptySig},
  {name:'open-swapped-signatures',path:1,swap:true,intended:false,error:badSig},
  {name:'open-output-tampered',path:1,tamper:true,intended:false,error:badSig},
  {name:'fallback-path-0-locktime-0',path:0,time:0,intended:true},
  {name:'fallback-path-2-locktime-500',path:2,time:500,intended:true},
  {name:'fallback-path-16-locktime-max',path:16,time:0xffffffff,intended:true},
  {name:'fallback-path-minus-1',path:-1,time:0,intended:true},
  {name:'fallback-wrong-nonce-ignored',path:0,nonce:wrongNonce,intended:true},
  {name:'fallback-wrong-alice',path:0,a:'wrong',intended:false,error:badSig},
  {name:'fallback-wrong-bob',path:0,b:'wrong',intended:false,error:badSig},
  {name:'fallback-empty-alice',path:0,a:'empty',intended:false,error:emptySig},
  {name:'fallback-empty-bob',path:0,b:'empty',intended:false,error:emptySig},
  {name:'fallback-swapped-signatures',path:0,swap:true,intended:false,error:badSig},
  {name:'fallback-output-tampered',path:0,tamper:true,intended:false,error:badSig},
];
const results=[];
for(const c of cases){
  const tx=new tbc.Transaction().from({txId:'cd'.repeat(32),outputIndex:0,script:lock.toHex(),satoshis:10000})
    .addOutput(new tbc.Transaction.Output({script:new tbc.Script().add(tbc.Opcode.OP_1),satoshis:9000}));
  tx.version=10;tx.nLockTime=c.time??0;tx.inputs[0].sequenceNumber=0xffffffff;
  const sign=key=>{const s=tbc.Transaction.sighash.sign(tx,key,0x41,0,lock,amount);assert(tbc.Transaction.sighash.verify(tx,s,key.toPublicKey(),0,lock,amount,flags));return s.toTxFormat();};
  const signedA=sign(c.a==='wrong'?wrong:alice),signedB=sign(c.b==='wrong'?wrong:bob);
  let a=c.a==='empty'?Buffer.alloc(0):signedA;
  let b=c.b==='empty'?Buffer.alloc(0):c.b==='garbage'?Buffer.from('deadbeef','hex'):signedB;
  if(c.swap)[a,b]=[b,a];
  if(c.tamper)tx.outputs[0].satoshis=8999;
  // Minimal signed ScriptNum encoding, including -1; four ABI items always present.
  const pathOpcode=c.path===-1?tbc.Opcode.OP_1NEGATE:tbc.Opcode.smallInt(c.path);
  const unlock=new tbc.Script().add(c.nonce??nonce).add(a).add(b).add(pathOpcode);
  tx.inputs[0].setScript(unlock);
  const vm=new tbc.Script.Interpreter(),trace=[];
  vm.stepListener=step=>{if(step.fExec){const op=step.opcode.toNumber();trace.push({pc:step.pc,opcode:tbc.Opcode.reverseMap[op]??`PUSH_DATA_${op}`,stackItems:vm.stack.length,error:vm.errstr||null});}};
  const actual=vm.verify(unlock,lock,tx,0,flags,amount);
  const checks=trace.filter(s=>s.opcode==='OP_CHECKSIGVERIFY'&&!s.error);
  const equal=trace.filter(s=>s.opcode==='OP_EQUALVERIFY'&&!s.error);
  const expectedChecks=c.path===1?1:2;
  results.push({name:c.name,path:c.path,locktime:tx.nLockTime,intendedAccepted:c.intended,actualAccepted:actual,error:vm.errstr||null,
    matchesIntendedAcceptance:actual===c.intended,expectedNegativeError:c.error??null,
    negativeErrorMatches:c.intended?null:!actual&&vm.errstr===c.error,
    successfulSignatureChecks:checks.length,successfulHashChecks:equal.length,
    allSourceGuardsPassed:c.intended?checks.length===expectedChecks&&(c.path!==1||equal.length===1):null,
    finalStackItems:vm.stack.length,finalAltstackItems:vm.altstack.length,stoppedAtChunk:vm.pc-1,lastExecutedOpcodes:trace.slice(-6)});
}
const positives=results.filter(x=>x.intendedAccepted),negatives=results.filter(x=>!x.intendedAccepted);
const record={executedAt:new Date().toISOString(),sourceURL:'https://docs.utxocompiler.com/boilerplate-contracts/timedCommit',sourceSHA256:sha(source),artifact:path.relative(lab,artifactPath),artifactSHA256:sha(bytes),sdk:'tbc-lib-js 1.0.31',flags,abiChecksPassed:true,
  total:results.length,intendedPositives:positives.length,acceptedIntendedPositives:positives.filter(x=>x.actualAccepted).length,
  positivesWithAllGuardsAndEmptyResult:positives.filter(x=>x.allSourceGuardsPassed&&x.error===noResult&&x.finalStackItems===0).length,
  negativesAtExpectedError:negatives.filter(x=>x.negativeErrorMatches).length,results,
  scope:'Original source/artifact unchanged; no appended true, source compatibility or binary repair. Synthetic transactions, ephemeral in-memory keys and nonce only. No saved private keys, nonce, signature values or complete signed transactions. No Docker, API, wallet, broadcast, Compose, migration, chain finality or network acceptance verification.'};
const output=path.join(path.dirname(artifactPath),'diagnosis-'+new Date().toISOString().replace(/[:.]/g,'-'));await mkdir(output);
await writeFile(path.join(output,'results.json'),JSON.stringify(record,null,2)+'\n');
console.log(JSON.stringify({output,...record},null,2));
if(results.some(x=>!x.matchesIntendedAcceptance||x.negativeErrorMatches===false))process.exitCode=1;
