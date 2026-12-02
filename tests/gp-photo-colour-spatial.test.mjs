import test from 'node:test';
import assert from 'node:assert/strict';
import {analyseGpImage} from '../dist/gp-photo-engine.js';

// Synthetic image evidence only: a tiny chromatic speck is not a contour.
// Small real rings and multiple visible contours must remain supported.
const n=500,c=250,ppd=6;const points={up:{x:c,y:c-30*ppd},right:{x:c+30*ppd,y:c},down:{x:c,y:c+30*ppd},left:{x:c-30*ppd,y:c}};
function chart({patch=false,smallRing=false,doubleRing=false,blue=false}={}){
 const data=new Uint8ClampedArray(n*n*4).fill(255);for(let y=0;y<n;y++)for(let x=0;x<n;x++){
  let rgb=[242,242,242],r=Math.hypot(x-c,y-c)/ppd;
  if(Math.abs(x-c)<.5||Math.abs(y-c)<.5||[5,10,20,30].some(v=>Math.abs(r-v)<.06))rgb=[35,35,35];
  if(blue&&Math.abs(r-20)<.15)rgb=[25,45,155];
  if(smallRing&&Math.abs(r-.9)<.16)rgb=[180,30,40];
  if(doubleRing&&Math.abs(r-3)<.16)rgb=[180,30,40];
  if(patch&&x>=c+2&&x<c+4&&y>=c+2&&y<c+5)rgb=[160,115,115];
  data.set([...rgb,255],(y*n+x)*4);
 }return {width:n,height:n,data};
}

test('a tiny chromatic fringe cannot become a contour by revisiting the same pixels',()=>{
 const result=analyseGpImage(chart({patch:true}),{points});
 for(const d of result.directions)for(const kind of ['central','peripheral']){
  assert.equal(d[kind].status,'missing');assert.equal(d[kind].value,null);
 }
});
test('discarding a tiny red fringe preserves an independently observed blue contour',()=>{
 const result=analyseGpImage(chart({patch:true,blue:true}),{points});
 for(const d of result.directions){
  assert.equal(d.central.value,null);assert.equal(d.peripheral.status,'found');
  assert.ok(Math.abs(d.peripheral.value-20)<.4);
 }
});
test('a genuinely small ring remains measurable with spatial support',()=>{
 const result=analyseGpImage(chart({smallRing:true}),{points});
 for(const d of result.directions){
  assert.equal(d.central.status,'found');assert.ok(Math.abs(d.central.value-.9)<.4);
 }
});
test('two small genuine rings remain ambiguous rather than selecting the outer one',()=>{
 const result=analyseGpImage(chart({smallRing:true,doubleRing:true}),{points});
 for(const d of result.directions){
  assert.equal(d.central.status,'ambiguous');assert.equal(d.central.value,null);
  assert.ok(d.central.candidates.some(c=>Math.abs(c.value-.9)<.4));
  assert.ok(d.central.candidates.some(c=>Math.abs(c.value-3)<.4));
 }
});
