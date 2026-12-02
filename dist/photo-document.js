import {createPhotoAlignment,mapPhotoPoint} from './photo-alignment.js';
import {PHOTO_POINTS,photoCellGeometry} from './photo-grid.js';

const ANCHOR_KEYS=['top','right','bottom','left'];
const emptyAnchors=()=>Object.fromEntries(ANCHOR_KEYS.map(key=>[key,null]));
const copyAnchors=anchors=>Object.fromEntries(ANCHOR_KEYS.map(key=>[key,anchors?.[key]?{...anchors[key]}:null]));
const abortError=()=>Object.assign(new Error('画像の準備を中止しました。'),{name:'AbortError'});
const assertActive=signal=>{if(signal?.aborted)throw abortError();};
const DECODE_ERROR='この画像を開けませんでした。JPEGまたはPNGで選び直してください。';
const DETECTION_ERROR='自動位置合わせを完了できませんでした。上下左右の10°目盛りを手で指定できます。';

/** Decode a single eye without changing UI state or retaining an object URL. */
export async function decodePhotoDocument(file,{
  eye='right',signal,
  createImage=()=>new Image(),createCanvas=()=>document.createElement('canvas'),
  createObjectURL=value=>URL.createObjectURL(value),revokeObjectURL=value=>URL.revokeObjectURL(value)
}={}){
  assertActive(signal);
  if(!file||!/^image\//.test(file.type??''))throw new TypeError('JPEG・PNGなどの画像を選んでください。PDFはスクリーンショットで取り込めます。');
  if(!Number.isFinite(file.size)||file.size<0||file.size>25*1024*1024)throw new RangeError('画像は25 MB以下で選んでください。');
  if(!['right','left'].includes(eye))throw new RangeError('右眼または左眼を指定してください。');
  let url,image,rejectAbort;
  const aborted=new Promise((_,reject)=>{rejectAbort=reject;});
  aborted.catch(()=>{});
  const onAbort=()=>rejectAbort(abortError());
  signal?.addEventListener('abort',onAbort,{once:true});
  try{
    assertActive(signal);url=createObjectURL(file);image=createImage();image.src=url;
    await Promise.race([Promise.resolve().then(()=>{assertActive(signal);return image.decode();}),aborted]);
    assertActive(signal);
    const width=image.naturalWidth,height=image.naturalHeight;
    if(!Number.isFinite(width)||!Number.isFinite(height)||width<=0||height<=0)throw new Error('empty image');
    const scale=Math.min(1,3000/Math.max(width,height));
    const source=createCanvas();source.width=Math.max(1,Math.round(width*scale));source.height=Math.max(1,Math.round(height*scale));
    const context=source.getContext('2d');if(!context)throw new Error('canvas unavailable');
    context.drawImage(image,0,0,source.width,source.height);
    const sourcePixels=context.getImageData(0,0,source.width,source.height);
    assertActive(signal);
    return {
      file,eye,source,sourcePixels,anchors:emptyAnchors(),alignment:createPhotoAlignment(null),
      gapX:1,gapY:1,windowSize:'wide',screenMode:true,
      values:Array(68).fill(''),candidates:Array.from({length:68},()=>[]),statuses:Array(68).fill('unread'),
      learnedChecks:Array(68).fill(null),learnedState:'idle',learnedModel:null,
      typeConfirmed:false,reviewConfirmed:false,selected:0,reviewMode:'pending',reviewOpen:false,
      analysisState:'idle',percent:0,autoMessage:'',prepared:false
    };
  }catch(error){
    if(signal?.aborted||error?.name==='AbortError')throw abortError();
    throw new Error(DECODE_ERROR,{cause:error});
  }finally{
    signal?.removeEventListener('abort',onAbort);
    if(url!==undefined)revokeObjectURL(url);
  }
}

/**
 * Detect four 10° anchors in an independently cancellable worker. The return
 * value is a patch for the caller's document; neither it nor its pixels change.
 * Failed detection preserves the prior geometry for manual adjustment.
 */
export async function alignPhotoDocument(doc,{
  signal,createWorker=(url,options)=>new Worker(url,options),timeoutMs=15000
}={}){
  assertActive(signal);
  if(!Number.isFinite(timeoutMs)||timeoutMs<=0)throw new RangeError('位置合わせの待機時間が正しくありません。');
  const anchors=copyAnchors(doc?.anchors),previous=doc?.alignment??createPhotoAlignment(anchors);
  const original={
    anchors,alignment:{...previous,matrix:previous.matrix?[...previous.matrix]:null},
    gapX:doc?.gapX??1,gapY:doc?.gapY??1,prepared:true
  };
  const failure=autoMessage=>({...original,autoMessage});
  let detector;
  try{
    const pixels=doc?.sourcePixels,width=pixels?.width,height=pixels?.height;
    if(!Number.isInteger(width)||!Number.isInteger(height)||width<=0||height<=0||pixels?.data?.length!==width*height*4)throw new Error('invalid image');
    detector=createWorker(new URL('./photo-auto-align-worker.js',import.meta.url),{type:'module'});
    const result=await new Promise((resolve,reject)=>{
      let settled=false,timer;
      const cleanup=()=>{
        clearTimeout(timer);
        detector.removeEventListener('message',onMessage);
        detector.removeEventListener('error',onError);
        detector.removeEventListener('messageerror',onError);
        signal?.removeEventListener('abort',onAbort);
      };
      const finish=(callback,value)=>{if(settled)return;settled=true;cleanup();callback(value);};
      const onMessage=event=>finish(resolve,event.data);
      const onError=()=>finish(reject,new Error('detector failed'));
      const onAbort=()=>finish(reject,abortError());
      detector.addEventListener('message',onMessage);
      detector.addEventListener('error',onError);
      detector.addEventListener('messageerror',onError);
      signal?.addEventListener('abort',onAbort,{once:true});
      if(signal?.aborted){onAbort();return;}
      timer=setTimeout(()=>finish(reject,new Error('detector timeout')),timeoutMs);
      try{
        const copy=new Uint8ClampedArray(pixels.data);
        detector.postMessage({width,height,data:copy.buffer},[copy.buffer]);
      }catch(error){finish(reject,error);}
    });
    assertActive(signal);
    const fitted=createPhotoAlignment(result?.anchors);
    if(!result?.ok||!fitted.valid)return failure('4つの目盛りを十分に検出できませんでした。数値図を大きく撮り直すか、上下左右の目盛りを手で指定してください。');
    const gapX=result.spacing?.gapX??1,gapY=result.spacing?.gapY??1;
    const outside=PHOTO_POINTS.some((_,index)=>{
      const {u,v}=photoCellGeometry(index,{gapX,gapY,windowSize:doc?.windowSize??'wide'});
      const point=mapPhotoPoint(fitted.matrix,u,v);
      return !Number.isFinite(point.x)||!Number.isFinite(point.y)||point.x<0||point.y<0||point.x>=width||point.y>=height;
    });
    if(outside)return failure('自動検出した数字の位置が画像の外に出ています。上下左右の10°目盛りを手で確認してください。');
    return {
      anchors:copyAnchors(result.anchors),alignment:fitted,gapX,gapY,prepared:true,
      autoMessage:`4つの目盛りを自動で合わせました。${result.spacing?.detected?'数字の間隔も調整しました。':''}青い枠が絶対閾値の数値図に合っているか確認してください。`
    };
  }catch(error){
    if(signal?.aborted||error?.name==='AbortError')throw abortError();
    return failure(DETECTION_ERROR);
  }finally{
    try{detector?.terminate();}catch{}
  }
}
