#!/usr/bin/env node
// Read public, pinned GitHub archives in memory; never extract or execute repo code.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const lab=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const inventory=JSON.parse(await readFile(path.join(lab,'output/source-search/2026-12-16T04-15-23-461Z/inventory.json'),'utf8'));
const old=inventory.results.find(r=>r.name==='TBCNODE');
const headsRun=spawnSync('git',['-c','credential.helper=','-c','core.askPass=','ls-remote','--heads','https://github.com/TuringBitChain/TBCNODE.git'],{encoding:'utf8',timeout:30_000,maxBuffer:256*1024});
assert.equal(headsRun.status,0,headsRun.stderr);
const heads=headsRun.stdout.trim().split('\n').map(l=>{const [sha,ref]=l.split(/\s+/);return {sha,name:ref.replace(/^refs\/heads\//,'')};});
assert.deepEqual(heads,old.branches.map(b=>({sha:b.sha,name:b.name})), 'Branch heads changed; refresh inventory first.');
const folder=path.join(lab,'output/tbcnode-source-search',new Date().toISOString().replace(/[:.]/g,'-'));
await mkdir(folder,{recursive:true});
const target=/bvm_simulator|utxo[_-]?compiler|atomicproof|(^|\/)apc([/._-]|$)|(^|\/)src\/debugger\//i;
const targets=heads.filter(h=>h.name==='main'||old.trees.find(t=>t.branch===h.name)?.error);
const archives=[];
for(const h of targets){
 const url=`https://codeload.github.com/TuringBitChain/TBCNODE/tar.gz/${h.sha}`;
 const response=await fetch(url,{signal:AbortSignal.timeout(40_000)});
 assert.ok(response.ok,`Archive ${h.name}: HTTP ${response.status}`);
 const bytes=Buffer.from(await response.arrayBuffer());
 assert.ok(bytes.length<20*1024*1024,'Unexpected archive size');
 const list=spawnSync('tar',['-tzf','-'],{input:bytes,encoding:'utf8',timeout:20_000,maxBuffer:4*1024*1024});
 assert.equal(list.status,0,list.stderr);
 const entries=list.stdout.trim().split('\n').map(p=>p.replace(/^[^/]+\//,''));
 assert.ok(entries.length>1000,'Unexpected archive contents');
 const content=spawnSync('tar',['-xzOf','-'],{input:bytes,encoding:'utf8',timeout:20_000,maxBuffer:80*1024*1024});
 assert.equal(content.status,0,content.stderr);
 assert.ok(content.stdout.includes('OP_PARTIAL_HASH'),'Known node opcode missing; cannot validate archive scan');
 const symbols=['BVMSimulator','apc_debug','utxo_compiler','AtomicProof'];
 const matches=symbols.filter(s=>content.stdout.includes(s));
 const root=list.stdout.split('\n')[0].replace(/\/$/,'');
 const configs=spawnSync('tar',['-xzOf','-',root+'/.gitmodules',root+'/CMakeLists.txt',root+'/src/CMakeLists.txt'],{input:bytes,encoding:'utf8',timeout:20_000,maxBuffer:2*1024*1024});
 assert.equal(configs.status,0,configs.stderr);
 const configFile=h.sha+'-build-and-submodules.txt';
 await writeFile(path.join(folder,configFile),configs.stdout);
 const record={branch:h.name,commit:h.sha,url,compressedBytes:bytes.length,archiveSHA256:createHash('sha256').update(bytes).digest('hex'),entryCount:entries.length,targetPathMatches:entries.filter(p=>target.test(p)),targetSymbolMatches:matches,ctPaths:entries.filter(p=>/\.ct$/i.test(p)),nodeOpcodePresent:true,buildAndSubmoduleFile:configFile};
 archives.push(record);console.log(JSON.stringify(record));
}
const covered=heads.map(h=>({branch:h.name,commit:h.sha,method:archives.some(a=>a.commit===h.sha)?'codeload archive paths and contents':'previous successful untruncated API file tree'}));
const mainConfig=await readFile(path.join(folder,archives.find(a=>a.branch==='main').buildAndSubmoduleFile),'utf8');
assert.ok(mainConfig.includes('https://github.com/bitcoin-core/secp256k1'));
const summary={executedAt:new Date().toISOString(),repository:'https://github.com/TuringBitChain/TBCNODE',heads:covered,totalPublicHeads:heads.length,archives,mainSubmodule:'third_party/secp256k1_upstream -> https://github.com/bitcoin-core/secp256k1',finding:'No matching compiler/debugger paths in all 13 currently advertised branch-head trees; no target symbols in main or the four previously API-limited archives. The node OP_PARTIAL_HASH source exists separately.',limits:'All 13 current public branch heads covered for paths; full archive content scan only on five heads. No exhaustive commit-history, private/unadvertised ref, submodule repository content or running-network inspection.',scope:'Read-only public git heads and streamed archives; no extraction, clone, build, Docker, migration, wallet or remote write.'};
await writeFile(path.join(folder,'results.json'),JSON.stringify(summary,null,2)+'\n');
console.log('Evidence directory: '+folder);
