import test from 'node:test';
import assert from 'node:assert/strict';
import {analyzePhoto} from '../dist/photo-ocr-engine.js';
import {preparePhoto29Views} from '../dist/photo-ocr-29-view.js';
import {PHOTO_BOUNDARY_RULE,PHOTO_EXACT18_RULE} from '../dist/photo-ocr-boundary-verification.js';
import {matrix,turn,reading,trusted,deferred,canvas,syntheticField,rawCell,factory} from './helpers/photo-ocr-fixtures.mjs';

const above=()=>trusted(),below=()=>trusted({label:'below',scoreAbove:.001});
function baselineText(number,index){
  if(number<2)return index<2?(number===0?'25':'26'):index===2?'13':'30';
  if(number<4)return number===2?'25':'26';
  return String((number<6?[26,25,18]:[6,5,8])[index]);
}
function options(extra={}){let index=0;return {sourcePixels:syntheticField(),matrix,screenMode:true,createCanvas:canvas,classifyCell:()=>{const i=index++;return i===1||i===2?below():above();},...extra};}
function assertUnchanged(result){
  assert.deepEqual(result.values.slice(0,3),['','','13']);assert.deepEqual(result.statuses.slice(0,3),['conflict','conflict','learned']);
  assert.ok(result.learnedChecks.every(c=>!c.boundaryVerification));
  assert.deepEqual(result.candidates[0].map(c=>c.raw),['25','26','25','26']);
  assert.deepEqual(result.candidates[2].map(c=>c.raw),['13','13']);
}

test('one additional ascending cohort confirms both threshold directions and exact18 using four serial workers',async()=>{
  const source=syntheticField(),before=source.data.slice(),expected=[0,1,2].map(i=>preparePhoto29Views(rawCell(source,i)));
  const callbacks=[],progress=[],surfaces=[];let modelCalls=0;
  const f=factory(({number,index,surface})=>{
    if(number>=4){
      assert.equal(modelCalls,68);assert.ok(callbacks.every(r=>!r.learned?.boundaryVerification));
      const view=expected[index][number<6?'full':'unit'];assert.deepEqual({width:surface.width,height:surface.height,data:surface.pixels.data},view);surfaces.push(surface);
    }
    return reading(baselineText(number,index));
  });
  const result=await analyzePhoto(options({sourcePixels:source,createWorker:f.createWorker,classifyCell:cell=>{
    const i=modelCalls++;assert.deepEqual(cell,rawCell(source,i));return i===1||i===2?below():above();
  },onProgress:p=>progress.push(p),onReading:r=>{
    callbacks.push(r);
    if(r.learned?.boundaryVerification){r.candidates[0].raw='99';r.learned.boundaryVerification.target=29;r.learned.boundaryVerification.fullCandidates[0].raw='29';}
  }}));
  assert.deepEqual(result.values.slice(0,3),['>=26','<26','18']);assert.ok(result.statuses.every(s=>s==='learned'));
  assert.deepEqual(result.learnedChecks.slice(0,3).map(c=>c.decisionReason),['boundary-verification','boundary-verification','number-verification']);
  assert.deepEqual(result.learnedChecks.slice(0,3).map(c=>c.boundaryVerification.rule),[PHOTO_BOUNDARY_RULE,PHOTO_BOUNDARY_RULE,PHOTO_EXACT18_RULE]);
  assert.deepEqual(result.learnedChecks.slice(0,3).map(c=>c.boundaryVerification.target),[26,25,18]);
  assert.ok(result.learnedChecks.slice(0,3).every(c=>c.boundaryVerification.outcome==='confirmed'));
  assert.ok(result.learnedChecks.every(c=>!c.digitVerification));assert.equal(modelCalls,68);
  assert.deepEqual(f.workers.map(w=>[w.oem,w.reads,w.terminated]),[[1,68,1],[0,68,1],[1,2,1],[0,2,1],[1,3,1],[0,3,1],[1,3,1],[0,3,1]]);
  assert.deepEqual(f.workers.slice(4).map(w=>w.parameters.tessedit_pageseg_mode),['8','8','13','13']);
  assert.equal(f.state.maxLive,1);assert.equal(f.state.live,0);assert.ok(surfaces.every(s=>s.width===0&&s.height===0));
  assert.deepEqual(result.candidates[0].map(c=>c.raw),['25','26','25','26']);assert.deepEqual(result.candidates[2].map(c=>c.raw),['13','13']);
  assert.equal(callbacks.filter(r=>r.learned?.boundaryVerification).length,3);assert.deepEqual(source.data,before);
  assert.equal(progress.at(-1).completed,152);assert.equal(progress.at(-1).total,152);assert.equal(progress.at(-1).stage,'done');
});

test('complete but disagreeing unit evidence keeps the affected point pending without blocking valid neighbors',async()=>{
  const f=factory(({number,index})=>reading(number===7&&index===0?'5':baselineText(number,index)));
  const result=await analyzePhoto(options({createWorker:f.createWorker}));
  assert.equal(result.values[0],'');assert.equal(result.statuses[0],'conflict');
  assert.equal(result.learnedChecks[0].boundaryVerification.outcome,'inconclusive');assert.equal(result.learnedChecks[0].boundaryVerification.target,null);
  assert.deepEqual(result.values.slice(1,3),['<26','18']);assert.deepEqual(result.failures,[]);
});

for(const failure of ['error','timeout'])test(`an additional fourth-pass${failure} discards every staged decision and metadata`,async()=>{
  const late=deferred(),callbacks=[],f=factory(({number,index})=>{
    if(number===7&&index===2){if(failure==='error')throw new Error('failed');return late.promise;}
    return reading(baselineText(number,index));
  });
  const result=await analyzePhoto(options({createWorker:f.createWorker,recognitionTimeoutMs:10,onReading:r=>callbacks.push(r)}));
  assertUnchanged(result);assert.deepEqual(result.failures,['方式B（再読取り）']);
  assert.ok(f.workers.every(w=>w.terminated===1));assert.ok(callbacks.every(r=>!r.learned?.boundaryVerification));
  const saved=JSON.stringify(result),count=callbacks.length;late.resolve(reading('8'));await turn();
  assert.equal(JSON.stringify(result),saved);assert.equal(callbacks.length,count);
});

test('cancellation during additional unit reading prevents partial or late boundary diagnostics',async()=>{
  const started=deferred(),late=deferred(),controller=new AbortController(),callbacks=[];
  const f=factory(({number,index})=>{if(number===7&&index===2){started.resolve();return late.promise;}return reading(baselineText(number,index));});
  const job=analyzePhoto(options({createWorker:f.createWorker,signal:controller.signal,onReading:r=>callbacks.push(r)}));
  await started.promise;controller.abort();await assert.rejects(job,{name:'AbortError'});
  const count=callbacks.length;late.resolve(reading('8'));await turn();
  assert.equal(callbacks.length,count);assert.ok(callbacks.every(r=>!r.learned?.boundaryVerification));assert.ok(f.workers.every(w=>w.terminated===1));assert.equal(f.state.live,0);
});

test('a below-class but untrusted13 does not enter exact-number verification',async()=>{
  let calls=0;const f=factory(({number,index})=>reading(baselineText(number,index)));
  const result=await analyzePhoto(options({createWorker:f.createWorker,classifyCell:()=>{
    const i=calls++;return i===2?trusted({label:'below',scoreAbove:.03,reliable:false}):i===1?below():above();
  }}));
  assert.equal(result.values[2],'13');assert.equal(result.learnedChecks[2].boundaryVerification,undefined);
  assert.deepEqual(f.workers.slice(4).map(w=>w.reads),[2,2,2,2]);
});
