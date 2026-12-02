import {isTrustedPhotoPrediction} from './photo-learned-policy.js?v=15';
import {photoReviewQueue} from './photo-review-queue.js';
import {copyPhoto29Verification} from './photo-ocr-29-verification.js?v=17';

export const PHOTO_BOUNDARY_RULE='threshold-digits-v1';
export const PHOTO_EXACT18_RULE='13-to-18-v1';
export const PHOTO_BOUNDARY_RECIPE='raw-boundary-binary2x-psm8-units13-v1';
export const PHOTO_BOUNDARY_FULL_RECIPE='raw-roi-binary2x-v1';
export const PHOTO_BOUNDARY_UNIT_RECIPE='raw-units-binary2x-v1';
export const PHOTO_BOUNDARY_FULL_PSM=8;
export const PHOTO_BOUNDARY_UNIT_PSM=13;
const TARGETS=new Set([23,25,26,29]);
const METHODS=new Set(['lstm','legacy']);
const number=value=>typeof value==='number'&&Number.isFinite(value)?value:null;
const psm=value=>typeof value==='string'&&/^\d{1,2}$/.test(value)?Number(value):value;

function copyPasses(passes){
  if(!Array.isArray(passes)||passes.length!==2)return null;
  const methods=new Set(),result=[];
  for(const pass of passes){
    if(!METHODS.has(pass?.method)||methods.has(pass.method)||typeof pass.raw!=='string'||pass.raw.length>128||pass.raw.includes('\0'))return null;
    methods.add(pass.method);
    const mode=psm(pass.pageSegMode),confidence=number(pass.confidence);
    result.push({method:pass.method,raw:pass.raw,
      confidence:confidence!==null&&confidence>=0&&confidence<=100?confidence:null,
      thresholdFactor:number(pass.thresholdFactor),
      pageSegMode:Number.isInteger(mode)&&mode>=0&&mode<=13?mode:null,
      recipe:[PHOTO_BOUNDARY_FULL_RECIPE,PHOTO_BOUNDARY_UNIT_RECIPE].includes(pass.recipe)?pass.recipe:null});
  }
  return result;
}

/** Keep optional four-pass evidence separate from ordinary dB candidates. */
export function copyPhotoBoundaryVerification(value){
  const mode=value?.mode;
  if(!['threshold','exact18'].includes(mode)||value.rule!==(mode==='threshold'?PHOTO_BOUNDARY_RULE:PHOTO_EXACT18_RULE)||
    value.recipe!==PHOTO_BOUNDARY_RECIPE||!['confirmed','inconclusive'].includes(value.outcome))return null;
  if(value.target!==null&&!(mode==='exact18'?value.target===18:TARGETS.has(value.target)))return null;
  const fullCandidates=copyPasses(value.fullCandidates),unitCandidates=copyPasses(value.unitCandidates);
  if(!fullCandidates||!unitCandidates)return null;
  return {rule:value.rule,recipe:value.recipe,mode,outcome:value.outcome,target:value.target,fullCandidates,unitCandidates};
}

/** Eligibility alone never clears a point or supplies a sensitivity. */
export function getPhotoBoundaryMode(resolved,prediction,{screenMode,compact,digitVerification}={}){
  if(screenMode!==true||compact!==false||!isTrustedPhotoPrediction(prediction)||!resolved||!Array.isArray(resolved.options)||!resolved.options.length)return null;
  if(resolved.status==='reviewed'||copyPhoto29Verification(digitVerification))return null;
  const options=resolved.options.map(option=>option?.value);
  const pending=photoReviewQueue([resolved.value],[resolved.status],'pending',[options]).length===1;
  if(pending&&options.every(value=>Number.isInteger(value)&&value>=0&&value<=29)&&options.some(value=>value>=20))return 'threshold';
  if(!pending&&resolved.value===13&&['agreement','learned'].includes(resolved.status)&&resolved.crossesThreshold!==true&&
    prediction.label==='below'&&options.every(value=>value===13||value===18))return 'exact18';
  return null;
}

/** Derive the target from full-number AND units readings, never from flags. */
export function photoBoundaryTarget(verification){
  const evidence=copyPhotoBoundaryVerification(verification);
  if(!evidence)return null;
  const full=evidence.fullCandidates.map(pass=>pass.raw.normalize('NFKC').trim());
  if(full[0]!==full[1]||!/^\d{2}$/.test(full[0]))return null;
  const target=Number(full[0]);
  if(evidence.mode==='exact18'?target!==18:!TARGETS.has(target))return null;
  const matches=(passes,text,recipe,mode)=>passes.every(pass=>
    pass.raw.normalize('NFKC').trim()===text&&pass.recipe===recipe&&
    pass.pageSegMode===mode&&pass.thresholdFactor===1);
  if(!matches(evidence.fullCandidates,String(target),PHOTO_BOUNDARY_FULL_RECIPE,PHOTO_BOUNDARY_FULL_PSM)||
    !matches(evidence.unitCandidates,String(target%10),PHOTO_BOUNDARY_UNIT_RECIPE,PHOTO_BOUNDARY_UNIT_PSM))return null;
  return target;
}

/**
 * Require the unchanged complete two-glyph geometry, the trusted raw image
 * model, and two full-number plus two unit readings. Original crossing
 * history stays intact. Threshold decisions return a range; an exact18
 * repair can only change an already accepted13 within the below category.
 */
export function applyPhotoBoundaryVerification(resolved,prediction,verification,context={}){
  const mode=getPhotoBoundaryMode(resolved,prediction,context);
  if(context.geometryConfirmed!==true||!mode)return {...resolved};
  const evidence=copyPhotoBoundaryVerification(verification);
  if(!evidence||evidence.mode!==mode)return {...resolved};
  const target=photoBoundaryTarget(evidence);
  if(target===null||evidence.target!==target||prediction.label!==(target>=26?'above':'below'))return {...resolved};
  return {...resolved,value:mode==='exact18'?18:target>=26?'>=26':'<26',status:'learned',
    learnedReason:mode==='exact18'?'number-verification':'boundary-verification'};
}
