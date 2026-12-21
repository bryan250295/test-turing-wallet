#!/usr/bin/env node
// Static checks of this pinned artifact only. Does not execute the script in a VM.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const lab=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
if(process.argv.length===3&&process.argv[2]==='--help'){
  console.log('Usage: node utxo-compiler/scripts/inspect-clone-abi.mjs\nReads the pinned official Clone compilation, checks identities, ABI, structs, 29 serialized field labels and script parsing, and writes static-check evidence. No compiler, Docker, VM execution, network, signing, wallet, migration or broadcast.');process.exit(0);
}
assert.equal(process.argv.length,2,'Unexpected arguments');
const require=createRequire(new URL('../../backend/package.json',import.meta.url));
assert.equal(require('tbc-lib-js/package.json').version,'1.0.31');
const tbc=require('tbc-lib-js'),sha=b=>createHash('sha256').update(b).digest('hex');
const directory=path.join(lab,'output/official-clone/2026-12-18T09-39-38-659Z');
const bytes=await readFile(path.join(directory,'clone.json')),artifact=JSON.parse(bytes);
const record=JSON.parse(await readFile(path.join(directory,'compile-results.json'),'utf8'));
const source=await readFile(path.join(lab,'contracts/official/clone.ct'));
const log=(await readFile(path.join(directory,'compile.log'),'utf8')).replace(/\x1b\[[0-9;]*m/g,'');
const checks=[];
function check(name,fn){fn();checks.push({name,passed:true});}
check('official source, original compiler record and generated artifact identities',()=>{
  assert.equal(sha(source),'d209c57bd3ec942808d7938333fc572ba498bec611636a603075ac7c44df5233');
  assert.equal(sha(bytes),'e899349461d9767c9e137df13f1cda14738ad86f6db4b95b04d9bdea395d25c0');
  assert.equal(record.sourceSHA256,sha(source));assert.equal(record.artifactSHA256,sha(bytes));
  assert.equal(record.compilerSHA256,'30fd6514acb78ba944a9475865658b5796330942afcb97202c7b7d510ff2221c');
  assert.equal(record.exitCode,0);assert.equal(record.artifactCreated,true);
  assert.deepEqual(record.arguments,['/contracts/clone.ct','--asa']);
  assert.match(log,/Compilation completed with 30 warning\(s\)/);
  assert.equal((log.match(/warning:/g)||[]).length,30);
});
check('two public ABI functions in source execution order',()=>{
  assert.deepEqual(artifact.abi,[
    {type:'function',name:'getCountFromPreTX',index:0,params:[{name:'pretx',type:'PreTX'}]},
    {type:'function',name:'verifyCurrentTX',index:1,params:[{name:'ctx',type:'CurrentTX'}]},
  ]);
  assert.deepEqual(artifact.functions.map(f=>[f.name,f.type,f.params]),artifact.abi.map(f=>[f.name,'public',f.params]));
});
check('five observed structs and their fixed three-slot array layouts',()=>{
  assert.deepEqual(Object.fromEntries(artifact.structs.map(s=>[s.name,s.fields])),{
    Script:[{name:'SuffixData',type:'string'},{name:'PartialHash',type:'string'},{name:'Size',type:'number'}],
    Output:[{name:'Value',type:'number'},{name:'LockingScript',type:'Script'}],
    Input:[{name:'Data',type:'__compound__'}],
    PreTX:[{name:'VLIO',type:'string'},{name:'Inputs',type:'Input[3]'},{name:'UnlockingScriptHash',type:'string'},{name:'Outputs',type:'Output[3]'}],
    CurrentTX:[{name:'Outputs',type:'Output[3]'}],
  });
});
function labels(name){
  const template=artifact.unlock[name],tokens=[...template.matchAll(/<([^<>]+)>/g)].map(m=>m[1]);
  assert.equal(tokens.map(x=>'<'+x+'>').join(''),template);
  return tokens.map(s=>s.replace(/\[(0x[0-9a-f]+)\]/g,(_,n)=>{
    const i={'0x00':0,'0x51':1,'0x52':2}[n];assert.notEqual(i,undefined);return '['+i+']';
  }));
}
const outputLabels=base=>Array.from({length:3},(_,i)=>[`${base}.Outputs[${i}].Value`,...['SuffixData','PartialHash','Size'].map(k=>`${base}.Outputs[${i}].LockingScript.${k}`)]).flat();
const pre=labels('getCountFromPreTX'),ctx=labels('verifyCurrentTX');
check('17 parent and 12 current field labels match exact unlock templates',()=>{
  assert.deepEqual(pre,['pretx.VLIO',...[0,1,2].map(i=>`pretx.Inputs[${i}].Data`),'pretx.UnlockingScriptHash',...outputLabels('pretx')]);
  assert.deepEqual(ctx,outputLabels('ctx'));
  assert.equal(pre.length,17);assert.equal(ctx.length,12);
});
let script;
check('256-byte concrete lock parses and roundtrips without VM execution',()=>{
  assert.match(artifact.lock.hex,/^(?:[0-9a-f]{2})+$/);
  script=tbc.Script.fromHex(artifact.lock.hex);
  assert.equal(script.toHex(),artifact.lock.hex);assert.equal(script.toBuffer().length,256);
  assert(!artifact.lock.hex.includes('<'));assert(!artifact.lock.asm.includes('<self.'));
  for(const [op,n] of [['OP_PARTIAL_HASH',6],['OP_PUSH_META',3],['OP_EQUALVERIFY',8]])assert.equal(artifact.lock.asm.split(/\s+/).filter(t=>t===op).length,n);
  assert(!/\bOP_CHECKSIG(?:VERIFY)?\b/.test(artifact.lock.asm));
  assert.match(artifact.lock.asm,/OP_3 OP_LESSTHAN OP_1 OP_EQUAL OP_RETURN ffffffffffffff$/);
  assert.equal(artifact.metadata.compiler_capabilities.script_verification,false);
});
const output=path.join(lab,'output/clone-abi',new Date().toISOString().replace(/[:.]/g,'-'));
await mkdir(output,{recursive:true});
const result={executedAt:new Date().toISOString(),compilationDirectory:path.relative(lab,directory),sourceSHA256:sha(source),artifactSHA256:sha(bytes),codeSHA256:sha(script.toBuffer()),compilerSHA256:record.compilerSHA256,compileExitCode:record.exitCode,warningCount:30,warningCategories:{keepResultUnused:9,unusedVariable:4,invalidRebinding:10,generatedElementAssignment:7},mappingChecks:checks,abiExecutionOrder:artifact.abi.map(x=>x.name),documentedPushGroupOrder:['CurrentTX','PreTX'],parentFieldCount:pre.length,currentFieldCount:ctx.length,pushFields:[...ctx,...pre].map((field,i)=>({push:i+1,field})),lockBytes:script.toBuffer().length,asmTokens:artifact.lock.asm.split(/\s+/).length,sdkParser:'tbc-lib-js 1.0.31',vmExecuted:false,vmCases:0,scope:'Five static artifact/identity/ABI checks, not five contract-spend tests. Public function execution/push order follows official deployment guide and is not a VM observation this turn. No compiler rerun, Docker, API, wallet, signing, debugger, migration, deployment or broadcast.'};
await writeFile(path.join(output,'results.json'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify({output,...result},null,2));
