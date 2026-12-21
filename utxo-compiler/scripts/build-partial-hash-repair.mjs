#!/usr/bin/env node
// LOCAL EXPERIMENTAL COPY ONLY. Never replaces the cached official executable.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,writeFile,mkdir,chmod} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
if(process.argv.includes('--help')) {
  console.log('Usage: node utxo-compiler/scripts/build-partial-hash-repair.mjs\nBuilds a pinned, isolated EXPERIMENTAL ELF copy and native SHA256 tests. Does not run Docker or install/replace the compiler. Actual debugger validation is a separate command.');
  process.exit(0);
}
assert.equal(process.argv.length,2);
const lab=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const hash=b=>createHash('sha256').update(b).digest('hex');
const base=path.join(lab,'.cache/utxo_compiler-v1.0.0/bin/utxo_compiler');
const original=await readFile(base);
const originalSHA256=hash(original);
assert.equal(originalSHA256,'30fd6514acb78ba944a9475865658b5796330942afcb97202c7b7d510ff2221c');
const out=path.join(lab,'output/partial-hash-repair',new Date().toISOString().replace(/[:.]/g,'-'));
await mkdir(out,{recursive:true});
const source=path.join(lab,'repairs/partial-hash-v1/resume-sha256.c');
const harness=path.join(lab,'repairs/partial-hash-v1/native-harness.c');
const object=path.join(out,'resume-sha256.o'), native=path.join(out,'native-harness');
function run(cmd,args,input) {
  const r=spawnSync(cmd,args,{input,encoding:'utf8',timeout:30_000,maxBuffer:4*1024*1024});
  assert.equal(r.status,0,r.error?.message||r.stderr);return r.stdout;
}
const toolchain=run('clang',['--version']);
const flags=['--target=x86_64-unknown-linux-gnu','-Os','-ffreestanding','-fno-builtin','-fno-stack-protector','-fno-asynchronous-unwind-tables','-fno-unwind-tables','-fPIC','-mno-red-zone'];
run('clang',[...flags,'-c',source,'-o',object]);
run('clang',['-std=c11','-O1','-DREPAIR_NATIVE_TEST','-Wall','-Wextra','-Werror',source,harness,'-o',native]);
const require=createRequire(new URL('../../backend/package.json',import.meta.url));
const partial=require('tbc-lib-js/lib/util/partial-sha256');
const tbc=require('tbc-lib-js');
assert.equal(require('tbc-lib-js/package.json').version,'1.0.31');
const IV='6a09e667bb67ae853c6ef372a54ff53a510e527f9b05688c1f83d9ab5be0cd19';
assert.equal(IV.length,64);
const vectors=[];
for(const total of [0,1,55,56,63,64,65,119,120,127,128,129,191,192,193,255,256,257,319,320,329,511,512,513,1024,2048,4096]) {
  const full=Buffer.from(Array.from({length:total},(_,i)=>(i*29+total*7)&255));
  const counts=[...new Set([0,Math.min(64,Math.floor(total/64)*64),Math.floor(total/64)*64])];
  for(const processed of counts) {
    const midstate=processed?partial.calculate_partial_hash(full.subarray(0,processed)):IV;
    vectors.push({name:`synthetic-${total}-prefix-${processed}`,midstate,processed,suffix:full.subarray(processed).toString('hex'),expected:hash(full)});
  }
}
const prior=JSON.parse(await readFile(path.join(lab,'output/debugger-partial-hash/2026-12-16T03-34-01-669Z/results.json')));
for(const v of prior.results.filter(v=>v.midstate))vectors.push({name:v.name,midstate:v.midstate,processed:v.processedPrefixBytes,suffix:v.suffix,expected:v.expectedSHA256});
const input=vectors.map(v=>`${v.midstate} ${v.processed} ${v.suffix||'-'}`).join('\n')+'\n';
await writeFile(path.join(out,'native-vectors.txt'),input);
const actual=run(native,[],input).trim().split('\n');
assert.equal(actual.length,vectors.length);
vectors.forEach((v,i)=>{assert.equal(actual[i],v.expected,v.name);v.actual=actual[i];});
assert.equal(run(native,[],`${IV} 1 -\n`).trim(),'INVALID');
const numbers=['','00','80','01','81','7f','ff','8000','8080','ff00','0180','0100','0100000000000000','0200000000000000','0500000000000000','ffffff7f','ffffffffffffff7f','ffffffffffffffff'];
const numericActual=run(native,['--bin2num'],numbers.map(h=>h||'-').join('\n')+'\n').trim().split('\n');
assert.equal(numericActual.length,numbers.length);
const numericTests=numbers.map((hex,i)=>{const expected=tbc.crypto.BN.fromScriptNumBuffer(Buffer.from(hex,'hex')).toString(10);assert.equal(numericActual[i],expected);return {hex,expected,actual:numericActual[i]};});
await writeFile(path.join(out,'native-results.json'),JSON.stringify({executedAt:new Date().toISOString(),scope:'Native algorithm core, NOT the Linux debugger or full node',passed:vectors.length,total:vectors.length,invalidAlignmentRejectedByCore:true,vectors},null,2)+'\n');
await writeFile(path.join(out,'native-bin2num-results.json'),JSON.stringify({executedAt:new Date().toISOString(),scope:'Native signed LE decoder, <=8 bytes only; NOT debugger execution',passed:numericTests.length,total:numericTests.length,tests:numericTests},null,2)+'\n');

// Restricted ELF64 parser/linker: only .text/.rodata and PC32/PLT32 relocations.
// Unknown sections, external symbols, relocations or base versions fail closed.
function elf(b) {
  assert.equal(b.subarray(0,6).toString('hex'),'7f454c460201');
  assert.equal(b.readUInt16LE(18),62);
  const off=Number(b.readBigUInt64LE(40)),step=b.readUInt16LE(58),count=b.readUInt16LE(60),strIndex=b.readUInt16LE(62);
  const strOff=Number(b.readBigUInt64LE(off+strIndex*step+24));
  const str=(offset)=>b.subarray(offset,b.indexOf(0,offset)).toString();
  const sections=Array.from({length:count},(_,index)=>{
    const p=off+index*step;
    return {index,name:str(strOff+b.readUInt32LE(p)),type:b.readUInt32LE(p+4),flags:Number(b.readBigUInt64LE(p+8)),address:Number(b.readBigUInt64LE(p+16)),offset:Number(b.readBigUInt64LE(p+24)),size:Number(b.readBigUInt64LE(p+32)),link:b.readUInt32LE(p+40),info:b.readUInt32LE(p+44),align:Number(b.readBigUInt64LE(p+48)),entsize:Number(b.readBigUInt64LE(p+56))};
  });return {b,sections,str};
}
const obj=elf(await readFile(object));assert.equal(obj.b.readUInt16LE(16),1);
const allocated=obj.sections.filter(s=>(s.flags&2)&&s.size);
assert.deepEqual(allocated.map(s=>s.name).sort(),['.rodata','.text']);
const syms=obj.sections.find(s=>s.type===2);assert(syms);
const strings=obj.sections[syms.link];
const symbols=Array.from({length:syms.size/syms.entsize},(_,i)=>{
  const p=syms.offset+i*syms.entsize;
  return {name:obj.str(strings.offset+obj.b.readUInt32LE(p)),section:obj.b.readUInt16LE(p+6),value:Number(obj.b.readBigUInt64LE(p+8))};
});
const align=(n,a)=>Math.ceil(n/a)*a;
const phoff=Number(original.readBigUInt64LE(32)),phsize=original.readUInt16LE(54),phnum=original.readUInt16LE(56);
assert.equal(phsize,56);assert.equal(phnum,13);assert.equal(phoff,64);
const phdrs=Array.from({length:phnum},(_,i)=>Buffer.from(original.subarray(phoff+i*phsize,phoff+(i+1)*phsize)));
const loads=phdrs.filter(p=>p.readUInt32LE(0)===1);
const endVA=Math.max(...loads.map(p=>Number(p.readBigUInt64LE(16)+p.readBigUInt64LE(40))));
// Keep relocated PHDR at base+e_phoff as well as inside a PT_LOAD. Older Linux
// loaders used by Docker Desktop need this identity for the main executable.
// A first candidate at the smaller endVA booted only through ld.so, not directly.
const segmentFile=align(Math.max(original.length,endVA),4096),segmentVA=segmentFile;
const newCount=phnum+1,tableSize=newCount*phsize;
const placement=new Map();let used=align(tableSize,16);
for(const s of allocated){used=align(used,Math.max(s.align,1));placement.set(s.index,{offset:used,va:segmentVA+used});used+=s.size;}
const appended=Buffer.alloc(used);
for(const s of allocated)obj.b.copy(appended,placement.get(s.index).offset,s.offset,s.offset+s.size);
const relocationChecks=[];
for(const rel of obj.sections.filter(s=>s.type===4)) {
  assert(placement.has(rel.info));assert.equal(rel.entsize,24);
  const target=placement.get(rel.info);
  for(let i=0;i<rel.size;i+=rel.entsize){
    const p=rel.offset+i,offset=Number(obj.b.readBigUInt64LE(p)),info=obj.b.readBigUInt64LE(p+8),type=Number(info&0xffffffffn),sym=symbols[Number(info>>32n)],addend=Number(obj.b.readBigInt64LE(p+16));
    assert([2,4].includes(type),'Unsupported relocation');
    let S;
    if(sym.section===0){assert.equal(sym.name,'release_sha256_digest');S=0x209170;}
    else {assert(placement.has(sym.section));S=placement.get(sym.section).va+sym.value;}
    const P=target.va+offset,delta=S+addend-P;
    assert(delta>=-0x80000000&&delta<=0x7fffffff);
    appended.writeInt32LE(delta,target.offset+offset);
    relocationChecks.push({type,symbol:sym.name,place:P,target:S,delta});
  }
}
assert(relocationChecks.length>=3);
const entry=symbols.find(s=>s.name==='repair_partial_hash');assert(entry);
const entryVA=placement.get(entry.section).va+entry.value;
const patched=Buffer.alloc(segmentFile+appended.length);original.copy(patched);
const callVA=0x20eeec;
const originalELF=elf(original);
const callSection=originalELF.sections.find(s=>s.name==='.text'&&callVA>=s.address&&callVA<s.address+s.size);assert(callSection);
const callOffset=callSection.offset+callVA-callSection.address;
assert.equal(original.subarray(callOffset,callOffset+5).toString('hex'),'e87fa2ffff');
assert.equal(callVA+5+original.readInt32LE(callOffset+1),0x209170);
patched.writeInt32LE(entryVA-(callVA+5),callOffset+1);
// Keep pop/destruction/pushInt and all other opcodes intact. Replace only the
// erroneous BIN2NUM decode region with a call to the small signed LE decoder.
const numberEntry=symbols.find(s=>s.name==='repair_decode_bin2num');assert(numberEntry);
const numberVA=placement.get(numberEntry.section).va+numberEntry.value;
const numberStart=0x20b8ac,numberEnd=0x20b8d3;
const numberOffset=callSection.offset+numberStart-callSection.address;
assert.equal(original.subarray(numberOffset,numberOffset+9).toString('hex'),'488b0424488b4c2408');
const numberPatch=Buffer.alloc(numberEnd-numberStart,0x90);
// mov (%rsp),rdi ; mov 8(%rsp),rsi ; call decoder ; mov rax,rsi
Buffer.from('488b3c24488b742408e8000000004889c6','hex').copy(numberPatch);
numberPatch.writeInt32LE(numberVA-(numberStart+14),10);
numberPatch.copy(patched,numberOffset);
patched.writeBigUInt64LE(BigInt(segmentFile),32);patched.writeUInt16LE(newCount,56);
const phdr=phdrs.find(p=>p.readUInt32LE(0)===6);assert(phdr);
phdr.writeBigUInt64LE(BigInt(segmentFile),8);phdr.writeBigUInt64LE(BigInt(segmentVA),16);phdr.writeBigUInt64LE(BigInt(segmentVA),24);phdr.writeBigUInt64LE(BigInt(tableSize),32);phdr.writeBigUInt64LE(BigInt(tableSize),40);
const newLoad=Buffer.alloc(phsize);newLoad.writeUInt32LE(1,0);newLoad.writeUInt32LE(5,4);
newLoad.writeBigUInt64LE(BigInt(segmentFile),8);newLoad.writeBigUInt64LE(BigInt(segmentVA),16);newLoad.writeBigUInt64LE(BigInt(segmentVA),24);newLoad.writeBigUInt64LE(BigInt(appended.length),32);newLoad.writeBigUInt64LE(BigInt(appended.length),40);newLoad.writeBigUInt64LE(4096n,48);
phdrs.push(newLoad);phdrs.forEach((p,i)=>p.copy(appended,i*phsize));appended.copy(patched,segmentFile);
const differences=[];
for(let i=0;i<original.length;i++)if(original[i]!==patched[i]){assert((i>=32&&i<40)||(i>=56&&i<58)||(i>=callOffset+1&&i<callOffset+5)||(i>=numberOffset&&i<numberOffset+numberPatch.length),'Unexpected mutation '+i);differences.push(i);}
assert.equal(patched[callOffset],0xe8);
assert.equal(newLoad.readUInt32LE(4),5,'No writable executable segment');
assert(segmentVA>=endVA&&segmentFile>=original.length);
assert.equal(hash(await readFile(base)),originalSHA256);
const candidate=path.join(out,'utxo_compiler.LOCAL-EXPERIMENTAL');
await writeFile(candidate,patched,{flag:'wx'});await chmod(candidate,0o755);
await writeFile(path.join(out,'linked-payload.bin'),appended.subarray(align(tableSize,16)));
await writeFile(path.join(out,'payload-disassembly.txt'),run('objdump',['--disassemble','--reloc',object]));
const manifest={builtAt:new Date().toISOString(),status:'EXPERIMENTAL CANDIDATE; requires actual Linux debugger validation',officialSourceRecovered:false,installed:false,originalSHA256,patchedSHA256:hash(patched),candidate:path.relative(lab,candidate),toolchain,flags,sourceSHA256:hash(await readFile(source)),nativeTests:{passed:vectors.length,total:vectors.length,scope:'Native core, not debugger',invalidAlignmentRejected:true},nativeNumericTests:{passed:numericTests.length,total:numericTests.length,scope:'Native signed LE decoder only'},relocationChecks,callSite:{virtualAddress:callVA,fileOffset:callOffset,originalTarget:0x209170,newTarget:entryVA,originalBytes:original.subarray(callOffset,callOffset+5).toString('hex'),patchedBytes:patched.subarray(callOffset,callOffset+5).toString('hex')},bin2numPatch:{start:numberStart,end:numberEnd,target:numberVA,originalBytes:original.subarray(numberOffset,numberOffset+numberPatch.length).toString('hex'),patchedBytes:numberPatch.toString('hex')},elf:{newSegmentFileOffset:segmentFile,newSegmentVA:segmentVA,newSegmentSize:appended.length,flags:'READ|EXECUTE; not writable',programHeaderTableRelocated:true,originalHeadersPreservedInOldFileBytes:true},changedOriginalFileOffsets:differences,limitations:['Local binary adapter, NOT official compiler source or release','Only valid block-aligned SHA256 continuation repaired; invalid non-aligned metadata retains original behaviour','BIN2NUM corrected only for <=8 bytes; >8 bytes retains original behaviour','Size decoding and other opcodes unchanged, not a consensus-complete VM','All-functions CLI prompt-group-order bug worked around by verified canonical ABI stack, not repaired','New adapter has no C++ exception unwind metadata; OOM handling not validated','Not for production, signing, broadcasting or replacement of original'],rawDirectory:path.relative(lab,out)};
await writeFile(path.join(out,'repair-manifest.json'),JSON.stringify(manifest,null,2)+'\n');
console.log(JSON.stringify({candidate:manifest.candidate,patchedSHA256:manifest.patchedSHA256,nativeTests:manifest.nativeTests,relocations:relocationChecks.length,originalUnchanged:true,status:manifest.status},null,2));
