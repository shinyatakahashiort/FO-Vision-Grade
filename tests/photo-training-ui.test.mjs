import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate as nextTurn} from 'node:timers/promises';
import {createPhotoTrainingPanel} from '../dist/photo-training-ui.js';
import {
  PHOTO_29_VERIFICATION_RULE,PHOTO_29_VERIFICATION_RECIPE,
  PHOTO_29_FULL_RECIPE,PHOTO_29_UNIT_RECIPE,PHOTO_29_FULL_PSM,PHOTO_29_UNIT_PSM
} from '../dist/photo-ocr-29-verification.js';
import {PHOTO_BOUNDARY_RULE,PHOTO_BOUNDARY_RECIPE} from '../dist/photo-ocr-boundary-verification.js';

class Element extends EventTarget{
  constructor(){super();this.hidden=false;this.disabled=false;this.open=false;this.value='';this.textContent='';this.attributes={};}
  setAttribute(name,value){this.attributes[name]=value;}
  removeAttribute(name){delete this[name];delete this.attributes[name];}
}
function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}
const zip=()=>({blob:new Blob(['test zip'],{type:'application/zip'}),filename:'fo-10-2-training-20261126-test.zip'});
function document(eye='right',patch={}){
  return {
    eye,sourcePixels:{width:32,height:32,data:new Uint8ClampedArray(4096)},alignment:{valid:true,matrix:[1,0,0,0,1,0,0,0,1]},
    gapX:1,gapY:1,windowSize:'wide',screenMode:true,values:['>=26',...Array(67).fill('<26')],
    statuses:Array(68).fill('reviewed'),candidates:Array.from({length:68},()=>[{method:'lstm',raw:'25',confidence:95}]),
    typeConfirmed:true,reviewConfirmed:true,analysisState:'done',file:{name:'private-patient-name.jpg'},...patch
  };
}
function digitVerification(patch={}){
  return {
    rule:PHOTO_29_VERIFICATION_RULE,recipe:PHOTO_29_VERIFICATION_RECIPE,outcome:'confirmed',
    fullCandidates:['lstm','legacy'].map(method=>({method,raw:'29\n',confidence:95,thresholdFactor:1,pageSegMode:PHOTO_29_FULL_PSM,recipe:PHOTO_29_FULL_RECIPE})),
    unitCandidates:['legacy','lstm'].map(method=>({method,raw:'9\n',confidence:90,thresholdFactor:1,pageSegMode:PHOTO_29_UNIT_PSM,recipe:PHOTO_29_UNIT_RECIPE})),
    ...patch
  };
}
const verifiedPrediction=verification=>({label:'above',scoreAbove:.999,reliable:true,quality:true,modelVersion:'test-model',reason:'supported',decisionReason:'digit-verification',digitVerification:verification});

test('additional verification is deeply copied and a target or unit change invalidates a prepared ZIP',async t=>{
  const verification={...digitVerification(),rule:PHOTO_BOUNDARY_RULE,recipe:PHOTO_BOUNDARY_RECIPE,mode:'threshold',target:26};
  verification.fullCandidates.forEach(c=>c.raw='26');verification.unitCandidates.forEach(c=>c.raw='6');
  const prediction={...verifiedPrediction(undefined),decisionReason:'boundary-verification',boundaryVerification:verification};
  const doc=document('right',{learnedState:'ready',learnedChecks:[prediction]});
  const h=harness(t,{documents:[doc]});h.click('create');await nextTurn();
  const saved=h.calls.create[0].documents[0].learnedChecks[0];
  assert.equal(saved.decisionReason,'boundary-verification');assert.equal(saved.boundaryVerification.target,26);
  assert.notEqual(saved.boundaryVerification.fullCandidates[0],verification.fullCandidates[0]);
  verification.unitCandidates[0].raw='5';h.controller.update();
  assert.equal(saved.boundaryVerification.unitCandidates[0].raw,'6');assert.equal(h.elements.download.hidden,true);
  h.click('create');await nextTurn();verification.target=null;h.controller.update();assert.equal(h.elements.download.hidden,true);
  assert.equal(h.calls.create[1].documents[0].learnedChecks[0].boundaryVerification.target,26);
});
function harness(t,{documents=[document()],paired=false,busy=false,createArchive=async()=>zip(),canShare=true,shareImpl=()=>Promise.resolve(),timeoutMs=50}={}){
  const names=['panel','group','scope','excluded','create','cancel','progress','status','download','share','save-help','id-error'];
  const elements=Object.fromEntries(names.map(name=>[name,new Element()]));
  const container={innerHTML:'',querySelector(selector){const name=/^\[data-training-(.+)\]$/.exec(selector)?.[1];assert.ok(elements[name],selector);return elements[name];}};
  const state={documents,paired,busy};const calls={create:[],canShare:[],share:[],revoke:[]},urls=new Map();
  let clickDepth=0,timerId=0,urlId=0,clock=0;const timers=new Map();
  const descriptor=Object.getOwnPropertyDescriptor(globalThis,'navigator');
  Object.defineProperty(globalThis,'navigator',{value:{
    canShare(data){calls.canShare.push(data);return typeof canShare==='function'?canShare(data):canShare;},
    share(data){calls.share.push({data,duringClick:clickDepth>0});return shareImpl(data);}
  },configurable:true});
  t.after(()=>descriptor?Object.defineProperty(globalThis,'navigator',descriptor):delete globalThis.navigator);
  t.mock.method(globalThis,'setTimeout',(callback,delay=0)=>{const id=++timerId;timers.set(id,{at:clock+delay,callback});return id;});
  t.mock.method(globalThis,'clearTimeout',id=>timers.delete(id));
  t.mock.method(URL,'createObjectURL',blob=>{const url=`blob:training-${++urlId}`;urls.set(url,blob);return url;});
  t.mock.method(URL,'revokeObjectURL',url=>{calls.revoke.push(url);urls.delete(url);});
  const controller=createPhotoTrainingPanel(container,{getState:()=>state,timeoutMs,createArchive(options){calls.create.push(options);return createArchive(options);}});
  return {state,elements,calls,urls,controller,container,
    click(name){const element=elements[name];if(element.disabled)return;clickDepth++;try{const event=new Event('click',{cancelable:true});element.dispatchEvent(event);return event;}finally{clickDepth--; }},
    input(value){elements.group.value=value;elements.group.dispatchEvent(new Event('input'));},
    advance(ms){const until=clock+ms;while(true){const next=[...timers].filter(([,timer])=>timer.at<=until).sort((a,b)=>a[1].at-b[1].at)[0];if(!next)break;const [id,timer]=next;clock=timer.at;timers.delete(id);timer.callback();}clock=until;}
  };
}

test('only whole-chart human-confirmed eyes can be exported, with exact scope shown',async t=>{
  const right=document('right',{reviewConfirmed:false}),left=document('left',{reviewConfirmed:false}),h=harness(t,{documents:[right,left],paired:true});
  assert.equal(h.elements.create.disabled,true);h.click('create');assert.equal(h.calls.create.length,0);
  assert.match(h.elements.scope.textContent,/まだありません/);
  right.reviewConfirmed=true;h.controller.update();
  assert.equal(h.elements.create.disabled,false);
  assert.match(h.elements.scope.textContent,/右眼 68点（未満 67・以上 1）/);
  assert.match(h.elements.excluded.textContent,/左眼は保存対象外/);
  h.click('create');await nextTurn();
  assert.deepEqual(h.calls.create[0].documents.map(doc=>doc.eye),['right']);
  left.reviewConfirmed=true;h.controller.update();h.click('create');await nextTurn();
  assert.deepEqual(h.calls.create[1].documents.map(doc=>doc.eye),['right','left']);
  assert.match(h.elements.scope.textContent,/計 136点/);
  assert.equal(h.elements.excluded.hidden,true);
  assert.equal(h.calls.create[1].documents[0].chartId,h.calls.create[0].documents[0].chartId);
  assert.notEqual(h.calls.create[1].documents[0].chartId,h.calls.create[1].documents[1].chartId);
});

test('learned decisions can be exported only after the separate whole-chart human attestation',async t=>{
  const doc=document('right',{statuses:Array(68).fill('learned'),reviewConfirmed:false}),h=harness(t,{documents:[doc]});
  assert.equal(h.elements.create.disabled,true);h.click('create');assert.equal(h.calls.create.length,0);
  doc.reviewConfirmed=true;h.controller.update();assert.equal(h.elements.create.disabled,false);
  h.click('create');await nextTurn();
  assert.equal(h.calls.create.length,1);assert.ok(h.calls.create[0].documents[0].statuses.every(status=>status==='learned'));
  doc.statuses[0]='conflict';doc.values[0]='';h.controller.update();
  assert.equal(h.elements.create.disabled,true);assert.equal(h.elements.download.hidden,true);
});

test('snapshots copy labels and geometry, whitelist metadata, and retain only immutable pixels',async t=>{
  const doc=document(),h=harness(t,{documents:[doc]});h.click('create');await nextTurn();
  const exported=h.calls.create[0].documents[0];
  assert.equal(exported.sourcePixels,doc.sourcePixels);
  for(const key of ['values','statuses','candidates'])assert.notEqual(exported[key],doc[key]);
  assert.notEqual(exported.alignment.matrix,doc.alignment.matrix);
  assert.notEqual(exported.candidates[0],doc.candidates[0]);
  assert.notEqual(exported.candidates[0][0],doc.candidates[0][0]);
  assert.equal(exported.values[0],'>=26');
  assert.equal(exported.file,undefined);assert.equal(exported.source,undefined);
  assert.doesNotMatch(JSON.stringify(exported),/private-patient/);
  doc.values[0]='<26';doc.candidates[0][0].raw='10';doc.alignment.matrix[0]=2;
  assert.equal(exported.values[0],'>=26');assert.equal(exported.candidates[0][0].raw,'25');assert.equal(exported.alignment.matrix[0],1);
});

test('OCR recipe and segmentation provenance survive snapshots and invalidate stale ZIPs',async t=>{
  const doc=document();
  doc.candidates[0]=[
    {method:'lstm',raw:'26',confidence:95,thresholdFactor:1,pageSegMode:'7',recipe:'screen-binary-v1'},
    {method:'legacy',raw:'26',confidence:91,thresholdFactor:1,pageSegMode:'13',recipe:'raw-roi-binary2x-v1',privateName:'PRIVATE-NAME'},
    {method:'legacy',raw:'26',pageSegMode:null,recipe:'PRIVATE-RECIPE'}
  ];
  const h=harness(t,{documents:[doc]});h.click('create');await nextTurn();
  const exported=h.calls.create[0].documents[0].candidates[0];
  assert.deepEqual(exported.map(candidate=>candidate.pageSegMode),['7','13',null]);
  assert.deepEqual(exported.slice(0,2).map(candidate=>candidate.recipe),['screen-binary-v1','raw-roi-binary2x-v1']);
  assert.equal(Object.hasOwn(exported[2],'recipe'),false);assert.doesNotMatch(JSON.stringify(exported),/PRIVATE-/);
  doc.candidates[0][0].recipe='grayscale-v1';h.controller.update();
  assert.equal(exported[0].recipe,'screen-binary-v1');
  assert.equal(h.elements.download.hidden,true);assert.match(h.elements.status.textContent,/確認内容が変わりました/);
  h.click('create');await nextTurn();
  assert.equal(h.calls.create[1].documents[0].candidates[0][0].recipe,'grayscale-v1');
  doc.candidates[0][0].pageSegMode='13';h.controller.update();
  assert.equal(h.calls.create[1].documents[0].candidates[0][0].pageSegMode,'7');
  assert.equal(h.elements.download.hidden,true);assert.match(h.elements.status.textContent,/確認内容が変わりました/);
});

test('learned diagnostics are copied into exports and any change invalidates a prepared ZIP',async t=>{
  const checks=Array(68).fill(null);checks[0]={label:'above',scoreAbove:.998,reliable:true,quality:true,modelVersion:'model-v14',reason:'supported',decisionReason:'agreement',privateName:'PRIVATE-NAME'};
  const doc=document('right',{learnedState:'ready',learnedModel:{state:'ready',versions:['model-v14'],predictionCount:1,privateName:'PRIVATE-NAME'},learnedChecks:checks});
  const h=harness(t,{documents:[doc]});h.click('create');await nextTurn();
  const exported=h.calls.create[0].documents[0];
  assert.equal(exported.learnedState,'ready');
  assert.deepEqual(exported.learnedModel,{state:'ready',versions:['model-v14'],predictionCount:1});
  assert.equal(exported.learnedChecks[0].scoreAbove,.998);assert.equal(exported.learnedChecks[0].decisionReason,'agreement');
  assert.notEqual(exported.learnedChecks,doc.learnedChecks);assert.notEqual(exported.learnedChecks[0],doc.learnedChecks[0]);
  assert.notEqual(exported.learnedModel.versions,doc.learnedModel.versions);assert.doesNotMatch(JSON.stringify(exported),/PRIVATE-NAME/);
  doc.learnedChecks[0].scoreAbove=.4;doc.learnedModel.versions[0]='model-v15';h.controller.update();
  assert.equal(exported.learnedChecks[0].scoreAbove,.998);assert.equal(exported.learnedModel.versions[0],'model-v14');
  assert.equal(h.elements.download.hidden,true);assert.match(h.elements.status.textContent,/確認内容が変わりました/);
});

test('verification snapshots keep scoped method histories isolated from both source mutation and original OCR',async t=>{
  const verification=digitVerification();verification.privateName='PRIVATE-VERIFICATION';verification.unitCandidates[0].privateName='PRIVATE-UNIT';
  const doc=document('right',{learnedState:'ready',learnedChecks:[verifiedPrediction(verification)]});
  doc.candidates[0]=[{method:'lstm',raw:'23',confidence:90},{method:'legacy',raw:'29',confidence:85}];
  const h=harness(t,{documents:[doc]});h.click('create');await nextTurn();
  const snapshot=h.calls.create[0].documents[0],saved=snapshot.learnedChecks[0].digitVerification;
  assert.equal(snapshot.learnedChecks[0].decisionReason,'digit-verification');
  assert.notEqual(saved,verification);assert.notEqual(saved.fullCandidates,verification.fullCandidates);assert.notEqual(saved.unitCandidates,verification.unitCandidates);
  assert.notEqual(saved.fullCandidates[0],verification.fullCandidates[0]);assert.notEqual(saved.unitCandidates[0],verification.unitCandidates[0]);
  assert.deepEqual(saved.fullCandidates.map(c=>[c.method,c.raw]),[['lstm','29\n'],['legacy','29\n']]);
  assert.deepEqual(saved.unitCandidates.map(c=>[c.method,c.raw]),[['legacy','9\n'],['lstm','9\n']]);
  assert.deepEqual(snapshot.candidates[0].map(c=>c.raw),['23','29']);assert.doesNotMatch(JSON.stringify(snapshot.learnedChecks),/PRIVATE-/);
  verification.fullCandidates[0].raw='23';verification.unitCandidates[0].raw='3';verification.unitCandidates.push({method:'legacy',raw:'3'});
  assert.equal(saved.fullCandidates[0].raw,'29\n');assert.equal(saved.unitCandidates[0].raw,'9\n');assert.equal(saved.unitCandidates.length,2);
  assert.deepEqual(doc.candidates[0].map(c=>c.raw),['23','29']);
  h.controller.update();assert.equal(h.elements.download.hidden,true);assert.match(h.elements.status.textContent,/確認内容が変わりました/);
});

for(const [name,change] of Object.entries({
  'outcome':doc=>doc.learnedChecks[0].digitVerification.outcome='inconclusive',
  'unit-only reading':doc=>doc.learnedChecks[0].digitVerification.unitCandidates[0].raw='3\n',
  'verification removal':doc=>delete doc.learnedChecks[0].digitVerification
}))test(`a changed ${name} invalidates the prepared verification ZIP`,async t=>{
  const doc=document('right',{learnedState:'ready',learnedChecks:[verifiedPrediction(digitVerification())]});
  const h=harness(t,{documents:[doc]});h.click('create');await nextTurn();
  const saved=h.calls.create[0].documents[0].learnedChecks[0].digitVerification;
  change(doc);h.controller.update();
  assert.equal(saved.outcome,'confirmed');assert.equal(saved.unitCandidates[0].raw,'9\n');
  assert.equal(h.elements.download.hidden,true);assert.equal(h.elements.share.hidden,true);assert.match(h.elements.status.textContent,/確認内容が変わりました/);
});

test('new verification invalidates a ZIP and missing or malformed metadata never becomes a snapshot record',async t=>{
  const checks=[verifiedPrediction(undefined),verifiedPrediction({}),verifiedPrediction(digitVerification({recipe:'PRIVATE-RECIPE'})),verifiedPrediction(digitVerification({unitCandidates:[{method:'lstm',raw:'9'}]}))];
  const doc=document('right',{learnedState:'ready',learnedChecks:checks}),h=harness(t,{documents:[doc]});
  h.click('create');await nextTurn();
  const saved=h.calls.create[0].documents[0].learnedChecks;
  assert.ok(saved.slice(0,4).every(check=>!Object.hasOwn(check,'digitVerification')));
  assert.doesNotMatch(JSON.stringify(saved),/PRIVATE-/);
  checks[0].digitVerification=digitVerification();h.controller.update();
  assert.equal(h.elements.download.hidden,true);assert.match(h.elements.status.textContent,/確認内容が変わりました/);
  h.click('create');await nextTurn();
  assert.equal(h.calls.create[1].documents[0].learnedChecks[0].digitVerification.unitCandidates[0].raw,'9\n');
});

test('an export completing after a verification change is rejected even without a host update',async t=>{
  const pending=deferred(),verification=digitVerification();
  const doc=document('right',{learnedState:'ready',learnedChecks:[verifiedPrediction(verification)]});
  const h=harness(t,{documents:[doc],createArchive:()=>pending.promise});h.click('create');
  verification.unitCandidates[0].raw='3\n';pending.resolve(zip());await nextTurn();
  assert.equal(h.calls.create[0].documents[0].learnedChecks[0].digitVerification.unitCandidates[0].raw,'9\n');
  assert.equal(h.calls.create[0].signal.aborted,true);assert.equal(h.elements.download.hidden,true);assert.equal(h.urls.size,0);
});

test('native sharing receives a ready File directly in the click handler',async t=>{
  const sharing=deferred(),h=harness(t,{shareImpl:()=>sharing.promise});
  assert.equal(h.elements.share.hidden,true);
  h.click('create');await nextTurn();
  const file=h.calls.canShare[0].files[0],url=h.elements.download.href;
  assert.ok(file instanceof File);assert.equal(file.type,'application/zip');
  assert.equal(h.elements.download.download,file.name);assert.equal(h.elements.share.hidden,false);
  h.click('share');
  assert.equal(h.calls.share.length,1);assert.equal(h.calls.share[0].duringClick,true);
  assert.equal(h.calls.share[0].data.files[0],file);assert.equal(h.calls.create.length,1);
  assert.equal(h.elements.share.disabled,true);h.click('share');assert.equal(h.calls.share.length,1);
  sharing.resolve();await nextTurn();
  assert.equal(h.elements.share.disabled,false);assert.equal(h.elements.download.href,url);
  assert.doesNotMatch(h.elements.status.textContent,/保存しました|保存が完了/);
});

for(const name of ['AbortError','NotAllowedError'])test(`${name} retains a usable ZIP and lets the user retry sharing`,async t=>{
  const h=harness(t,{shareImpl:()=>Promise.reject(new DOMException('not shared',name))});
  h.click('create');await nextTurn();const url=h.elements.download.href;
  h.click('share');await nextTurn();
  assert.equal(h.elements.download.href,url);assert.equal(h.elements.download.hidden,false);
  assert.equal(h.elements.share.hidden,false);assert.equal(h.elements.share.disabled,false);
  assert.match(h.elements.status.textContent,name==='AbortError'?/共有は完了していません/:/共有画面を開けません/);
  assert.equal(h.calls.create.length,1);
});

test('file-sharing capability failure preserves the actual ZIP download',async t=>{
  const h=harness(t,{canShare:()=>{throw new Error('files unsupported');}});h.click('create');await nextTurn();
  assert.equal(h.elements.share.hidden,true);assert.equal(h.elements.download.hidden,false);
  assert.ok(h.urls.has(h.elements.download.href));
  assert.match(h.elements['save-help'].textContent,/ZIPをダウンロード/);
});

const changes={
  label:h=>h.state.documents[0].values[0]='<26',
  attestation:h=>h.state.documents[0].reviewConfirmed=false,
  group:h=>h.elements.group.value='grp_other',
  pixels:h=>h.state.documents[0].sourcePixels={...h.state.documents[0].sourcePixels},
  geometry:h=>h.state.documents[0].gapX=1.1,
  eye:h=>h.state.documents[0].eye='left',
  OCRcandidate:h=>h.state.documents[0].candidates[0][0].raw='26',
  replacement:h=>h.state.documents=[document()],
  processing:h=>h.state.busy=true
};
for(const [name,change] of Object.entries(changes))test(`a ${name} change makes the old prepared labels unavailable`,async t=>{
  const h=harness(t);h.click('create');await nextTurn();const url=h.elements.download.href;
  change(h);h.controller.update();
  assert.equal(h.elements.download.hidden,true);assert.equal(h.elements.download.href,undefined);
  assert.equal(h.elements.share.hidden,true);assert.match(h.elements.status.textContent,/確認内容が変わりました/);
  h.advance(60000);assert.ok(h.calls.revoke.includes(url));
});

test('browsing other points or selecting an eye does not invalidate unchanged training data',async t=>{
  const h=harness(t,{documents:[document('right'),document('left')],paired:true});
  h.click('create');await nextTurn();const url=h.elements.download.href;
  h.state.documents[0].selected=12;h.state.documents[0].reviewMode='all';h.state.selectedEye='left';h.controller.update();
  assert.equal(h.elements.download.href,url);assert.equal(h.elements.download.hidden,false);
  assert.equal(h.calls.create.length,1);
});

test('reset aborts a pending export and ignores its late progress and result',async t=>{
  const pending=deferred(),h=harness(t,{createArchive:()=>pending.promise});
  const groupBefore=h.elements.group.value;h.click('create');const options=h.calls.create[0];
  assert.equal(h.elements.cancel.hidden,false);
  h.state.documents=[];h.controller.reset();
  assert.equal(options.signal.aborted,true);assert.notEqual(h.elements.group.value,groupBefore);assert.equal(h.elements.panel.open,false);
  options.onProgress({completed:68,total:68});pending.resolve(zip());await nextTurn();
  assert.equal(h.elements.download.hidden,true);assert.equal(h.elements.status.textContent,'');assert.equal(h.urls.size,0);
});

test('completed export rechecks live labels even if update was not called by its host',async t=>{
  const pending=deferred(),h=harness(t,{createArchive:()=>pending.promise});h.click('create');
  h.state.documents[0].values[0]='<26';pending.resolve(zip());await nextTurn();
  assert.equal(h.elements.download.hidden,true);assert.equal(h.urls.size,0);assert.equal(h.calls.create[0].signal.aborted,true);
});

test('cancellation permits a new export without late results replacing it',async t=>{
  const first=deferred();let count=0;const h=harness(t,{createArchive:()=>++count===1?first.promise:Promise.resolve(zip())});
  h.click('create');h.click('cancel');assert.equal(h.calls.create[0].signal.aborted,true);
  assert.equal(h.elements.create.disabled,false);assert.match(h.elements.status.textContent,/中止しました/);
  h.click('create');await nextTurn();const url=h.elements.download.href;
  first.resolve(zip());await nextTurn();assert.equal(h.elements.download.href,url);assert.equal(h.urls.size,1);
});

test('a stalled encoder times out with the decisions intact and can be retried',async t=>{
  const pending=deferred();let count=0;const h=harness(t,{createArchive:()=>++count===1?pending.promise:Promise.resolve(zip())});
  h.click('create');h.advance(50);await nextTurn();
  assert.equal(h.calls.create[0].signal.aborted,true);assert.match(h.elements.status.textContent,/時間がかかったため停止/);
  assert.equal(h.state.documents[0].reviewConfirmed,true);assert.equal(h.elements.create.disabled,false);
  h.click('create');await nextTurn();assert.equal(h.elements.download.hidden,false);
  pending.resolve(zip());await nextTurn();assert.equal(h.urls.size,1);
});

test('incomplete results, invalid IDs, and unresolved conflicts cannot become training exports',async t=>{
  const doc=document(),h=harness(t,{documents:[doc]});
  for(const value of ['ab','../unsafe','-1+2','氏名']){h.input(value);assert.equal(h.elements.create.disabled,true);assert.equal(h.elements['id-error'].hidden,false);}
  h.input('grp_test-01');assert.equal(h.elements.create.disabled,false);
  for(const patch of [{values:[...doc.values.slice(0,67),'']},{statuses:[...doc.statuses.slice(0,67),'conflict']},{analysisState:'reading'},{typeConfirmed:false}]){
    h.state.documents=[document('right',patch)];h.controller.update();assert.equal(h.elements.create.disabled,true);h.click('create');
  }
  assert.equal(h.calls.create.length,0);
});

test('a stale download click is cancelled before it can use old labels',async t=>{
  const h=harness(t);h.click('create');await nextTurn();
  h.state.documents[0].reviewConfirmed=false;
  const event=h.click('download');assert.equal(event.defaultPrevented,true);assert.equal(h.elements.download.hidden,true);
});
