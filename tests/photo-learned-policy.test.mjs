import test from 'node:test';
import assert from 'node:assert/strict';
import {applyLearnedPhotoEvidence,isTrustedPhotoPrediction} from '../dist/photo-learned-policy.js';
import {resolveOCRCandidates} from '../dist/photo-ocr-consensus.js';
import {photoReviewQueue} from '../dist/photo-review-queue.js';

const prediction = (label, scoreAbove = label === 'above' ? .999 : .001) =>
  ({label,scoreAbove,reliable:true,quality:true,modelVersion:'test-model',reason:'supported'});
const ocr = (a,b) => resolveOCRCandidates([{method:'lstm',raw:a},{method:'legacy',raw:b}]);

test('a trusted visual check clears agreed classes without inventing a dB value',()=>{
  for (const [a,b,label] of [['26','26','above'],['27','36','above'],['21','25','below'],['<0','0','below']]) {
    const original=ocr(a,b), checked=applyLearnedPhotoEvidence(original,prediction(label));
    assert.equal(checked.status,'learned');
    assert.equal(checked.value,original.value);
    assert.deepEqual(checked.options,original.options);
    assert.notEqual(original.status,'learned');
    assert.deepEqual(photoReviewQueue([checked.value],[checked.status],'pending',[[Number(a),Number(b)]]),[]);
    assert.deepEqual(photoReviewQueue([checked.value],[checked.status],'all'),[0]);
  }
});

test('confident image/OCR disagreement keeps both error directions for human review',()=>{
  for (const [a,b,label] of [['23','23','above'],['2','21','above'],['48','47','below'],['34','54','below'],['26','28','below'],['2','2','above']]) {
    const result=applyLearnedPhotoEvidence(ocr(a,b),prediction(label));
    assert.equal(result.status,'conflict');
    assert.equal(result.value,null);
    assert.equal(result.learnedReason,'disagreement');
    assert.deepEqual(photoReviewQueue([result.value],[result.status],'pending'),[0]);
  }
});

test('threshold-crossing conflicts, single-method results and blanks are never auto-accepted',()=>{
  for (const original of [ocr('25','26'),ocr('28','23'),ocr('26',''),ocr('','')]) {
    assert.deepEqual(applyLearnedPhotoEvidence(original,prediction('above')),original);
    assert.deepEqual(photoReviewQueue([original.value],[original.status],'pending'),[0]);
  }
});

test('failed, unsupported or inconsistent model evidence leaves current review requirements intact',()=>{
  const original=ocr('29','29');
  const invalid=[null,{},prediction('above',.98),prediction('above',.001),prediction('below',.999),
    {...prediction('above'),quality:false},{...prediction('above'),reliable:false},
    {...prediction('above'),modelVersion:''},{...prediction('above'),scoreAbove:NaN},
    {...prediction('above'),scoreAbove:Infinity},{...prediction('above'),scoreAbove:1.1},
    {...prediction('above'),label:'unknown'},{...prediction('above'),scoreAbove:'0.999'}];
  for (const p of invalid) {
    assert.equal(isTrustedPhotoPrediction(p),false);
    const result=applyLearnedPhotoEvidence(original,p);
    assert.deepEqual(result,original);
    assert.deepEqual(photoReviewQueue([result.value],[result.status],'pending'),[0]);
  }
});

test('manual review wins even when the model disagrees',()=>{
  const original={value:'<26',status:'reviewed',options:[],crossesThreshold:false};
  assert.deepEqual(applyLearnedPhotoEvidence(original,prediction('above')),original);
});

test('an invalid value cannot be hidden by a stale learned status',()=>{
  assert.deepEqual(photoReviewQueue([null],['learned'],'pending'),[0]);
  const original={value:null,status:'agreement',options:[],crossesThreshold:false};
  assert.deepEqual(applyLearnedPhotoEvidence(original,prediction('above')),original);
});
