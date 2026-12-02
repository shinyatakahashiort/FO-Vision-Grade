import test from 'node:test';
import assert from 'node:assert/strict';
import {estimatePhotoSpacing} from '../dist/photo-auto-spacing.js';
import {mapPhotoPoint} from '../dist/photo-alignment.js';

const rows=[[4,5],[2,3,4,5,6,7],[1,2,3,4,5,6,7,8],[1,2,3,4,5,6,7,8],
  [0,1,2,3,4,5,6,7,8,9],[0,1,2,3,4,5,6,7,8,9],
  [1,2,3,4,5,6,7,8],[1,2,3,4,5,6,7,8],[2,3,4,5,6,7],[4,5]];
const matrix=[400,0,500,0,400,500,0,0,1];
function synthetic(gapX=1,gapY=1,count=68,transform=matrix) {
  const image={width:1000,height:1000,data:new Uint8ClampedArray(1000*1000*4).fill(255)};
  const rect=(x,y,w,h)=>{for(let iy=Math.round(y);iy<y+h;iy++)for(let ix=Math.round(x);ix<x+w;ix++){const p=(iy*1000+ix)*4;image.data[p]=image.data[p+1]=image.data[p+2]=0;}};
  rect(499,90,3,820);rect(90,499,820,3);
  let index=0;
  rows.forEach((cols,row)=>cols.forEach(col=>{
    if(index++>=count)return;
    let u=col/5-.9,v=row/5-.9;u+=Math.sign(u)*.1*(gapX-1);v+=Math.sign(v)*.1*(gapY-1);
    const {x,y}=mapPhotoPoint(transform,u,v);
    // Two simple hollow glyphs: equal bounding-box centers, sparse dark strokes.
    for(const offset of [-7,7]){rect(x+offset-4,y-8,2,16);rect(x+offset+2,y-8,2,16);rect(x+offset-4,y-8,8,2);rect(x+offset-4,y+6,8,2);}
  }));
  return image;
}

test('a regular printed grid is detected as 100 percent despite central axes',()=>{
  const result=estimatePhotoSpacing(synthetic(),matrix);
  assert.equal(result.detected,true);assert.equal(result.gapX,1);assert.equal(result.gapY,1);
});
test('a 60 percent central vertical spacing is estimated without moving the test lattice',()=>{
  const result=estimatePhotoSpacing(synthetic(1,.6),matrix);
  assert.equal(result.detected,true);assert.equal(result.gapX,1);assert.equal(result.gapY,.6);
});
test('horizontal and vertical spacing can vary independently',()=>{
  const result=estimatePhotoSpacing(synthetic(.8,1.2),matrix);
  assert.equal(result.detected,true);assert.equal(result.gapX,.8);assert.equal(result.gapY,1.2);
});
test('known perspective and tilted axes preserve the estimated spacing',()=>{
  const transform=[360,20,500,14,380,500,.05,-.04,1];
  const result=estimatePhotoSpacing(synthetic(.8,.6,68,transform),transform);
  assert.equal(result.detected,true);assert.equal(result.gapX,.8);assert.equal(result.gapY,.6);
});
test('axes alone or isolated numbers cannot establish the spacing',()=>{
  for(const count of [0,2,8]){const result=estimatePhotoSpacing(synthetic(1,.6,count),matrix);assert.equal(result.detected,false);assert.equal(result.gapX,1);assert.equal(result.gapY,1);}
});
test('invalid image or transform falls back to 100 percent',()=>{
  for(const [image,transform] of [[null,matrix],[synthetic(),null],[synthetic(),Array(9).fill(NaN)]]){
    const result=estimatePhotoSpacing(image,transform);assert.equal(result.detected,false);assert.equal(result.gapX,1);assert.equal(result.gapY,1);
  }
});
test('low-contrast marks do not produce a confident estimate',()=>{
  const image=synthetic(1,.6);
  for(let i=0;i<image.data.length;i+=4){const gray=image.data[i]===0?190:210;image.data[i]=image.data[i+1]=image.data[i+2]=gray;}
  const result=estimatePhotoSpacing(image,matrix);
  assert.equal(result.detected,false);assert.equal(result.gapX,1);assert.equal(result.gapY,1);
});
