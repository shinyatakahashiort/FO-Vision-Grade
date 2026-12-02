// DOM-independent, browser-local preprocessing for screen-photo moire.
// Never infer threshold values here. Keep originals for manual review.
const white = (width,height)=>({width,height,data:new Uint8ClampedArray(width*height*4).fill(255)});

export function descreenImageData(image,sigma=1.2) {
  const {width,height,data}=image, n=width*height;
  if(!Number.isFinite(sigma)||sigma<=0)throw new RangeError('sigma must be positive');
  const gray=new Float32Array(n),horizontal=new Float32Array(n),result=white(width,height);
  for(let i=0;i<n;i++){
    const j=i*4,alpha=data[j+3]/255;
    gray[i]=255+(.299*data[j]+.587*data[j+1]+.114*data[j+2]-255)*alpha;
  }
  const radius=Math.ceil(3*sigma),kernel=[];let total=0;
  for(let i=-radius;i<=radius;i++){const k=Math.exp(-i*i/(2*sigma*sigma));kernel.push(k);total+=k;}
  for(let i=0;i<kernel.length;i++)kernel[i]/=total;
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    let sum=0;for(let k=-radius;k<=radius;k++)sum+=gray[y*width+Math.min(width-1,Math.max(0,x+k))]*kernel[k+radius];
    horizontal[y*width+x]=sum;
  }
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    let sum=0;for(let k=-radius;k<=radius;k++)sum+=horizontal[Math.min(height-1,Math.max(0,y+k))*width+x]*kernel[k+radius];
    const i=(y*width+x)*4;result.data[i]=result.data[i+1]=result.data[i+2]=sum;
  }
  return result;
}

export function prepareOCRCell(image,{thresholdFactor=1}={}) {
  if(!Number.isFinite(thresholdFactor)||thresholdFactor<=0||thresholdFactor>1)throw new RangeError('thresholdFactor must be greater than 0 and at most 1');
  const {width,height,data}=image,n=width*height,gray=new Uint8Array(n);
  let low=255,high=0;
  for(let i=0;i<n;i++){const j=i*4;const g=Math.round(.299*data[j]+.587*data[j+1]+.114*data[j+2]);gray[i]=g;low=Math.min(low,g);high=Math.max(high,g);}
  if(high-low<8)return white(width,height);
  const hist=new Uint32Array(256);let total=0,sum=0;
  for(let i=0;i<n;i++){
    const g=Math.round((gray[i]-low)*255/(high-low));gray[i]=g;
    // Exclude the white padding from threshold estimation. Otherwise it can
    // separate the photograph's gray background from its white margin.
    if(g<245){hist[g]++;total++;sum+=g;}
  }
  if(!total)return white(width,height);
  let weight=0,partial=0,best=-1,threshold=0;
  for(let t=0;t<245;t++){
    weight+=hist[t];partial+=hist[t]*t;
    if(!weight||weight===total)continue;
    const variance=(sum*weight-total*partial)**2/(weight*(total-weight));
    if(variance>best){best=variance;threshold=t;}
  }
  // A lower threshold retains only darker ink. Use it as an additional OCR
  // view, never as a replacement for the ordinary reading: thin strokes may
  // disappear along with the blurred bridges between a "<" and a "0".
  for(let i=0;i<n;i++)gray[i]=gray[i]<=threshold*thresholdFactor?0:255;
  // Remove isolated dirt and long axis remnants, retaining each digit and '<'.
  const seen=new Uint8Array(n),queue=new Int32Array(n);
  for(let start=0;start<n;start++){
    if(gray[start]||seen[start])continue;
    let head=0,tail=1,minX=width,minY=height,maxX=0,maxY=0;queue[0]=start;seen[start]=1;
    while(head<tail){
      const i=queue[head++],x=i%width,y=Math.floor(i/width);
      minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y);
      const neighbors=[];if(x>0)neighbors.push(i-1);if(x+1<width)neighbors.push(i+1);if(y>0)neighbors.push(i-width);if(y+1<height)neighbors.push(i+width);
      for(const next of neighbors)if(!gray[next]&&!seen[next]){seen[next]=1;queue[tail++]=next;}
    }
    const cw=maxX-minX+1,ch=maxY-minY+1;
    if(tail<12||(ch>height*.65&&cw<ch*.15))for(let j=0;j<tail;j++)gray[queue[j]]=255;
  }
  let minX=width,minY=height,maxX=-1,maxY=-1;
  for(let i=0;i<n;i++)if(!gray[i]){const x=i%width,y=Math.floor(i/width);minX=Math.min(minX,x);maxX=Math.max(maxX,x);minY=Math.min(minY,y);maxY=Math.max(maxY,y);}
  if(maxX<0)return white(width,height);
  const pad=12,out=white(maxX-minX+1+pad*2,maxY-minY+1+pad*2);
  for(let y=minY;y<=maxY;y++)for(let x=minX;x<=maxX;x++){
    const j=((y-minY+pad)*out.width+x-minX+pad)*4;out.data[j]=out.data[j+1]=out.data[j+2]=gray[y*width+x];
  }
  return out;
}
