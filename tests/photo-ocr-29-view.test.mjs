import test from 'node:test';
import assert from 'node:assert/strict';
import {preparePhoto29Views,segmentTwoGlyphs} from '../dist/photo-ocr-29-view.js';

function example({background=220,ink=20,second=true,third=false,axis=false}={}){
  const image={width:240,height:144,data:new Uint8ClampedArray(240*144*4)};
  for(let i=0;i<240*144;i++)image.data.set([background,background,background,255],i*4);
  const rect=(x,y,w,h)=>{for(let yy=y;yy<y+h;yy++)for(let xx=x;xx<x+w;xx++)image.data.set([ink,ink,ink,255],(yy*240+xx)*4);};
  // Connected numeral 2, separated from a complete numeral 9.
  rect(85,48,24,5);rect(104,48,5,25);rect(85,68,24,5);rect(85,68,5,24);rect(85,87,24,5);
  if(second){rect(122,48,24,5);rect(122,48,5,25);rect(122,68,24,5);rect(141,48,5,44);}
  if(third){rect(160,48,5,44);rect(160,48,20,5);}
  if(axis)rect(115,20,2,104);
  return image;
}
function components(image){
  const n=image.width*image.height,mask=new Uint8Array(n),seen=new Uint8Array(n),areas=[];
  for(let i=0;i<n;i++)mask[i]=image.data[i*4]<128;
  for(let start=0;start<n;start++)if(mask[start]&&!seen[start]){
    const queue=[start];seen[start]=1;
    for(let i=0;i<queue.length;i++){
      const at=queue[i],x=at%image.width,y=Math.floor(at/image.width);
      for(const next of [x?at-1:-1,x+1<image.width?at+1:-1,y?at-image.width:-1,y+1<image.height?at+image.width:-1]){
        if(next>=0&&mask[next]&&!seen[next]){seen[next]=1;queue.push(next);}
      }
    }
    areas.push(queue.length);
  }
  return areas;
}

test('full and units views preserve exactly their intended glyphs without changing the raw source',()=>{
  const raw=example(),before=raw.data.slice(),seg=segmentTwoGlyphs(raw),views=preparePhoto29Views(raw);
  assert.equal(seg.ok,true);assert.ok(views);
  assert.equal(components(views.full).length,2);assert.equal(components(views.unit).length,1);
  assert.equal(components(views.unit)[0],seg.meta.right.area*4);
  assert.equal(components(views.full).reduce((a,b)=>a+b,0),(seg.meta.left.area+seg.meta.right.area)*4);
  assert.ok(views.unit.width<views.full.width);
  for(const image of [views.full,views.unit]){
    assert.equal(image.width%2,0);assert.equal(image.height%2,0);
    for(let y=0;y<image.height;y++)for(let x=0;x<image.width;x++){
      const i=(y*image.width+x)*4,v=image.data[i];
      assert.ok(v===0||v===255);assert.equal(image.data[i+1],v);assert.equal(image.data[i+2],v);assert.equal(image.data[i+3],255);
      assert.equal(v,image.data[((y-y%2)*image.width+x-x%2)*4]);
      if(x<24||y<24||x>=image.width-24||y>=image.height-24)assert.equal(v,255);
    }
  }
  views.unit.data.fill(0);assert.deepEqual(raw.data,before);
});

test('unsupported, incomplete and ambiguous glyph layouts abstain before any extra recognition',()=>{
  const transparent=example();transparent.data[3]=0;
  const blank={width:240,height:144,data:new Uint8ClampedArray(240*144*4).fill(255)};
  const cases=[null,blank,{width:120,height:72,data:new Uint8ClampedArray(120*72*4)},
    {...blank,data:new Uint8ClampedArray(3)},transparent,example({background:190,ink:160}),
    example({second:false}),example({third:true}),example({axis:true})];
  for(const raw of cases)assert.equal(preparePhoto29Views(raw),null);
});

test('segmentation uses image geometry alone and does not require a 29 label or model score',()=>{
  const raw=example();
  // Removing the left upright of 9 opens its upper loop (a 3-like glyph),
  // without changing its completeness or the two-glyph geometry.
  for(let y=53;y<68;y++)for(let x=122;x<127;x++)raw.data.set([220,220,220,255],(y*240+x)*4);
  assert.equal(segmentTwoGlyphs(raw).ok,true);
  const views=preparePhoto29Views(raw);assert.ok(views);
  assert.equal(components(views.unit).length,1);
});
