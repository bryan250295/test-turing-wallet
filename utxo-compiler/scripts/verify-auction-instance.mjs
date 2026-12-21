#!/usr/bin/env node
// Functional local fixtures only. Unmodified official artifact, SDK instance filling.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const require=createRequire(new URL('../../backend/package.json',import.meta.url));
if(process.argv.includes('--help')){
  console.log('Usage: node utxo-compiler/scripts/verify-auction-instance.mjs [--bid-regressions]\nDefault: original 4 local functional cases. --bid-regressions: rerun those 4 and add 4 bid/refund amount boundary cases; save separate evidence without replacing the original summary. Unmodified official template; no Docker, network, wallet, deployment or broadcast.');
  process.exit(0);
}
assert.equal(require('tbc-lib-js/package.json').version,'1.0.31');
const tbc=require('tbc-lib-js'),partial=require('tbc-lib-js/lib/util/partial-sha256');
const lab=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const sha=b=>createHash('sha256').update(b).digest('hex');
const bidRegressions=process.argv[2]==='--bid-regressions';
assert(process.argv.length===2||(process.argv.length===3&&bidRegressions),'Use --help.');
const sourceSHA='99cde869ed7f548bdb10d5d5bb2079645c7b09e8eba96fe435e62dde7744a0c6',compilerSHA='30fd6514acb78ba944a9475865658b5796330942afcb97202c7b7d510ff2221c';
assert.equal(sha(await readFile(path.join(lab,'.cache/utxo_compiler-v1.0.0/bin/utxo_compiler'))),compilerSHA);
const artifactPath=path.join(lab,'output/official-auction/2026-12-19T11-04-29-486Z/auction.json');
const artifactBytes=await readFile(artifactPath),artifact=JSON.parse(artifactBytes);
assert.equal(sha(artifactBytes),'85cd052b12ec583d854782f06cafc584afa781c09dae05c3389fe21ff02f9227');
assert.equal(sha(await readFile(path.join(lab,'contracts/official/auction.ct'))),sourceSHA);
assert.deepEqual(artifact.constructorParams,[{name:'auctionDeadline',type:'hex4'},{name:'auctioneer',type:'hex33'},{name:'bidder',type:'hex33'}]);
const output=path.join(lab,bidRegressions?'output/auction-bid-regressions':'output/auction-instance',new Date().toISOString().replace(/[:.]/g,'-'));
await mkdir(output,{recursive:true});
// Synthetic keys never leave memory; no signatures or transaction hex are saved.
const auctioneer=tbc.PrivateKey.fromRandom(),alice=tbc.PrivateKey.fromRandom(),bob=tbc.PrivateKey.fromRandom();
const pub=k=>k.publicKey.toBuffer(),u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;};
const u64=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(n));return b;};
const deadline=500000;
function instance(bidder){
  let hex=artifact.lock.hex;
  for(const [name,data] of [['auctionDeadline4',u32(deadline)],['auctioneer33',pub(auctioneer)],['bidder33',pub(bidder)]]){
    assert.equal(hex.split(`<self.${name}>`).length,2);
    hex=hex.replace(`<self.${name}>`,new tbc.Script().add(data).toHex());
  }
  assert.match(hex,/^(?:[0-9a-f]{2})+$/);
  return tbc.Script.fromHex(hex);
}
const oldLock=instance(alice),nextLock=instance(bob),oldBytes=oldLock.toBuffer(),nextBytes=nextLock.toBuffer();
// Derive the mutable-state offset from the actual final bidder push, then check it.
const bidderPush=new tbc.Script().add(pub(alice)).toBuffer();
const offset=oldBytes.length-bidderPush.length;
assert.deepEqual(oldBytes.subarray(offset),bidderPush);
assert.equal(oldLock.chunks.at(-1).buf.length,33);
assert.equal(oldLock.chunks.at(-3).opcodenum,tbc.Opcode.OP_RETURN);
assert.deepEqual(oldLock.chunks.at(-2).buf,Buffer.from('ffff','hex'));
assert.equal(offset%64,0);
assert.deepEqual(nextBytes.subarray(0,offset),oldBytes.subarray(0,offset));
assert.equal(nextBytes.length,oldBytes.length);
const hash=b=>tbc.crypto.Hash.sha256(b);
const inputRecord=i=>Buffer.concat([Buffer.from(i.prevTxId).reverse(),u32(i.outputIndex),u32(i.sequenceNumber)]);
function descriptor(out){
  const bytes=out.script.toBuffer();
  const split=out.script.toHex()===oldLock.toHex()||out.script.toHex()===nextLock.toHex()?offset:Math.floor((bytes.length-1)/64)*64;
  // OP_0 is an empty stack item, not a one-byte zero intermediate hash.
  const suffix=bytes.subarray(split),state=split?Buffer.from(partial.calculate_partial_hash(bytes),'hex'):Buffer.alloc(0);
  const size=new tbc.crypto.BN(bytes.length).toScriptNumBuffer();
  assert.equal(partial.partial_hash(suffix,state,size),hash(bytes).toString('hex'));
  return [u64(out.satoshis),suffix,state,size];
}
const outputs=tx=>{assert(tx.outputs.length<=3);return Array.from({length:3},(_,i)=>tx.outputs[i]?descriptor(tx.outputs[i]):Array.from({length:4},()=>Buffer.alloc(0))).flat();};
function parentFields(tx){
  const header=tx.newTxHeader().toBuffer();assert.equal(header.length,112);
  const inputs=Array.from({length:3},(_,i)=>tx.inputs[i]?inputRecord(tx.inputs[i]):Buffer.alloc(0));
  assert.deepEqual(hash(Buffer.concat(inputs)),header.subarray(16,48));
  assert.deepEqual(tbc.crypto.Hash.sha256sha256(header),tx._getHash());
  return [header.subarray(0,16),...inputs,header.subarray(48,80),...outputs(tx)];
}
function push(script,b){
  if(!b.length)script.add(tbc.Opcode.OP_0);
  else if(b.length===1&&b[0]>=1&&b[0]<=16)script.add(tbc.Opcode.OP_1+b[0]-1);
  else if(b.length===1&&b[0]===0x81)script.add(tbc.Opcode.OP_1NEGATE);
  else script.add(b);
}
const oldValue=10000,newValue=12000,refund=tbc.Script.buildPublicKeyHashOut(alice.publicKey.toAddress());
const parent=new tbc.Transaction().from({txId:'ab'.repeat(32),outputIndex:0,script:new tbc.Script().add(tbc.Opcode.OP_1).toHex(),satoshis:oldValue});
parent.version=10;parent.addOutput(new tbc.Transaction.Output({script:oldLock,satoshis:oldValue}));
function bid({bidValue=newValue,refundValue=oldValue}={}){
  assert(Number.isSafeInteger(bidValue)&&bidValue>0);
  assert(Number.isSafeInteger(refundValue)&&refundValue>0);
  const fundingValue=bidValue+refundValue-oldValue;
  assert(fundingValue>0);
  const tx=new tbc.Transaction().from({txId:parent.id,outputIndex:0,script:oldLock.toHex(),satoshis:oldValue});
  // Balance each synthetic fixture without fees, including amount-negative cases.
  tx.from({txId:'cd'.repeat(32),outputIndex:0,script:new tbc.Script().add(tbc.Opcode.OP_1).toHex(),satoshis:fundingValue});
  tx.version=10;tx.addOutput(new tbc.Transaction.Output({script:nextLock,satoshis:bidValue}));
  tx.addOutput(new tbc.Transaction.Output({script:refund,satoshis:refundValue}));
  const summary={oldValueRaw:oldValue,bidValueRaw:bidValue,refundValueRaw:refundValue,extraFundingRaw:fundingValue,inputsRaw:oldValue+fundingValue,outputsRaw:tx.outputs.reduce((sum,out)=>sum+out.satoshis,0),feesRaw:0};
  assert.equal(summary.inputsRaw,summary.outputsRaw);
  return {tx,summary,fields:[Buffer.alloc(0),pub(bob),...outputs(tx),...parentFields(parent),Buffer.from([1])]};
}
function close(locktime,sequence){
  const tx=new tbc.Transaction().from({txId:parent.id,outputIndex:0,script:oldLock.toHex(),satoshis:oldValue});
  tx.version=10;tx.nLockTime=locktime;tx.inputs[0].sequenceNumber=sequence;
  tx.addOutput(new tbc.Transaction.Output({script:new tbc.Script().add(tbc.Opcode.OP_1),satoshis:oldValue}));
  const signature=tbc.Transaction.sighash.sign(tx,auctioneer,0x41,0,oldLock,new tbc.crypto.BN(oldValue));
  assert(tbc.Transaction.sighash.verify(tx,signature,auctioneer.publicKey,0,oldLock,new tbc.crypto.BN(oldValue),tbc.Script.Interpreter.DEFAULT_FLAGS));
  return {tx,fields:[signature.toTxFormat(),Buffer.alloc(0),...Array.from({length:29},()=>Buffer.alloc(0)),Buffer.alloc(0)]};
}
const cases=[
  {name:'normal-bid-alice-10000-to-bob-12000-refund-10000',expected:true,data:bid()},
  {name:'close-at-deadline-with-auctioneer-signature',expected:true,data:close(deadline,0xfffffffe)},
  {name:'close-before-deadline',expected:false,expectedPC:255,expectedError:'SCRIPT_ERR_NUMEQUALVERIFY',data:close(deadline-1,0xfffffffe)},
  {name:'close-with-final-sequence',expected:false,expectedPC:243,expectedError:'SCRIPT_ERR_NUMEQUALVERIFY',data:close(deadline,0xffffffff)},
];
if(bidRegressions)cases.push(
  {name:'bid-equals-old-value-10000',expected:false,expectedPC:151,expectedError:'SCRIPT_ERR_NUMEQUALVERIFY',data:bid({bidValue:10000})},
  {name:'bid-below-old-value-9999',expected:false,expectedPC:151,expectedError:'SCRIPT_ERR_NUMEQUALVERIFY',data:bid({bidValue:9999})},
  {name:'refund-one-less-9999',expected:false,expectedPC:169,expectedError:'SCRIPT_ERR_EQUALVERIFY',data:bid({refundValue:9999})},
  {name:'refund-one-more-10001',expected:false,expectedPC:169,expectedError:'SCRIPT_ERR_EQUALVERIFY',data:bid({refundValue:10001})},
);
const results=[];
for(const {name,expected,expectedPC,expectedError,data}of cases){
  assert.equal(data.fields.length,32);
  const unlock=new tbc.Script();for(const b of data.fields)push(unlock,b);
  data.tx.inputs[0].setScript(unlock);
  const vm=new tbc.Script.Interpreter(),checks=[];
  vm.stepListener=step=>{if(step.fExec&&[tbc.Opcode.OP_EQUALVERIFY,tbc.Opcode.OP_NUMEQUALVERIFY,tbc.Opcode.OP_CHECKSIGVERIFY].includes(step.opcode.toNumber()))checks.push({pc:step.pc,opcode:step.opcode.toString()});};
  const accepted=vm.verify(unlock,oldLock,data.tx,0,tbc.Script.Interpreter.DEFAULT_FLAGS,new tbc.crypto.BN(oldValue));
  const r={name,expectedAccepted:expected,actualAccepted:accepted,matchesExpectation:accepted===expected&&(expectedPC===undefined||vm.pc-1===expectedPC)&&(expectedError===undefined||vm.errstr===expectedError),expectedPC:expectedPC??null,expectedError:expectedError??null,error:vm.errstr,flags:tbc.Script.Interpreter.DEFAULT_FLAGS,stoppedAtChunk:vm.pc-1,executedChecks:checks,finalMainStackItems:vm.stack.length,finalAltStackItems:vm.altstack.length,fixtureAmounts:data.summary??null};
  results.push(r);console.log(JSON.stringify(r));
}
assert.equal(sha(await readFile(path.join(lab,'contracts/official/auction.ct'))),sourceSHA);
assert.equal(sha(await readFile(path.join(lab,'.cache/utxo_compiler-v1.0.0/bin/utxo_compiler'))),compilerSHA);
const record={recordedOn:'2026-12-19',executedAt:new Date().toISOString(),evidenceType:'SDK instance substitution + local synthetic functional verification; not CLI --fill or node acceptance',officialSourceURL:'https://docs.utxocompiler.com/boilerplate-contracts/auction',instanceGuideURL:'https://docs.utxocompiler.com/how-to-deploy-and-call-a-contract#locking-script-and-instance-data',sourceSHA256:sourceSHA,compilerSHA256:compilerSHA,artifactPath:path.relative(lab,artifactPath),artifactSHA256:sha(artifactBytes),sdk:'tbc-lib-js 1.0.31',sourceUnmodified:true,compilerUnmodified:true,layout:{scriptBytes:oldBytes.length,mutableOffset:offset,prefixBytes:offset,prefixMultipleOf64:offset%64===0,bidderPushBytes:bidderPush.length,bidderBytes:33,paddingBytes:2,prefixSameForNextBidder:true,oldScriptSHA256:sha(oldBytes),newScriptSHA256:sha(nextBytes)},fixtureSummary:{deadline,oldValueRaw:oldValue,newValueRaw:newValue,refundValueRaw:oldValue,bidFundingRaw:22000,bidOutputsRaw:22000,fees:0,syntheticOnly:true},results,matchingCases:results.filter(r=>r.matchesExpectation).length,totalCases:results.length,outputDirectory:path.relative(lab,output),scope:'Only input 0 script verification, default flags; no whole-transaction/node validity, finality acceptance, funding-input signing, wallet, network, Docker, migration, debugger, deployment or broadcast. Synthetic ephemeral signing keys/signatures/transaction hex are not persisted.'};
record.suite=bidRegressions?'original 4 + 4 basic bid/refund regressions':'original 4 local functional cases';
record.previousCasesReplayed=bidRegressions?4:0;
record.newCases=bidRegressions?4:4;
record.runnerSHA256=sha(await readFile(fileURLToPath(import.meta.url)));
await writeFile(path.join(output,'results.json'),JSON.stringify(record,null,2)+'\n');
await writeFile(path.join(lab,bidRegressions?'evidence/2026-12-19-auction-bid-regressions.json':'evidence/2026-12-19-auction-instance.json'),JSON.stringify(record,null,2)+'\n');
console.log(JSON.stringify({output,layout:record.layout,matchingCases:record.matchingCases,totalCases:record.totalCases},null,2));
if(results.some(r=>!r.matchesExpectation))process.exitCode=1;
