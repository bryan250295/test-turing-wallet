#!/usr/bin/env node
// Teaching trace of the unmodified official artifact. Store symbols, never raw fixture data.
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const lab=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const require=createRequire(new URL('../../backend/package.json',import.meta.url));
const sha=b=>createHash('sha256').update(b).digest('hex');
if(process.argv.includes('--help')){console.log('Usage: node utxo-compiler/scripts/trace-official-coin-toss.mjs <official-coin-toss/UTC/coinToss.json>\nSix local SDK teaching traces, symbolic stack before/after and branch selection. No Docker, compiler invocation, API, wallet, broadcast, secrets/signature values or full transactions saved.');process.exit(0);}
assert.equal(process.argv.length,3);
const artifactPath=path.resolve(process.argv[2]);
assert(artifactPath.startsWith(path.join(lab,'output/official-coin-toss')+path.sep));
const source=await readFile(path.join(lab,'contracts/official/coinToss.ct'));
assert.equal(sha(source),'e4358ca3277a25f7a0de1e5feef8ac5c280265a58034e92d21c58e4bde9c42c9');
assert.deepEqual(await readFile(path.join(path.dirname(artifactPath),'source.snapshot.ct')),source);
const artifactBytes=await readFile(artifactPath),artifact=JSON.parse(artifactBytes);
const compilation=JSON.parse(await readFile(path.join(path.dirname(artifactPath),'compile-results.json'),'utf8'));
assert.equal(compilation.exitCode,0);assert.equal(compilation.sourceSHA256,sha(source));assert.equal(compilation.artifactSHA256,sha(artifactBytes));
assert.equal(sha(artifactBytes),'c53489121632fb0df46c7da789238cbfdbbfa28e74b48d4ff8ca6526425bf9b9');
assert.equal(compilation.compilerSHA256,'30fd6514acb78ba944a9475865658b5796330942afcb97202c7b7d510ff2221c');
assert.deepEqual(artifact.unlock,{toss:'<aliceNonce><bobNonce><sig>'});
assert.equal(artifact.lock.hex,'5279aa<self.aliceHash>8878aa<self.bobHash>8852797b877b<self.N>879b518763<self.bob>ad67<self.alice>ad6851');
assert.equal(require('tbc-lib-js/package.json').version,'1.0.31');
const tbc=require('tbc-lib-js'),flags=tbc.Script.Interpreter.DEFAULT_FLAGS;
const alice=tbc.PrivateKey.fromRandom('livenet'),bob=tbc.PrivateKey.fromRandom('livenet');
const keys={alice,bob},a=randomBytes(32),b=randomBytes(32),n=randomBytes(32),bad=randomBytes(32);
assert.equal(new Set([a,b,n,bad].map(x=>x.toString('hex'))).size,4);
const fixtures=[
 {name:'equal-reveals-bob-signs',a,b:a,n,signer:'bob',selected:'bob'},
 {name:'different-reveals-alice-signs',a,b,n,signer:'alice',selected:'alice'},
 {name:'alice-reveal-is-N-bob-signs',a,b,n:a,signer:'bob',selected:'bob'},
 {name:'wrong-alice-reveal-stops-before-branch',a,b,n,signer:'alice',selected:'alice',badReveal:true},
 {name:'equal-reveals-alice-signs-no-fallback',a,b:a,n,signer:'alice',selected:'bob',badSignature:true},
 {name:'different-reveals-bob-signs-no-fallback',a,b,n,signer:'bob',selected:'alice',badSignature:true},
];
const results=[];
for(const c of fixtures){
 const hash=v=>tbc.crypto.Hash.sha256sha256(v),ha=hash(c.a),hb=hash(c.b);
 let hex=artifact.lock.hex;
 for(const [name,value] of Object.entries({aliceHash:ha,bobHash:hb,N:c.n,alice:alice.toPublicKey().toBuffer(),bob:bob.toPublicKey().toBuffer()}))hex=hex.replaceAll(`<self.${name}>`,new tbc.Script().add(value).toHex());
 assert(!hex.includes('<'));const lock=tbc.Script.fromHex(hex);assert.equal(lock.chunks.length,27);
 const amount=new tbc.crypto.BN(10000),tx=new tbc.Transaction().from({txId:'ab'.repeat(32),outputIndex:0,script:lock.toHex(),satoshis:10000})
   .addOutput(new tbc.Transaction.Output({script:new tbc.Script().add(tbc.Opcode.OP_1),satoshis:9000}));
 tx.version=10;tx.inputs[0].sequenceNumber=0xffffffff;
 const signed=tbc.Transaction.sighash.sign(tx,keys[c.signer],0x41,0,lock,amount);
 assert(tbc.Transaction.sighash.verify(tx,signed,keys[c.signer].toPublicKey(),0,lock,amount,flags));
 const signature=signed.toTxFormat(),inputA=c.badReveal?bad:c.a;
 const unlock=new tbc.Script().add(inputA).add(c.b).add(signature);tx.inputs[0].setScript(unlock);
 const registry=[['S_A',c.a],['S_B',c.b],['N',c.n],['H_A',ha],['H_B',hb],['sig('+c.signer+')',signature],['PK_Alice',alice.toPublicKey().toBuffer()],['PK_Bob',bob.toPublicKey().toBuffer()],['bad-reveal',bad],['Hash256(bad-reveal)',hash(bad)]];
 const symbol=buf=>{
   if(buf.length===0)return '0(false)';
   if(buf.equals(Buffer.from([1])))return '1(true)';
   if(buf.equals(Buffer.from([2])))return '2(index)';
   const labels=registry.filter(([,v])=>buf.equals(v)).map(([name])=>name);
   return labels.length?labels.join('='):'UNRECOGNIZED_DATA';
 };
 const A=symbol(c.a),B=symbol(c.b),S=symbol(signature),HA=symbol(ha),HB=symbol(hb);
 const truth=x=>x?'1(true)':'0(false)',eqAB=c.a.equals(c.b),eqAN=c.a.equals(c.n),condition=eqAB||eqAN;
 assert.equal(condition?'bob':'alice',c.selected);
 const vm=new tbc.Script.Interpreter(),trace=[],callbackErrors=[];let previous=[];
 vm.stepListener=s=>{
   try{
     const stage=vm.script===unlock?'unlock':vm.script===lock?'lock':'unknown';
     const chunk=vm.script.chunks[s.pc],op=s.opcode.toNumber();
     const pushNames={3:'self.aliceHash',7:'self.bobHash',14:'self.N',20:'self.bob',23:'self.alice'};
     const opcode=chunk.buf!==undefined?(stage==='unlock'?['PUSH aliceNonce','PUSH bobNonce','PUSH sig'][s.pc]:'PUSH '+pushNames[s.pc]):tbc.Opcode.reverseMap[op]??'UNKNOWN_OPCODE';
     const after=vm.stack.slice().map(symbol),control=['OP_IF','OP_ELSE','OP_ENDIF'].includes(opcode);
     trace.push({stage,pc:s.pc,opcode,activeBefore:s.fExec,processed:s.fExec||control,before:previous,after,conditionStackAfter:[...vm.vfExec],error:vm.errstr||null});
     previous=after;
   }catch{callbackErrors.push('Trace callback failed');}
 };
 const actual=vm.verify(unlock,lock,tx,0,flags,amount),steps=trace.filter(x=>x.stage==='lock');
 assert.deepEqual(callbackErrors,[]);assert(!trace.some(s=>s.stage==='unknown'||s.after.includes('UNRECOGNIZED_DATA')),'Only safe known symbolic values may be recorded');
 const checks=[];
 function checkpoint(pc,expected){const step=steps.find(x=>x.pc===pc);assert(step,'Missing checkpoint '+pc+' in '+c.name);assert.deepEqual(step.after,expected,c.name+' checkpoint '+pc);checks.push({pc,matched:true});}
 checkpoint(0,[symbol(inputA),B,S,'2(index)']);
 checkpoint(1,[symbol(inputA),B,S,symbol(inputA)]);
 if(c.badReveal){checkpoint(4,[symbol(inputA),B,S,'0(false)']);assert.equal(actual,false);assert.equal(vm.errstr,'SCRIPT_ERR_EQUALVERIFY');assert(!steps.some(x=>x.pc>=5));}
 else{
   checkpoint(2,[A,B,S,HA]);checkpoint(4,[A,B,S]);checkpoint(5,[A,B,S,B]);checkpoint(6,[A,B,S,HB]);checkpoint(8,[A,B,S]);
   checkpoint(10,[A,B,S,A]);checkpoint(11,[A,S,A,B]);checkpoint(12,[A,S,truth(eqAB)]);checkpoint(13,[S,truth(eqAB),A]);
   checkpoint(15,[S,truth(eqAB),truth(eqAN)]);checkpoint(16,[S,truth(condition)]);checkpoint(18,[S,truth(condition)]);checkpoint(19,[S]);
   const executedSignatures=steps.filter(s=>s.opcode==='OP_CHECKSIGVERIFY'&&s.activeBefore);
   assert.deepEqual(executedSignatures.map(s=>s.pc),[condition?21:24]);
   if(c.badSignature){assert.equal(actual,false);assert.equal(vm.errstr,'SCRIPT_ERR_SIG_NULLFAIL');checkpoint(condition?21:24,[S,condition?'PK_Bob':'PK_Alice']);assert.equal(steps.at(-1).pc,condition?21:24);}
   else{
     assert.equal(actual,true);assert.equal(vm.errstr,'');checkpoint(condition?21:24,[]);checkpoint(26,['1(true)']);
     assert.equal(vm.altstack.length,0);assert.equal(steps.length,27);
     const skipped=steps.filter(s=>!s.activeBefore&&!['OP_ELSE','OP_ENDIF'].includes(s.opcode));
     assert.deepEqual(skipped.map(s=>s.pc),condition?[23,24]:[20,21]);
   }
 }
 results.push({name:c.name,expectedAccepted:!c.badReveal&&!c.badSignature,actualAccepted:actual,error:vm.errstr||null,selectedSigner:c.badReveal?null:c.selected,providedSigner:c.signer,
   signatureCheckPCs:steps.filter(s=>s.opcode==='OP_CHECKSIGVERIFY'&&s.activeBefore).map(s=>s.pc),matchedCheckpoints:checks.length,checkpoints:checks,passed:true,trace});
}
const output=path.join(path.dirname(artifactPath),'trace-'+new Date().toISOString().replace(/[:.]/g,'-'));await mkdir(output);
const grammar=await readFile(path.join(lab,'.cache/utxo_compiler-v1.0.0/doc/GRAMMAR_SPECIFICATION.md'));
const interpreter=await readFile(require.resolve('tbc-lib-js/lib/script/interpreter'));
const record={executedAt:new Date().toISOString(),sourceURL:'https://docs.utxocompiler.com/boilerplate-contracts/coinToss',sourceSHA256:sha(source),artifact:path.relative(lab,artifactPath),artifactSHA256:sha(artifactBytes),compilerSHA256:compilation.compilerSHA256,
 grammarSource:'Official v1.0.0 release doc/GRAMMAR_SPECIFICATION.md section 7',grammarSHA256:sha(grammar),sdk:'tbc-lib-js 1.0.31',interpreterSHA256:sha(interpreter),flags,
 notation:'Each stack is bottom-to-top from left to right. Equal fixture byte strings have combined symbolic labels; these are not extra stack items. PC is zero-based lock chunk index. activeBefore describes branch state before an opcode; ELSE/ENDIF controls are still processed in inactive branches.',
 total:results.length,passed:results.filter(x=>x.passed).length,accepted:results.filter(x=>x.actualAccepted).length,rejected:results.filter(x=>!x.actualAccepted).length,matchedCheckpoints:results.reduce((n,x)=>n+x.matchedCheckpoints,0),results,
 scope:'New local synthetic SDK traces of an existing unchanged official artifact. No recompilation, modified source/compiler, Docker, chain API, wallet, broadcast, Compose or migration. Ephemeral fixture secrets/keys/signatures remain in memory; only symbolic traces saved. Not official debugger, network deployment or a fairness proof.'};
await writeFile(path.join(output,'results.json'),JSON.stringify(record,null,2)+'\n');
console.log(JSON.stringify({output,total:record.total,passed:record.passed,accepted:record.accepted,rejected:record.rejected,matchedCheckpoints:record.matchedCheckpoints,cases:results.map(({trace,checkpoints,...r})=>r)},null,2));
