#!/usr/bin/env node
// Read-only public GitHub inventory. Never treats an HTTP failure as an empty tree.
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const lab=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const out=path.join(lab,'output/source-search',new Date().toISOString().replace(/[:.]/g,'-'));
await mkdir(out,{recursive:true});
const responses=[];
let remaining=Infinity;
async function api(route){
 const url='https://api.github.com'+route;
 if(remaining<=0)return {error:{status:0,message:'Not requested: public API quota exhausted',url}};
 const r=await fetch(url,{headers:{Accept:'application/vnd.github+json','User-Agent':'LearningMaterials-source-inspection'},signal:AbortSignal.timeout(25_000)});
 const body=await r.json();
 const headerRemaining=r.headers.get('x-ratelimit-remaining');
 if(headerRemaining!==null)remaining=Math.min(remaining,Number(headerRemaining));
 responses.push({url,status:r.status,remaining:r.headers.get('x-ratelimit-remaining')});
 if(!r.ok)return {error:{status:r.status,message:r.status===403?'Public API access/rate limit; tree not inspected':body.message,url}};
 return {body,link:r.headers.get('link')};
}
const listing=await api('/orgs/TuringBitChain/repos?per_page=100&type=public');
if(listing.error)throw Error(JSON.stringify(listing.error));
if(listing.link?.includes('rel="next"'))throw Error('Repository listing is paginated; do not report completeness.');
const repos=listing.body;
const exact=/bvm_simulator|utxo[_-]?compiler|atomicproof|(^|\/)apc([/._-]|$)|(^|\/)src\/debugger\//i;
const candidates=['TBCNODE','tbc-lib-js','tbc-contract','LearningMaterials','Tools','Document','Wallet','general-tools'];
let cursor=0;
const results=new Array(repos.length);
async function worker(){while(cursor<repos.length){
 const i=cursor++,r=repos[i];
 const record={name:r.name,url:r.html_url,fork:r.fork,description:r.description,defaultBranch:r.default_branch,metadataSizeKiB:r.size,trees:[]};
 const branches=candidates.includes(r.name)?await api(`/repos/TuringBitChain/${r.name}/branches?per_page=100`):null;
 if(branches?.error)record.branchInspectionError=branches.error;
 if(branches?.body){record.branches=branches.body.map(b=>({name:b.name,sha:b.commit.sha}));record.branchListPaginated=!!branches.link?.includes('rel="next"');}
 const refs=[{name:r.default_branch,sha:null}];
 if(record.branches)for(const b of record.branches)if(b.name!==r.default_branch)refs.push(b);
 for(const ref of refs){
  const t=await api(`/repos/TuringBitChain/${r.name}/git/trees/${encodeURIComponent(ref.sha||ref.name)}?recursive=1`);
  if(t.error){record.trees.push({branch:ref.name,error:t.error});continue;}
  const entries=t.body.tree||[];
  record.trees.push({branch:ref.name,rootTreeSHA:t.body.sha,truncated:!!t.body.truncated,entryCount:entries.length,
   exactPathHits:entries.filter(e=>exact.test(e.path)).map(e=>({path:e.path,sha:e.sha,type:e.type})),
   contractSourcePaths:entries.filter(e=>/\.ct$/i.test(e.path)).map(e=>e.path),
   compilerNamedPaths:entries.filter(e=>/compiler/i.test(e.path)).map(e=>e.path).slice(0,30),
   roots:entries.filter(e=>!e.path.includes('/')).map(e=>e.path)});
 }
 results[i]=record;
 console.log(JSON.stringify({name:record.name,branches:record.branches?.map(b=>b.name),trees:record.trees.map(t=>({branch:t.branch,entries:t.entryCount,truncated:t.truncated,hits:t.exactPathHits,error:t.error?.status}))}));
}}
await Promise.all([worker(),worker(),worker()]);
const summary={executedAt:new Date().toISOString(),scope:'Unauthenticated public organization API only; all listed default trees plus returned branches of eight relevant first-party repositories; no code downloads, builds, private repositories or external writes.',organization:'https://github.com/TuringBitChain',repositoryCount:repos.length,
 target:{compilerCommit:'c77cbc151677cb16ddf96ae71457ff8e1ad49210',paths:['src/debugger/vm/bvm_simulator.cpp','src/debugger/vm/bvm_simulator.h'],symbol:'apc_debug::BVMSimulator::op_partial_hash()'},
 results,responses};
await writeFile(path.join(out,'inventory.json'),JSON.stringify(summary,null,2)+'\n');
console.log('Saved public inventory: '+out+'/inventory.json');
console.log('HTTP errors, truncated trees and unexamined branches remain limitations, not evidence of absence.');
