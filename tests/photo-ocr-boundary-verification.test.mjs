import test from 'node:test';
import assert from 'node:assert/strict';
import {getPhotoBoundaryMode,copyPhotoBoundaryVerification,photoBoundaryTarget,applyPhotoBoundaryVerification,
  PHOTO_BOUNDARY_RULE,PHOTO_EXACT18_RULE,PHOTO_BOUNDARY_RECIPE,PHOTO_BOUNDARY_FULL_RECIPE,
  PHOTO_BOUNDARY_UNIT_RECIPE,PHOTO_BOUNDARY_FULL_PSM,PHOTO_BOUNDARY_UNIT_PSM} from '../dist/photo-ocr-boundary-verification.js';
import {PHOTO_29_VERIFICATION_RULE,PHOTO_29_VERIFICATION_RECIPE} from '../dist/photo-ocr-29-verification.js';
import {photoReviewQueue} from '../dist/photo-review-queue.js';

const context={screenMode:true,compact:false,geometryConfirmed:true};
const prediction=(label='above',patch={})=>({label,scoreAbove:label==='above'?.999:.001,reliable:true,quality:true,modelVersion:'test-model',...patch});
const unresolved=(options=[25,26],patch={})=>({value:null,status:'conflict',options:options.map(value=>({value,methods:['lstm','legacy']})),crossesThreshold:true,...patch});
const exact13=()=>unresolved([13],{value:13,status:'learned',crossesThreshold:false,learnedReason:'agreement'});
function evidence(target,mode='threshold'){
  const passes=(raw,recipe,pageSegMode)=>['lstm','legacy'].map(method=>({method,raw:String(raw),confidence:90,thresholdFactor:1,pageSegMode,recipe}));
  return {rule:mode==='threshold'?PHOTO_BOUNDARY_RULE:PHOTO_EXACT18_RULE,recipe:PHOTO_BOUNDARY_RECIPE,mode,outcome:'inconclusive',target,
    fullCandidates:passes(target,PHOTO_BOUNDARY_FULL_RECIPE,PHOTO_BOUNDARY_FULL_PSM),
    unitCandidates:passes(target%10,PHOTO_BOUNDARY_UNIT_RECIPE,PHOTO_BOUNDARY_UNIT_PSM)};
}

for(const target of [23,25,26,29])test(`four fresh readings and the matching raw model can confirm${target} as a range without erasing history`,()=>{
  const base=unresolved([23,25,26,29,3]),before=structuredClone(base),pred=prediction(target>=26?'above':'below'),proof=evidence(target);
  assert.equal(getPhotoBoundaryMode(base,pred,context),'threshold');
  assert.equal(photoBoundaryTarget({...proof,target:null}),target);
  const result=applyPhotoBoundaryVerification(base,pred,proof,context);
  assert.equal(result.value,target>=26?'>=26':'<26');assert.equal(result.status,'learned');
  assert.equal(result.learnedReason,'boundary-verification');
  assert.deepEqual(result.options,before.options);assert.equal(result.crossesThreshold,true);assert.deepEqual(base,before);
  assert.equal(photoReviewQueue([result.value],[result.status],'pending',[result.options.map(o=>o.value)]).length,0);
});

test('a target field or a success flag cannot override missing, disagreeing or incorrectly configured evidence',()=>{
  const base=unresolved();
  const alterations=[
    p=>{p.fullCandidates[0].raw='25';},p=>{p.unitCandidates[1].raw='5';},
    p=>{p.unitCandidates[0].raw='';},p=>{p.fullCandidates[1].raw='2 6';},
    p=>{p.fullCandidates[0].pageSegMode=7;},p=>{p.unitCandidates[0].pageSegMode=8;},
    p=>{p.fullCandidates[0].thresholdFactor=.5;},p=>{p.unitCandidates[1].recipe=PHOTO_BOUNDARY_FULL_RECIPE;},
    p=>{p.fullCandidates.pop();},p=>{p.unitCandidates[1].method='lstm';},
    p=>{p.target=29;},p=>{p.recipe='unknown';},p=>{p.mode='exact18';},
    p=>{p.fullCandidates[0].raw='026';},p=>{p.fullCandidates[0].raw='26\0';}
  ];
  for(const alter of alterations){const proof=evidence(26);proof.outcome='confirmed';alter(proof);assert.deepEqual(applyPhotoBoundaryVerification(base,prediction(),proof,context),base);}
});

test('quality, workflow, geometry and score gates remain necessary',()=>{
  const base=unresolved(),proof=evidence(26);
  for(const patch of [{quality:false},{reliable:false},{scoreAbove:.98},{scoreAbove:NaN},{modelVersion:''},{label:'below',scoreAbove:.001}])
    assert.deepEqual(applyPhotoBoundaryVerification(base,prediction('above',patch),proof,context),base);
  for(const patch of [{screenMode:false},{compact:true},{geometryConfirmed:false}])
    assert.deepEqual(applyPhotoBoundaryVerification(base,prediction(),proof,{...context,...patch}),base);
});

test('accepted decisions, manual decisions, unsupported option families and empty evidence are not revisited',()=>{
  for(const base of [unresolved([25,26],{value:'>=26',status:'reviewed'}),unresolved([26],{value:26,status:'learned'}),
    unresolved([1,9]),unresolved([26,30]),unresolved([26,-1]),unresolved([26,2.5]),unresolved([]),unresolved(['26'])]){
    assert.equal(getPhotoBoundaryMode(base,prediction(),context),null);
    assert.deepEqual(applyPhotoBoundaryVerification(base,prediction(),evidence(26),context),base);
  }
});

test('a complete old29 verification record prevents a duplicate additional pass',()=>{
  const proof=evidence(29);const old={rule:PHOTO_29_VERIFICATION_RULE,recipe:PHOTO_29_VERIFICATION_RECIPE,outcome:'inconclusive',fullCandidates:proof.fullCandidates,unitCandidates:proof.unitCandidates};
  assert.equal(getPhotoBoundaryMode(unresolved([23,29]),prediction(),{...context,digitVerification:old}),null);
});

test('only a trusted accepted13 can receive exact18 repair, and the threshold class cannot change',()=>{
  const base=exact13(),proof=evidence(18,'exact18');
  assert.equal(getPhotoBoundaryMode(base,prediction('below'),context),'exact18');
  const result=applyPhotoBoundaryVerification(base,prediction('below'),proof,context);
  assert.equal(result.value,18);assert.equal(result.status,'learned');assert.equal(result.learnedReason,'number-verification');assert.deepEqual(result.options,base.options);
  for(const changed of [{...base,status:'reviewed'},{...base,status:'single'},{...base,value:18},{...base,options:[{value:13},{value:31}]},{...base,crossesThreshold:true}])
    assert.equal(getPhotoBoundaryMode(changed,prediction('below'),context),null);
  assert.equal(getPhotoBoundaryMode(base,prediction('below',{scoreAbove:.03,reliable:false}),context),null);
  assert.deepEqual(applyPhotoBoundaryVerification(base,prediction('above'),proof,context),base);
  const wrong=evidence(18,'exact18');wrong.unitCandidates[0].raw='3';assert.deepEqual(applyPhotoBoundaryVerification(base,prediction('below'),wrong,context),base);
});

test('unsupported exact targets cannot clear pending points',()=>{
  for(const target of [13,18,20,24,27,28,30,39])assert.deepEqual(applyPhotoBoundaryVerification(unresolved(),prediction(),evidence(target),context),unresolved());
});

test('metadata is bounded, deep copied and keeps unit readings out of full-number histories',()=>{
  const proof=evidence(26),copy=copyPhotoBoundaryVerification(proof);assert.ok(copy);
  proof.fullCandidates[0].raw='25';proof.unitCandidates.push(proof.unitCandidates[0]);
  assert.equal(copy.fullCandidates[0].raw,'26');assert.equal(copy.unitCandidates.length,2);
  assert.equal(copyPhotoBoundaryVerification(proof),null);
  const long=evidence(26);long.unitCandidates[0].raw='9'.repeat(129);assert.equal(copyPhotoBoundaryVerification(long),null);
});
