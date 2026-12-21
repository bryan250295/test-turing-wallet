#!/usr/bin/env node
// Official HTML snapshot / source extraction only; never executes downloaded code.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const lab=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
if(process.argv.includes('--help')){console.log('Usage: node utxo-compiler/scripts/capture-official-auction.mjs\nDownload the official HTTPS Auction page, preserve raw HTML, decode its unique code block without rule edits, and save source identity. No Docker, compiler, VM, wallet, API, migration, deployment or broadcast.');process.exit(0);}
assert.equal(process.argv.length,2);
const url='https://docs.utxocompiler.com/boilerplate-contracts/auction',sha=b=>createHash('sha256').update(b).digest('hex');
const fetched=spawnSync('curl',['--fail','--silent','--show-error','--location','--proto','=https','--proto-redir','=https','--connect-timeout','10','--max-time','30','--write-out','\n__FETCH_STATUS__%{http_code} %{url_effective}',url],{encoding:'utf8',timeout:35000,maxBuffer:4*1024*1024});
assert.equal(fetched.status,0,fetched.stderr||fetched.error?.message);
const marker=fetched.stdout.lastIndexOf('\n__FETCH_STATUS__');assert(marker>0);
const status=fetched.stdout.slice(marker).match(/__FETCH_STATUS__(\d+) (\S+)/);assert.equal(status[1],'200');assert.equal(status[2],url);
const html=fetched.stdout.slice(0,marker);assert.match(html,/<title>Auction \| UTXO Compiler<\/title>/);
const directory=path.join(lab,'output/official-auction-source',new Date().toISOString().replace(/[:.]/g,'-'));await mkdir(directory,{recursive:true});
await writeFile(path.join(directory,'auction.html'),html);
const blocks=[...html.matchAll(/<pre\b[^>]*>[\s\S]*?<code\b[^>]*>([\s\S]*?)<\/code>[\s\S]*?<\/pre>/g)];
const entities={lt:'<',gt:'>',amp:'&',quot:'"',apos:"'",nbsp:' '};
const decoded=blocks.map(b=>b[1].replace(/<[^>]*>/g,'').replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos|nbsp);/gi,(_,e)=>e[0]==='#'?String.fromCodePoint(e[1].toLowerCase()==='x'?parseInt(e.slice(2),16):parseInt(e.slice(1),10)):entities[e.toLowerCase()]).replace(/\r\n?/g,'\n').replace(/\n*$/,'\n'));
const candidates=decoded.filter(code=>/^Contract Auction:/m.test(code));assert.equal(candidates.length,1,'Expected one exact Auction contract block');const code=candidates[0];
assert.match(code,/^# Each bid/);assert.equal((code.match(/^Contract Auction:/gm)||[]).length,1);assert.match(code,/Push\(self\.bidder\)\n$/);
assert.match(code,/def main\(sig: hex, newBidder: hex, ctx: CurrentTX, pretx: PreTX, path: number\):/);
await writeFile(path.join(directory,'source.snapshot.ct'),code);
const target=path.join(lab,'contracts/official/auction.ct'),previous=await readFile(target).catch(e=>{if(e.code!=='ENOENT')throw e;return null;});
if(previous)assert.equal(sha(previous),sha(code),'Official source changed; do not overwrite prior baseline');else await writeFile(target,code);
assert.equal(sha(await readFile(target)),sha(code));
const record={recordedOn:'2026-12-19',capturedAt:new Date().toISOString(),evidenceType:'official-source capture and static research; not compiler or VM verification',sourceURL:url,httpStatus:200,effectiveURL:status[2],rawHTML:path.relative(lab,path.join(directory,'auction.html')),htmlSHA256:sha(html),sourcePath:'contracts/official/auction.ct',sourceSHA256:sha(code),sourceBytes:Buffer.byteLength(code),sourceLines:code.trimEnd().split('\n').length,codeBlocks:blocks.length,selectedContractBlocks:candidates.length,blockHeadings:decoded.map(c=>c.split('\n')[0]),normalization:'Decode HTML markup/entities; normalize LF and one final LF only. Preserve source comments, indentation and rules.',sourceUnmodified:true,compilerExecuted:false,vmExecuted:false,networkDeployed:false,scope:'Downloaded public documentation only. No downloaded scripts executed, Docker, compiler, VM, chain API, wallet, signing, migration, deployment or broadcast.'};
await writeFile(path.join(lab,'evidence/2026-12-19-auction-source.json'),JSON.stringify(record,null,2)+'\n');
console.log(JSON.stringify(record,null,2));
