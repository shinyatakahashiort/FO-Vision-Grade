import assert from 'node:assert/strict';
import {photoCellGeometry} from '../../dist/photo-grid.js';
import {samplePhotoCell} from '../../dist/photo-sampling.js';

const matrix=[225,0,250,0,225,250,0,0,1];
const compactMatrix=[30,0,40,0,30,40,0,0,1];
const turn=()=>new Promise(resolve=>setImmediate(resolve));
const reading=text=>({data:{text,confidence:95}});
const trusted=patch=>({label:'above',scoreAbove:.999,reliable:true,quality:true,modelVersion:'synthetic-v3',reason:'supported',...patch});
function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}
function canvas(){
  const surface={width:0,height:0,pixels:null};
  surface.getContext=()=>({
    createImageData:(width,height)=>({width,height,data:new Uint8ClampedArray(width*height*4)}),
    putImageData:pixels=>{surface.pixels=pixels;}
  });
  return surface;
}

// A colored, lightly striped synthetic field with two connected glyphs in
// every cell. No patient images or trained-image fixtures are used here.
function syntheticField(){
  const width=500,height=500,data=new Uint8ClampedArray(width*height*4);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const stripe=x%2?6:0;data.set([195+stripe,214+stripe,232+stripe,255],(y*width+x)*4);
  }
  const rect=(x,y,w,h)=>{for(let yy=y;yy<y+h;yy++)for(let xx=x;xx<x+w;xx++)data.set([20,30,40,255],(yy*width+xx)*4);};
  for(let index=0;index<68;index++){
    const {u,v}=photoCellGeometry(index),x=Math.floor(225*u+250)-8,y=Math.floor(225*v+250)-6;
    // Leading2 and a separate units9, both complete and surrounded by paper.
    rect(x,y,6,2);rect(x+4,y,2,7);rect(x,y+5,6,2);rect(x,y+5,2,8);rect(x,y+11,6,2);
    rect(x+9,y,6,2);rect(x+9,y,2,7);rect(x+9,y+5,6,2);rect(x+13,y,2,13);
  }
  return {width,height,data};
}
const blankField=(size=500)=>({width:size,height:size,data:new Uint8ClampedArray(size*size*4).fill(255)});
function rawCell(source,index,transform=matrix){const {u,v,bounds}=photoCellGeometry(index);return samplePhotoCell(source,transform,u,v,240,144,bounds);}

function factory(read,{activity}={}){
  const workers=[],state={live:0,maxLive:0};
  const createWorker=async(lang,oem,options)=>{
    const number=workers.length;
    assert.equal(state.live,0,'one eye must dispose its worker before creating another');
    state.live++;state.maxLive=Math.max(state.maxLive,state.live);
    if(activity){activity.live++;activity.maxLive=Math.max(activity.maxLive,activity.live);}
    const worker={number,lang,oem,options,reads:0,terminated:0,parameters:null,
      async setParameters(parameters){this.parameters={...parameters};},
      async recognize(surface){
        const index=this.reads++;assert.ok(surface.pixels?.data.length);
        return read({number,index,worker:this,surface});
      },
      async terminate(){
        this.terminated++;assert.equal(this.terminated,1,'an owned worker must be terminated exactly once');
        await turn();state.live--;if(activity)activity.live--;
      }
    };
    workers.push(worker);return worker;
  };
  return {createWorker,workers,state};
}


export {matrix,compactMatrix,turn,reading,trusted,deferred,canvas,syntheticField,blankField,rawCell,factory};
