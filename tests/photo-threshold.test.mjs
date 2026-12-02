import test from 'node:test';
import assert from 'node:assert/strict';
import {parsePhotoThreshold,classifyPhotoThreshold,countPhotoThresholds} from '../dist/photo-threshold.js';

test('manual above-threshold judgments stay ranges rather than fabricated exact values',()=>{
  for(const raw of ['>=26','≥26','＞＝２６',' >= 26 ','≥ 26']){
    assert.equal(parsePhotoThreshold(raw),'>=26');
    assert.equal(classifyPhotoThreshold(raw),'above');
  }
  for(const raw of ['>=25','≥25','>=27','>26','<=26','≤26','> 25','26+']){
    assert.equal(parsePhotoThreshold(raw),null);
    assert.equal(classifyPhotoThreshold(raw),'unknown');
  }
});

test('the counting boundary is 26 while teens and lower limits are excluded',()=>{
  for(const raw of [0,'<0','＜０',9,10,11,19,20,25,'<20','<26'])assert.equal(classifyPhotoThreshold(raw),'below');
  for(const raw of [26,27,60,'２６','>=26'])assert.equal(classifyPhotoThreshold(raw),'above');
  assert.equal(parsePhotoThreshold('<0'),0);
  assert.equal(parsePhotoThreshold('<20'),'<20');
  assert.equal(parsePhotoThreshold(19),19);
});

test('unknown and malformed input cannot become a below-threshold judgment',()=>{
  for(const raw of ['', ' ', null, undefined, {}, true, false, NaN, Infinity, '<', '<27', '1?', '1O', '1 7', '2 6', '110', '61', -1, '26.0']){
    assert.equal(parsePhotoThreshold(raw),null,`${String(raw)} is not an entered value`);
    assert.equal(classifyPhotoThreshold(raw),'unknown');
  }
});

test('partial counts include known above ranges and never count unread positions',()=>{
  const source=[null,'',undefined,'<0','<20','<26',19,20,25,26,30,'>=26','≥26'];
  const before=[...source];
  assert.equal(countPhotoThresholds(source),4);
  assert.deepEqual(source,before);
  assert.equal(countPhotoThresholds([]),0);
  assert.equal(countPhotoThresholds(null),0);
});
