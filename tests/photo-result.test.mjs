import test from 'node:test';
import assert from 'node:assert/strict';
import {preparePhotoResult} from '../dist/photo-result.js';

const eyeResult=(eye,count)=>({type:'10-2',eye,confirmed:true,count,values:Array.from({length:68},(_,i)=>i<count?26:0)});
const pair=()=>({type:'10-2-pair',confirmed:true,eyes:{right:eyeResult('right',12),left:eyeResult('left',7)}});

test('paired output contains independently recounted right and left values',()=>{
  const source=pair(),result=preparePhotoResult(source);
  assert.equal(result.paired,true);
  assert.deepEqual(Object.keys(result.eyes),['right','left']);
  assert.equal(result.eyes.right.count,12);
  assert.equal(result.eyes.left.count,7);
  assert.notEqual(result.eyes.right.values,source.eyes.right.values);
  assert.notEqual(result.eyes.left.values,source.eyes.left.values);
  source.eyes.right.values[0]=0;
  assert.equal(result.eyes.right.values[0],26);
});

test('range judgments below20 and below26 remain excluded while exactly26 is counted',()=>{
  const source=pair();
  source.eyes.right.values=[26,25,20,19,'<20','<26','<0',...Array(61).fill(0)];
  source.eyes.right.count=1;
  const result=preparePhotoResult(source);
  assert.equal(result.eyes.right.count,1);
  assert.deepEqual(result.eyes.right.values.slice(0,7),[26,25,20,19,'<20','<26','<0']);
});

test('binary manual judgments recount correctly without replacing ranges with exact values',()=>{
  const source=pair();
  source.eyes.right.values=['>=26','≥26',26,25,'<26',...Array(63).fill('<20')];
  source.eyes.right.count=3;
  const result=preparePhotoResult(source);
  assert.equal(result.eyes.right.count,3);
  assert.deepEqual(result.eyes.right.values.slice(0,5),['>=26','≥26',26,25,'<26']);
  for(const invalid of ['>=25','>=27','>26']){
    source.eyes.left.values[0]=invalid;
    assert.throws(()=>preparePhotoResult(source));
  }
});

test('one invalid eye prevents a paired result without changing its valid partner',()=>{
  for(const invalidate of [
    data=>{data.eyes.left.values[3]='';},
    data=>{data.eyes.left.values[3]='<27';},
    data=>{data.eyes.left.values.pop();},
    data=>{data.eyes.left.count++;},
    data=>{data.eyes.left.confirmed=false;},
    data=>{data.eyes.left.type='24-2';},
    data=>{data.eyes.left.eye='right';},
  ]){
    const data=pair();invalidate(data);const before=structuredClone(data);
    assert.throws(()=>preparePhotoResult(data));
    assert.deepEqual(data,before);
  }
});

test('both named eyes and all explicit confirmations are required',()=>{
  for(const invalidate of [
    data=>{data.confirmed=false;},
    data=>{data.confirmed='yes';},
    data=>{delete data.eyes.left;},
    data=>{data.eyes.other=eyeResult('left',7);},
    data=>{data.eyes.right.confirmed=1;},
    data=>{data.eyes.right.eye='left';},
  ]){
    const data=pair();invalidate(data);
    assert.throws(()=>preparePhotoResult(data));
  }
  for(const data of [null,undefined,[],{}, {type:'10-2-pair',confirmed:true,eyes:[]}])assert.throws(()=>preparePhotoResult(data));
});

test('single-eye results retain their existing independent apply behavior',()=>{
  for(const eye of ['right','left']){
    const source=eyeResult(eye,68),result=preparePhotoResult(source);
    assert.equal(result.paired,false);
    assert.deepEqual(Object.keys(result.eyes),[eye]);
    assert.equal(result.eyes[eye].count,68);
    assert.notEqual(result.eyes[eye].values,source.values);
  }
  assert.throws(()=>preparePhotoResult({...eyeResult('right',0),eye:'both'}));
  assert.throws(()=>preparePhotoResult({...eyeResult('right',0),count:1}));
});
