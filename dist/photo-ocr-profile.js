import {mapPhotoPoint} from './photo-alignment.js';

// The 10-2 grid spacing is .2 in the normalized ±10° image coordinates.
// Measure source pixels, not the displayed canvas or the entire photograph:
// a small plot inside a large report needs the same treatment as a small photo.
// This is a preprocessing choice, not an image-quality or OCR confidence score.
export function photoOCRProfile(matrix) {
  let gridPitch=null;
  if(Array.isArray(matrix)&&matrix.length===9&&matrix.every(Number.isFinite)) {
    const left=mapPhotoPoint(matrix,-.1,0),right=mapPhotoPoint(matrix,.1,0);
    const top=mapPhotoPoint(matrix,0,-.1),bottom=mapPhotoPoint(matrix,0,.1);
    const horizontal=Math.hypot(right.x-left.x,right.y-left.y);
    const vertical=Math.hypot(bottom.x-top.x,bottom.y-top.y);
    if(Number.isFinite(horizontal)&&Number.isFinite(vertical)&&horizontal>0&&vertical>0)gridPitch=Math.min(horizontal,vertical);
  }
  const compact=gridPitch!==null&&gridPitch<45;
  return {
    compact,
    gridPitch,
    pageSegMode:compact?'13':'7',
    // Blurring an ~8 px glyph before enlargement merges its strokes. Keep
    // compact source pixels intact and binarize only the enlarged cell.
    descreen:!compact,
    recoveryThresholdFactor:compact?.5:null
  };
}
