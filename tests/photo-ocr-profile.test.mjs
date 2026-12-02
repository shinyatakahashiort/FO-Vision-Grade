import test from 'node:test';
import assert from 'node:assert/strict';
import {photoOCRProfile} from '../dist/photo-ocr-profile.js';
import {prepareOCRCell} from '../dist/photo-ocr-preprocess.js';

const matrix=(scale,angle=0)=>{
  const c=Math.cos(angle),s=Math.sin(angle);
  return [scale*c,-scale*s,230,scale*s,scale*c,270,0,0,1];
};
test('compact profile measures the printed grid, independent of its offset and rotation',()=>{
  for(const angle of [0,.15,-.32,Math.PI/2]){
    const p=photoOCRProfile(matrix(150,angle));
    assert.equal(p.compact,true);assert.ok(Math.abs(p.gridPitch-30)<1e-9);
    assert.equal(p.pageSegMode,'13');assert.equal(p.descreen,false);assert.equal(p.recoveryThresholdFactor,.5);
  }
});
test('ordinary source pixels preserve the existing descreen and line recognition profile',()=>{
  for(const scale of [225,500,900]){
    const p=photoOCRProfile(matrix(scale));assert.equal(p.compact,false);assert.equal(p.pageSegMode,'7');assert.equal(p.descreen,true);assert.equal(p.recoveryThresholdFactor,null);
  }
});
test('foreshortening uses the smaller source pitch and projective coordinates stay finite',()=>{
  const p=photoOCRProfile([500,0,300,0,150,250,0,0,1]);assert.equal(p.compact,true);assert.equal(p.gridPitch,30);
  const q=photoOCRProfile([155,8,200,-5,150,240,.08,-.04,1]);assert.equal(q.compact,true);assert.ok(q.gridPitch>20&&q.gridPitch<40);
});
test('invalid geometry safely keeps the ordinary profile',()=>{
  for(const value of [null,[],[1,2,3],[0,0,1,0,0,1,0,0,1],[1,0,0,0,1,0,0,0,0],[NaN,0,0,0,1,0,0,0,1]]){
    const p=photoOCRProfile(value);assert.equal(p.compact,false);assert.equal(p.gridPitch,null);
  }
});
function sample(){
  const width=72,height=54,data=new Uint8ClampedArray(width*height*4).fill(255);
  for(let y=4;y<50;y++)for(let x=4;x<68;x++){
    const j=(y*width+x)*4;data[j]=data[j+1]=data[j+2]=210;
  }
  for(let y=12;y<42;y++)for(let x=24;x<48;x++){
    const j=(y*width+x)*4,g=(x<28||x>=44||y<16||y>=38)?120:20;
    data[j]=data[j+1]=data[j+2]=g;
  }
  return {width,height,data};
}
const ink=image=>Array.from({length:image.width*image.height},(_,i)=>image.data[i*4]<128).filter(Boolean).length;
test('ordinary threshold is unchanged and a darker recovery view preserves the source',()=>{
  const src=sample(),before=src.data.slice();
  const ordinary=prepareOCRCell(src),explicit=prepareOCRCell(src,{thresholdFactor:1});
  assert.deepEqual(ordinary,explicit);const recovery=prepareOCRCell(src,{thresholdFactor:.5});
  assert.ok(ink(recovery)>0);assert.ok(ink(recovery)<ink(ordinary));assert.deepEqual(src.data,before);
});
test('empty cells remain empty and invalid recovery thresholds are rejected',()=>{
  const blank={width:32,height:32,data:new Uint8ClampedArray(4096).fill(255)};
  assert.equal(ink(prepareOCRCell(blank,{thresholdFactor:.5})),0);
  for(const thresholdFactor of [0,-1,1.1,NaN,Infinity])assert.throws(()=>prepareOCRCell(blank,{thresholdFactor}),RangeError);
});
