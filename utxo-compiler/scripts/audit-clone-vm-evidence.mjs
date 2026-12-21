#!/usr/bin/env node
// Independent Node crypto checks of saved synthetic fixtures; no VM rerun.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const lab=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
assert.equal(process.argv.length,2);
const require=createRequire(new URL('../../backend/package.json',import.meta.url));
const tbc=require('tbc-lib-js'),partial=require('tbc-lib-js/lib/util/partial-sha256');
const directory=path.join(lab,'output/clone-vm/2026-12-18T10-02-29-110Z');
const resultBytes=await readFile(path.join(directory,'results.json')),r=JSON.parse(resultBytes);
const hash=b=>createHash('sha256').update(b).digest(),hexhash=b=>hash(b).toString('hex');
const u64=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(n));return b;};
const original=Buffer.from(JSON.parse(await readFile(path.join(lab,'output/official-clone/2026-12-18T09-39-38-659Z/clone.json'),'utf8')).lock.hex,'hex');
assert.equal(r.results.length,14);assert.equal(r.baseline.matches,10);assert.equal(r.partitionControls.matches,2);assert.equal(r.adversarialProbe.unexpectedAcceptances,2);
const checks=[];
function describedOutputs(fields){
  const list=[];
  for(let i=0;i<3;i++){
    const [value,suffix,prefix,size]=fields.slice(i*4,i*4+4);
    if(!size.length){assert([value,suffix,prefix].every(x=>!x.length));continue;}
    list.push(Buffer.concat([value,Buffer.from(partial.partial_hash(suffix,prefix,size),'hex')]));
  }
  return hash(Buffer.concat(list));
}
for(const item of r.results){
  const bytes=await readFile(path.join(directory,item.name+'.fixture.json')),f=JSON.parse(bytes);
  const parent=new tbc.Transaction(f.parentHex),tx=new tbc.Transaction(f.currentHex);
  assert(f.syntheticUnsigned);assert.equal(parent.version,10);assert.equal(tx.version,10);
  assert.equal(parent.inputs[0].script.toBuffer().length,0);
  const pre=f.pre.map(h=>Buffer.from(h,'hex')),ctx=f.ctx.map(h=>Buffer.from(h,'hex'));
  const index=tx.inputs[0].outputIndex;
  assert.deepEqual(parent.outputs[index].script.toBuffer(),original);
  const header=Buffer.concat([pre[0],hash(Buffer.concat(pre.slice(1,4))),pre[4],describedOutputs(pre.slice(5))]);
  const parentMatches=header.equals(parent.newTxHeader().toBuffer())&&hash(hash(header)).equals(Buffer.from(tx.inputs[0].prevTxId).reverse());
  assert.equal(parentMatches,item.name!=='forged-parent-description');
  const actualOutputs=hash(Buffer.concat(tx.outputs.map(out=>Buffer.concat([u64(out.satoshis),hash(out.script.toBuffer())]))));
  assert.deepEqual(actualOutputs,tx.newTxHeader().toBuffer().subarray(80));
  const currentMatches=describedOutputs(ctx).equals(actualOutputs);
  assert.equal(currentMatches,item.name!=='false-current-output-description');
  const trace=JSON.parse(await readFile(path.join(directory,item.name+'.trace.json'),'utf8'));
  trace.forEach((s,i)=>assert.equal(s.pc,i));assert.equal(trace.at(-1).pc,item.stoppedAtChunk);
  const parsedUnlock=tbc.Script.fromHex(f.unlockingHex);
  assert.equal(parsedUnlock.chunks.length,item.suppliedPushes);
  if(item.actualAccepted){assert.equal(trace.length,246);assert.equal(item.finalTop,'01');assert.equal(item.stackItems,1);}
  if(item.category==='adversarial-partition-probe'){
    const next=tx.outputs[0].script.toBuffer();assert.equal(next.length,original.length);
    const differences=[...original].flatMap((n,i)=>n===next[i]?[]:[i]);assert.deepEqual(differences,[245]);
    assert.equal(original[245],tbc.Opcode.OP_1);assert.equal(next[245],tbc.Opcode.OP_0);
    const old=pre.slice(5+index*4,9+index*4),fresh=ctx.slice(0,4);
    assert.deepEqual(old[0],fresh[0]);assert.deepEqual(old[2],fresh[2]);assert.deepEqual(old[3],fresh[3]);assert.notDeepEqual(old[1],fresh[1]);
    assert.equal(partial.partial_hash(old[1],old[2],old[3]),hexhash(original));
    assert.equal(partial.partial_hash(fresh[1],fresh[2],fresh[3]),hexhash(next));
    assert.notEqual(hexhash(original),hexhash(next));
    assert(parentMatches&&currentMatches);assert.equal(item.actualAccepted,true);assert.equal(item.expectedAccepted,false);
    for(const pc of [95,206,212,239])assert(trace.some(s=>s.pc===pc&&s.branchActiveBefore&&s.opcode==='OP_EQUALVERIFY'&&!s.error));
    assert.equal(item.altstackItems,3); // Observed state, not a claim of universal required cleanup.
  }
  checks.push({name:item.name,parentCommitmentMatches:parentMatches,currentCommitmentMatches:currentMatches,completeTrace:true,fixtureSHA256:hexhash(bytes)});
}
const audit={executedAt:new Date().toISOString(),resultsSHA256:hexhash(resultBytes),fixtureGroupsChecked:checks.length,independentHashImplementation:'Node crypto SHA-256 / SHA-256d, compared to SDK transaction headers and actual scripts',vmRerun:false,checks,scope:'Read-only synthetic fixture/trace audit. Confirms the two unexpected SDK acceptances bind to real synthetic old/new outputs with different executable script bytes. Does not establish official node/network behaviour, exploitability, audit completeness or a fix.'};
await writeFile(path.join(directory,'independent-audit.json'),JSON.stringify(audit,null,2)+'\n');
console.log(JSON.stringify({directory,fixtureGroupsChecked:checks.length,unexpectedAcceptancesReconfirmed:2,vmRerun:false},null,2));
