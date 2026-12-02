import {mapPhotoPoint} from './photo-alignment.js';
import {PHOTO_POINTS,photoCellGeometry} from './photo-grid.js';
import {samplePhotoCell} from './photo-sampling.js';
import {descreenImageData,prepareOCRCell} from './photo-ocr-preprocess.js';
import {isolatePrintedLine} from './photo-ocr-line.js';
import {photoOCRProfile} from './photo-ocr-profile.js';
import {resolveOCRCandidates} from './photo-ocr-consensus.js';
import {applyLearnedPhotoEvidence} from './photo-learned-policy.js?v=15';
import {copyPhoto29Verification,canVerifyPhoto29,applyPhoto29Verification,PHOTO_29_VERIFICATION_RULE,PHOTO_29_VERIFICATION_RECIPE,PHOTO_29_FULL_RECIPE,PHOTO_29_UNIT_RECIPE,PHOTO_29_FULL_PSM,PHOTO_29_UNIT_PSM} from './photo-ocr-29-verification.js?v=17';
import {copyPhotoBoundaryVerification,getPhotoBoundaryMode,photoBoundaryTarget,applyPhotoBoundaryVerification,PHOTO_BOUNDARY_RULE,PHOTO_EXACT18_RULE,PHOTO_BOUNDARY_RECIPE,PHOTO_BOUNDARY_FULL_RECIPE,PHOTO_BOUNDARY_UNIT_RECIPE,PHOTO_BOUNDARY_FULL_PSM,PHOTO_BOUNDARY_UNIT_PSM} from './photo-ocr-boundary-verification.js?v=18';

const ASSET_BASE=new URL('./vendor/tesseract/',import.meta.url).href;
const ALL_INDICES=PHOTO_POINTS.map((_,i)=>i);
const METHODS=[
  {key:'lstm',label:'方式A',oem:1,langPath:ASSET_BASE.replace(/\/$/,'')},
  {key:'legacy',label:'方式B',oem:0,langPath:ASSET_BASE+'legacy'}
];
const abortError=()=>Object.assign(new Error('解析を中止しました。'),{name:'AbortError'});
const cloneCandidates=candidates=>candidates.map(candidate=>({...candidate}));
const copyLearnedCheck=prediction=>prediction&&typeof prediction==='object'?{
  label:['above','below'].includes(prediction.label)?prediction.label:null,
  scoreAbove:typeof prediction.scoreAbove==='number'&&Number.isFinite(prediction.scoreAbove)&&prediction.scoreAbove>=0&&prediction.scoreAbove<=1?prediction.scoreAbove:null,
  reliable:prediction.reliable===true,quality:prediction.quality===true,
  modelVersion:typeof prediction.modelVersion==='string'?prediction.modelVersion.slice(0,80):'',
  reason:typeof prediction.reason==='string'?prediction.reason.slice(0,120):'',
  decisionReason:['agreement','disagreement','unchanged','digit-verification','boundary-verification','number-verification'].includes(prediction.decisionReason)?prediction.decisionReason:null,
  ...(copyPhoto29Verification(prediction.digitVerification)?{digitVerification:copyPhoto29Verification(prediction.digitVerification)}:{}),
  ...(copyPhotoBoundaryVerification(prediction.boundaryVerification)?{boundaryVerification:copyPhotoBoundaryVerification(prediction.boundaryVerification)}:{})
}:null;

function normalizedCell(image){
  const data=image.data.slice();let low=255,high=0;
  const gray=new Uint8Array(image.width*image.height);
  for(let i=0;i<gray.length;i++){
    const j=i*4,g=Math.round(data[j]*.299+data[j+1]*.587+data[j+2]*.114);
    gray[i]=g;low=Math.min(low,g);high=Math.max(high,g);
  }
  const range=Math.max(1,high-low);
  for(let i=0;i<gray.length;i++){
    const g=Math.round((gray[i]-low)/range*255),j=i*4;
    data[j]=data[j+1]=data[j+2]=g;
  }
  return {width:image.width,height:image.height,data};
}

function asCanvas(image,createCanvas){
  const canvas=createCanvas();canvas.width=image.width;canvas.height=image.height;
  const context=canvas.getContext('2d');
  if(!context)throw new Error('画像の解析用領域を作れませんでした。');
  const pixels=context.createImageData(image.width,image.height);pixels.data.set(image.data);
  context.putImageData(pixels,0,0);return canvas;
}

/**
 * A browser-local, independently cancellable OCR job for one eye. Calling this
 * twice runs two eyes concurrently while each job owns at most one live OCR
 * worker. Preprocessing/model behavior matches the single-eye reader.
 *
 * onProgress: {stage,completed,total,index,method,label,position,passTotal}.
 * onReading: {index,value,status,candidates,learned?}; evidence is copied.
 * Abort rejects with AbortError; already-delivered readings remain available
 * to the caller. No UI or global application state is changed here.
 * Each recognition has a deadline. An expired pass retains earlier evidence
 * and disposes its owned worker before the next method or manual fallback.
 * The optional learned image check uses the original raw cells. Supported
 * missing readings may then receive one additional two-method OCR pass;
 * its decisions reuse the original predictions and retain every earlier
 * candidate. Remaining 23/29-only uncertainty can receive separate full-number
 * and units verification in both methods. Those unit readings are never full
 * sensitivity candidates, and all four passes must finish before committing.
 * A model failure leaves the original OCR decisions intact.
 * classifyCell:null explicitly disables that check and additional pass.
 * createWorker/createCanvas/classifyCell are dependency seams for lifecycle
 * tests; production uses the bundled OCR and learned models in the browser.
 */
export async function analyzePhoto({
  sourcePixels,matrix,gapX=1,gapY=1,windowSize='wide',screenMode=true,
  signal,onProgress,onReading,createWorker,createCanvas=()=>document.createElement('canvas'),classifyCell,
  initializationTimeoutMs=45000,recognitionTimeoutMs=30000,learnedTimeoutMs=10000
}={}){
  const width=sourcePixels?.width,height=sourcePixels?.height;
  if(!Number.isInteger(width)||!Number.isInteger(height)||width<=0||height<=0||!sourcePixels?.data||sourcePixels.data.length!==width*height*4)throw new TypeError('解析する写真を指定してください。');
  if(!Array.isArray(matrix)||matrix.length!==9||!matrix.every(Number.isFinite))throw new TypeError('4か所の目盛りを確認してください。');
  if(!Number.isFinite(initializationTimeoutMs)||initializationTimeoutMs<=0)throw new RangeError('解析の待機時間が正しくありません。');
  if(!Number.isFinite(recognitionTimeoutMs)||recognitionTimeoutMs<=0)throw new RangeError('文字読取りの待機時間が正しくありません。');
  if(!Number.isFinite(learnedTimeoutMs)||learnedTimeoutMs<=0)throw new RangeError('学習判定の待機時間が正しくありません。');
  const transform=[...matrix],geometry=ALL_INDICES.map(index=>photoCellGeometry(index,{gapX,gapY,windowSize}));
  if(geometry.some(({u,v})=>{const p=mapPhotoPoint(transform,u,v);return !Number.isFinite(p.x)||!Number.isFinite(p.y)||p.x<0||p.y<0||p.x>=width||p.y>=height;}))throw new RangeError('数字の位置が画像の外に出ています。位置合わせを確認してください。');
  if(signal?.aborted)throw abortError();

  const values=Array(68).fill(''),candidates=Array.from({length:68},()=>[]),statuses=Array(68).fill('unread'),failures=[],learnedChecks=Array(68).fill(null);
  let learnedModel=null;
  let learnedState=classifyCell===null?'disabled':screenMode!==true?'not-applicable':'pending';
  const profile=photoOCRProfile(transform),terminated=new WeakMap();
  const attemptedDigitVerification=new Set();
  let active=null,aborted=false,rejectAbort,completed=0,total=136;
  const abortPromise=new Promise((_,reject)=>{rejectAbort=reject;});
  // A signal can arrive between passes, before the next await starts racing it.
  abortPromise.catch(()=>{});
  function terminate(owned){
    if(!owned)return Promise.resolve();
    if(!terminated.has(owned))terminated.set(owned,Promise.resolve().then(()=>owned.terminate()).catch(()=>{}));
    return terminated.get(owned);
  }
  function onAbort(){aborted=true;rejectAbort(abortError());void terminate(active);active=null;}
  signal?.addEventListener('abort',onAbort,{once:true});
  function assertActive(){if(aborted||signal?.aborted)throw abortError();}
  const guarded=promise=>Promise.race([Promise.resolve(promise),abortPromise]);
  function progress(stage,method=null,index=null,position=0,passTotal=0){
    assertActive();onProgress?.({stage,completed,total,index,method:method?.key??null,label:method?.label??'',position,passTotal,failures:[...failures]});
  }
  let ocrPixels=sourcePixels;

  async function recognizePass(method,indices,thresholdFactor=1,pageSegMode=profile.pageSegMode,extra={}){
    assertActive();if(!indices.length)return;
    const recovery=Boolean(extra.prepareCell)||thresholdFactor!==1||pageSegMode!==profile.pageSegMode,passStart=completed;
    const passStage=extra.stage??(extra.prepareCell?'recovering-digits':recovery?'recovering':'reading');
    let initializingClosed=false,initTimer,owned=null;
    progress(extra.stage??(extra.prepareCell?'recovering-digits':'preparing'),method,null,0,indices.length);
    try{
      const initializing=Promise.resolve().then(()=>createWorker('eng',method.oem,{
        workerPath:ASSET_BASE+'worker.min.js',corePath:ASSET_BASE.replace(/\/$/,''),
        langPath:method.langPath,cacheMethod:'none',workerBlobURL:false,gzip:true,
        legacyCore:method.oem===0,legacyLang:method.oem===0
      }));
      initializing.then(worker=>{if(initializingClosed||aborted||signal?.aborted)void terminate(worker);}).catch(()=>{});
      const timeout=new Promise((_,reject)=>{initTimer=setTimeout(()=>reject(new Error('OCR initialization timeout')),initializationTimeoutMs);});
      try{owned=await guarded(Promise.race([initializing,timeout]));}
      finally{clearTimeout(initTimer);}
      assertActive();active=owned;
      await guarded(owned.setParameters({tessedit_char_whitelist:extra.whitelist??'0123456789<',tessedit_pageseg_mode:pageSegMode,preserve_interword_spaces:'0'}));
      for(let position=0;position<indices.length;position++){
        assertActive();const index=indices[position],{u,v,bounds}=geometry[index];
        progress(passStage,method,index,position+1,indices.length);
        let cell=samplePhotoCell(extra.prepareCell?sourcePixels:ocrPixels,transform,u,v,240,144,bounds);
        if(extra.prepareCell){
          cell=extra.prepareCell(cell);
          if(!cell)throw new Error('additional OCR crop unavailable');
        }else if(screenMode||profile.compact)cell=isolatePrintedLine(prepareOCRCell(cell,{thresholdFactor}));
        let result,recognitionTimer,surface;
        try{
          const deadline=new Promise((_,reject)=>{recognitionTimer=setTimeout(()=>reject(new Error('OCR recognition timeout')),recognitionTimeoutMs);});
          surface=asCanvas(normalizedCell(cell),createCanvas);
          result=await guarded(Promise.race([owned.recognize(surface,{},{text:true}),deadline]));
        }finally{clearTimeout(recognitionTimer);if(extra.prepareCell&&surface){surface.width=0;surface.height=0;}}
        assertActive();
        const evidence=extra.stagedCandidates?.get(index)??candidates[index];
        const recipe=extra.recipe??(profile.compact?'compact-binary-v1':screenMode?'screen-binary-v1':'grayscale-v1');
        evidence.push({method:method.key,raw:result?.data?.text??'',confidence:result?.data?.confidence,thresholdFactor,pageSegMode,recipe});
        if(!extra.stagedCandidates){
          const resolved=resolveOCRCandidates(evidence);values[index]=resolved.value===null?'':String(resolved.value);statuses[index]=resolved.status;
          onReading?.({index,value:values[index],status:statuses[index],candidates:cloneCandidates(evidence)});
        }
        completed++;
        progress(passStage,method,index,position+1,indices.length);
      }
      return true;
    }catch(error){
      if(aborted||signal?.aborted||error?.name==='AbortError')throw abortError();
      failures.push(method.label+(recovery?'（再読取り）':''));
      // Progress counts settled work, including a failed pass. Failure remains
      // explicit and unrecognized cells never become zero.
      completed=passStart+indices.length;
      return false;
    }finally{
      initializingClosed=true;clearTimeout(initTimer);
      if(active===owned)active=null;
      await terminate(owned);
    }
  }

  async function recoverDigitEvidence(){
    if(screenMode!==true||profile.compact||learnedState!=='ready')return;
    let recovery;
    try{recovery=await guarded(import('./photo-ocr-digit-recovery.js?v=16'));}
    catch(error){if(aborted||signal?.aborted||error?.name==='AbortError')throw abortError();return;}
    assertActive();
    const retry=[];
    for(const index of ALL_INDICES){
      if(!recovery.canRecoverPhotoDigits(resolveOCRCandidates(candidates[index]),learnedChecks[index],{screenMode,compact:profile.compact}))continue;
      assertActive();const {u,v,bounds}=geometry[index];
      // An unsupported or empty ROI keeps its earlier result without starting
      // another worker. Recreate the small view per pass instead of retaining
      // enlarged canvases for the whole eye.
      const raw=samplePhotoCell(sourcePixels,transform,u,v,240,144,bounds);
      if(recovery.preparePhotoDigitRecovery(raw))retry.push(index);
    }
    if(!retry.length)return;
    // Commit only if BOTH fresh methods finish. A partial optional pass must
    // not clear a point using one new reading and an older method alone.
    const stagedCandidates=new Map(retry.map(index=>[index,cloneCandidates(candidates[index])]));
    const extra={stagedCandidates,prepareCell:recovery.preparePhotoDigitRecovery,recipe:recovery.PHOTO_DIGIT_RECOVERY_RECIPE};
    total+=retry.length*2;
    let complete=true;
    for(const method of METHODS){if(!await recognizePass(method,retry,1,'7',extra))complete=false;}
    assertActive();if(!complete)return;
    const planned=retry.map(index=>{
      const evidence=stagedCandidates.get(index);
      const resolved=applyLearnedPhotoEvidence(resolveOCRCandidates(evidence),learnedChecks[index]);
      return {index,evidence,resolved,prediction:{...learnedChecks[index],decisionReason:resolved.learnedReason??'unchanged'}};
    });
    for(const {index,evidence,resolved,prediction} of planned){
      assertActive();candidates[index]=evidence;learnedChecks[index]=prediction;
      values[index]=resolved.value===null?'':String(resolved.value);statuses[index]=resolved.status;
      onReading?.({index,value:values[index],status:statuses[index],candidates:cloneCandidates(evidence),learned:copyLearnedCheck(prediction)});
    }
  }

  async function checkLearnedEvidence(){
    // Initial model validation covers the screen-photo workflow. The ordinary
    // grayscale option keeps its previous OCR-only confirmation behavior.
    if(classifyCell===null||screenMode!==true)return;
    let timer,closed=false,planned;
    try{
      progress('checking');
      const work=async()=>{
        const classify=classifyCell??(await guarded(import('./photo-learned-classifier.js?v=18'))).classifyPhotoCell;
        if(typeof classify!=='function')throw new Error('learned classifier unavailable');
        const planned=[];
        for(const index of ALL_INDICES){
          assertActive();if(closed)throw new Error('learned check expired');
          const {u,v,bounds}=geometry[index];
          // Match training exports exactly: raw source, same homography, no
          // OCR descreening, line isolation, normalization or binarization.
          const cell=samplePhotoCell(sourcePixels,transform,u,v,240,144,bounds);
          const prediction=copyLearnedCheck(await guarded(Promise.resolve().then(()=>classify(cell))));
          assertActive();if(closed)throw new Error('learned check expired');
          const resolved=applyLearnedPhotoEvidence(resolveOCRCandidates(candidates[index]),prediction);
          // Keep the original automatic reason separate from later human
          // labels, so an exported correction can be evaluated faithfully.
          const diagnostic=prediction?{...prediction,decisionReason:resolved.learnedReason??'unchanged'}:null;
          planned.push({index,prediction:diagnostic,resolved});
          progress('checking',null,index,index+1,68);
          if(index%8===7)await guarded(new Promise(resolve=>setTimeout(resolve,0)));
        }
        return planned;
      };
      const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>{closed=true;reject(new Error('learned check timeout'));},learnedTimeoutMs);});
      planned=await guarded(Promise.race([work(),deadline]));
      assertActive();
    }catch(error){
      if(aborted||signal?.aborted||error?.name==='AbortError')throw abortError();
      learnedState='unavailable';return;
    }finally{closed=true;clearTimeout(timer);}
    // Commit only a complete pass. A model failure or timeout cannot leave
    // some points automatically cleared and others on the old policy.
    learnedState='ready';
    const versions=[...new Set(planned.map(({prediction})=>prediction?.modelVersion).filter(Boolean))];
    if(versions.length)learnedModel={state:'ready',versions,predictionCount:planned.filter(({prediction})=>prediction?.modelVersion).length};
    for(const {index,prediction,resolved} of planned){
      assertActive();learnedChecks[index]=prediction;
      const value=resolved.value===null?'':String(resolved.value);
      if(values[index]===value&&statuses[index]===resolved.status)continue;
      values[index]=value;statuses[index]=resolved.status;
      onReading?.({index,value,status:statuses[index],candidates:cloneCandidates(candidates[index]),learned:copyLearnedCheck(prediction)});
    }
  }

  async function verifyAmbiguous29(){
    if(screenMode!==true||profile.compact||learnedState!=='ready')return;
    let prepare;
    try{prepare=(await guarded(import('./photo-ocr-29-view.js?v=17'))).preparePhoto29Views;}
    catch(error){if(aborted||signal?.aborted||error?.name==='AbortError')throw abortError();return;}
    const context={screenMode,compact:profile.compact},retry=[],baseline=new Map();
    for(const index of ALL_INDICES){
      assertActive();
      const original=applyLearnedPhotoEvidence(resolveOCRCandidates(candidates[index]),learnedChecks[index]);
      // The current accepted decision is authoritative. Optional verification
      // never revisits points already cleared by the preceding recovery pass.
      const resolved={...original,value:values[index]===''?null:original.value,status:statuses[index]};
      if(!canVerifyPhoto29(resolved,learnedChecks[index],context))continue;
      const {u,v,bounds}=geometry[index],raw=samplePhotoCell(sourcePixels,transform,u,v,240,144,bounds);
      if(!prepare(raw))continue;
      retry.push(index);baseline.set(index,resolved);attemptedDigitVerification.add(index);
    }
    if(!retry.length)return;
    const full=new Map(retry.map(index=>[index,[]])),unit=new Map(retry.map(index=>[index,[]]));
    total+=retry.length*4;
    let complete=true;
    for(const role of ['full','unit']){
      const extra={stage:role==='full'?'verifying-number':'verifying-units',
        stagedCandidates:role==='full'?full:unit,
        prepareCell:raw=>prepare(raw)?.[role]??null,
        recipe:role==='full'?PHOTO_29_FULL_RECIPE:PHOTO_29_UNIT_RECIPE,
        whitelist:role==='full'?'0123456789<':'0123456789'};
      const mode=String(role==='full'?PHOTO_29_FULL_PSM:PHOTO_29_UNIT_PSM);
      for(const method of METHODS){if(!await recognizePass(method,retry,1,mode,extra))complete=false;}
    }
    assertActive();if(!complete)return;
    // Commit the complete four-pass batch. Inconclusive complete evidence is
    // recorded separately and cannot alter the original value, status or OCR
    // candidates; failed/incomplete batches publish no partial verification.
    const planned=retry.map(index=>{
      const verification={rule:PHOTO_29_VERIFICATION_RULE,recipe:PHOTO_29_VERIFICATION_RECIPE,
        outcome:'inconclusive',fullCandidates:full.get(index),unitCandidates:unit.get(index)};
      const resolved=applyPhoto29Verification(baseline.get(index),learnedChecks[index],verification,{...context,geometryConfirmed:true});
      const confirmed=resolved.learnedReason==='digit-verification';
      verification.outcome=confirmed?'confirmed':'inconclusive';
      const prediction=copyLearnedCheck({...learnedChecks[index],
        ...(confirmed?{decisionReason:'digit-verification'}:{}),digitVerification:verification});
      return {index,resolved,confirmed,prediction};
    });
    for(const {index,resolved,confirmed,prediction} of planned){
      assertActive();learnedChecks[index]=prediction;
      if(confirmed){values[index]=resolved.value;statuses[index]=resolved.status;}
      onReading?.({index,value:values[index],status:statuses[index],candidates:cloneCandidates(candidates[index]),learned:copyLearnedCheck(prediction)});
    }
  }

  async function verifyBoundaryDigits(){
    if(screenMode!==true||profile.compact||learnedState!=='ready')return;
    let prepare;
    try{prepare=(await guarded(import('./photo-ocr-29-view.js?v=17'))).preparePhoto29Views;}
    catch(error){if(aborted||signal?.aborted||error?.name==='AbortError')throw abortError();return;}
    const context={screenMode,compact:profile.compact},retry=[],baseline=new Map(),modes=new Map();
    for(const index of ALL_INDICES){
      assertActive();
      // Never repeat the identical optional four-pass crop after an old29
      // attempt, including a timeout or partial failure without saved evidence.
      if(attemptedDigitVerification.has(index))continue;
      const original=applyLearnedPhotoEvidence(resolveOCRCandidates(candidates[index]),learnedChecks[index]);
      const resolved={...original,value:values[index]===''?null:original.value,status:statuses[index]};
      const mode=getPhotoBoundaryMode(resolved,learnedChecks[index],{...context,digitVerification:learnedChecks[index]?.digitVerification});
      if(!mode)continue;
      const {u,v,bounds}=geometry[index],raw=samplePhotoCell(sourcePixels,transform,u,v,240,144,bounds);
      if(!prepare(raw))continue;
      retry.push(index);baseline.set(index,resolved);modes.set(index,mode);
    }
    if(!retry.length)return;
    const full=new Map(retry.map(index=>[index,[]])),unit=new Map(retry.map(index=>[index,[]]));
    total+=retry.length*4;
    let complete=true;
    for(const role of ['full','unit']){
      const extra={stage:role==='full'?'verifying-number':'verifying-units',
        stagedCandidates:role==='full'?full:unit,
        prepareCell:raw=>prepare(raw)?.[role]??null,
        recipe:role==='full'?PHOTO_BOUNDARY_FULL_RECIPE:PHOTO_BOUNDARY_UNIT_RECIPE,
        whitelist:role==='full'?'0123456789<':'0123456789'};
      const mode=String(role==='full'?PHOTO_BOUNDARY_FULL_PSM:PHOTO_BOUNDARY_UNIT_PSM);
      for(const method of METHODS){if(!await recognizePass(method,retry,1,mode,extra))complete=false;}
    }
    assertActive();if(!complete)return;
    const planned=retry.map(index=>{
      const mode=modes.get(index),verification={rule:mode==='threshold'?PHOTO_BOUNDARY_RULE:PHOTO_EXACT18_RULE,
        recipe:PHOTO_BOUNDARY_RECIPE,mode,outcome:'inconclusive',target:null,
        fullCandidates:full.get(index),unitCandidates:unit.get(index)};
      verification.target=photoBoundaryTarget(verification);
      const resolved=applyPhotoBoundaryVerification(baseline.get(index),learnedChecks[index],verification,
        {...context,digitVerification:learnedChecks[index]?.digitVerification,geometryConfirmed:true});
      const confirmed=['boundary-verification','number-verification'].includes(resolved.learnedReason);
      verification.outcome=confirmed?'confirmed':'inconclusive';
      const prediction=copyLearnedCheck({...learnedChecks[index],
        ...(confirmed?{decisionReason:resolved.learnedReason}:{}),boundaryVerification:verification});
      return {index,resolved,confirmed,prediction};
    });
    for(const {index,resolved,confirmed,prediction} of planned){
      assertActive();learnedChecks[index]=prediction;
      if(confirmed){values[index]=String(resolved.value);statuses[index]=resolved.status;}
      onReading?.({index,value:values[index],status:statuses[index],candidates:cloneCandidates(candidates[index]),learned:copyLearnedCheck(prediction)});
    }
  }

  try{
    progress('preparing');
    if(!createWorker){
      const {default:Tesseract}=await guarded(import('./vendor/tesseract/tesseract.esm.min.js'));
      assertActive();createWorker=(...args)=>Tesseract.createWorker(...args);
    }
    assertActive();
    if(screenMode&&profile.descreen)ocrPixels=descreenImageData(sourcePixels);
    for(const method of METHODS)await recognizePass(method,ALL_INDICES);
    // A darker-ink view can separate a digit from an axis tick. Apply it only
    // to uncertain readings, including ordinary-size binarized photographs.
    // In ordinary grayscale mode a threshold change would repeat the same
    // pixels, so that path deliberately has no binarization retry.
    const recoveryThresholdFactor=profile.recoveryThresholdFactor??(screenMode?.5:null);
    if(recoveryThresholdFactor){
      const retry=ALL_INDICES.filter(index=>!['agreement','below','above'].includes(statuses[index]));
      total+=retry.length*2;
      for(const method of METHODS)await recognizePass(method,retry,recoveryThresholdFactor);
    }
    if(profile.compact){
      // Raw-line segmentation is useful for tiny glyphs, but a single-line
      // reading can recover remaining '<0' or narrow leading digits. Retain
      // every earlier candidate and the same model ID: this is supplementary
      // evidence, never a third independent vote or a replacement value.
      const retry=ALL_INDICES.filter(index=>!['agreement','below','above'].includes(statuses[index]));
      total+=retry.length;
      await recognizePass(METHODS[0],retry,profile.recoveryThresholdFactor,'7');
    }
    assertActive();await checkLearnedEvidence();assertActive();await recoverDigitEvidence();assertActive();await verifyAmbiguous29();assertActive();await verifyBoundaryDigits();assertActive();progress('done');
    return {values,candidates,statuses,failures,learnedChecks,learnedState,learnedModel};
  }finally{
    signal?.removeEventListener('abort',onAbort);
    const owned=active;active=null;await terminate(owned);
  }
}
