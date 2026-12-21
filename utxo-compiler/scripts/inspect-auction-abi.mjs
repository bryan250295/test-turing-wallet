#!/usr/bin/env node
// Static inspection of saved original compilation, not contract execution.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const lab=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
if(process.argv.includes('--help')){console.log('Usage: node utxo-compiler/scripts/inspect-auction-abi.mjs\nFive static identity/constructor/ABI/struct-unlock/template checks on saved Auction compilation. No compiler, Docker, --fill, VM, network, keys, signing, deployment or broadcast.');process.exit(0);}
assert.equal(process.argv.length,2);
const sha=b=>createHash('sha256').update(b).digest('hex'),directory=path.join(lab,'output/official-auction/2026-12-19T11-04-29-486Z');
const bytes=await readFile(path.join(directory,'auction.json')),a=JSON.parse(bytes),record=JSON.parse(await readFile(path.join(directory,'compile-results.json'),'utf8'));
const source=await readFile(path.join(lab,'contracts/official/auction.ct')),log=(await readFile(path.join(directory,'compile.log'),'utf8')).replace(/\x1b\[[0-9;]*m/g,'');
const checks=[],check=(name,fn)=>{fn();checks.push({name,passed:true});};
check('original source/release record/artifact identities and compile diagnostics',()=>{
 assert.equal(sha(source),'99cde869ed7f548bdb10d5d5bb2079645c7b09e8eba96fe435e62dde7744a0c6');
 assert.equal(sha(bytes),'85cd052b12ec583d854782f06cafc584afa781c09dae05c3389fe21ff02f9227');
 assert.equal(record.sourceSHA256,sha(source));assert.equal(record.artifactSHA256,sha(bytes));
 assert.equal(record.compilerSHA256,'30fd6514acb78ba944a9475865658b5796330942afcb97202c7b7d510ff2221c');
 assert.equal(record.exitCode,0);assert.equal(record.artifactCreated,true);assert.equal(record.fillExecuted,false);
 assert.deepEqual(record.arguments,['/contracts/auction.ct','--asa']);assert.equal((log.match(/warning:/g)||[]).length,32);assert.match(log,/Compilation completed with 32 warning\(s\)/);
 assert.equal(a.metadata.git_commit_hash,'c77cbc151677cb16ddf96ae71457ff8e1ad49210');assert.equal(a.metadata.compiler_capabilities.script_verification,false);
});
const constructor=[{name:'auctionDeadline',type:'hex4'},{name:'auctioneer',type:'hex33'},{name:'bidder',type:'hex33'}];
check('constructor parameter names and fixed-width types match source',()=>{
 assert.deepEqual(a.constructorParams,constructor);assert.match(source.toString(),/def __init__\(auctionDeadline: hex4, auctioneer: hex33, bidder: hex33\):/);
});
const params=[{name:'sig',type:'hex'},{name:'newBidder',type:'hex'},{name:'ctx',type:'CurrentTX'},{name:'pretx',type:'PreTX'},{name:'path',type:'number'}];
check('single public main ABI with five arguments, not constructor invocation',()=>{
 assert.deepEqual(a.abi,[{type:'function',name:'main',index:0,params}]);assert.deepEqual(a.functions,[{name:'main',type:'public',params}]);
});
const fields=[...a.unlock.main.matchAll(/<([^<>]+)>/g)].map(m=>m[1]);assert.equal(fields.map(s=>'<'+s+'>').join(''),a.unlock.main);
const normalized=fields.map(s=>s.replace(/\[(0x[0-9a-f]+)\]/g,(_,v)=>{const i={'0x00':0,'0x51':1,'0x52':2}[v];assert.notEqual(i,undefined);return '['+i+']';}));
const outputs=base=>[0,1,2].flatMap(i=>[`${base}.Outputs[${i}].Value`,...['SuffixData','PartialHash','Size'].map(k=>`${base}.Outputs[${i}].LockingScript.${k}`)]);
check('five structs and exact 32-field main unlock expansion',()=>{
 assert.deepEqual(Object.fromEntries(a.structs.map(s=>[s.name,s.fields])),{
  Script:[{name:'SuffixData',type:'string'},{name:'PartialHash',type:'string'},{name:'Size',type:'number'}],
  Output:[{name:'Value',type:'number'},{name:'LockingScript',type:'Script'}],Input:[{name:'Data',type:'__compound__'}],
  PreTX:[{name:'VLIO',type:'string'},{name:'Inputs',type:'Input[3]'},{name:'UnlockingScriptHash',type:'string'},{name:'Outputs',type:'Output[3]'}],CurrentTX:[{name:'Outputs',type:'Output[3]'}],
 });
 assert.deepEqual(normalized,['sig','newBidder',...outputs('ctx'),'pretx.VLIO',...[0,1,2].map(i=>`pretx.Inputs[${i}].Data`),'pretx.UnlockingScriptHash',...outputs('pretx'),'path']);assert.equal(normalized.length,32);
});
const placeholders=[...a.lock.hex.matchAll(/<([^<>]+)>/g)].map(m=>m[1]),literal=a.lock.hex.replace(/<[^<>]+>/g,'');
check('unfilled template and branch opcode shape, without instantiation or VM',()=>{
 assert.deepEqual(placeholders,['self.auctionDeadline4','self.auctioneer33','self.bidder33']);
 assert.deepEqual([...a.lock.asm.matchAll(/<([^<>]+)>/g)].map(m=>m[1]),placeholders);
 assert.match(literal,/^(?:[0-9a-f]{2})+$/);assert.equal(literal.length/2,281);
 assert.match(a.lock.asm,/^OP_1 OP_EQUAL OP_IF /);assert.match(a.lock.asm,/OP_ENDIF OP_1 OP_RETURN ffff <self.bidder33>$/);
 const tokens=a.lock.asm.split(/\s+/);assert.equal(tokens.filter(x=>x==='OP_PARTIAL_HASH').length,6);assert.equal(tokens.filter(x=>x==='OP_CHECKSIGVERIFY').length,1);
});
const warningCategories={keepResultUnused:(log.match(/warning: Function 'Keep'/g)||[]).length,pushResultUnused:(log.match(/warning: Function 'Push'/g)||[]).length,unusedVariable:(log.match(/warning: Variable '/g)||[]).length,invalidRebinding:(log.match(/warning: Invalid rebinding/g)||[]).length,generatedElementAssignment:(log.match(/warning: assigning a generated script element/g)||[]).length};
assert.equal(Object.values(warningCategories).reduce((a,b)=>a+b,0),32);
const output=path.join(lab,'output/auction-abi',new Date().toISOString().replace(/[:.]/g,'-'));await mkdir(output,{recursive:true});
const result={recordedOn:'2026-12-19',executedAt:new Date().toISOString(),evidenceType:'five static compilation-artifact checks, not spend tests',compilationDirectory:path.relative(lab,directory),sourceSHA256:sha(source),artifactSHA256:sha(bytes),compileExitCode:0,warningCount:32,warningCategories,checks,constructorParams:constructor,abi:a.abi,unlockFieldCount:32,unlockPushOrder:normalized.map((field,i)=>({push:i+1,field})),lockPlaceholders:placeholders,fixedLiteralBytes:281,fixedBytesMeaning:'Literal bytes in unfilled template only; not final instantiated script length.',templateInstantiated:false,fillExecuted:false,vmExecuted:false,vmCases:0,scope:'Read saved compiler artifacts only. No compiler rerun, Docker, placeholder filling, transaction, API, wallet, signing, debugger, migration, deployment or broadcast.'};
await writeFile(path.join(output,'results.json'),JSON.stringify(result,null,2)+'\n');await writeFile(path.join(lab,'evidence/2026-12-19-auction-abi.json'),JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify({output,staticChecks:'5/5',compileExitCode:0,warningCount:32,warningCategories,constructorParams:constructor,mainParams:params,unlockFieldCount:32,pushGroups:['sig','newBidder','ctx12','pretx17','path'],lockPlaceholders:placeholders,templateInstantiated:false,vmCases:0},null,2));
