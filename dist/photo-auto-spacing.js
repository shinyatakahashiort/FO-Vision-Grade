import {mapPhotoPoint} from './photo-alignment.js';

// Estimate printed-number placement only; the 68 test locations stay fixed.
const ROWS = [[4,5],[2,3,4,5,6,7],[1,2,3,4,5,6,7,8],[1,2,3,4,5,6,7,8],
  [0,1,2,3,4,5,6,7,8,9],[0,1,2,3,4,5,6,7,8,9],
  [1,2,3,4,5,6,7,8],[1,2,3,4,5,6,7,8],[2,3,4,5,6,7],[4,5]];
const median = values => {
  const sorted = [...values].sort((a,b) => a-b), n = sorted.length;
  return n % 2 ? sorted[(n-1)/2] : (sorted[n/2-1]+sorted[n/2])/2;
};

function axisEstimate(points, axis) {
  const negative = points.filter(p => p[axis+'0'] < 0);
  const positive = points.filter(p => p[axis+'0'] > 0);
  const support = points.length;
  if (support < 18 || negative.length < 6 || positive.length < 6
      || new Set(points.map(p => p.row)).size < 4 || new Set(points.map(p => p.col)).size < 4) {
    return {gap:1, detected:false, support};
  }
  const offsets = side => side.map(p => p[axis]-p[axis+'0']);
  const a = offsets(negative), b = offsets(positive), ma = median(a), mb = median(b);
  const deviation = Math.max(median(a.map(v => Math.abs(v-ma))), median(b.map(v => Math.abs(v-mb))));
  const gap = 1+(mb-ma)/.2;
  if (deviation > .025 || !Number.isFinite(gap) || gap < .2 || gap > 1.8) {
    return {gap:1, detected:false, support, deviation};
  }
  return {gap:Math.round(gap*20)/20, detected:true, support, deviation};
}

export function estimatePhotoSpacing(image, matrix) {
  const fallback = {gapX:1, gapY:1, detected:false, details:{points:0}};
  if (!image || !Number.isInteger(image.width) || !Number.isInteger(image.height)
      || image.width < 2 || image.height < 2 || image.data?.length !== image.width*image.height*4
      || !matrix || matrix.length !== 9 || !Array.from(matrix).every(Number.isFinite)) return fallback;
  const {width,height,data} = image;
  const sample = (u,v) => {
    const p = mapPhotoPoint(matrix,u,v);
    if (!Number.isFinite(p.x) || p.x<1 || p.y<1 || p.x>=width-1 || p.y>=height-1) return 255;
    // A small area average suppresses sensor/display stripes during detection.
    const centerX=Math.round(p.x),centerY=Math.round(p.y);
    if (centerX<1 || centerY<1 || centerX>=width-1 || centerY>=height-1) return 255;
    let sum = 0;
    for (let dy=-1;dy<=1;dy++) for (let dx=-1;dx<=1;dx++) {
      const x=centerX+dx,y=centerY+dy,j=(y*width+x)*4;
      const alpha=data[j+3]/255;
      sum += 255+(.299*data[j]+.587*data[j+1]+.114*data[j+2]-255)*alpha;
    }
    return sum/9;
  };
  const points=[], size=41, extent=.18, step=extent/(size-1);
  ROWS.forEach((columns,row) => columns.forEach(col => {
    const x0=col/5-.9,y0=row/5-.9,values=[],pixels=[];
    for (let iy=0;iy<size;iy++) for (let ix=0;ix<size;ix++) {
      const x=x0-extent/2+ix*step,y=y0-extent/2+iy*step;
      // Ignore both central axes and their nearby tick strokes.
      if (Math.abs(x)<.025 || Math.abs(y)<.025) continue;
      const value=sample(x,y);values.push(value);pixels.push({ix,iy,x,y,value});
    }
    if (!values.length) return;
    values.sort((a,b)=>a-b);
    const low=values[Math.floor(values.length*.02)],high=values[Math.floor(values.length*.9)];
    if (high-low<45) return;
    const threshold=low+(high-low)*.4,ink=pixels.filter(p=>p.value<threshold);
    if (ink.length<12 || ink.length>size*size*.3) return;
    const xs=ink.map(p=>p.ix).sort((a,b)=>a-b),ys=ink.map(p=>p.iy).sort((a,b)=>a-b);
    const edge=Math.floor(ink.length*.02),left=xs[edge],right=xs[xs.length-1-edge],top=ys[edge],bottom=ys[ys.length-1-edge];
    if (left<=0 || right>=size-1 || top<=0 || bottom>=size-1
        || right-left<2 || bottom-top<3 || (right-left)*step>.135 || (bottom-top)*step>.09) return;
    points.push({row,col,x0,y0,x:x0-extent/2+(left+right)/2*step,y:y0-extent/2+(top+bottom)/2*step});
  }));
  const x=axisEstimate(points,'x'),y=axisEstimate(points,'y');
  return {gapX:x.gap,gapY:y.gap,detected:x.detected||y.detected,details:{points:points.length,x,y}};
}
