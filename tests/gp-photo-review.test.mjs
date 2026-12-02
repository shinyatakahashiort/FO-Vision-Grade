import test from 'node:test';
import assert from 'node:assert/strict';
import {canConfirmGpPhotoReview,setGpPhotoReviewConfirmed,invalidateGpTraceCalculation} from '../dist/gp-photo.js';

function reading({manual=true}={}){
  return {
    groupId:'gp-000001',aligned:true,confirmed:false,applied:false,reviewed:new Set([2]),
    rows:Array.from({length:8},(_,i)=>({central:{outer:15+i/10,deduct:i===2?2.5:0},peripheral:{outer:40+i/10,deduct:i===2?1.25:0}})),
    traceUsing:manual,traceDraftPending:false,scotomaDeductionsStale:false,
    traceData:{revision:6,central:{reviewed:true},peripheral:{reviewed:true},scotomas:{reviewed:true}},
    traceAppliedRevision:6,traceMeasurement:{revision:6},analysis:manual?null:{source:'automatic'},
  };
}

test('explicit bulk review changes only the selected eye and preserves all measured angles',()=>{
  const right=reading(),left=reading(),leftBefore=structuredClone(left),rows=structuredClone(right.rows),traces=structuredClone(right.traceData);
  right.reviewed.add(99);
  assert.equal(canConfirmGpPhotoReview(right,{groupId:'gp-000001'}),true);
  assert.equal(setGpPhotoReviewConfirmed(right,true,{groupId:'gp-000001'}),true);
  assert.equal(right.confirmed,true);assert.deepEqual([...right.reviewed],[0,1,2,3,4,5,6,7]);
  assert.deepEqual(right.rows,rows);assert.deepEqual(right.traceData,traces);assert.equal(right.applied,false);assert.deepEqual(left,leftBefore);
});

test('bulk review cannot turn missing, sparse or malformed measurements into confirmed zeroes',()=>{
  const changes=[
    e=>{e.rows=null;},e=>{e.rows=[];},e=>e.rows.pop(),e=>e.rows.push(e.rows[0]),e=>{delete e.rows[3];},
    e=>{e.rows[2]=null;},e=>{delete e.rows[1].central;},
    ...[null,undefined,'0',NaN,Infinity,-1,101].map(value=>e=>{e.rows[0].central.outer=value;}),
    ...[null,undefined,'0',NaN,Infinity,-1,20].map(value=>e=>{e.rows[0].central.deduct=value;}),
  ];
  for(const change of changes){const e=reading();change(e);const before=structuredClone(e);assert.equal(canConfirmGpPhotoReview(e),false);assert.equal(setGpPhotoReviewConfirmed(e,true),false);assert.deepEqual(e,before);}
});

test('the same decimal net angles and total limit are used by bulk confirmation',()=>{
  const e=reading();e.rows.forEach(row=>{row.peripheral={outer:100,deduct:10};});
  assert.equal(canConfirmGpPhotoReview(e),true);
  e.rows[0].peripheral.deduct=9.9999;assert.equal(canConfirmGpPhotoReview(e),false);
  e.rows.forEach(row=>{row.peripheral={outer:0,deduct:0};});assert.equal(setGpPhotoReviewConfirmed(e,true),true);
  assert.equal(e.rows.every(row=>row.peripheral.outer===0&&row.peripheral.deduct===0),true);
});

test('busy processing, unconfirmed alignment and another case prevent bulk confirmation',()=>{
  const e=reading(),before=structuredClone(e);
  assert.equal(setGpPhotoReviewConfirmed(e,true,{busy:true}),false);assert.deepEqual(e,before);
  assert.equal(setGpPhotoReviewConfirmed(e,true,{groupId:'gp-000002'}),false);assert.deepEqual(e,before);
  e.aligned=false;const unaligned=structuredClone(e);assert.equal(setGpPhotoReviewConfirmed(e,true),false);assert.deepEqual(e,unaligned);
});

test('new bulk confirmation cannot bypass outstanding traces, depth updates or stale calculations',()=>{
  const changes=[
    e=>{e.traceDraftPending=true;},e=>{e.scotomaDeductionsStale=true;},
    e=>{e.traceData.revision++;},e=>invalidateGpTraceCalculation(e),
    ...['central','peripheral','scotomas'].map(kind=>e=>{e.traceData[kind].reviewed=false;}),
  ];
  for(const change of changes){const e=reading();change(e);const before=structuredClone(e);assert.equal(setGpPhotoReviewConfirmed(e,true),false);assert.deepEqual(e,before);}
});

test('clearing final confirmation retains individual reviews and can be confirmed again explicitly',()=>{
  const e=reading();setGpPhotoReviewConfirmed(e,true);const rows=structuredClone(e.rows);
  assert.equal(setGpPhotoReviewConfirmed(e,false),true);assert.equal(e.confirmed,false);assert.deepEqual([...e.reviewed],[0,1,2,3,4,5,6,7]);assert.deepEqual(e.rows,rows);
  assert.equal(setGpPhotoReviewConfirmed(e,'yes'),false);assert.equal(e.confirmed,false);
  assert.equal(setGpPhotoReviewConfirmed(e,true),true);assert.equal(e.confirmed,true);
});

test('reviewed automatic results use the same explicit confirmation without changing contour data',()=>{
  const e=reading({manual:false});e.traceData.central.reviewed=false;e.traceMeasurement=null;e.traceAppliedRevision=null;const before=structuredClone(e.traceData);
  assert.equal(setGpPhotoReviewConfirmed(e,true),true);assert.deepEqual(e.traceData,before);assert.equal(e.applied,false);
  setGpPhotoReviewConfirmed(e,false);e.scotomaDeductionsStale=true;assert.equal(setGpPhotoReviewConfirmed(e,true),false);
});
