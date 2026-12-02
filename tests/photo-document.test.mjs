import test from 'node:test';
import assert from 'node:assert/strict';
import {decodePhotoDocument,alignPhotoDocument} from '../dist/photo-document.js';
import {createPhotoAlignment} from '../dist/photo-alignment.js';

const deferred=()=>{
  let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
  return {promise,resolve,reject};
};
const turn=()=>new Promise(resolve=>setImmediate(resolve));
const pixels=(width=500,height=500)=>({width,height,data:new Uint8ClampedArray(width*height*4).fill(255)});
class TrackingTarget extends EventTarget{
  listeners=new Map();
  addEventListener(type,callback,options){
    if(!this.listeners.has(type))this.listeners.set(type,new Set());
    this.listeners.get(type).add(callback);super.addEventListener(type,callback,options);
  }
  removeEventListener(type,callback,options){this.listeners.get(type)?.delete(callback);super.removeEventListener(type,callback,options);}
  get listenerCount(){return [...this.listeners.values()].reduce((n,listeners)=>n+listeners.size,0);}
}
class Signal extends TrackingTarget{
  aborted=false;
  abort(){if(this.aborted)return;this.aborted=true;this.dispatchEvent(new Event('abort'));}
}
function decoder({width=640,height=480,decode=async()=>{}}={}){
  const created=[],revoked=[],surfaces=[];
  const options={
    createObjectURL:file=>{const url='blob:test-'+created.length;created.push({file,url});return url;},
    revokeObjectURL:url=>revoked.push(url),
    createImage:()=>({naturalWidth:width,naturalHeight:height,src:'',decode}),
    createCanvas:()=>{
      const surface={width:0,height:0,drawn:null};
      const context={drawImage:(...args)=>{surface.drawn=args;},getImageData:(_x,_y,w,h)=>pixels(w,h)};
      surface.getContext=()=>context;surfaces.push(surface);return surface;
    }
  };
  return {options,created,revoked,surfaces};
}
const imageFile={type:'image/jpeg',size:4096};
const anchors={top:{x:250,y:50},right:{x:450,y:250},bottom:{x:250,y:450},left:{x:50,y:250}};
function document(){return {sourcePixels:pixels(),anchors:structuredClone(anchors),alignment:createPhotoAlignment(anchors),gapX:1.1,gapY:.9,windowSize:'wide'};}
class Detector extends TrackingTarget{
  terminated=0;received=null;transferred=null;lateMessage=null;
  constructor(onPost=()=>{}){super();this.onPost=onPost;}
  postMessage(message,transfer){
    this.transferred=transfer;this.received=structuredClone(message,{transfer});
    this.lateMessage=[...this.listeners.get('message')][0];this.onPost(this);
  }
  emit(type,data){const event=new Event(type);event.data=data;this.dispatchEvent(event);}
  terminate(){this.terminated++;}
}

test('decoded eye documents have isolated state and retain no object URL',async()=>{
  const d=decoder(),signal=new Signal();
  const right=await decodePhotoDocument(imageFile,{...d.options,signal});
  const left=await decodePhotoDocument(imageFile,{...d.options,eye:'left'});
  assert.equal(right.file,imageFile);assert.equal(right.eye,'right');assert.equal(left.eye,'left');
  assert.equal(right.source.width,640);assert.equal(right.source.height,480);
  assert.equal(right.sourcePixels.data.length,640*480*4);
  assert.equal(right.alignment.valid,false);assert.deepEqual(right.anchors,{top:null,right:null,bottom:null,left:null});
  assert.equal(right.values.length,68);assert.ok(right.values.every(v=>v===''));
  assert.equal(right.statuses.length,68);assert.ok(right.statuses.every(v=>v==='unread'));
  assert.equal(right.learnedChecks.length,68);assert.ok(right.learnedChecks.every(value=>value===null));
  assert.equal(right.learnedState,'idle');
  assert.equal(right.learnedModel,null);assert.equal(left.learnedModel,null);
  assert.deepEqual([right.gapX,right.gapY,right.windowSize,right.screenMode],[1,1,'wide',true]);
  assert.deepEqual([right.typeConfirmed,right.reviewConfirmed,right.selected,right.reviewMode,right.reviewOpen],[false,false,0,'pending',false]);
  assert.deepEqual([right.analysisState,right.percent,right.autoMessage,right.prepared],['idle',0,'',false]);
  right.candidates[0].push({raw:'26'});right.values[0]='26';
  right.learnedChecks[0]={label:'above'};assert.equal(left.learnedChecks[0],null);
  assert.equal(right.candidates[1].length,0);assert.equal(left.candidates[0].length,0);assert.equal(left.values[0],'');
  assert.deepEqual(d.revoked,d.created.map(entry=>entry.url));assert.equal(signal.listenerCount,0);
});

test('decoding caps the larger dimension at 3000 and preserves image aspect ratio',async()=>{
  const d=decoder({width:6000,height:4000});
  const result=await decodePhotoDocument({...imageFile,size:25*1024*1024},d.options);
  assert.equal(result.source.width,3000);assert.equal(result.source.height,2000);
  assert.deepEqual(result.source.drawn.slice(1),[0,0,3000,2000]);assert.equal(result.sourcePixels.data.length,3000*2000*4);
  assert.equal(d.revoked.length,1);
});

test('aborted decoding rejects before a late image can create a canvas or return old state',async()=>{
  const pending=deferred(),started=deferred(),signal=new Signal();
  const d=decoder({decode:()=>{started.resolve();return pending.promise;}});
  const job=decodePhotoDocument(imageFile,{...d.options,signal});
  await started.promise;signal.abort();await assert.rejects(job,{name:'AbortError'});
  assert.equal(d.surfaces.length,0);assert.equal(d.revoked.length,1);assert.equal(signal.listenerCount,0);
  pending.resolve();await turn();assert.equal(d.surfaces.length,0);assert.equal(d.revoked.length,1);
});

test('failed decoding also revokes its URL and removes the abort listener',async()=>{
  const signal=new Signal(),d=decoder({decode:async()=>{throw new Error('bad image');}});
  await assert.rejects(decodePhotoDocument(imageFile,{...d.options,signal}),/JPEGまたはPNG/);
  assert.equal(d.revoked.length,1);assert.equal(d.surfaces.length,0);assert.equal(signal.listenerCount,0);
});

test('invalid file, invalid eye and pre-aborted decoding allocate no image URL',async()=>{
  const d=decoder();
  for(const file of [null,{type:'application/pdf',size:3},{...imageFile,size:25*1024*1024+1}])await assert.rejects(decodePhotoDocument(file,d.options));
  await assert.rejects(decodePhotoDocument(imageFile,{...d.options,eye:'unknown'}));
  const signal=new Signal();signal.abort();await assert.rejects(decodePhotoDocument(imageFile,{...d.options,signal}),{name:'AbortError'});
  assert.equal(d.created.length,0);assert.equal(signal.listenerCount,0);
});

test('alignment transfers a pixel copy, validates the detected grid and cleans up the worker',async()=>{
  const doc=document(),before=structuredClone(doc),signal=new Signal();
  const detected=structuredClone(anchors);
  const detector=new Detector(worker=>queueMicrotask(()=>worker.emit('message',{ok:true,anchors:detected,spacing:{gapX:1.15,gapY:.8,detected:true}})));
  const result=await alignPhotoDocument(doc,{signal,createWorker:(url,options)=>{
    assert.match(url.href,/photo-auto-align-worker\.js$/);assert.deepEqual(options,{type:'module'});return detector;
  }});
  assert.equal(result.prepared,true);assert.equal(result.alignment.valid,true);assert.equal(result.gapX,1.15);assert.equal(result.gapY,.8);
  assert.match(result.autoMessage,/数字の間隔も調整/);
  assert.equal(detector.transferred[0].byteLength,0);assert.equal(doc.sourcePixels.data.byteLength,500*500*4);
  assert.notEqual(detector.received.data,doc.sourcePixels.data.buffer);
  new Uint8ClampedArray(detector.received.data).fill(0);assert.deepEqual(doc,before);
  result.anchors.top.x=999;assert.equal(detected.top.x,250);assert.equal(doc.anchors.top.x,250);
  assert.equal(detector.terminated,1);assert.equal(detector.listenerCount,0);assert.equal(signal.listenerCount,0);
});

test('failed, errored and timed-out detection preserves copied manual geometry and clears listeners',async()=>{
  for(const mode of ['not-detected','error','messageerror','post-error','timeout']){
    const doc=document(),before=structuredClone(doc),signal=new Signal();
    const detector=new Detector(worker=>{
      if(mode==='post-error')throw new Error('post failed');
      if(mode==='timeout')return;
      queueMicrotask(()=>mode==='not-detected'?worker.emit('message',{ok:false}):worker.emit(mode));
    });
    const result=await alignPhotoDocument(doc,{signal,createWorker:()=>detector,timeoutMs:5});
    assert.equal(result.prepared,true);assert.deepEqual(result.anchors,before.anchors);assert.deepEqual(result.alignment,before.alignment);
    assert.equal(result.gapX,1.1);assert.equal(result.gapY,.9);assert.match(result.autoMessage,/手で/);
    assert.deepEqual(doc,before);assert.notEqual(result.anchors,doc.anchors);assert.notEqual(result.alignment.matrix,doc.alignment.matrix);
    assert.equal(detector.terminated,1,mode);assert.equal(detector.listenerCount,0,mode);assert.equal(signal.listenerCount,0,mode);
  }
});

test('auto-alignment cannot accept a valid homography with any test locations outside the photograph',async()=>{
  const doc=document(),outside={top:{x:250,y:350},right:{x:350,y:450},bottom:{x:250,y:550},left:{x:150,y:450}};
  assert.equal(createPhotoAlignment(outside).valid,true);
  const detector=new Detector(worker=>queueMicrotask(()=>worker.emit('message',{ok:true,anchors:outside})));
  const result=await alignPhotoDocument(doc,{createWorker:()=>detector});
  assert.match(result.autoMessage,/画像の外/);assert.deepEqual(result.anchors,doc.anchors);
  assert.equal(detector.terminated,1);assert.equal(detector.listenerCount,0);
});

test('abort terminates detection, detaches all listeners and makes a late worker message harmless',async()=>{
  const signal=new Signal(),detector=new Detector(),doc=document(),before=structuredClone(doc);
  const job=alignPhotoDocument(doc,{signal,createWorker:()=>detector});
  signal.abort();await assert.rejects(job,{name:'AbortError'});
  assert.equal(detector.terminated,1);assert.equal(detector.listenerCount,0);assert.equal(signal.listenerCount,0);
  detector.lateMessage({data:{ok:true,anchors}});await turn();assert.deepEqual(doc,before);assert.equal(detector.terminated,1);
});

test('pre-aborted and invalid alignment work does not create a worker',async()=>{
  const signal=new Signal();signal.abort();let created=0;
  const createWorker=()=>{created++;throw new Error('unexpected');};
  await assert.rejects(alignPhotoDocument(document(),{signal,createWorker}),{name:'AbortError'});
  const result=await alignPhotoDocument({sourcePixels:null},{createWorker});
  assert.equal(result.prepared,true);assert.equal(result.alignment.valid,false);assert.equal(created,0);
});
