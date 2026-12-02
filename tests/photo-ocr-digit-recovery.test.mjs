import test from 'node:test';
import assert from 'node:assert/strict';
import {canRecoverPhotoDigits,preparePhotoDigitRecovery} from '../dist/photo-ocr-digit-recovery.js';

const trusted=(label='above',patch={})=>({label,scoreAbove:label==='above'?.999:.001,reliable:true,quality:true,modelVersion:'fixture-v3',...patch});
const screen={screenMode:true,compact:false};
function glyphCrop(kind='digits',background=220,ink=20){
  const image={width:240,height:144,data:new Uint8ClampedArray(240*144*4)};
  for(let i=0;i<240*144;i++)image.data.set([background,background,background,255],i*4);
  const rect=(x,y,w,h)=>{for(let yy=y;yy<y+h;yy++)for(let xx=x;xx<x+w;xx++)image.data.set([ink,ink,ink,255],(yy*240+xx)*4);};
  if(kind==='digits'){
    rect(85,48,24,5);rect(104,48,5,25);rect(85,68,24,5);rect(85,68,5,24);rect(85,87,24,5);
    rect(122,48,24,5);rect(141,48,5,44);
  }else{
    for(let y=-12;y<=12;y++)rect(85+Math.abs(y),70+y,3,1);
    rect(120,48,24,4);rect(120,88,24,4);rect(120,48,4,44);rect(140,48,4,44);
  }
  return image;
}
function inkStats(image){
  const mask=new Uint8Array(image.width*image.height),queue=[],seen=new Set();
  let count=0,minX=image.width,minY=image.height,maxX=-1,maxY=-1,components=0;
  for(let i=0;i<mask.length;i++)if(image.data[i*4]<128){
    mask[i]=1;count++;const x=i%image.width,y=Math.floor(i/image.width);
    minX=Math.min(minX,x);minY=Math.min(minY,y);maxX=Math.max(maxX,x);maxY=Math.max(maxY,y);
  }
  for(let start=0;start<mask.length;start++)if(mask[start]&&!seen.has(start)){
    components++;queue.length=0;queue.push(start);seen.add(start);
    for(let j=0;j<queue.length;j++){
      const i=queue[j],x=i%image.width,y=Math.floor(i/image.width);
      for(const next of [x?i-1:-1,x+1<image.width?i+1:-1,y?i-image.width:-1,y+1<image.height?i+image.width:-1]){
        if(next>=0&&mask[next]&&!seen.has(next)){seen.add(next);queue.push(next);}
      }
    }
  }
  return {count,minX,minY,maxX,maxY,components,width:maxX-minX+1,height:maxY-minY+1};
}

test('digit recovery eligibility requires trusted raw evidence and unresolved noncrossing screen OCR',()=>{
  for(const status of ['single','unread','conflict']){
    assert.equal(canRecoverPhotoDigits({status,crossesThreshold:false},trusted(),screen),true);
    assert.equal(canRecoverPhotoDigits({status,crossesThreshold:false},trusted('below'),screen),true);
  }
  for(const status of ['agreement','above','below','learned','reviewed']){
    assert.equal(canRecoverPhotoDigits({status,crossesThreshold:false},trusted(),screen),false);
  }
  const unresolved={status:'single',crossesThreshold:false};
  for(const prediction of [null,trusted('above',{scoreAbove:.98}),trusted('above',{reliable:false}),trusted('above',{quality:false}),trusted('above',{modelVersion:''}),trusted('below',{scoreAbove:.8}),trusted('above',{scoreAbove:NaN})]){
    assert.equal(canRecoverPhotoDigits(unresolved,prediction,screen),false);
  }
  assert.equal(canRecoverPhotoDigits({...unresolved,crossesThreshold:true},trusted(),screen),false);
  assert.equal(canRecoverPhotoDigits({status:'single'},trusted(),screen),false);
  assert.equal(canRecoverPhotoDigits(null,trusted(),screen),false);
  for(const context of [{screenMode:false,compact:false},{screenMode:true,compact:true},{screenMode:true},{}]){
    assert.equal(canRecoverPhotoDigits(unresolved,trusted(),context),false);
  }
});

test('the recovery view preserves both glyphs and a smaller comparator mark with binary 2x pixels and white margins',()=>{
  for(const kind of ['digits','less-than-zero']){
    const raw=glyphCrop(kind),before=raw.data.slice(),sourceInk=inkStats(raw);
    const output=preparePhotoDigitRecovery(raw);
    assert.ok(output);assert.notEqual(output.data,raw.data);assert.deepEqual(raw.data,before);
    const ink=inkStats(output);
    assert.equal(sourceInk.components,2);assert.equal(ink.components,2);
    assert.equal(ink.count,sourceInk.count*4);assert.equal(ink.width,sourceInk.width*2);assert.equal(ink.height,sourceInk.height*2);
    assert.ok(ink.minX>=24&&ink.minY>=24&&output.width-ink.maxX-1>=24&&output.height-ink.maxY-1>=24);
    assert.equal(output.width%2,0);assert.equal(output.height%2,0);
    for(let y=0;y<output.height;y++)for(let x=0;x<output.width;x++){
      const i=(y*output.width+x)*4,value=output.data[i];
      assert.ok(value===0||value===255);assert.equal(output.data[i+1],value);assert.equal(output.data[i+2],value);assert.equal(output.data[i+3],255);
      assert.equal(value,output.data[((y-y%2)*output.width+x-x%2)*4]);
    }
    output.data[0]=0;assert.deepEqual(raw.data,before);
  }
});

test('unsupported quality and incomplete raw inputs do not produce an enlarged OCR view',()=>{
  const blank={width:240,height:144,data:new Uint8ClampedArray(240*144*4).fill(255)};
  const transparent=glyphCrop();transparent.data[3]=0;
  const threeComponents=glyphCrop();
  for(let y=57;y<79;y++)for(let x=165;x<175;x++)threeComponents.data.set([20,20,20,255],(y*240+x)*4);
  const touchingEdge=glyphCrop();
  // Keep the edge component's center inside the feature extractor's search
  // area, so this exercises the crop-margin guard rather than noise removal.
  for(let y=48;y<92;y++)for(let x=0;x<110;x++){
    const value=x<80?20:220;touchingEdge.data.set([value,value,value,255],(y*240+x)*4);
  }
  const cases=[['missing',null],['wrong dimensions',{width:1,height:1,data:new Uint8ClampedArray(4)}],['incomplete pixels',{...blank,data:new Uint8ClampedArray(3)}],['blank',blank],['transparent',transparent],['low contrast',glyphCrop('digits',190,160)],['three components',threeComponents],['edge clipping',touchingEdge]];
  for(const [name,raw] of cases){
    assert.ok(preparePhotoDigitRecovery(raw)===null,name);
  }
});
