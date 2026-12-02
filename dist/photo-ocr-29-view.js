import {extractPhotoLearnedFeatures} from './photo-learned-classifier.js?v=15';
import {prepareOCRCell} from './photo-ocr-preprocess.js';
import {isolatePrintedLine} from './photo-ocr-line.js';

const white=(width,height)=>({width,height,data:new Uint8ClampedArray(width*height*4).fill(255)});
function roi(raw,x0,y0,x1,y1){
  const pad=12;if(x0<0||y0<0||x1>raw.width||y1>raw.height||x1<=x0||y1<=y0)return null;
  const out=white(x1-x0+pad*2,y1-y0+pad*2);
  for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++)out.data.set(raw.data.subarray((y*raw.width+x)*4,(y*raw.width+x)*4+4),((y-y0+pad)*out.width+x-x0+pad)*4);
  return out;
}

// Fixed geometry only. The printed label, model class and candidate values
// never enter segmentation. If a complete blank interdigit gap cannot be
// found, keep the original review requirement.
export function segmentTwoGlyphs(raw){
  const f=extractPhotoLearnedFeatures(raw);
  if(f.quality!==true||f.meta?.components!==2)return {ok:false,reason:'not-two-quality-components'};
  const [x,y,w,h]=f.meta.bbox,threshold=f.meta.threshold;
  const columns=new Uint32Array(w),ink=[];
  for(let dy=0;dy<h;dy++)for(let dx=0;dx<w;dx++){
    const p=((y+dy)*raw.width+x+dx)*4;
    const g=Math.floor(.299*raw.data[p]+.587*raw.data[p+1]+.114*raw.data[p+2]+.5);
    if(g<=threshold){columns[dx]++;ink.push({x:x+dx,y:y+dy});}
  }
  const gaps=[];
  for(let a=0;a<w;){if(columns[a]){a++;continue;}let b=a+1;while(b<w&&!columns[b])b++;
    const mid=(a+b)/2;if(b-a>=2&&mid>=w*.3&&mid<=w*.7&&b-a<=w*.45)gaps.push({a,b});a=b;
  }
  if(gaps.length!==1)return {ok:false,reason:'no-unique-blank-gap'};
  const gap=gaps[0],leftInk=ink.filter(p=>p.x<x+gap.a),rightInk=ink.filter(p=>p.x>=x+gap.b);
  function bounds(points){if(!points.length)return null;const x0=Math.min(...points.map(p=>p.x)),x1=Math.max(...points.map(p=>p.x)),y0=Math.min(...points.map(p=>p.y)),y1=Math.max(...points.map(p=>p.y));return {x0,y0,x1,y1,width:x1-x0+1,height:y1-y0+1,area:points.length};}
  const left=bounds(leftInk),right=bounds(rightInk);
  if(!left||!right||[left,right].some(b=>b.height<h*.6||b.width<w*.15||b.width>w*.65||b.area<ink.length*.15))return {ok:false,reason:'unbalanced-glyphs'};
  const full=roi(raw,x-2,y-2,x+w+2,y+h+2);
  // Each glyph gets up to two original blank source pixels, without the other
  // glyph. Additional white padding is generated outside this source region.
  const unit=roi(raw,Math.max(x+gap.a,right.x0-2),right.y0-2,right.x1+3,right.y1+3);
  if(!full||!unit)return {ok:false,reason:'edge-touch'};
  return {ok:true,full,unit,meta:{bbox:f.meta.bbox,threshold,gap:[x+gap.a,x+gap.b],left,right}};
}

function binaryDouble(image){
  const binary=isolatePrintedLine(prepareOCRCell(image,{thresholdFactor:1}));
  const output=white(binary.width*2,binary.height*2);
  for(let y=0;y<output.height;y++)for(let x=0;x<output.width;x++){
    const from=(Math.floor(y/2)*binary.width+Math.floor(x/2))*4;
    output.data.set(binary.data.subarray(from,from+4),(y*output.width+x)*4);
  }
  return output;
}

/** Full-number and units images from the same complete, raw two-glyph crop. */
export function preparePhoto29Views(raw){
  const segmented=segmentTwoGlyphs(raw);
  if(!segmented.ok)return null;
  return {full:binaryDouble(segmented.full),unit:binaryDouble(segmented.unit)};
}
