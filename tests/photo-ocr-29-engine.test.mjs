import test from 'node:test';
import assert from 'node:assert/strict';
import {analyzePhoto} from '../dist/photo-ocr-engine.js';
import {preparePhoto29Views} from '../dist/photo-ocr-29-view.js';
import {resolveOCRCandidates} from '../dist/photo-ocr-consensus.js';
import {
  PHOTO_29_VERIFICATION_RULE,PHOTO_29_VERIFICATION_RECIPE,
  PHOTO_29_FULL_PSM,PHOTO_29_UNIT_PSM,PHOTO_29_FULL_RECIPE,PHOTO_29_UNIT_RECIPE
} from '../dist/photo-ocr-29-verification.js';

import {matrix,compactMatrix,turn,reading,trusted,deferred,canvas,syntheticField,blankField,rawCell,factory} from './helpers/photo-ocr-fixtures.mjs';

// Point0 has unanimous23; point1 has a persistent23/29 crossing. All other
// cells already agree on30. The ordinary dark recovery revisits only point1.
function baselineText(number,index){
  if(number<2)return index===0?'23':index===1?(number===0?'23':'29'):'30';
  if(number<4)return number===2?'23':'29';
  return number<6?'29':'9';
}
function runOptions(extra={}){
  return {sourcePixels:syntheticField(),matrix,screenMode:true,createCanvas:canvas,classifyCell:()=>trusted(),...extra};
}
function assertBaselineTargets(result){
  for(const index of [0,1]){
    assert.equal(result.values[index],'');assert.equal(result.statuses[index],'conflict');
    assert.equal(result.learnedChecks[index].digitVerification,undefined);
  }
  assert.equal(result.learnedChecks[0].decisionReason,'disagreement');
  assert.equal(result.learnedChecks[1].decisionReason,'unchanged');
  assert.deepEqual(result.candidates[0].map(c=>c.raw),['23','23']);
  assert.deepEqual(result.candidates[1].map(c=>c.raw),['23','29','23','29']);
  assert.ok(result.statuses.slice(2).every(status=>status==='learned'));
}

test('both old23-only and crossing decisions use four serial fresh passes, raw model inputs once, and separate copied diagnostics',async()=>{
  const source=syntheticField(),before=source.data.slice(),expected=[0,1].map(index=>preparePhoto29Views(rawCell(source,index)));
  assert.ok(expected.every(Boolean));
  assert.ok(expected.every(view=>view.full.width>view.unit.width));
  const surfaces=[],callbacks=[],progress=[];let modelCalls=0;
  const f=factory(({number,index,surface})=>{
    if(number>=4){
      assert.equal(modelCalls,68,'new OCR must reuse the completed raw-model pass');
      assert.ok(callbacks.every(r=>!r.learned?.digitVerification),'no partial full/unit evidence may be published');
      const role=number<6?'full':'unit',view=expected[index][role];
      assert.deepEqual({width:surface.width,height:surface.height,data:surface.pixels.data},view);
      surfaces.push(surface);
    }
    return reading(baselineText(number,index));
  });
  const result=await analyzePhoto(runOptions({sourcePixels:source,createWorker:f.createWorker,classifyCell:cell=>{
    assert.deepEqual(cell,rawCell(source,modelCalls));modelCalls++;return trusted();
  },onProgress:p=>progress.push(p),onReading:r=>{
    callbacks.push(r);
    if(r.learned?.digitVerification){
      r.candidates[0].raw='99';r.learned.scoreAbove=.1;
      r.learned.digitVerification.fullCandidates[0].raw='23';
      r.learned.digitVerification.unitCandidates[1].raw='3';
      r.learned.digitVerification.fullCandidates.push({method:'ui',raw:'0'});
    }
  }}));
  assert.equal(modelCalls,68);assert.equal(f.state.maxLive,1);assert.equal(f.state.live,0);
  assert.deepEqual(f.workers.map(w=>[w.oem,w.reads,w.terminated]),[[1,68,1],[0,68,1],[1,1,1],[0,1,1],[1,2,1],[0,2,1],[1,2,1],[0,2,1]]);
  assert.deepEqual(f.workers.slice(4).map(w=>w.parameters.tessedit_pageseg_mode),[PHOTO_29_FULL_PSM,PHOTO_29_FULL_PSM,PHOTO_29_UNIT_PSM,PHOTO_29_UNIT_PSM].map(String));
  assert.deepEqual(f.workers.slice(4).map(w=>w.parameters.tessedit_char_whitelist),['0123456789<','0123456789<','0123456789','0123456789']);
  assert.ok(f.workers.every(w=>w.options.cacheMethod==='none'&&w.options.workerBlobURL===false));
  assert.ok(surfaces.every(surface=>surface.width===0&&surface.height===0));
  for(const index of [0,1]){
    assert.equal(result.values[index],'>=26');assert.equal(result.statuses[index],'learned');
    const check=result.learnedChecks[index],verification=check.digitVerification;
    assert.equal(check.scoreAbove,.999);assert.equal(check.decisionReason,'digit-verification');
    assert.equal(verification.rule,PHOTO_29_VERIFICATION_RULE);assert.equal(verification.recipe,PHOTO_29_VERIFICATION_RECIPE);assert.equal(verification.outcome,'confirmed');
    assert.deepEqual(verification.fullCandidates.map(c=>[c.method,c.raw,c.recipe]),[['lstm','29',PHOTO_29_FULL_RECIPE],['legacy','29',PHOTO_29_FULL_RECIPE]]);
    assert.deepEqual(verification.unitCandidates.map(c=>[c.method,c.raw,c.recipe]),[['lstm','9',PHOTO_29_UNIT_RECIPE],['legacy','9',PHOTO_29_UNIT_RECIPE]]);
  }
  assert.deepEqual(result.candidates[0].map(c=>c.raw),['23','23']);
  assert.deepEqual(result.candidates[1].map(c=>c.raw),['23','29','23','29']);
  assert.equal(resolveOCRCandidates(result.candidates[0]).value,23);
  assert.equal(resolveOCRCandidates(result.candidates[1]).crossesThreshold,true);
  assert.ok(result.candidates.every(list=>list.every(c=>c.raw!=='9'&&c.recipe!==PHOTO_29_UNIT_RECIPE)));
  assert.equal(callbacks.filter(r=>r.learned?.digitVerification).length,2);
  assert.equal(result.learnedModel.predictionCount,68);assert.deepEqual(source.data,before);
  assert.equal(progress.at(-1).stage,'done');assert.equal(progress.at(-1).completed,146);assert.equal(progress.at(-1).total,146);
});

test('a completed blank fourth pass is inconclusive and preserves the original decision while recording all four readings',async()=>{
  const callbacks=[],f=factory(({number,index})=>reading(number===7?'':baselineText(number,index)));
  const result=await analyzePhoto(runOptions({createWorker:f.createWorker,onReading:r=>callbacks.push(r)}));
  for(const index of [0,1]){
    assert.equal(result.values[index],'');assert.equal(result.statuses[index],'conflict');
    const check=result.learnedChecks[index];assert.equal(check.decisionReason,index===0?'disagreement':'unchanged');
    assert.equal(check.digitVerification.outcome,'inconclusive');
    assert.deepEqual(check.digitVerification.unitCandidates.map(c=>c.raw),['9','']);
  }
  assert.deepEqual(result.candidates[0].map(c=>c.raw),['23','23']);
  assert.deepEqual(result.candidates[1].map(c=>c.raw),['23','29','23','29']);
  assert.equal(callbacks.filter(r=>r.learned?.digitVerification).length,2);
  assert.ok(f.workers.every(w=>w.terminated===1));assert.deepEqual(result.failures,[]);
});

for(const failure of ['error','timeout'])test(`a ${failure} after the first cell of the fourth pass discards the complete proposed batch and ignores late completion`,async()=>{
  const late=deferred(),callbacks=[],progress=[];
  const f=factory(({number,index})=>{
    if(number===7&&index===1){if(failure==='error')throw new Error('fourth verification pass failed');return late.promise;}
    return reading(baselineText(number,index));
  });
  const result=await analyzePhoto(runOptions({createWorker:f.createWorker,recognitionTimeoutMs:10,onReading:r=>callbacks.push(r),onProgress:p=>progress.push(p)}));
  assertBaselineTargets(result);
  assert.deepEqual(f.workers.map(w=>w.reads),[68,68,1,1,2,2,2,2]);
  assert.ok(f.workers.every(w=>w.terminated===1));assert.equal(f.state.live,0);
  assert.deepEqual(result.failures,['方式B（再読取り）']);
  assert.ok(callbacks.every(r=>!r.learned?.digitVerification));
  assert.equal(progress.at(-1).stage,'done');assert.equal(progress.at(-1).completed,146);assert.equal(progress.at(-1).total,146);
  const snapshot=JSON.stringify(result),callbackCount=callbacks.length,progressCount=progress.length;
  late.resolve(reading('9'));await turn();
  assert.equal(JSON.stringify(result),snapshot);assert.equal(callbacks.length,callbackCount);assert.equal(progress.length,progressCount);
});

test('abort during the fourth pass publishes neither partial verification nor a late decision',async()=>{
  const started=deferred(),late=deferred(),controller=new AbortController(),callbacks=[],progress=[];
  const f=factory(({number,index})=>{if(number===7&&index===1){started.resolve();return late.promise;}return reading(baselineText(number,index));});
  const job=analyzePhoto(runOptions({createWorker:f.createWorker,signal:controller.signal,onReading:r=>callbacks.push(r),onProgress:p=>progress.push(p)}));
  await started.promise;
  assert.deepEqual(f.workers.map(w=>w.terminated),[1,1,1,1,1,1,1,0]);
  assert.ok(callbacks.every(r=>!r.learned?.digitVerification));
  const count=callbacks.length,updates=progress.length;
  controller.abort();await assert.rejects(job,{name:'AbortError'});
  late.resolve(reading('9'));await turn();
  assert.equal(callbacks.length,count);assert.equal(progress.length,updates);assert.ok(progress.every(p=>p.stage!=='done'));
  assert.ok(f.workers.every(w=>w.terminated===1));assert.equal(f.state.live,0);
});

test('paired verification owns at most one worker per eye and aborting one leaves the other able to finish',async()=>{
  const activity={live:0,maxLive:0},rightStarted=deferred(),leftStarted=deferred(),rightLate=deferred(),leftLate=deferred(),controller=new AbortController();
  const right=factory(({number,index})=>{if(number===7&&index===1){rightStarted.resolve();return rightLate.promise;}return reading(baselineText(number,index));},{activity});
  const left=factory(({number,index})=>{if(number===7&&index===1){leftStarted.resolve();return leftLate.promise;}return reading(baselineText(number,index));},{activity});
  const rightCallbacks=[];
  const rightJob=analyzePhoto(runOptions({createWorker:right.createWorker,signal:controller.signal,onReading:r=>rightCallbacks.push(r)}));
  const leftJob=analyzePhoto(runOptions({createWorker:left.createWorker,classifyCell:()=>trusted({modelVersion:'left-v3'})}));
  await Promise.all([rightStarted.promise,leftStarted.promise]);
  assert.equal(activity.live,2);assert.equal(activity.maxLive,2);assert.equal(right.state.maxLive,1);assert.equal(left.state.maxLive,1);
  controller.abort();await assert.rejects(rightJob,{name:'AbortError'});
  assert.equal(left.workers[7].terminated,0);assert.equal(left.state.live,1);
  assert.ok(rightCallbacks.every(r=>!r.learned?.digitVerification));
  leftLate.resolve(reading('9'));const result=await leftJob;
  assert.equal(result.values[0],'>=26');assert.equal(result.values[1],'>=26');
  assert.equal(result.learnedChecks[1].digitVerification.outcome,'confirmed');assert.deepEqual(result.learnedModel.versions,['left-v3']);
  const count=rightCallbacks.length;rightLate.resolve(reading('9'));await turn();
  assert.equal(rightCallbacks.length,count);assert.equal(activity.live,0);assert.equal(activity.maxLive,2);
  assert.ok([...right.workers,...left.workers].every(w=>w.terminated===1));
});

test('unsupported workflows, untrusted or unavailable models, geometry failures and already accepted cells create no verification workers',async()=>{
  const modes=['grayscale','compact','low-score','unsupported-model','unavailable-model','disabled-model','unsupported-geometry','no-eligible'];
  for(const mode of modes){
    let modelCalls=0;
    const f=factory(({number,index})=>reading(mode==='no-eligible'?'30':index===0?'23':'30'));
    const extra=mode==='compact'?{sourcePixels:blankField(80),matrix:compactMatrix}:mode==='unsupported-geometry'?{sourcePixels:blankField()}:{};
    const classifyCell=mode==='disabled-model'?null:()=>{
      modelCalls++;
      if(mode==='unavailable-model')throw new Error('model unavailable');
      if(mode==='low-score')return trusted({scoreAbove:.98,reliable:false,reason:'low-score'});
      if(mode==='unsupported-model')return trusted({quality:false,reliable:false,label:null,scoreAbove:null,reason:'unsupported-crop'});
      return trusted();
    };
    const result=await analyzePhoto(runOptions({...extra,screenMode:mode!=='grayscale',createWorker:f.createWorker,classifyCell}));
    assert.equal(f.workers.length,2,mode);assert.ok(f.workers.every(w=>w.reads===68&&w.terminated===1),mode);
    assert.ok(result.learnedChecks.every(check=>!check?.digitVerification),mode);
    assert.equal(modelCalls,['grayscale','disabled-model'].includes(mode)?0:mode==='unavailable-model'?1:68,mode);
    assert.equal(f.state.live,0,mode);
  }
});
