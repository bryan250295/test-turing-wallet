#!/usr/bin/env node
// Audit saved positive-control traces. Not a repair or another VM run.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {reconstructedPartialHash} from '../analysis/partial-hash-reconstruction.mjs';
const lab=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..'),relative='output/clone-runtime-controls/2026-12-19T08-28-22-451Z';
const sha=b=>createHash('sha256').update(b).digest('hex'),raw=await readFile(path.join(lab,relative,'traces.json')),record=JSON.parse(raw);
assert.equal(record.results.length,2);
assert.equal(sha(await readFile(path.join(lab,'contracts/official/clone.ct'))),record.sourceSHA256);
assert.equal(sha(await readFile(path.join(lab,'.cache/utxo_compiler-v1.0.0/bin/utxo_compiler'))),record.binarySHA256);
const [split,unsplit]=record.results;
assert.equal(split.name,'full-program-positive');assert.equal(unsplit.name,'unsplit-positive-control');
const at=(r,kind,pc)=>{const s=r[kind].find(s=>s.cursorPC===pc);assert(s,'Missing cursor '+pc);return s;};
const same=(a,b)=>JSON.stringify(a.main)===JSON.stringify(b.main)&&JSON.stringify(a.alt)===JSON.stringify(b.alt);
const comparisons=await Promise.all(record.results.map(async r=>{
 assert(r.programUnchanged&&r.sdkAccepted);
 const log=await readFile(path.join(lab,relative,r.name,'debugger.log'));assert.equal(sha(log),r.logSHA256);
 const cursors=[...new Set(r.debuggerSnapshots.map(s=>s.cursorPC))];
 const paired=cursors.filter(pc=>r.sdkSnapshots.some(s=>s.cursorPC===pc));
 const matched=paired.filter(pc=>same(at(r,'sdkSnapshots',pc),at(r,'debuggerSnapshots',pc)));
 return {name:r.name,rawSnapshots:r.debuggerSnapshots.length,uniqueCursors:cursors.length,pairedCursors:paired.length,matchedCursors:matched.length,firstMismatch:paired.find(pc=>!matched.includes(pc))??null};
}));
assert.equal(comparisons[0].firstMismatch,69);
const before=at(split,'debuggerSnapshots',68),after=at(split,'debuggerSnapshots',69),sdkAfter=at(split,'sdkSnapshots',69);
assert(same(before,at(split,'sdkSnapshots',68)));
assert.equal(sdkAfter.executedPC,68);assert.equal(sdkAfter.opcode,'OP_PARTIAL_HASH');
const modelStack=before.main.slice(-3).map(h=>Buffer.from(h,'hex'));
assert.equal(modelStack[1].length,32);assert.equal(modelStack[0].length,0);
const modelDigest=reconstructedPartialHash(modelStack).toString('hex');
assert.equal(modelDigest,after.main.at(-1));assert.equal(sdkAfter.main.at(-1),record.codeSHA256);
assert.notEqual(modelDigest,record.codeSHA256);
assert.match(split.debuggerErrors[0],/OP_VERIFY failed/);
const parentOperands=at(split,'debuggerSnapshots',95).main.slice(-2);assert.notEqual(...parentOperands);
assert.equal(comparisons[1].pairedCursors,172);assert.equal(comparisons[1].matchedCursors,172);
assert.equal(unsplit.debuggerErrors.length,0);
const returnState=at(unsplit,'debuggerSnapshots',246),paddingState=at(unsplit,'debuggerSnapshots',247);
assert(same(returnState,at(unsplit,'sdkSnapshots',246)));
assert.deepEqual(returnState.main,['01']);assert.deepEqual(paddingState.main,['01','ffffffffffffff']);
assert.equal(unsplit.sdkSnapshots.at(-1).opcode,'OP_RETURN');assert.equal(unsplit.sdkSnapshots.at(-1).executedPC,245);
const require=createRequire(new URL('../../backend/package.json',import.meta.url));
const interpreter=await readFile(require.resolve('tbc-lib-js/lib/script/interpreter'));
const summary={recordedOn:'2026-12-19',evidenceType:'automated functional compatibility diagnosis, unchanged positive fixtures only',
 executedAt:record.executedAt,traceEvidence:relative+'/traces.json',traceEvidenceSHA256:sha(raw),sourceSHA256:record.sourceSHA256,binarySHA256:record.binarySHA256,codeSHA256:record.codeSHA256,imageID:record.imageID,
 comparisons,partialHash:{instructionPC:68,matchingInputCursor:68,firstDifferentCursor:69,sdkDigest:sdkAfter.main.at(-1),debuggerDigest:modelDigest,previousReleaseModelMatches:true,earlierDiagnosis:'evidence/2026-12-16-debugger-partial-hash-rootcause.json',laterFailurePC:95,parentOperandsDiffer:true},
 termination:{sdkLastExecutedPC:245,sdkLastOpcode:'OP_RETURN',sdkCursor:246,debuggerStateAfterReturn:returnState,debuggerStateAfterTrailingPush:paddingState},
 sdk:{version:'1.0.31',interpreterSHA256:sha(interpreter),flags:870366},
 command:'node utxo-compiler/scripts/trace-clone-runtime-controls.mjs',captureExit:0,captureMeaning:'Trace capture succeeded, not runtime compatibility passed.',
 auditCommand:'node utxo-compiler/scripts/audit-clone-runtime-controls.mjs',auditResult:'2/2 saved controls internally consistent; no extra VM run',
 resources:'Two sequential --rm no-network, read-only 1 CPU/128 MiB containers; two SDK positive replays. Raw CLI repeated terminal cursor snapshots deduplicated, not counted as instructions or cases.',
 conclusion:'Localize original debugger differences to nonempty-midstate PartialHash output and continuing after OP_RETURN. Original source/binary/program unchanged; no repair or node validation.',
 sources:['https://docs.utxocompiler.com/how-to-debug-a-contract','https://docs.utxocompiler.com/references/debugger_user_manual', 'contracts/official/clone.ct', 'evidence/2026-12-16-debugger-partial-hash-rootcause.json'],
 limits:['Only original positive scripts; no new tampering or exploit scenarios.','First-difference trace supports earlier release-model diagnosis, not recovered official C++ source.','SDK behavior is a local package observation, not proof of currently deployed node consensus.','No patched compiler, custom business contract, whole project, Compose, migration, API, wallet, signing, deployment or broadcast.']};
await writeFile(path.join(lab,'evidence/2026-12-19-clone-runtime-controls.json'),JSON.stringify(summary,null,2)+'\n');
console.log(JSON.stringify({audit:'2/2 saved positive-control traces consistent; no new VM runs',comparisons,partialHash:summary.partialHash,termination:summary.termination,captureExit:0,compatibilityPassed:false},null,2));
