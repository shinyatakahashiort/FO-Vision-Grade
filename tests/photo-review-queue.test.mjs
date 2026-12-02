import test from 'node:test';
import assert from 'node:assert/strict';
import {photoReviewQueue,nextPhotoReviewPoint,photoReviewProgress} from '../dist/photo-review-queue.js';
import {parsePhotoThreshold,countPhotoThresholds} from '../dist/photo.js';

test('zero and less-than-zero share numeric zero without turning missing text into zero',()=>{
  for(const value of [0,'0','０','<0','＜０','< 0'])assert.equal(parsePhotoThreshold(value),0);
  for(const value of ['',null,undefined,'<','O','2 6','61','-1'])assert.equal(parsePhotoThreshold(value),null);
  assert.equal(parsePhotoThreshold('<20'),'<20');
  assert.equal(parsePhotoThreshold('<26'),'<26');
  assert.equal(countPhotoThresholds(['<20','<26',0,19,20,25,26,30]),2);
});

test('unresolved queue contains only invalid readings and does not confuse zero with missing',()=>{
  const values=['0','<0','','26','25','<26','?'].map(parsePhotoThreshold);
  const statuses=['reviewed','agreement','unread','single','agreement','below','conflict'];
  assert.deepEqual(photoReviewQueue(values,statuses),[2,6]);
  assert.deepEqual(photoReviewQueue(values,statuses,'single'),[3]);
  assert.deepEqual(photoReviewQueue(values,statuses,'all'),[0,1,2,3,4,5,6]);
});

test('20 dB filter includes high OCR candidates and unresolved readings',()=>{
  const values=[0,19,20,26,null,null,'<26','<20'];
  const statuses=['agreement','agreement','agreement','single','conflict','unread','below','below'];
  const candidates=[[0],[19],[20],[26],[6,26],[],[21,24],[8,9]];
  assert.deepEqual(photoReviewQueue(values,statuses,'at-least-20',candidates),[2,3,4,5,6]);
  assert.deepEqual(photoReviewQueue(values,statuses),[4,5]);
  // Filtering changes only the navigation list. The unresolved cells stay missing.
  assert.equal(values[4],null);
  assert.equal(values[5],null);
});

test('20 dB filter keeps uncertain low candidates until manual review',()=>{
  const values=[6,0,11,6,6,0,'<20','<26',null];
  const statuses=['single','single','conflict','reviewed','reviewed','unread','below','below','reviewed'];
  const candidates=[[6],[0],[2,11],[6],[6,26],[],[2,8],[21,24],[]];
  assert.deepEqual(photoReviewQueue(values,statuses,'at-least-20',candidates),[0,1,2,5,7]);
  statuses[0]='reviewed';
  statuses[1]='reviewed';
  assert.deepEqual(photoReviewQueue(values,statuses,'at-least-20',candidates),[2,5,7]);
});

test('previous and next stop at the first and last selected review points',()=>{
  const queue=[2,6,67];
  assert.equal(nextPhotoReviewPoint(queue,2),6);
  assert.equal(nextPhotoReviewPoint(queue,67),null);
  assert.equal(nextPhotoReviewPoint(queue,2,-1),null);
  assert.equal(nextPhotoReviewPoint(queue,67,-1),6);
  assert.equal(nextPhotoReviewPoint(queue,4),6);
  assert.equal(nextPhotoReviewPoint(queue,4,-1),2);
  assert.deepEqual(queue,[2,6,67]);
});

test('committing a completed point advances over it; completing the last point ends the queue',()=>{
  const values=[null,26,null,0],statuses=['unread','agreement','conflict','reviewed'];
  values[0]=0;statuses[0]='reviewed';
  assert.equal(nextPhotoReviewPoint(photoReviewQueue(values,statuses),0),2);
  values[2]='<26';statuses[2]='reviewed';
  assert.equal(nextPhotoReviewPoint(photoReviewQueue(values,statuses),2),null);
  assert.deepEqual(values,[0,26,'<26',0]);
});

test('one unread point stays selectable when skipped and empty queues return no target',()=>{
  assert.equal(nextPhotoReviewPoint([12],12),null);
  assert.equal(nextPhotoReviewPoint([12],12,-1),null);
  assert.equal(nextPhotoReviewPoint([12],-1),12);
  assert.equal(nextPhotoReviewPoint([],12),null);
  assert.equal(nextPhotoReviewPoint(null,12),null);
});

test('pending queue includes range-above decisions and excludes all explicitly reviewed points',()=>{
  const values=['>=26','≥26',27,0,'<26',null,19],statuses=['above','single','reviewed','reviewed','below','unread','agreement'];
  const candidates=[[],[],[26,28],[6,26],[21,25],[],[10,19]];
  assert.deepEqual(photoReviewQueue(values,statuses,'pending',candidates),[0,1,4,5]);
  assert.deepEqual(photoReviewQueue(values,statuses,'at-least-20',candidates),[0,1,4,5]);
  assert.deepEqual(photoReviewQueue(values,statuses,'all',candidates),[0,1,2,3,4,5,6]);
  statuses[0]='reviewed';
  assert.deepEqual(photoReviewQueue(values,statuses,'pending',candidates),[1,4,5]);
});

test('end of a review list is not completion when earlier unresolved points remain',()=>{
  const values=[null,26,null],statuses=['unread','reviewed','unread'];
  values[2]='<26';statuses[2]='reviewed';
  const remaining=photoReviewQueue(values,statuses,'pending');
  assert.deepEqual(remaining,[0]);
  const end=photoReviewProgress(remaining,2);
  assert.deepEqual(end,{remaining:1,nextIndex:null,previousIndex:0,earlierRemaining:1,atEnd:true,complete:false});
  assert.equal(values[0],null);
  values[0]='>=26';statuses[0]='reviewed';
  const done=photoReviewProgress(photoReviewQueue(values,statuses,'pending'),0);
  assert.deepEqual(done,{remaining:0,nextIndex:null,previousIndex:null,earlierRemaining:0,atEnd:false,complete:true});
});

test('progress keeps the last unresolved current point pending',()=>{
  const progress=photoReviewProgress([67],67);
  assert.equal(progress.remaining,1);
  assert.equal(progress.complete,false);
  assert.equal(progress.atEnd,true);
  assert.equal(progress.nextIndex,null);
});

test('single-candidate confirmation removes only that point from its queue',()=>{
  const values=[0,26,null],statuses=['single','single','unread'];
  assert.deepEqual(photoReviewQueue(values,statuses,'single'),[0,1]);
  statuses[0]='reviewed';
  assert.equal(nextPhotoReviewPoint(photoReviewQueue(values,statuses,'single'),0),1);
  assert.deepEqual(photoReviewQueue(values,statuses),[2]);
});
