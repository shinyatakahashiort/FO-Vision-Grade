import {isTrustedPhotoPrediction} from './photo-learned-policy.js?v=15';
import {photoReviewQueue} from './photo-review-queue.js';

export const PHOTO_29_VERIFICATION_RULE='29-vs-23-v1';
export const PHOTO_29_VERIFICATION_RECIPE='raw-29-binary2x-psm8-units13-v1';
export const PHOTO_29_FULL_RECIPE='raw-roi-binary2x-v1';
export const PHOTO_29_UNIT_RECIPE='raw-units-binary2x-v1';
export const PHOTO_29_FULL_PSM=8;
export const PHOTO_29_UNIT_PSM=13;
const METHODS=new Set(['lstm','legacy']);
const finite=value=>typeof value==='number'&&Number.isFinite(value)?value:null;
const psm=value=>typeof value==='string'&&/^\d{1,2}$/.test(value)?Number(value):value;

function copyPasses(passes){
  if(!Array.isArray(passes)||passes.length!==2)return null;
  const methods=new Set(),result=[];
  for(const pass of passes){
    if(!METHODS.has(pass?.method)||methods.has(pass.method)||typeof pass.raw!=='string'||pass.raw.length>128||pass.raw.includes('\0'))return null;
    methods.add(pass.method);
    const mode=psm(pass.pageSegMode),confidence=finite(pass.confidence);
    result.push({method:pass.method,raw:pass.raw,
      confidence:confidence!==null&&confidence>=0&&confidence<=100?confidence:null,
      thresholdFactor:finite(pass.thresholdFactor),
      pageSegMode:Number.isInteger(mode)&&mode>=0&&mode<=13?mode:null,
      recipe:[PHOTO_29_FULL_RECIPE,PHOTO_29_UNIT_RECIPE].includes(pass.recipe)?pass.recipe:null});
  }
  return result;
}

/** A bounded, separate audit record. Unit glyphs are never dB candidates. */
export function copyPhoto29Verification(value){
  if(value?.rule!==PHOTO_29_VERIFICATION_RULE||value.recipe!==PHOTO_29_VERIFICATION_RECIPE||!['confirmed','inconclusive'].includes(value.outcome))return null;
  const fullCandidates=copyPasses(value.fullCandidates),unitCandidates=copyPasses(value.unitCandidates);
  if(!fullCandidates||!unitCandidates)return null;
  return {rule:value.rule,recipe:value.recipe,outcome:value.outcome,fullCandidates,unitCandidates};
}

/** Narrowly scoped to old 23/29 evidence and points that actually need review. */
export function canVerifyPhoto29(resolved,prediction,{screenMode,compact}={}){
  if(screenMode!==true||compact!==false||!isTrustedPhotoPrediction(prediction)||prediction.label!=='above')return false;
  if(!resolved||!Array.isArray(resolved.options)||!resolved.options.length||resolved.options.some(option=>![23,29].includes(option?.value)))return false;
  return photoReviewQueue([resolved.value],[resolved.status],'pending',[resolved.options.map(option=>option.value)]).length===1;
}

/**
 * This explicit, fresh verification may resolve a preserved old 23/29 conflict.
 * Ordinary consensus remains unchanged. It requires the whole numeral AND its
 * independently segmented units glyph in both existing engines, plus the raw
 * image model. A success flag alone is never evidence of a successful reading.
 */
export function applyPhoto29Verification(resolved,prediction,verification,context={}){
  if(context.geometryConfirmed!==true||!canVerifyPhoto29(resolved,prediction,context))return {...resolved};
  const evidence=copyPhoto29Verification(verification);
  if(!evidence)return {...resolved};
  const matches=(passes,text,recipe,mode)=>passes.every(pass=>
    pass.raw.normalize('NFKC').trim()===text&&pass.recipe===recipe&&
    pass.pageSegMode===mode&&pass.thresholdFactor===1);
  if(!matches(evidence.fullCandidates,'29',PHOTO_29_FULL_RECIPE,PHOTO_29_FULL_PSM)||
    !matches(evidence.unitCandidates,'9',PHOTO_29_UNIT_RECIPE,PHOTO_29_UNIT_PSM))return {...resolved};
  // Preserve options/crossesThreshold for audit; report the counting class,
  // never a newly invented exact sensitivity in place of the old candidates.
  return {...resolved,value:'>=26',status:'learned',learnedReason:'digit-verification'};
}
