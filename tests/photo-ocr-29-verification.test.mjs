import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveOCRCandidates} from '../dist/photo-ocr-consensus.js';
import {applyLearnedPhotoEvidence} from '../dist/photo-learned-policy.js';
import {photoReviewQueue} from '../dist/photo-review-queue.js';
import {
  PHOTO_29_VERIFICATION_RULE,PHOTO_29_VERIFICATION_RECIPE,
  PHOTO_29_FULL_RECIPE,PHOTO_29_UNIT_RECIPE,PHOTO_29_FULL_PSM,PHOTO_29_UNIT_PSM,
  canVerifyPhoto29,applyPhoto29Verification,copyPhoto29Verification
} from '../dist/photo-ocr-29-verification.js';

const context={screenMode:true,compact:false,geometryConfirmed:true};
const trusted=patch=>({label:'above',scoreAbove:.999,reliable:true,quality:true,modelVersion:'fixture-v3',...patch});
const oldCandidates=(texts=['23','29'])=>texts.map((raw,index)=>({method:index%2?'legacy':'lstm',raw}));
const base=(texts=['23','29'],prediction=trusted())=>applyLearnedPhotoEvidence(resolveOCRCandidates(oldCandidates(texts)),prediction);
const isPending=result=>photoReviewQueue([result.value],[result.status],'pending',[result.options.map(option=>option.value)]).length===1;
const evidence=()=>({
  rule:PHOTO_29_VERIFICATION_RULE,recipe:PHOTO_29_VERIFICATION_RECIPE,outcome:'confirmed',
  fullCandidates:['lstm','legacy'].map(method=>({method,raw:'29\n',confidence:95,thresholdFactor:1,pageSegMode:String(PHOTO_29_FULL_PSM),recipe:PHOTO_29_FULL_RECIPE})),
  unitCandidates:['lstm','legacy'].map(method=>({method,raw:'9\n',confidence:95,thresholdFactor:1,pageSegMode:PHOTO_29_UNIT_PSM,recipe:PHOTO_29_UNIT_RECIPE}))
});
const verify=(resolved=base(),prediction=trusted(),fresh=evidence(),options=context)=>applyPhoto29Verification(resolved,prediction,fresh,options);
function freezeTree(value){
  if(value&&typeof value==='object'&&!Object.isFrozen(value)){
    for(const child of Object.values(value))freezeTree(child);
    Object.freeze(value);
  }
  return value;
}

test('fresh full and units evidence resolves only the binary count while preserving the old crossing',()=>{
  const candidates=oldCandidates(),ordinary=resolveOCRCandidates(candidates),resolved=base();
  assert.equal(ordinary.status,'conflict');assert.equal(ordinary.crossesThreshold,true);
  assert.equal(isPending(resolved),true);assert.equal(canVerifyPhoto29(resolved,trusted(),context),true);
  const result=verify(resolved);
  assert.equal(result.value,'>=26');assert.equal(result.status,'learned');assert.equal(result.learnedReason,'digit-verification');
  assert.equal(isPending(result),false);assert.equal(result.crossesThreshold,true);
  assert.deepEqual(result.options,ordinary.options);
  assert.deepEqual(resolveOCRCandidates(candidates),ordinary);
  assert.deepEqual(result.options.map(option=>option.value),[23,29]);
  assert.ok(result.options.every(option=>!option.methods.includes('units')));
});

test('old unanimous23 can be verified as above without requiring an old29 vote',()=>{
  const resolved=base(['23','23']);
  assert.equal(resolved.status,'conflict');assert.equal(resolved.learnedReason,'disagreement');
  assert.equal(resolved.crossesThreshold,false);assert.equal(isPending(resolved),true);
  assert.equal(canVerifyPhoto29(resolved,trusted(),context),true);
  const result=verify(resolved);
  assert.equal(result.value,'>=26');assert.equal(result.status,'learned');assert.equal(result.learnedReason,'digit-verification');
  assert.deepEqual(result.options,[{value:23,methods:['lstm','legacy']}]);
});

test('other prior values cannot enter the focused23/29 exception even with perfect fresh evidence',()=>{
  for(const value of [0,19,20,24,25,26,28,30,39,'<26','>=26','23',null,undefined]){
    const resolved={...base(),options:[...base().options,{value,methods:['legacy']}]};
    assert.equal(canVerifyPhoto29(resolved,trusted(),context),false,String(value));
    assert.deepEqual(verify(resolved),resolved,String(value));
  }
  for(const resolved of [null,{}, {...base(),options:[]},{...base(),options:null},{...base(),options:[null]}]){
    assert.equal(canVerifyPhoto29(resolved,trusted(),context),false);
    assert.deepEqual(verify(resolved),{...resolved});
  }
});

test('already accepted and manually reviewed points do not receive a second automatic decision',()=>{
  const automatic=base(['29','29']);
  assert.equal(automatic.status,'learned');assert.equal(isPending(automatic),false);
  for(const resolved of [automatic,{...base(),value:'>=26',status:'reviewed'},{...base(),value:'<26',status:'reviewed'}]){
    assert.equal(canVerifyPhoto29(resolved,trusted(),context),false);
    assert.deepEqual(verify(resolved),resolved);
  }
});

test('raw above trust, image support and workflow context remain mandatory',()=>{
  const resolved=base();
  for(const prediction of [null,trusted({scoreAbove:.989999}),trusted({scoreAbove:NaN}),trusted({scoreAbove:Infinity}),trusted({scoreAbove:1.1}),trusted({scoreAbove:-.1}),trusted({scoreAbove:null}),trusted({quality:false}),trusted({reliable:false}),trusted({modelVersion:''}),trusted({modelVersion:'  '}),trusted({label:'below',scoreAbove:.001})]){
    assert.equal(canVerifyPhoto29(resolved,prediction,context),false);
    assert.deepEqual(verify(resolved,prediction),resolved);
  }
  assert.equal(canVerifyPhoto29(resolved,trusted({scoreAbove:.99}),context),true);
  for(const options of [{},{screenMode:true},{compact:false},{screenMode:false,compact:false},{screenMode:true,compact:true},{screenMode:1,compact:false}]){
    assert.equal(canVerifyPhoto29(resolved,trusted(),options),false);
    assert.deepEqual(verify(resolved,trusted(),evidence(),{...options,geometryConfirmed:true}),resolved);
  }
});

test('the separate two-glyph geometry confirmation cannot be omitted or truthy-coerced',()=>{
  const resolved=base();
  for(const geometryConfirmed of [undefined,null,false,1,'true']){
    assert.deepEqual(verify(resolved,trusted(),evidence(),{...context,geometryConfirmed}),resolved);
  }
});

test('both fresh engines are required in each role and repeated readings cannot stand in for another engine',()=>{
  for(const role of ['fullCandidates','unitCandidates']){
    for(const change of [
      fresh=>fresh[role].pop(),
      fresh=>fresh[role].push({...fresh[role][0]}),
      fresh=>fresh[role][1].method='lstm',
      fresh=>fresh[role][1].method='other',
      fresh=>fresh[role][1].method='',
      fresh=>delete fresh[role],
      fresh=>fresh[role]=null
    ]){
      const fresh=evidence();change(fresh);
      assert.deepEqual(verify(base(),trusted(),fresh),base(),role);
    }
  }
  const reordered=evidence();reordered.fullCandidates.reverse();reordered.unitCandidates.reverse();
  assert.equal(verify(base(),trusted(),reordered).value,'>=26');
});

test('a blank, partial, conflicting or malformed fresh result leaves the original decision intact',()=>{
  const invalid={
    fullCandidates:['','2','9','2 9','23','25','26','39','029','29 29','29\n23','29x','x29','29\0',29],
    unitCandidates:['','3','5','6','8','29','09','9 9','9\n3','9x','x9','9\0',9]
  };
  for(const [role,texts] of Object.entries(invalid))for(const index of [0,1])for(const raw of texts){
    const fresh=evidence();fresh[role][index].raw=raw;fresh[role][index].confidence=100;
    assert.deepEqual(verify(base(),trusted(),fresh),base(),`${role}[${index}] ${JSON.stringify(raw)}`);
  }
  const normalized=evidence();normalized.fullCandidates[0].raw=' ２９\n';normalized.unitCandidates[1].raw='９\n';
  assert.equal(verify(base(),trusted(),normalized).value,'>=26');
});

test('the exact selected preprocessing and segmentation settings are part of the evidence',()=>{
  for(const [role,expectedPSM,otherRecipe] of [['fullCandidates',PHOTO_29_FULL_PSM,PHOTO_29_UNIT_RECIPE],['unitCandidates',PHOTO_29_UNIT_PSM,PHOTO_29_FULL_RECIPE]]){
    for(const index of [0,1]){
      const wrongPSM=expectedPSM===7?8:7;
      for(const [field,values] of [['recipe',[otherRecipe,'other',null,undefined]],['pageSegMode',[wrongPSM,null,'',99]],['thresholdFactor',[.5,0,2,'1',null,undefined]]]){
        for(const value of values){const fresh=evidence();fresh[role][index][field]=value;assert.deepEqual(verify(base(),trusted(),fresh),base(),`${role}[${index}].${field}`);}
      }
    }
  }
  for(const [field,value] of [['rule','other-rule'],['recipe','other-recipe'],['outcome','unchecked']]){
    const fresh=evidence();fresh[field]=value;assert.deepEqual(verify(base(),trusted(),fresh),base(),field);
  }
});

test('neither a success flag nor high OCR confidence can substitute for the four required readings',()=>{
  const flagged=evidence();flagged.outcome='confirmed';flagged.unitCandidates[1].raw='3';
  assert.deepEqual(verify(base(),trusted(),flagged),base());
  const valid=evidence();valid.outcome='inconclusive';
  for(const pass of [...valid.fullCandidates,...valid.unitCandidates])pass.confidence=0;
  assert.equal(verify(base(),trusted(),valid).value,'>=26');
  valid.fullCandidates[0].confidence=NaN;valid.unitCandidates[0].confidence=-1;
  assert.equal(verify(base(),trusted(),valid).value,'>=26');
  for(const fresh of [null,undefined,{}, {outcome:'confirmed'}])assert.deepEqual(applyPhoto29Verification(base(),trusted(),fresh,context),base());
});

test('verification does not mutate the original conflict, model prediction or fresh evidence',()=>{
  const resolved=freezeTree(base()),prediction=freezeTree(trusted()),fresh=freezeTree(evidence()),options=freezeTree({...context});
  const before=structuredClone({resolved,prediction,fresh,options});
  const result=verify(resolved,prediction,fresh,options);
  assert.notEqual(result,resolved);assert.equal(result.value,'>=26');
  assert.deepEqual({resolved,prediction,fresh,options},before);
  assert.deepEqual(result.options,resolved.options);assert.equal(result.crossesThreshold,resolved.crossesThreshold);
});

test('audit copies are bounded and independent, retain inconclusive evidence, and exclude unrelated private fields',()=>{
  const source=evidence();source.outcome='inconclusive';source.privateName='PRIVATE-NAME';source.rawPixels=new Uint8Array([1,2,3]);
  source.fullCandidates[0].privateName='PRIVATE-NAME';source.unitCandidates[1].sourceFilename='PRIVATE-FILE';
  source.fullCandidates[0].confidence=101;source.unitCandidates[1].confidence=NaN;
  source.fullCandidates[1].thresholdFactor=Infinity;source.unitCandidates[0].pageSegMode='';source.unitCandidates[0].recipe='unknown';
  const copy=copyPhoto29Verification(source);
  assert.ok(copy);assert.equal(copy.outcome,'inconclusive');
  assert.notEqual(copy,source);
  for(const role of ['fullCandidates','unitCandidates']){
    assert.notEqual(copy[role],source[role]);
    for(let index=0;index<2;index++)assert.notEqual(copy[role][index],source[role][index]);
  }
  assert.equal(copy.fullCandidates[0].pageSegMode,PHOTO_29_FULL_PSM);
  assert.equal(copy.fullCandidates[0].confidence,null);assert.equal(copy.unitCandidates[1].confidence,null);
  assert.equal(copy.fullCandidates[1].thresholdFactor,null);assert.equal(copy.unitCandidates[0].pageSegMode,null);assert.equal(copy.unitCandidates[0].recipe,null);
  assert.doesNotMatch(JSON.stringify(copy),/PRIVATE|rawPixels|sourceFilename/);
  source.fullCandidates[0].raw='23';source.unitCandidates[1].method='lstm';
  assert.equal(copy.fullCandidates[0].raw,'29\n');assert.equal(copy.unitCandidates[1].method,'legacy');
  copy.unitCandidates[0].raw='3';assert.equal(source.unitCandidates[0].raw,'9\n');
});

test('invalid or oversized audit records cannot be copied as completed verification evidence',()=>{
  for(const change of [
    fresh=>fresh.fullCandidates[0].raw='2'.repeat(129),
    fresh=>fresh.unitCandidates[0].raw='9\0',
    fresh=>fresh.fullCandidates[1].method='lstm',
    fresh=>fresh.unitCandidates[1].method='unknown',
    fresh=>fresh.unitCandidates.pop(),
    fresh=>fresh.fullCandidates[0].raw=29,
    fresh=>fresh.recipe='unknown',
    fresh=>fresh.rule='unknown',
    fresh=>fresh.outcome='success'
  ]){
    const fresh=evidence();change(fresh);assert.equal(copyPhoto29Verification(fresh),null);
  }
  for(const fresh of [null,undefined,{},[]])assert.equal(copyPhoto29Verification(fresh),null);
});
