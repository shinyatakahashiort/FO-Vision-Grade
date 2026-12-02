import {prepareOCRCell} from './photo-ocr-preprocess.js';
import {isolatePrintedLine} from './photo-ocr-line.js';
import {extractPhotoLearnedFeatures} from './photo-learned-classifier.js?v=15';
import {isTrustedPhotoPrediction} from './photo-learned-policy.js?v=15';

export const PHOTO_DIGIT_RECOVERY_RECIPE='raw-roi-binary2x-v1';

// Only missing independent evidence is recoverable here. The original OCR
// history, threshold conflicts and learned acceptance policy remain intact.
export function canRecoverPhotoDigits(resolved,prediction,{screenMode,compact}={}){
  return screenMode===true&&compact===false&&isTrustedPhotoPrediction(prediction)&&
    resolved?.crossesThreshold===false&&['single','unread','conflict'].includes(resolved.status);
}

/** A fixed additional OCR view; never an input to the learned classifier. */
export function preparePhotoDigitRecovery(raw){
  const normalized=extractPhotoLearnedFeatures(raw);
  if(normalized.quality!==true||!normalized.meta?.bbox)return null;
  const [x,y,w,h]=normalized.meta.bbox;
  if(![x,y,w,h].every(Number.isInteger)||w<1||h<1||w>160||h>96)return null;
  // The quality guard checks the complete numeral and its margins. Preserve
  // two source pixels on each side and twelve additional white border pixels.
  const x0=x-2,y0=y-2,x1=x+w+2,y1=y+h+2,pad=12;
  if(x0<0||y0<0||x1>raw.width||y1>raw.height)return null;
  const width=x1-x0+pad*2,height=y1-y0+pad*2;
  const roi={width,height,data:new Uint8ClampedArray(width*height*4).fill(255)};
  for(let sy=y0;sy<y1;sy++)for(let sx=x0;sx<x1;sx++){
    const from=(sy*raw.width+sx)*4,to=((sy-y0+pad)*width+sx-x0+pad)*4;
    roi.data.set(raw.data.subarray(from,from+4),to);
  }
  const binary=isolatePrintedLine(prepareOCRCell(roi,{thresholdFactor:1}));
  const output={width:binary.width*2,height:binary.height*2,data:new Uint8ClampedArray(binary.width*binary.height*16).fill(255)};
  for(let dy=0;dy<output.height;dy++)for(let dx=0;dx<output.width;dx++){
    const from=(Math.floor(dy/2)*binary.width+Math.floor(dx/2))*4,to=(dy*output.width+dx)*4;
    output.data.set(binary.data.subarray(from,from+4),to);
  }
  return output;
}
