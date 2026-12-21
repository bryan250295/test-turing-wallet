#!/usr/bin/env node
// Original official source/artifact only. Local SDK fixtures, never network or wallets.
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const lab=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const require=createRequire(new URL('../../backend/package.json',import.meta.url));
const sha=b=>createHash('sha256').update(b).digest('hex');
if(process.argv.includes('--help')){console.log('Usage: node utxo-compiler/scripts/verify-official-coin-toss.mjs <official-coin-toss/UTC/coinToss.json>\n36 synthetic SDK cases. Original source/compiler only. No API, Docker, wallet, broadcast, saved keys/nonces/signatures or full transactions.');process.exit(0);}
assert.equal(process.argv.length,3);
const artifactPath=path.resolve(process.argv[2]);
assert(artifactPath.startsWith(path.join(lab,'output/official-coin-toss')+path.sep));
const source=await readFile(path.join(lab,'contracts/official/coinToss.ct'));
assert.equal(sha(source),'e4358ca3277a25f7a0de1e5feef8ac5c280265a58034e92d21c58e4bde9c42c9');
assert.deepEqual(await readFile(path.join(path.dirname(artifactPath),'source.snapshot.ct')),source);
const bytes=await readFile(artifactPath),artifact=JSON.parse(bytes);
const compiled=JSON.parse(await readFile(path.join(path.dirname(artifactPath),'compile-results.json'),'utf8'));
assert.equal(compiled.exitCode,0);assert.equal(compiled.sourceSHA256,sha(source));assert.equal(compiled.artifactSHA256,sha(bytes));
assert.equal(compiled.compilerSHA256,'30fd6514acb78ba944a9475865658b5796330942afcb97202c7b7d510ff2221c');
assert.deepEqual(artifact.abi,[{type:'function',name:'toss',index:0,params:[{name:'aliceNonce',type:'hex'},{name:'bobNonce',type:'hex'},{name:'sig',type:'hex'}]}]);
assert.deepEqual(artifact.unlock,{toss:'<aliceNonce><bobNonce><sig>'});
assert.equal(artifact.lock.hex,'5279aa<self.aliceHash>8878aa<self.bobHash>8852797b877b<self.N>879b518763<self.bob>ad67<self.alice>ad6851');
assert.equal(require('tbc-lib-js/package.json').version,'1.0.31');
const tbc=require('tbc-lib-js'),flags=tbc.Script.Interpreter.DEFAULT_FLAGS;
const keys={alice:tbc.PrivateKey.fromRandom('livenet'),bob:tbc.PrivateKey.fromRandom('livenet'),wrong:tbc.PrivateKey.fromRandom('livenet')};
const a=randomBytes(32),b=randomBytes(32),n=randomBytes(32),bad=randomBytes(32),empty=Buffer.alloc(0);
assert.equal(new Set([a,b,n,bad].map(x=>x.toString('hex'))).size,4);
const contexts=[
  {name:'equal-not-N',a,b:a,n,selected:'bob'},
  {name:'equal-and-N',a,b:a,n:a,selected:'bob'},
  {name:'different-A-is-N',a,b,n:a,selected:'bob'},
  {name:'different-A-not-N',a,b,n,selected:'alice'},
];
const cases=[];
for(const context of contexts){
  for(const signer of ['alice','bob','wrong','empty'])cases.push({name:context.name+'-signer-'+signer,context,signer,group:'signature-matrix'});
  for(const invalid of ['alice','bob','both'])cases.push({name:context.name+'-bad-reveal-'+invalid,context,signer:context.selected,invalid,group:'commitment-rejection'});
  cases.push({name:context.name+'-output-tampered',context,signer:context.selected,tamper:true,group:'transaction-binding'});
}
for(const context of [
  {name:'empty-A-only',a:empty,b,n,selected:'alice'},
  {name:'both-empty',a:empty,b:empty,n,selected:'bob'},
  {name:'empty-B-only',a,b:empty,n,selected:'alice'},
  {name:'empty-A-is-N',a:empty,b,n:empty,selected:'bob'},
])cases.push({name:context.name,context,signer:context.selected,group:'empty-reveal-boundary'});
assert.equal(cases.length,36);
const results=[];
for(const c of cases){
  const x=c.context;
  const hash=v=>tbc.crypto.Hash.sha256sha256(v);
  assert.equal((x.a.equals(x.b)||x.a.equals(x.n))?'bob':'alice',x.selected);
  let hex=artifact.lock.hex;
  for(const [name,value] of Object.entries({aliceHash:hash(x.a),bobHash:hash(x.b),N:x.n,alice:keys.alice.toPublicKey().toBuffer(),bob:keys.bob.toPublicKey().toBuffer()})){
    assert(hex.includes(`<self.${name}>`));hex=hex.replaceAll(`<self.${name}>`,new tbc.Script().add(value).toHex());
  }
  assert(!hex.includes('<'));const lock=tbc.Script.fromHex(hex),amount=new tbc.crypto.BN(10000);
  const tx=new tbc.Transaction().from({txId:'cd'.repeat(32),outputIndex:0,script:lock.toHex(),satoshis:10000})
    .addOutput(new tbc.Transaction.Output({script:new tbc.Script().add(tbc.Opcode.OP_1),satoshis:9000}));
  tx.version=10;tx.inputs[0].sequenceNumber=0xffffffff;
  const key=keys[c.signer==='empty'?x.selected:c.signer];
  const signed=tbc.Transaction.sighash.sign(tx,key,0x41,0,lock,amount);
  assert(tbc.Transaction.sighash.verify(tx,signed,key.toPublicKey(),0,lock,amount,flags));
  const signature=c.signer==='empty'?empty:signed.toTxFormat();
  if(c.tamper)tx.outputs[0].satoshis=8999;
  const invalidA=c.invalid==='alice'||c.invalid==='both',invalidB=c.invalid==='bob'||c.invalid==='both';
  assert(!hash(bad).equals(hash(x.a))&&!hash(bad).equals(hash(x.b)));
  const unlock=new tbc.Script().add(invalidA?bad:x.a).add(invalidB?bad:x.b).add(signature);
  tx.inputs[0].setScript(unlock);
  let expectedError=null,expectedHashChecks=2,expectedSignatureChecks=1;
  if(invalidA||invalidB){expectedError='SCRIPT_ERR_EQUALVERIFY';expectedHashChecks=invalidA?0:1;expectedSignatureChecks=0;}
  else if(c.signer!==x.selected||c.tamper){expectedError=c.signer==='empty'?'SCRIPT_ERR_CHECKSIGVERIFY':'SCRIPT_ERR_SIG_NULLFAIL';expectedSignatureChecks=0;}
  const vm=new tbc.Script.Interpreter(),trace=[];
  vm.stepListener=s=>{if(s.fExec){const op=s.opcode.toNumber();trace.push({pc:s.pc,opcode:tbc.Opcode.reverseMap[op]??`PUSH_DATA_${op}`,stackItems:vm.stack.length,error:vm.errstr||null});}};
  const actual=vm.verify(unlock,lock,tx,0,flags,amount);
  const hashChecks=trace.filter(s=>s.opcode==='OP_EQUALVERIFY'&&!s.error).length;
  const signatureChecks=trace.filter(s=>s.opcode==='OP_CHECKSIGVERIFY'&&!s.error).length;
  const cleanSuccess=actual&&vm.stack.length===1&&vm.stack.stacktop(-1).equals(Buffer.from([1]))&&vm.altstack.length===0;
  const passed=actual===(expectedError===null)&&(vm.errstr||null)===expectedError&&hashChecks===expectedHashChecks&&signatureChecks===expectedSignatureChecks&&(!actual||cleanSuccess);
  results.push({name:c.name,group:c.group,selectedSigner:x.selected,providedSigner:c.signer,invalidReveal:c.invalid??null,outputTampered:!!c.tamper,
    expectedAccepted:expectedError===null,actualAccepted:actual,expectedError,error:vm.errstr||null,expectedSuccessfulHashChecks:expectedHashChecks,successfulHashChecks:hashChecks,
    expectedSuccessfulSignatureChecks:expectedSignatureChecks,successfulSignatureChecks:signatureChecks,cleanSuccess:actual?cleanSuccess:null,finalStackItems:vm.stack.length,finalAltstackItems:vm.altstack.length,passed,lastExecutedOpcodes:trace.slice(-5)});
}
const output=path.join(path.dirname(artifactPath),'runtime-'+new Date().toISOString().replace(/[:.]/g,'-'));await mkdir(output);
const record={executedAt:new Date().toISOString(),sourceIdentity:'Unmodified official source, original v1.0.0 compiler artifact',sourceURL:'https://docs.utxocompiler.com/boilerplate-contracts/coinToss',sourceSHA256:sha(source),artifact:path.relative(lab,artifactPath),artifactSHA256:sha(bytes),sdk:'tbc-lib-js 1.0.31',flags,total:results.length,passed:results.filter(x=>x.passed).length,accepted:results.filter(x=>x.actualAccepted).length,rejected:results.filter(x=>!x.actualAccepted).length,results,
 scope:'Local synthetic version 10 fixtures only, input 10000/output 9000 raw units. Ephemeral in-memory keys/reveals; no secrets, signature values or full transactions saved. No API, wallet, broadcast, Docker, Compose, migration, official debugger, randomness/fairness proof, payout protocol or chain deployment.'};
await writeFile(path.join(output,'results.json'),JSON.stringify(record,null,2)+'\n');
console.log(JSON.stringify({output,total:record.total,passed:record.passed,accepted:record.accepted,rejected:record.rejected,failed:results.filter(x=>!x.passed),artifactSHA256:sha(bytes)},null,2));
if(record.passed!==record.total)process.exitCode=1;
