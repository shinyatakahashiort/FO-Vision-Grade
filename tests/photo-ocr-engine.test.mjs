import test from 'node:test';
import assert from 'node:assert/strict';
import {analyzePhoto} from '../dist/photo-ocr-engine.js';

function deferred(){
  let resolve,reject;
  const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
  return {promise,resolve,reject};
}
const ordinaryMatrix=[225,0,250,0,225,250,0,0,1];
const compactMatrix=[30,0,40,0,30,40,0,0,1];
function image(size=500){return {width:size,height:size,data:new Uint8ClampedArray(size*size*4).fill(255)};}
function canvas(){
  const surface={width:0,height:0,pixels:null};
  const context={
    createImageData:(width,height)=>({width,height,data:new Uint8ClampedArray(width*height*4)}),
    putImageData:pixels=>{surface.pixels=pixels;}
  };
  surface.getContext=()=>context;
  return surface;
}
const reading=text=>({data:{text,confidence:95}});
function workerFactory(read=()=>reading('26')){
  const workers=[];
  const createWorker=async(lang,oem,options)=>{
    const number=workers.length;
    const worker={lang,oem,options,reads:0,terminated:0,parameters:null,
      async setParameters(parameters){this.parameters=parameters;},
      async recognize(surface){const index=this.reads++;assert.ok(surface.pixels?.data.length);return read({number,index,worker:this,surface});},
      async terminate(){this.terminated++;}
    };
    workers.push(worker);return worker;
  };
  return {createWorker,workers};
}
function options(extra={}){return {sourcePixels:image(),matrix:ordinaryMatrix,screenMode:false,createCanvas:canvas,classifyCell:null,...extra};}
const turn=()=>new Promise(resolve=>setImmediate(resolve));

test('a report owns serialized fresh workers and preserves copied evidence and source pixels',async()=>{
  const progress=[],delivered=[],source=image(),before=source.data.slice();
  const {workers,createWorker}=workerFactory(({number})=>{
    if(number===1)assert.equal(workers[0].terminated,1);
    return reading('26');
  });
  const result=await analyzePhoto(options({sourcePixels:source,createWorker,onProgress:p=>progress.push(p),onReading:r=>{
    delivered.push(r);
    // A caller may decorate its copy without changing the engine's evidence.
    r.candidates[0].raw='99';r.candidates.push({method:'ui',raw:'0'});
  }}));
  assert.deepEqual(workers.map(w=>[w.oem,w.reads,w.terminated]),[[1,68,1],[0,68,1]]);
  assert.ok(workers.every(w=>w.parameters.tessedit_pageseg_mode==='7'));
  assert.ok(workers.every(w=>w.options.cacheMethod==='none'&&w.options.workerBlobURL===false));
  assert.ok(workers[1].options.legacyCore&&workers[1].options.legacyLang);
  assert.ok(result.values.every(v=>v==='26'));
  assert.ok(result.statuses.every(s=>s==='agreement'));
  assert.ok(result.candidates.every(c=>c.length===2&&c.every(v=>v.raw==='26')));
  assert.equal(delivered.length,136);assert.deepEqual(result.failures,[]);
  assert.equal(progress.at(-1).stage,'done');assert.equal(progress.at(-1).completed,136);assert.equal(progress.at(-1).total,136);
  assert.deepEqual(source.data,before);
});

test('compact recovery revisits only ambiguous cells without making a retry an independent vote',async()=>{
  const progress=[];
  const {createWorker,workers}=workerFactory(({number,index})=>reading(number===0?'26':number===1?(index===0?'':'26'):'6'));
  const result=await analyzePhoto(options({sourcePixels:image(80),matrix:compactMatrix,createWorker,onProgress:p=>progress.push(p)}));
  assert.deepEqual(workers.map(w=>w.reads),[68,68,1,1,1]);
  assert.ok(workers.every(w=>w.terminated===1));
  assert.deepEqual(workers.map(w=>w.parameters.tessedit_pageseg_mode),['13','13','13','13','7']);
  assert.deepEqual(result.candidates[0].map(c=>[c.method,c.thresholdFactor,c.pageSegMode]),[['lstm',1,'13'],['legacy',1,'13'],['lstm',.5,'13'],['legacy',.5,'13'],['lstm',.5,'7']]);
  assert.equal(result.values[0],'');assert.equal(result.statuses[0],'conflict');
  assert.ok(result.values.slice(1).every(v=>v==='26'));
  assert.equal(progress.at(-1).total,139);assert.equal(progress.at(-1).completed,139);
  assert.deepEqual([...new Set(progress.filter(p=>p.stage==='recovering').map(p=>p.index))],[0]);
});

test('ordinary screen-photo recovery preserves earlier values and boundary conflicts while grayscale mode stays unchanged',async()=>{
  for(const screenMode of [false,true]){
    const progress=[];
    const {createWorker,workers}=workerFactory(({number,index})=>{
      const initial=[['28','6','25'],['','','26']];
      return reading(number<2?(initial[number][index]??'26'):['28','0','26'][index]);
    });
    const result=await analyzePhoto(options({screenMode,createWorker,onProgress:p=>progress.push(p)}));
    assert.deepEqual(workers.map(w=>w.reads),screenMode?[68,68,3,3]:[68,68]);
    assert.ok(workers.every(w=>w.terminated===1&&w.parameters.tessedit_pageseg_mode==='7'));
    assert.equal(result.values[0],'28');assert.equal(result.statuses[0],screenMode?'agreement':'single');
    assert.equal(result.values[1],screenMode?'<20':'6');assert.equal(result.statuses[1],screenMode?'below':'single');
    assert.equal(result.values[2],'');assert.equal(result.statuses[2],'conflict');
    assert.ok(result.candidates.slice(3).every(c=>c.length===2));
    assert.deepEqual(result.candidates[1].map(c=>c.raw),screenMode?['6','','0','0']:['6','']);
    assert.deepEqual(result.candidates[2].map(c=>c.raw),screenMode?['25','26','26','26']:['25','26']);
    assert.deepEqual(result.candidates[0].map(c=>c.thresholdFactor),screenMode?[1,1,.5,.5]:[1,1]);
    assert.equal(progress.at(-1).completed,screenMode?142:136);
    assert.equal(progress.at(-1).total,screenMode?142:136);
  }
});

test('compact line fallback can recover a missing value without turning one model into independent agreement',async()=>{
  const progress=[];
  const {createWorker,workers}=workerFactory(({number,index})=>{
    if(number<2)return reading(index>1?'26':number===0&&index===0?'0':'');
    if(number<4)return reading(number===2&&index===0?'0':'');
    return reading(index===0?'0':'26');
  });
  const result=await analyzePhoto(options({sourcePixels:image(80),matrix:compactMatrix,createWorker,onProgress:p=>progress.push(p)}));
  assert.deepEqual(workers.map(w=>[w.oem,w.reads,w.terminated]),[[1,68,1],[0,68,1],[1,2,1],[0,2,1],[1,2,1]]);
  assert.deepEqual(result.values.slice(0,2),['0','26']);
  assert.deepEqual(result.statuses.slice(0,2),['single','single']);
  assert.deepEqual(result.candidates[0].map(c=>c.raw),['0','','0','','0']);
  assert.deepEqual(result.candidates[1].map(c=>c.raw),['','','','','26']);
  assert.equal(result.candidates[1].at(-1).method,'lstm');
  assert.equal(result.candidates[1].at(-1).pageSegMode,'7');
  assert.ok(result.candidates.slice(2).every(c=>c.length===2));
  assert.equal(progress.at(-1).completed,142);assert.equal(progress.at(-1).total,142);
});

test('cancelling the compact fallback keeps earlier readings and suppresses its late result',async()=>{
  const started=deferred(),pending=deferred(),controller=new AbortController(),received=[],progress=[];
  const {createWorker,workers}=workerFactory(({number,index})=>{
    if(number===4){started.resolve();return pending.promise;}
    return reading(number===0?'26':number===1?(index===0?'':'26'):'');
  });
  const job=analyzePhoto(options({sourcePixels:image(80),matrix:compactMatrix,createWorker,signal:controller.signal,onReading:r=>received.push(r),onProgress:p=>progress.push(p)}));
  await started.promise;
  assert.deepEqual(workers.map(w=>w.terminated),[1,1,1,1,0]);
  assert.equal(workers[4].parameters.tessedit_pageseg_mode,'7');
  assert.equal(received.length,138);
  const before=received.filter(r=>r.index===0).at(-1);
  assert.equal(before.value,'26');assert.equal(before.status,'single');
  controller.abort();await assert.rejects(job,{name:'AbortError'});
  pending.resolve(reading('6'));await turn();
  assert.equal(received.length,138);
  assert.deepEqual(workers.map(w=>w.terminated),[1,1,1,1,1]);
  assert.ok(progress.every(p=>p.stage!=='done'));
});

test('same-side below and above agreement need no compact recovery',async()=>{
  const {createWorker,workers}=workerFactory(({number,index})=>reading(index%2?(number?'29':'27'):(number?'1 7':'10')));
  const result=await analyzePhoto(options({sourcePixels:image(80),matrix:compactMatrix,createWorker}));
  assert.equal(workers.length,2);
  assert.equal(result.values[0],'<20');assert.equal(result.statuses[0],'below');
  assert.equal(result.values[1],'>=26');assert.equal(result.statuses[1],'above');
});

test('a failed second pass retains single candidates and never invents values for unread cells',async()=>{
  const {createWorker,workers}=workerFactory(({number,index})=>{
    if(number===1)throw new Error('recognition failed');
    return reading(index===2?'':'26');
  });
  const progress=[];
  const result=await analyzePhoto(options({createWorker,onProgress:p=>progress.push(p)}));
  assert.equal(result.values[0],'26');assert.equal(result.statuses[0],'single');
  assert.equal(result.values[2],'');assert.equal(result.statuses[2],'unread');
  assert.deepEqual(result.failures,['方式B']);assert.ok(workers.every(w=>w.terminated===1));
  assert.equal(progress.at(-1).completed,136);assert.deepEqual(progress.at(-1).failures,['方式B']);
});

test('abort during recognition promptly terminates only its worker and suppresses late readings',async()=>{
  const started=deferred(),pending=deferred(),controller=new AbortController(),received=[];
  const {createWorker,workers}=workerFactory(()=>{started.resolve();return pending.promise;});
  const job=analyzePhoto(options({createWorker,signal:controller.signal,onReading:r=>received.push(r)}));
  await started.promise;controller.abort();
  await assert.rejects(job,{name:'AbortError'});
  assert.equal(workers.length,1);assert.equal(workers[0].terminated,1);
  pending.resolve(reading('26'));await turn();
  assert.equal(received.length,0);assert.equal(workers[0].reads,1);assert.equal(workers[0].terminated,1);
});

test('abort while initializing disposes a late worker without reading or publishing callbacks',async()=>{
  const initializing=deferred(),started=deferred(),controller=new AbortController(),received=[];
  let terminated=0,reads=0;
  const job=analyzePhoto(options({signal:controller.signal,onReading:r=>received.push(r),createWorker:()=>{started.resolve();return initializing.promise;}}));
  await started.promise;controller.abort();await assert.rejects(job,{name:'AbortError'});
  initializing.resolve({terminate:async()=>{terminated++;},recognize:async()=>{reads++;return reading('26');}});
  await turn();assert.equal(terminated,1);assert.equal(reads,0);assert.equal(received.length,0);
});

test('initialization timeout continues the other method and terminates the expired late initializer',async()=>{
  const initializing=deferred(),fallback=workerFactory();let calls=0,lateTerminated=0;
  const createWorker=(...args)=>++calls===1?initializing.promise:fallback.createWorker(...args);
  const result=await analyzePhoto(options({createWorker,initializationTimeoutMs:10}));
  assert.deepEqual(result.failures,['方式A']);assert.ok(result.statuses.every(s=>s==='single'));
  assert.ok(result.values.every(v=>v==='26'));assert.equal(fallback.workers[0].terminated,1);
  initializing.resolve({terminate:async()=>{lateTerminated++;}});await turn();assert.equal(lateTerminated,1);
});

test('recognition timeout waits for owned-worker teardown, preserves prior evidence and ignores late completion',async()=>{
  const pending=deferred(),teardown=deferred(),teardownStarted=deferred(),received=[],progress=[];
  let live=0,maxLive=0;
  const factory=workerFactory(({number,index})=>number===0&&index===1?pending.promise:reading('26'));
  const createWorker=async(...args)=>{
    const worker=await factory.createWorker(...args),terminate=worker.terminate.bind(worker);
    live++;maxLive=Math.max(maxLive,live);
    worker.terminate=async()=>{
      await terminate();
      if(worker===factory.workers[0]){teardownStarted.resolve();await teardown.promise;}
      live--;
    };
    return worker;
  };
  const job=analyzePhoto(options({createWorker,recognitionTimeoutMs:10,onReading:r=>received.push(r),onProgress:p=>progress.push(p)}));
  await teardownStarted.promise;
  assert.equal(factory.workers.length,1,'the next method cannot start before the expired worker is disposed');
  assert.equal(received.length,1);assert.equal(received[0].value,'26');
  assert.equal(factory.workers[0].reads,2);assert.equal(live,1);
  teardown.resolve();const result=await job;
  assert.deepEqual(factory.workers.map(w=>[w.reads,w.terminated]),[[2,1],[68,1]]);
  assert.equal(maxLive,1);assert.equal(live,0);
  assert.deepEqual(result.failures,['方式A']);
  assert.equal(result.statuses[0],'agreement');assert.ok(result.statuses.slice(1).every(s=>s==='single'));
  assert.deepEqual(result.candidates[0].map(c=>c.method),['lstm','legacy']);
  assert.ok(result.candidates.slice(1).every(c=>c.length===1&&c[0].method==='legacy'));
  assert.equal(received.length,69);assert.equal(progress.at(-1).stage,'done');
  assert.equal(progress.at(-1).completed,136);assert.equal(progress.at(-1).total,136);
  const snapshot=JSON.stringify(result),callbackCount=progress.length;
  pending.resolve(reading('0'));await turn();
  assert.equal(JSON.stringify(result),snapshot);assert.equal(received.length,69);assert.equal(progress.length,callbackCount);
  assert.ok(factory.workers.every(w=>w.terminated===1));
});

test('stalled initial and recovery recognitions finish with explicit failures and unread manual cells',async()=>{
  const {createWorker,workers}=workerFactory(()=>new Promise(()=>{})),received=[],progress=[];
  const result=await analyzePhoto(options({createWorker,screenMode:true,recognitionTimeoutMs:5,onReading:r=>received.push(r),onProgress:p=>progress.push(p)}));
  assert.deepEqual(result.failures,['方式A','方式B','方式A（再読取り）','方式B（再読取り）']);
  assert.deepEqual(workers.map(w=>[w.reads,w.terminated]),[[1,1],[1,1],[1,1],[1,1]]);
  assert.ok(result.values.every(v=>v===''));assert.ok(result.statuses.every(s=>s==='unread'));
  assert.ok(result.candidates.every(c=>c.length===0));assert.equal(received.length,0);
  assert.equal(progress.at(-1).stage,'done');assert.equal(progress.at(-1).completed,272);assert.equal(progress.at(-1).total,272);
});

test('one eye recognition timeout leaves the other worker active and never exceeds two live workers',async()=>{
  const leftStarted=deferred(),rightStarted=deferred(),leftPending=deferred(),rightPending=deferred();
  const left=workerFactory(({number})=>{if(number===0){leftStarted.resolve();return leftPending.promise;}return reading('27');});
  const right=workerFactory(({number,index})=>{if(number===0&&index===0){rightStarted.resolve();return rightPending.promise;}return reading('27');});
  let live=0,maxLive=0;
  const track=factory=>async(...args)=>{
    const worker=await factory.createWorker(...args),terminate=worker.terminate.bind(worker);
    live++;maxLive=Math.max(maxLive,live);
    worker.terminate=async()=>{await terminate();live--;};return worker;
  };
  const leftJob=analyzePhoto(options({createWorker:track(left),recognitionTimeoutMs:10}));
  const rightJob=analyzePhoto(options({createWorker:track(right),recognitionTimeoutMs:5000}));
  await Promise.all([leftStarted.promise,rightStarted.promise]);
  const leftResult=await leftJob;
  assert.deepEqual(leftResult.failures,['方式A']);assert.ok(leftResult.statuses.every(s=>s==='single'));
  assert.deepEqual(left.workers.map(w=>w.terminated),[1,1]);assert.equal(right.workers[0].terminated,0);assert.equal(live,1);
  rightPending.resolve(reading('27'));const rightResult=await rightJob;
  assert.deepEqual(rightResult.failures,[]);assert.ok(rightResult.statuses.every(s=>s==='agreement'));
  assert.deepEqual(right.workers.map(w=>w.terminated),[1,1]);assert.equal(maxLive,2);assert.equal(live,0);
  const snapshot=JSON.stringify(leftResult);leftPending.resolve(reading('0'));await turn();
  assert.equal(JSON.stringify(leftResult),snapshot);assert.ok(left.workers.every(w=>w.terminated===1));
});

test('two eye jobs run concurrently and cancelling one leaves the other independent',async()=>{
  const leftStarted=deferred(),rightStarted=deferred(),leftPending=deferred(),rightPending=deferred();
  const controller=new AbortController();
  const left=workerFactory(()=>{leftStarted.resolve();return leftPending.promise;});
  const right=workerFactory(({number,index})=>{
    if(number===0&&index===0){rightStarted.resolve();return rightPending.promise;}
    return reading('27');
  });
  const leftJob=analyzePhoto(options({createWorker:left.createWorker,signal:controller.signal}));
  const rightJob=analyzePhoto(options({createWorker:right.createWorker}));
  // Both must enter recognition while neither pending result has been released.
  await Promise.all([leftStarted.promise,rightStarted.promise]);
  controller.abort();await assert.rejects(leftJob,{name:'AbortError'});
  assert.equal(left.workers[0].terminated,1);assert.equal(right.workers[0].terminated,0);
  rightPending.resolve(reading('27'));const result=await rightJob;
  assert.ok(result.values.every(v=>v==='27'));assert.ok(result.statuses.every(s=>s==='agreement'));
  assert.deepEqual(right.workers.map(w=>w.terminated),[1,1]);
  leftPending.resolve(reading('0'));await turn();
});

test('invalid pixels or alignment and an already-aborted request never create workers',async()=>{
  let created=0;const createWorker=()=>{created++;throw new Error('must not initialize');};
  for(const extra of [
    {sourcePixels:null},{sourcePixels:{width:1,height:1,data:[]}},
    {matrix:[1,2,3]},{matrix:[225,0,-1000,0,225,250,0,0,1]},
    {gapX:NaN},{windowSize:'missing'},
    {recognitionTimeoutMs:0},{recognitionTimeoutMs:-1},{recognitionTimeoutMs:Infinity},{recognitionTimeoutMs:NaN}
  ])await assert.rejects(analyzePhoto(options({createWorker,...extra})));
  const controller=new AbortController();controller.abort();
  await assert.rejects(analyzePhoto(options({createWorker,signal:controller.signal})),{name:'AbortError'});
  assert.equal(created,0);
});

const learned=(label='above',patch={})=>({label,scoreAbove:label==='above'?.999:.001,reliable:true,quality:true,modelVersion:'test-model-v1',reason:'test',...patch});

test('learned check uses raw color crops after recovery and cannot overrule uncertain OCR',async()=>{
  const source=image(),before=source.data.slice(),delivered=[],checks=[],progress=[];
  for(let i=0;i<source.data.length;i+=4){source.data[i]=31;source.data[i+1]=62;source.data[i+2]=93;}
  before.set(source.data);
  const initial=[['26','25','26','26',''],['26','25','25','','']];
  const {createWorker,workers}=workerFactory(({number,index})=>{
    const originalIndex=number<2?index:[2,3,4][index];
    return reading(initial[number%2][originalIndex]??'26');
  });
  let index=0;
  const result=await analyzePhoto(options({sourcePixels:source,screenMode:true,createWorker,
    classifyCell:cell=>{
      assert.equal(workers.length,4);assert.ok(workers.every(worker=>worker.terminated===1));
      assert.deepEqual([cell.width,cell.height],[240,144]);
      assert.deepEqual([...cell.data.slice((72*240+120)*4,(72*240+120)*4+4)],[31,62,93,255]);
      checks.push(cell);const i=index++;return i===5?learned('above',{scoreAbove:.7,reliable:false}):learned();
    },onProgress:value=>progress.push(value),onReading:value=>{
      delivered.push(value);if(value.learned){value.learned.scoreAbove=0;value.learned.decisionReason='disagreement';}
    }
  }));
  assert.equal(checks.length,68);assert.equal(result.learnedState,'ready');
  assert.deepEqual(result.values.slice(0,6),['26','','','26','','26']);
  assert.deepEqual(result.statuses.slice(0,6),['learned','conflict','conflict','single','unread','agreement']);
  assert.equal(result.learnedChecks[0].scoreAbove,.999,'callback evidence is a separate copy');
  assert.deepEqual(result.learnedModel,{state:'ready',versions:['test-model-v1'],predictionCount:68});
  assert.deepEqual(result.learnedChecks.slice(0,6).map(check=>check.decisionReason),['agreement','disagreement','unchanged','unchanged','unchanged','unchanged']);
  assert.ok(result.statuses.slice(6).every(status=>status==='learned'));
  assert.deepEqual(result.candidates[1].map(candidate=>candidate.raw),['25','25']);
  assert.deepEqual(result.candidates[2].map(candidate=>candidate.raw),['26','25','26','25']);
  assert.equal(progress.at(-1).stage,'done');assert.ok(progress.some(value=>value.stage==='checking'));
  assert.deepEqual(source.data,before);
});

test('a classifier failure discards the entire proposed learned pass and retains usable OCR',async()=>{
  const {createWorker}=workerFactory(),delivered=[];let calls=0;
  const result=await analyzePhoto(options({createWorker,screenMode:true,classifyCell:()=>{
    if(++calls===6)throw new Error('classifier failed');return learned();
  },onReading:reading=>delivered.push(reading)}));
  assert.equal(calls,6);assert.equal(result.learnedState,'unavailable');
  assert.ok(result.values.every(value=>value==='26'));assert.ok(result.statuses.every(status=>status==='agreement'));
  assert.ok(result.learnedChecks.every(value=>value===null));assert.deepEqual(result.failures,[]);
  assert.equal(result.learnedModel,null);
  assert.equal(delivered.length,136);assert.ok(delivered.every(reading=>!reading.learned));
});

test('a stalled learned check falls back once and ignores its late result',async()=>{
  const {createWorker}=workerFactory(),pending=deferred(),delivered=[];
  const result=await analyzePhoto(options({createWorker,screenMode:true,learnedTimeoutMs:10,classifyCell:()=>pending.promise,onReading:reading=>delivered.push(reading)}));
  assert.equal(result.learnedState,'unavailable');assert.ok(result.statuses.every(status=>status==='agreement'));
  pending.resolve(learned());await turn();
  assert.equal(delivered.length,136);assert.ok(result.learnedChecks.every(value=>value===null));
  assert.equal(result.learnedModel,null);
});

test('cancelling the learned check preserves OCR readings and never publishes a late automatic decision',async()=>{
  const {createWorker}=workerFactory(),pending=deferred(),started=deferred(),controller=new AbortController(),delivered=[],progress=[];
  const job=analyzePhoto(options({createWorker,screenMode:true,signal:controller.signal,classifyCell:()=>{started.resolve();return pending.promise;},onReading:reading=>delivered.push(reading),onProgress:value=>progress.push(value)}));
  await started.promise;assert.equal(delivered.length,136);controller.abort();
  await assert.rejects(job,{name:'AbortError'});pending.resolve(learned());await turn();
  assert.equal(delivered.length,136);assert.ok(progress.every(value=>value.stage!=='done'));
});

test('ordinary grayscale mode does not use a model validated only for screen photographs',async()=>{
  const {createWorker}=workerFactory();let calls=0;
  const result=await analyzePhoto(options({createWorker,screenMode:false,classifyCell:()=>{calls++;return learned();}}));
  assert.equal(calls,0);assert.equal(result.learnedState,'not-applicable');
  assert.ok(result.statuses.every(status=>status==='agreement'));assert.ok(result.learnedChecks.every(value=>value===null));
  assert.equal(result.learnedModel,null);
});

test('concurrent eye checks retain independent identities and original automatic reasons',async()=>{
  const rightWorkers=workerFactory(()=>reading('27')),leftWorkers=workerFactory(()=>reading('25'));
  const [right,left]=await Promise.all([
    analyzePhoto(options({screenMode:true,createWorker:rightWorkers.createWorker,classifyCell:()=>learned('above',{modelVersion:'right-model'})})),
    analyzePhoto(options({screenMode:true,createWorker:leftWorkers.createWorker,classifyCell:()=>learned('below',{modelVersion:'left-model'})}))
  ]);
  assert.deepEqual(right.learnedModel.versions,['right-model']);assert.deepEqual(left.learnedModel.versions,['left-model']);
  assert.ok(right.learnedChecks.every(check=>check.label==='above'&&check.decisionReason==='agreement'));
  assert.ok(left.learnedChecks.every(check=>check.label==='below'&&check.decisionReason==='agreement'));
  right.learnedModel.versions.push('changed');right.learnedChecks[0].scoreAbove=.2;
  assert.deepEqual(left.learnedModel.versions,['left-model']);assert.equal(left.learnedChecks[0].scoreAbove,.001);
});

import {preparePhotoDigitRecovery as prepareRecoveryView,PHOTO_DIGIT_RECOVERY_RECIPE} from '../dist/photo-ocr-digit-recovery.js';
import {photoCellGeometry as recoveryGeometry} from '../dist/photo-grid.js';
import {samplePhotoCell as sampleRecoveryCell} from '../dist/photo-sampling.js';
import {descreenImageData as descreenRecoverySource} from '../dist/photo-ocr-preprocess.js';
import {resolveOCRCandidates as resolveRecoveryCandidates} from '../dist/photo-ocr-consensus.js';

function recoveryField(){
  const source={width:500,height:500,data:new Uint8ClampedArray(500*500*4)};
  for(let y=0;y<500;y++)for(let x=0;x<500;x++){const stripe=x%2?6:0;source.data.set([195+stripe,214+stripe,232+stripe,255],(y*500+x)*4);}
  const rect=(x,y,w,h)=>{for(let yy=y;yy<y+h;yy++)for(let xx=x;xx<x+w;xx++)source.data.set([20,30,40,255],(yy*500+xx)*4);};
  for(let index=0;index<68;index++){
    const {u,v}=recoveryGeometry(index),x=Math.floor(225*u+250)-8,y=Math.floor(225*v+250)-6;
    rect(x,y,6,2);rect(x+4,y,2,7);rect(x,y+5,6,2);rect(x,y+5,2,8);rect(x,y+11,6,2);
    rect(x+9,y,6,2);rect(x+13,y,2,13);
  }
  return source;
}
function recoveryRaw(source,index,matrix=ordinaryMatrix){
  const {u,v,bounds}=recoveryGeometry(index);return sampleRecoveryCell(source,matrix,u,v,240,144,bounds);
}
function missingLegacy(number,index,count=1){
  if(number<2)return index<count?(number===0?'27':''):'26';
  return number%2===0?'27':'';
}

test('additional digit OCR uses the raw view, both fresh methods and original history while reusing the raw model score once',async()=>{
  const source=recoveryField(),before=source.data.slice(),raw=recoveryRaw(source,0),expected=prepareRecoveryView(raw),extraViews=[],delivered=[];
  assert.ok(expected);
  const descreened=prepareRecoveryView(recoveryRaw(descreenRecoverySource(source),0));
  assert.ok(descreened);assert.notDeepEqual(expected,descreened,'fixture distinguishes raw from descreened sampling');
  let modelCalls=0,live=0,maxLive=0;
  const factory=workerFactory(({number,index,surface})=>{
    if(number<4)return reading(missingLegacy(number,index));
    assert.equal(modelCalls,68);
    extraViews.push({width:surface.width,height:surface.height,data:surface.pixels.data.slice(),surface});
    return reading('27');
  });
  const createWorker=async(...args)=>{
    assert.equal(live,0);const worker=await factory.createWorker(...args),terminate=worker.terminate.bind(worker);
    live++;maxLive=Math.max(maxLive,live);worker.terminate=async()=>{await terminate();live--;};return worker;
  };
  const result=await analyzePhoto(options({sourcePixels:source,screenMode:true,createWorker,classifyCell:cell=>{
    assert.equal(cell.width,240);assert.equal(cell.height,144);
    if(modelCalls===0){assert.deepEqual(cell,raw);assert.ok(factory.workers.every(w=>w.terminated===1));}
    modelCalls++;return learned();
  },onReading:r=>{
    delivered.push(r);
    if(r.candidates.at(-1)?.recipe===PHOTO_DIGIT_RECOVERY_RECIPE){r.candidates[0].raw='99';r.learned.scoreAbove=.2;}
  }}));
  assert.equal(modelCalls,68);assert.equal(maxLive,1);assert.equal(live,0);
  assert.deepEqual(factory.workers.map(w=>[w.oem,w.reads,w.terminated]),[[1,68,1],[0,68,1],[1,1,1],[0,1,1],[1,1,1],[0,1,1]]);
  assert.equal(extraViews.length,2);
  for(const view of extraViews){assert.deepEqual({width:view.width,height:view.height,data:view.data},expected);assert.equal(view.surface.width,0);assert.equal(view.surface.height,0);}
  assert.deepEqual(result.candidates[0].map(c=>c.raw),['27','','27','','27','27']);
  assert.deepEqual(result.candidates[0].map(c=>c.method),['lstm','legacy','lstm','legacy','lstm','legacy']);
  assert.ok(result.candidates[0].slice(0,4).every(c=>c.recipe==='screen-binary-v1'));
  assert.ok(result.candidates[0].slice(4).every(c=>c.recipe===PHOTO_DIGIT_RECOVERY_RECIPE));
  assert.equal(result.statuses[0],'learned');assert.equal(result.values[0],'27');
  assert.equal(result.learnedChecks[0].scoreAbove,.999);assert.equal(result.learnedChecks[0].decisionReason,'agreement');
  assert.equal(result.learnedModel.predictionCount,68);assert.deepEqual(source.data,before);
  assert.equal(delivered.filter(r=>r.candidates.at(-1)?.recipe===PHOTO_DIGIT_RECOVERY_RECIPE).length,1);
});

test('digit recovery excludes old crossing, low-score and disagreement points and preserves a new threshold conflict',async()=>{
  const source=recoveryField(),initial=[['27','25','27','27','25','26',''],['','26','','','25','26','']],retry=[0,1,2,3,6],extraIndices=[];
  let modelCalls=0;
  const factory=workerFactory(({number,index})=>{
    if(number<2)return reading(initial[number][index]??'26');
    if(number<4)return reading(initial[number%2][retry[index]]);
    return reading(index===0&&number===4?'25':'27');
  });
  const result=await analyzePhoto(options({sourcePixels:source,screenMode:true,createWorker:factory.createWorker,classifyCell:()=>{
    const index=modelCalls++;return index===2?learned('above',{scoreAbove:.7,reliable:false}):index===3?learned('above',{quality:false}):learned();
  },onReading:r=>{if(r.candidates.at(-1)?.recipe===PHOTO_DIGIT_RECOVERY_RECIPE&&!r.learned?.boundaryVerification)extraIndices.push(r.index);}}));
  assert.equal(modelCalls,68);assert.deepEqual(factory.workers.map(w=>w.reads),[68,68,5,5,2,2,3,3,3,3]);
  assert.deepEqual(extraIndices,[0,6]);assert.ok(factory.workers.every(w=>w.terminated===1));
  assert.equal(result.statuses[0],'conflict');assert.equal(result.values[0],'');
  assert.equal(resolveRecoveryCandidates(result.candidates[0]).crossesThreshold,true);
  assert.deepEqual(result.candidates[0].map(c=>c.raw),['27','','27','','25','27']);
  assert.equal(result.statuses[1],'conflict');assert.equal(result.candidates[1].length,4);
  assert.equal(result.statuses[2],'single');assert.equal(result.candidates[2].length,4);
  assert.equal(result.statuses[3],'single');assert.equal(result.candidates[3].length,4);
  assert.equal(result.statuses[4],'conflict');assert.equal(result.candidates[4].length,2);
  assert.equal(result.learnedChecks[4].decisionReason,'disagreement');
  assert.equal(result.statuses[5],'learned');assert.equal(result.candidates[5].length,2);
  assert.equal(result.statuses[6],'learned');assert.equal(result.values[6],'27');assert.equal(result.candidates[6].length,6);
  assert.deepEqual(result.learnedChecks.flatMap((check,index)=>check?.boundaryVerification?[index]:[]),[0,1,4]);
  for(const index of [0,1,4])assert.equal(result.learnedChecks[index].boundaryVerification.outcome,'inconclusive');
});

test('failure or timeout partway through the second additional method discards both staged methods',async()=>{
  for(const failure of ['error','timeout']){
    const late=deferred(),delivered=[],progress=[];let modelCalls=0;
    const factory=workerFactory(({number,index})=>{
      if(number<4)return reading(missingLegacy(number,index,2));
      if(number===5&&index===1){if(failure==='error')throw new Error('optional method failed');return late.promise;}
      return reading('27');
    });
    const result=await analyzePhoto(options({sourcePixels:recoveryField(),screenMode:true,createWorker:factory.createWorker,recognitionTimeoutMs:10,classifyCell:()=>{modelCalls++;return learned();},onReading:r=>delivered.push(r),onProgress:p=>progress.push(p)}));
    assert.equal(modelCalls,68);assert.deepEqual(factory.workers.map(w=>w.reads),[68,68,2,2,2,2,2,2,2,2]);
    assert.ok(factory.workers.every(w=>w.terminated===1));assert.deepEqual(result.failures,['方式B（再読取り）']);
    for(const index of [0,1]){
      assert.equal(result.statuses[index],'single');assert.equal(result.values[index],'27');
      assert.deepEqual(result.candidates[index].map(c=>c.raw),['27','','27','']);
      assert.equal(result.learnedChecks[index].decisionReason,'unchanged');
      assert.equal(result.learnedChecks[index].boundaryVerification.outcome,'inconclusive');
    }
    assert.ok(result.candidates.every(c=>c.every(e=>e.recipe!==PHOTO_DIGIT_RECOVERY_RECIPE)));
    assert.ok(delivered.every(r=>r.candidates.every(e=>e.recipe!==PHOTO_DIGIT_RECOVERY_RECIPE)));
    assert.equal(progress.at(-1).stage,'done');assert.equal(progress.at(-1).completed,152);assert.equal(progress.at(-1).total,152);
    const snapshot=JSON.stringify(result),callbacks=delivered.length,updates=progress.length;
    late.resolve(reading('27'));await turn();
    assert.equal(JSON.stringify(result),snapshot);assert.equal(delivered.length,callbacks);assert.equal(progress.length,updates);
  }
});

test('grayscale, compact and unavailable-model jobs do not create additional digit-recovery workers',async()=>{
  for(const mode of ['grayscale','compact','unavailable']){
    let modelCalls=0;
    const factory=workerFactory(({number,index})=>reading(missingLegacy(number,index)));
    const extra=mode==='compact'?{sourcePixels:image(80),matrix:compactMatrix}: {sourcePixels:recoveryField()};
    const result=await analyzePhoto(options({...extra,screenMode:mode!=='grayscale',createWorker:factory.createWorker,classifyCell:()=>{
      modelCalls++;if(mode==='unavailable')throw new Error('model unavailable');return learned();
    }}));
    assert.equal(factory.workers.length,mode==='grayscale'?2:mode==='compact'?5:4);
    assert.ok(factory.workers.every(w=>w.terminated===1));
    assert.ok(result.candidates.every(c=>c.every(e=>e.recipe!==PHOTO_DIGIT_RECOVERY_RECIPE)));
    assert.equal(modelCalls,mode==='grayscale'?0:mode==='unavailable'?1:68);
    assert.equal(result.statuses[0],'single');
  }
});

test('cancelling a staged digit pass terminates its worker and never publishes a late recovered decision',async()=>{
  const started=deferred(),pending=deferred(),controller=new AbortController(),delivered=[],progress=[];
  const factory=workerFactory(({number,index})=>{
    if(number<4)return reading(missingLegacy(number,index));
    if(number===5){started.resolve();return pending.promise;}
    return reading('27');
  });
  const job=analyzePhoto(options({sourcePixels:recoveryField(),screenMode:true,createWorker:factory.createWorker,classifyCell:()=>learned(),signal:controller.signal,onReading:r=>delivered.push(r),onProgress:p=>progress.push(p)}));
  await started.promise;
  assert.deepEqual(factory.workers.map(w=>w.terminated),[1,1,1,1,1,0]);
  assert.equal(delivered.filter(r=>r.index===0).at(-1).status,'single');
  assert.ok(delivered.every(r=>r.candidates.every(e=>e.recipe!==PHOTO_DIGIT_RECOVERY_RECIPE)));
  const callbacks=delivered.length;
  controller.abort();await assert.rejects(job,{name:'AbortError'});
  pending.resolve(reading('27'));await turn();
  assert.equal(delivered.length,callbacks);assert.ok(factory.workers.every(w=>w.terminated===1));
  assert.ok(progress.every(p=>p.stage!=='done'));
});
