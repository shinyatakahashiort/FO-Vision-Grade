import test from 'node:test';
import assert from 'node:assert/strict';
import {cameraGuideGeometry,createGuidedCamera} from '../dist/photo-camera.js';

const flush=()=>new Promise(resolve=>setImmediate(resolve));
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};

class Element {
  constructor(){this.hidden=false;this.disabled=false;this.textContent='';this.innerHTML='';this.listeners=new Map();this.attributes=new Map();}
  addEventListener(name,callback){if(!this.listeners.has(name))this.listeners.set(name,[]);this.listeners.get(name).push(callback);}
  emit(name,event={}){for(const callback of this.listeners.get(name)??[])callback({type:name,target:this,...event});}
  setAttribute(name,value){this.attributes.set(name,String(value));}
  scrollIntoView(){}
}
function mediaStream(count=1){
  const tracks=Array.from({length:count},()=>{const track=new Element();track.stops=0;track.stop=()=>{track.stops++;};return track;});
  return {tracks,getTracks:()=>tracks,getVideoTracks:()=>tracks};
}
async function fixture(callback,options={}){
  const selectors=['[data-guided-camera]','[data-camera-video]','[data-camera-guide]','[data-camera-close]','[data-camera-wait]','[data-camera-retry]','[data-camera-status]','[data-camera-capture]','[data-camera-title]'];
  const elements=new Map(selectors.map(s=>[s,new Element()]));
  const container=new Element();container.querySelector=s=>{assert.ok(elements.has(s),`Unexpected selector ${s}`);return elements.get(s);};
  const video=elements.get('[data-camera-video]');video.videoWidth=options.width??1920;video.videoHeight=options.height??1080;video.readyState=options.readyState??4;video.srcObject=null;video.play=options.play??(()=>Promise.resolve());
  const windowMock=new Element(),documentMock=new Element();documentMock.hidden=false;
  const frames=[],captureRequests=[],stateChanges=[],captured=[];
  documentMock.createElement=name=>{
    assert.equal(name,'canvas');
    const frame={width:0,height:0,getContext:type=>{assert.equal(type,'2d');return {drawImage(...args){captureRequests.push(args);if(options.drawError)throw options.drawError;}};},toBlob(callback,type,quality){
      if(options.blobError)throw options.blobError;
      frame.complete=()=>callback(options.nullBlob?null:new Blob(['camera-frame'],{type:'image/jpeg'}));
      if(!options.deferBlob)queueMicrotask(frame.complete);
      frame.mimeType=type;frame.quality=quality;
    }};
    frames.push(frame);return frame;
  };
  const supplied=options.stream??mediaStream();const requests=[];
  const navigatorMock={mediaDevices:{getUserMedia:constraints=>{requests.push(constraints);return options.getUserMedia?options.getUserMedia(constraints):Promise.resolve(supplied);}}};
  const globals={window:windowMock,document:documentMock,navigator:navigatorMock};
  const previous=new Map(Object.keys(globals).map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  for(const [key,value] of Object.entries(globals))Object.defineProperty(globalThis,key,{value,writable:true,configurable:true});
  let camera;
  try{
    camera=createGuidedCamera(container,{onCapture:blob=>{captured.push({blob,stops:supplied.tracks.map(t=>t.stops),open:camera.isOpen()});},onOpenChange:open=>stateChanges.push(open)});
    await callback({camera,video,elements,window:windowMock,document:documentMock,stream:supplied,frames,captureRequests,requests,stateChanges,captured,get:s=>elements.get(s)});
  }finally{
    camera?.close();
    for(const [key,descriptor] of previous){if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}
  }
}

test('camera guide and surrounding crop stay inside portrait, landscape, and square frames',()=>{
  for(const [width,height] of [[1920,1080],[1080,1920],[4032,3024],[3024,4032],[640,480],[480,640],[1000,1000],[1,1]]){
    const g=cameraGuideGeometry(width,height);assert.ok(g);
    assert.equal(g.cx,width/2);assert.equal(g.cy,height/2);
    assert.ok(g.side>0);assert.ok(g.crop.width>g.side);assert.equal(g.crop.width,g.crop.height);
    assert.ok(g.crop.x>=0&&g.crop.y>=0);
    assert.ok(g.crop.x+g.crop.width<=width+1e-9);assert.ok(g.crop.y+g.crop.height<=height+1e-9);
    assert.ok(g.crop.x<g.left&&g.crop.y<g.top);
    assert.ok(g.crop.x+g.crop.width>g.left+g.side&&g.crop.y+g.crop.height>g.top+g.side);
    assert.ok(Math.abs((g.left-g.crop.x)-(g.crop.x+g.crop.width-g.left-g.side))<1e-9);
  }
});

test('camera geometry rejects missing, nonnumeric, nonfinite, and nonpositive dimensions',()=>{
  for(const [width,height] of [[0,1080],[-1,1080],[1920,0],[1920,-1],[NaN,1080],[1920,NaN],[Infinity,1080],[1920,Infinity],[undefined,1080],[1920,undefined],['1920',1080],[1920,null]])assert.equal(cameraGuideGeometry(width,height),null);
});

test('closing a camera stops every track once and clears the video source',async()=>{
  await fixture(async f=>{
    await f.camera.open();assert.equal(f.video.srcObject,f.stream);assert.equal(f.camera.isOpen(),true);
    assert.equal(f.requests[0].audio,false);assert.equal(f.requests[0].video.facingMode.ideal,'environment');
    f.camera.close();f.camera.close();assert.deepEqual(f.stream.tracks.map(t=>t.stops),[1,1]);assert.equal(f.video.srcObject,null);assert.equal(f.camera.isOpen(),false);assert.equal(f.get('[data-guided-camera]').hidden,true);assert.equal(f.get('[data-camera-capture]').disabled,true);
  },{stream:mediaStream(2)});
});

test('the capture view retains the named eye across a camera retry',async()=>{
  await fixture(async f=>{
    f.camera.setContext({eyeLabel:'右眼 R',captureLabel:'右眼を撮影して左眼へ'});
    await f.camera.open();
    assert.equal(f.get('[data-camera-title]').textContent,'右眼 Rの数値図を撮影');
    assert.equal(f.get('[data-camera-capture]').textContent,'右眼を撮影して左眼へ');
    f.camera.setContext({eyeLabel:'左眼 L',captureLabel:'左眼を撮影して読取りへ'});
    await f.camera.open();
    assert.equal(f.get('[data-camera-title]').textContent,'左眼 Lの数値図を撮影');
    assert.equal(f.get('[data-camera-capture]').textContent,'左眼を撮影して読取りへ');
  });
});

test('a late permission result after close is stopped without attaching its stream',async()=>{
  const acquired=deferred(),stream=mediaStream();
  await fixture(async f=>{
    const opening=f.camera.open();f.camera.close();acquired.resolve(stream);await opening;
    assert.equal(stream.tracks[0].stops,1);assert.equal(f.video.srcObject,null);assert.equal(f.camera.isOpen(),false);assert.equal(f.captured.length,0);
  },{stream,getUserMedia:()=>acquired.promise});
});

test('an older open request cannot replace or stop a newer live camera',async()=>{
  const first=deferred(),second=deferred(),oldStream=mediaStream(),newStream=mediaStream();let calls=0;
  await fixture(async f=>{
    const opening1=f.camera.open(),opening2=f.camera.open();second.resolve(newStream);await opening2;
    first.resolve(oldStream);await opening1;
    assert.equal(oldStream.tracks[0].stops,1);assert.equal(newStream.tracks[0].stops,0);assert.equal(f.video.srcObject,newStream);assert.equal(f.camera.isOpen(),true);
    f.camera.close();assert.equal(newStream.tracks[0].stops,1);
  },{getUserMedia:()=>++calls===1?first.promise:second.promise});
});

test('permission denial leaves capture disabled and offers retry',async()=>{
  const denial=new Error('permission denied');denial.name='NotAllowedError';
  await fixture(async f=>{await f.camera.open();assert.equal(f.get('[data-camera-capture]').disabled,true);assert.equal(f.get('[data-camera-retry]').hidden,false);assert.match(f.get('[data-camera-status]').textContent,/許可/);assert.equal(f.video.srcObject,null);},{getUserMedia:()=>Promise.reject(denial)});
});

test('playback failure and closing during playback startup release acquired tracks',async()=>{
  await fixture(async f=>{
    await f.camera.open();assert.equal(f.stream.tracks[0].stops,1);assert.equal(f.video.srcObject,null);assert.equal(f.get('[data-camera-capture]').disabled,true);assert.equal(f.get('[data-camera-retry]').hidden,false);
  },{play:()=>Promise.reject(new Error('playback failed'))});
  const playing=deferred();
  await fixture(async f=>{
    const opening=f.camera.open();await flush();assert.equal(f.video.srcObject,f.stream);f.camera.close();playing.resolve();await opening;
    assert.equal(f.stream.tracks[0].stops,1);assert.equal(f.video.srcObject,null);assert.equal(f.camera.isOpen(),false);assert.equal(f.get('[data-camera-capture]').disabled,true);
  },{play:()=>playing.promise});
});

test('page hiding releases tracks and a naturally ended track disables capture',async()=>{
  await fixture(async f=>{
    await f.camera.open();f.stream.tracks[0].emit('ended');assert.equal(f.video.srcObject,null);assert.equal(f.get('[data-camera-capture]').disabled,true);assert.equal(f.get('[data-camera-retry]').hidden,false);assert.equal(f.stream.tracks[0].stops,1);
  });
  await fixture(async f=>{await f.camera.open();f.document.hidden=true;f.document.emit('visibilitychange');assert.equal(f.camera.isOpen(),false);assert.equal(f.stream.tracks[0].stops,1);assert.equal(f.video.srcObject,null);});
  await fixture(async f=>{await f.camera.open();f.window.emit('pagehide');assert.equal(f.camera.isOpen(),false);assert.equal(f.stream.tracks[0].stops,1);});
});

test('capture contains the full guide with margin and stops the camera before delivery',async()=>{
  await fixture(async f=>{
    await f.camera.open();f.get('[data-camera-capture]').emit('click');await flush();
    assert.equal(f.frames.length,1);assert.equal(f.frames[0].width,1015);assert.equal(f.frames[0].height,1015);
    const [source,sx,sy,sw,sh,dx,dy,dw,dh]=f.captureRequests[0];assert.equal(source,f.video);
    assert.ok(Math.abs(sx-452.4)<1e-8);assert.ok(Math.abs(sy-32.4)<1e-8);assert.ok(Math.abs(sw-1015.2)<1e-8);assert.ok(Math.abs(sh-1015.2)<1e-8);assert.deepEqual([dx,dy,dw,dh],[0,0,1015,1015]);
    assert.equal(f.captured.length,1);assert.deepEqual(f.captured[0].stops,[1]);assert.equal(f.captured[0].open,false);assert.equal(f.captured[0].blob.type,'image/jpeg');
  });
});

test('closing during frame encoding prevents a stale photograph from being delivered',async()=>{
  await fixture(async f=>{
    await f.camera.open();f.get('[data-camera-capture]').emit('click');assert.equal(f.frames.length,1);f.camera.close();f.frames[0].complete();await flush();assert.equal(f.captured.length,0);assert.equal(f.stream.tracks[0].stops,1);
  },{deferBlob:true});
});

test('metadata alone does not enable capture before the first frame is ready',async()=>{
  const playing=deferred();
  await fixture(async f=>{
    const opening=f.camera.open();await flush();f.video.emit('loadedmetadata');assert.equal(f.get('[data-camera-capture]').disabled,true);
    f.video.readyState=2;f.video.emit('loadeddata');playing.resolve();await opening;assert.equal(f.get('[data-camera-capture]').disabled,false);
  },{readyState:1,play:()=>playing.promise});
});

test('a frame drawing failure leaves a retryable camera rather than a stuck capture',async()=>{
  await fixture(async f=>{
    await f.camera.open();f.get('[data-camera-capture]').emit('click');await flush();
    assert.equal(f.captured.length,0);assert.equal(f.get('[data-camera-capture]').disabled,false);assert.equal(f.camera.isOpen(),true);
    f.get('[data-camera-capture]').emit('click');await flush();assert.equal(f.captureRequests.length,2);
  },{drawError:new Error('frame unavailable')});
});

test('an image encoding failure leaves a retryable camera without delivering an empty image',async()=>{
  await fixture(async f=>{
    await f.camera.open();f.get('[data-camera-capture]').emit('click');await flush();assert.equal(f.captured.length,0);assert.equal(f.get('[data-camera-capture]').disabled,false);assert.equal(f.camera.isOpen(),true);
  },{blobError:new Error('encoding failure')});
  await fixture(async f=>{
    await f.camera.open();f.get('[data-camera-capture]').emit('click');await flush();assert.equal(f.captured.length,0);assert.equal(f.get('[data-camera-capture]').disabled,false);
  },{nullBlob:true});
});
