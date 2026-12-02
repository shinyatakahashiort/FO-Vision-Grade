// Browser-local image classifier. Scores are model scores, not calibrated accuracy.
// No patient crops, lookup tables, or per-chart rules are included.
import {PHOTO_LEARNED_MODEL} from './photo-learned-weights.js?v=18';
const WIDTH=40, HEIGHT=24;
const fail=reason=>({label:null,scoreAbove:null,reliable:false,quality:false,modelVersion:PHOTO_LEARNED_MODEL.version,reason});
const quantile=(a,q)=>{if(!a.length)return 0;const sorted=a.slice().sort((x,y)=>x-y),p=(sorted.length-1)*q,k=Math.floor(p);return sorted[k]+(sorted[Math.min(k+1,sorted.length-1)]-sorted[k])*(p-k);};

export function extractPhotoLearnedFeatures(image) {
  if(image?.width!==240||image?.height!==144||!image.data||image.data.length!==240*144*4)return {quality:false,reason:'unsupported-size'};
  const width=image.width,height=image.height,n=width*height,gray=new Uint8Array(n),hist=new Float64Array(256);
  let total=0,sum=0,sx0=width,sy0=height,sx1=-1,sy1=-1;
  const background=[];
  for(let i=0;i<n;i++){
    const j=i*4,r=image.data[j],g=image.data[j+1],b=image.data[j+2],a=image.data[j+3];
    if(!Number.isFinite(r)||!Number.isFinite(g)||!Number.isFinite(b)||r<0||g<0||b<0||r>255||g>255||b>255||a!==255)return {quality:false,reason:'unsupported-pixels'};
    const value=Math.floor(.299*r+.587*g+.114*b+.5);gray[i]=value;
    if(value<245){hist[value]++;total++;sum+=value;background.push(value);}
    if(value<250){const x=i%width,y=Math.floor(i/width);sx0=Math.min(sx0,x);sx1=Math.max(sx1,x);sy0=Math.min(sy0,y);sy1=Math.max(sy1,y);}
  }
  if(!total)return {quality:false,reason:'empty'};
  let count=0,partial=0,best=0,threshold=0;
  for(let t=0;t<256;t++){
    count+=hist[t];partial+=hist[t]*t;
    if(count<=0||count>=total)continue;
    const variance=(sum*count-total*partial)**2/(count*(total-count));
    if(variance>best){best=variance;threshold=t;}
  }
  const labels=new Uint32Array(n),queue=new Int32Array(n),components=[];let componentId=0;
  const ink=[];
  for(let i=0;i<n;i++)if(gray[i]<=threshold)ink.push(gray[i]);
  for(let start=0;start<n;start++){
    if(gray[start]>threshold||labels[start])continue;
    componentId++;let head=0,tail=1,x0=width,y0=height,x1=-1,y1=-1;queue[0]=start;labels[start]=componentId;
    const visit=i=>{if(!labels[i]&&gray[i]<=threshold){labels[i]=componentId;queue[tail++]=i;}};
    while(head<tail){
      const i=queue[head++],x=i%width,y=Math.floor(i/width);
      x0=Math.min(x0,x);x1=Math.max(x1,x);y0=Math.min(y0,y);y1=Math.max(y1,y);
      if(x>0)visit(i-1);if(x+1<width)visit(i+1);if(y>0)visit(i-width);if(y+1<height)visit(i+width);
    }
    if(tail<12)continue;
    const cw=x1-x0+1,ch=y1-y0+1,cx=(x0+x1)/2,cy=(y0+y1)/2;
    if(ch>height*.5&&cw<ch*.18)continue;
    if(ch<8||Math.abs(cx-width/2)>width*.36||Math.abs(cy-height/2)>height*.32)continue;
    components.push({id:componentId,area:tail,x0,y0,x1,y1,cw,ch,cx,cy});
  }
  if(!components.length)return {quality:false,reason:'empty'};
  let anchor=components[0],anchorWeight=-Infinity;
  for(const c of components){const weight=c.area/(1+(Math.abs(c.cy-height/2)/(height*.2))**2);if(weight>anchorWeight){anchor=c;anchorWeight=weight;}}
  const keep=components.filter(c=>c.area>=Math.max(12,anchor.area*.06)&&c.ch>=Math.max(8,anchor.ch*.32)&&Math.abs(c.cy-anchor.cy)<=Math.max(14,anchor.ch*.55));
  const x0=Math.min(...keep.map(c=>c.x0)),y0=Math.min(...keep.map(c=>c.y0)),x1=Math.max(...keep.map(c=>c.x1)),y1=Math.max(...keep.map(c=>c.y1));
  const bw=x1-x0+1,bh=y1-y0+1,area=keep.reduce((s,c)=>s+c.area,0),contrast=quantile(background,.9)-quantile(ink,.1),density=area/(bw*bh);
  const quality=keep.length>=1&&keep.length<=2&&contrast>=70&&area>=100&&area<=5000&&bw>=8&&bw<=160&&bh>=12&&bh<=96&&x0>=20&&y0>=12&&x1<220&&y1<132&&density>=.12&&density<=.9&&Math.min(x0-sx0,y0-sy0,sx1-x1,sy1-y1)>=3;
  const meta={bbox:[x0,y0,bw,bh],support:[sx0,sy0,sx1,sy1],area,contrast,components:keep.length,threshold};
  // Extract features even when quality rejects for offline parity diagnostics;
  // inference below always abstains on a rejected crop.
  const ids=new Set(keep.map(c=>c.id)),features=new Float32Array(WIDTH*HEIGHT);
  const scale=Math.min((WIDTH-4)/bw,(HEIGHT-4)/bh),ox=(WIDTH-bw*scale)/2,oy=(HEIGHT-bh*scale)/2;
  const samples=[.125,.375,.625,.875];
  for(let dy=0;dy<HEIGHT;dy++)for(let dx=0;dx<WIDTH;dx++){
    let value=0;
    for(const sy of samples)for(const sx of samples){
      const x=Math.floor((dx+sx-ox)/scale)+x0,y=Math.floor((dy+sy-oy)/scale)+y0;
      if(x>=x0&&x<=x1&&y>=y0&&y<=y1&&x>=0&&x<width&&y>=0&&y<height&&ids.has(labels[y*width+x]))value++;
    }
    features[dy*WIDTH+dx]=value/16;
  }
  return {features,quality,meta,reason:quality?'supported':'unsupported-crop'};
}

export function classifyPhotoCell(image) {
  const normalized=extractPhotoLearnedFeatures(image);
  if(!normalized.quality)return fail(normalized.reason);
  let logit=PHOTO_LEARNED_MODEL.bias;
  for(let i=0;i<normalized.features.length;i++)logit+=normalized.features[i]*PHOTO_LEARNED_MODEL.weights[i];
  if(!Number.isFinite(logit))return fail('invalid-score');
  const scoreAbove=logit>=0?1/(1+Math.exp(-logit)):Math.exp(logit)/(1+Math.exp(logit));
  const reliable=scoreAbove>=.99||scoreAbove<=.01;
  return {label:scoreAbove>=.5?'above':'below',scoreAbove,reliable,quality:true,modelVersion:PHOTO_LEARNED_MODEL.version,reason:reliable?'supported':'low-score'};
}
