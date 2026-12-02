import {parsePhotoThreshold,classifyPhotoThreshold} from './photo-threshold.js';
import {copyPhoto29Verification} from './photo-ocr-29-verification.js?v=17';
import {copyPhotoBoundaryVerification} from './photo-ocr-boundary-verification.js?v=18';

const defaultCreateArchive=options=>import('./photo-training-export.js?v=18').then(module=>module.createPhotoTrainingArchive(options));
const VALID_STATUSES=new Set(['agreement','below','above','single','learned','reviewed']);
const VALID_ID=/^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/;
const OCR_RECIPES=new Set(['screen-binary-v1','compact-binary-v1','grayscale-v1','raw-roi-binary2x-v1']);
const eyeName=eye=>eye==='right'?'右眼':'左眼';
const randomId=prefix=>`${prefix}_${globalThis.crypto?.randomUUID?.().replace(/-/g,'')??`${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`}`;

function isReady(doc){
  return !!doc&&['right','left'].includes(doc.eye)&&doc.typeConfirmed===true&&doc.reviewConfirmed===true&&
    doc.alignment?.valid===true&&Array.isArray(doc.alignment.matrix)&&!!doc.sourcePixels&&doc.analysisState!=='reading'&&
    Array.isArray(doc.values)&&doc.values.length===68&&Array.isArray(doc.statuses)&&doc.statuses.length===68&&
    doc.values.every((value,index)=>parsePhotoThreshold(value)!==null&&VALID_STATUSES.has(doc.statuses[index]));
}

// Explicit export only. This panel never persists or uploads images or labels.
// The full-chart checkbox is the human attestation for untouched OCR values.
export function createPhotoTrainingPanel(container,{getState,createArchive=defaultCreateArchive,timeoutMs=60000}={}){
  if(typeof getState!=='function')throw new TypeError('写真の確認状態を取得できません。');
  container.innerHTML=`
    <details class="photo-training" data-training-panel>
      <summary>学習用データを保存 <span>任意</span></summary>
      <div class="photo-training-body">
        <p class="photo-training-intro">確認した数字の切り抜きと「26 dB未満／以上」の正解を、学習用ZIPにまとめます。ここではデータを集めます。OCRの学習・更新は、PCで検証してから行います。</p>
        <div class="photo-training-scope"><strong data-training-scope></strong><p data-training-excluded></p></div>
        <label class="photo-training-id-label">学習用ID（匿名）<input type="text" data-training-group maxlength="64" minlength="3" pattern="[A-Za-z0-9][A-Za-z0-9_-]{2,63}" autocomplete="off" autocapitalize="none" spellcheck="false" aria-describedby="photo-training-id-help photo-training-id-error"></label>
        <p id="photo-training-id-help" class="photo-training-help">同じ方の別眼・再検査・撮り直しには、同じIDを使ってください。氏名や患者番号は入力しません。IDは保存したZIPにも入ります。</p>
        <p id="photo-training-id-error" class="photo-training-error" data-training-id-error hidden>学習用IDは英数字で始め、英数字・ハイフン・アンダースコアで3〜64文字にしてください。</p>
        <div class="photo-training-actions"><button type="button" class="photo-button" data-training-create>学習用ZIPを作成</button><button type="button" class="photo-button" data-training-cancel hidden>作成を中止</button></div>
        <progress class="photo-training-progress" data-training-progress max="136" value="0" aria-label="学習用ZIPの作成状況" hidden></progress>
        <p class="photo-training-status" data-training-status role="status" aria-live="polite"></p>
        <div class="photo-training-actions"><button type="button" class="photo-button photo-primary" data-training-share hidden>共有・ファイルに保存</button><a class="photo-button" data-training-download download hidden>ZIPをダウンロード</a></div>
        <p class="photo-training-help" data-training-save-help hidden></p>
        <p class="photo-training-help photo-training-note">全68点の照合チェックが入った眼だけを保存します。元の写真全体や元のファイル名は含めません。端末へ保存するには、ZIP作成後に保存先を選んでください。計算に反映して画面を閉じる前に保存します。</p>
      </div>
    </details>`;
  const q=selector=>container.querySelector(selector);
  const panel=q('[data-training-panel]'),group=q('[data-training-group]'),scope=q('[data-training-scope]'),excluded=q('[data-training-excluded]');
  const create=q('[data-training-create]'),cancel=q('[data-training-cancel]'),progress=q('[data-training-progress]'),status=q('[data-training-status]');
  const download=q('[data-training-download]'),share=q('[data-training-share]'),saveHelp=q('[data-training-save-help]'),idError=q('[data-training-id-error]');
  let chartIds=new WeakMap(),pixelIds=new WeakMap(),pixelSequence=0,key=null,generation=0,job=null,prepared=null,sharing=false;
  const chartId=doc=>{if(!chartIds.has(doc))chartIds.set(doc,randomId('chart'));return chartIds.get(doc);};
  const pixelId=pixels=>{if(!pixels||typeof pixels!=='object')return null;if(!pixelIds.has(pixels))pixelIds.set(pixels,++pixelSequence);return pixelIds.get(pixels);};
  const copyCandidates=candidates=>Array.from({length:68},(_,index)=>(Array.isArray(candidates?.[index])?candidates[index]:[]).map(candidate=>({
    method:candidate?.method,raw:candidate?.raw,confidence:candidate?.confidence,
    thresholdFactor:candidate?.thresholdFactor,pageSegMode:candidate?.pageSegMode,
    ...(OCR_RECIPES.has(candidate?.recipe)?{recipe:candidate.recipe}:{})
  })));
  const safeText=(value,limit)=>typeof value==='string'?value.replace(/\0/g,'').slice(0,limit):'';
  const copyLearnedChecks=checks=>Array.from({length:68},(_,index)=>{
    const check=checks?.[index];if(!check||typeof check!=='object')return null;
    const digitVerification=copyPhoto29Verification(check.digitVerification),boundaryVerification=copyPhotoBoundaryVerification(check.boundaryVerification);
    return {
      label:['above','below'].includes(check.label)?check.label:null,
      scoreAbove:typeof check.scoreAbove==='number'&&Number.isFinite(check.scoreAbove)&&check.scoreAbove>=0&&check.scoreAbove<=1?check.scoreAbove:null,
      reliable:check.reliable===true,quality:check.quality===true,
      modelVersion:safeText(check.modelVersion,80),reason:safeText(check.reason,120),
      decisionReason:['agreement','disagreement','unchanged','digit-verification','boundary-verification','number-verification'].includes(check.decisionReason)?check.decisionReason:null,
      ...(digitVerification?{digitVerification}:{}),
      ...(boundaryVerification?{boundaryVerification}:{})
    };
  });
  const copyLearnedModel=model=>model&&model.state==='ready'?{
    state:'ready',versions:[...new Set((Array.isArray(model.versions)?model.versions:[]).map(value=>safeText(value,80)).filter(Boolean))].slice(0,68),
    predictionCount:Number.isInteger(model.predictionCount)&&model.predictionCount>=0&&model.predictionCount<=68?model.predictionCount:0
  }:null;
  function currentState(){
    const state=getState()??{};
    return {documents:(Array.isArray(state.documents)?state.documents:[]).filter(doc=>doc&&typeof doc==='object'),busy:!!state.busy,paired:!!state.paired};
  }
  function dataKey(state){
    return JSON.stringify({groupId:group.value.trim(),busy:state.busy,paired:state.paired,documents:state.documents.map(doc=>({
      chartId:chartId(doc),pixels:pixelId(doc.sourcePixels),eye:doc.eye,
      alignment:doc.alignment?.valid===true?doc.alignment.matrix:null,
      gapX:doc.gapX,gapY:doc.gapY,windowSize:doc.windowSize,screenMode:doc.screenMode,
      values:doc.values,statuses:doc.statuses,candidates:copyCandidates(doc.candidates),
      learnedState:doc.learnedState,learnedModel:copyLearnedModel(doc.learnedModel),learnedChecks:copyLearnedChecks(doc.learnedChecks),
      typeConfirmed:doc.typeConfirmed,reviewConfirmed:doc.reviewConfirmed,analysisState:doc.analysisState
    }))});
  }
  function releasePrepared(){
    const url=prepared?.url;prepared=null;sharing=false;
    download.hidden=true;download.removeAttribute('href');download.removeAttribute('download');
    share.hidden=true;share.disabled=false;saveHelp.hidden=true;saveHelp.textContent='';
    // A just-started download can still be consuming its object URL.
    if(url)setTimeout(()=>URL.revokeObjectURL(url),60000);
  }
  function abortJob(){
    if(job){clearTimeout(job.timer);job.controller.abort();job=null;}
    cancel.hidden=true;progress.hidden=true;
  }
  function invalidate(message=''){
    generation++;abortJob();releasePrepared();status.textContent=message;
  }
  function render(state){
    const ready=state.documents.filter(isReady),points=ready.length*68;
    const eligible=ready.map(doc=>{
      const above=doc.values.filter(value=>classifyPhotoThreshold(value)==='above').length;
      return `${eyeName(doc.eye)} 68点（未満 ${68-above}・以上 ${above}）`;
    });
    scope.textContent=points?`保存対象：${eligible.join(' ／ ')}。計 ${points}点。`:'保存できる確認済みの眼は、まだありません。';
    const sides=state.paired?['right','left']:[...new Set(state.documents.map(doc=>doc.eye))];
    const notReady=sides.filter(side=>!ready.some(doc=>doc.eye===side));
    excluded.hidden=!notReady.length;
    excluded.textContent=notReady.length?`${notReady.map(eyeName).join('・')}は保存対象外です。判定と全68点の照合チェックを完了すると追加されます。`:'';
    const validId=VALID_ID.test(group.value.trim());idError.hidden=validId;
    group.setAttribute('aria-invalid',String(!validId));
    create.disabled=state.busy||!!job||!points||!validId;
    group.disabled=!!job;cancel.hidden=!job;progress.hidden=!job;
    share.disabled=sharing;
  }
  function update(){
    const state=currentState(),nextKey=dataKey(state);
    if(key!==null&&nextKey!==key){
      const hadData=!!job||!!prepared;
      invalidate(hadData?'確認内容が変わりました。最新の内容でZIPを作成してください。':'');
    }
    key=nextKey;render(state);return state;
  }
  function snapshot(doc){
    return {
      chartId:chartId(doc),eye:doc.eye,sourcePixels:doc.sourcePixels,
      alignment:{valid:doc.alignment.valid,matrix:[...doc.alignment.matrix]},
      gapX:doc.gapX,gapY:doc.gapY,windowSize:doc.windowSize,screenMode:doc.screenMode,
      values:[...doc.values],statuses:[...doc.statuses],candidates:copyCandidates(doc.candidates),
      learnedState:doc.learnedState,learnedModel:copyLearnedModel(doc.learnedModel),learnedChecks:copyLearnedChecks(doc.learnedChecks),
      typeConfirmed:doc.typeConfirmed,reviewConfirmed:doc.reviewConfirmed,analysisState:doc.analysisState
    };
  }
  async function prepare(){
    const state=update();if(create.disabled)return;
    const documents=state.documents.filter(isReady).map(snapshot),groupId=group.value.trim(),current=++generation;
    abortJob();releasePrepared();status.textContent='数字の切り抜きと正解ラベルをまとめています…';
    const active={controller:new AbortController(),timer:null,key};job=active;
    progress.value=0;progress.max=documents.length*68;render(state);
    let rejectAbort;
    const aborted=new Promise((_,reject)=>{rejectAbort=()=>reject(new DOMException('ZIPの作成を中止しました。','AbortError'));});
    active.controller.signal.addEventListener('abort',rejectAbort,{once:true});
    const deadline=new Promise((_,reject)=>{
      active.timer=setTimeout(()=>{const error=new Error('ZIPの作成に時間がかかっています。');error.code='TRAINING_TIMEOUT';reject(error);active.controller.abort();},timeoutMs);
    });
    try{
      const archive=await Promise.race([createArchive({documents,groupId,signal:active.controller.signal,onProgress:({completed,total})=>{
        if(current!==generation||job!==active||active.controller.signal.aborted)return;
        if(Number.isFinite(completed)&&Number.isFinite(total)&&total>0){progress.max=total;progress.value=completed;status.textContent=`学習用ZIPを作成しています… ${completed} / ${total}点`;}
      }}),deadline,aborted]);
      // Guard even if a caller forgot to refresh the panel while data changed.
      update();
      if(current!==generation||job!==active||active.controller.signal.aborted)return;
      if(!archive?.blob?.size||archive.blob.type!=='application/zip'||!/^[-A-Za-z0-9_.]+\.zip$/.test(archive.filename??''))throw new Error('ZIPの内容を確認できませんでした。');
      const url=URL.createObjectURL(archive.blob);let file=null;
      try{
        const candidate=new File([archive.blob],archive.filename,{type:'application/zip'});
        if(typeof navigator.share==='function'&&typeof navigator.canShare==='function'&&navigator.canShare({files:[candidate]}))file=candidate;
      }catch{/* Native sharing is optional. Keep the download link. */}
      prepared={url,file};download.href=url;download.download=archive.filename;download.hidden=false;share.hidden=!file;
      saveHelp.hidden=false;saveHelp.textContent=file
        ?'iPhoneでは「共有・ファイルに保存」を押し、共有先から「ファイルに保存」を選びます。ZIPはPCへ渡して学習に使えます。'
        :'「ZIPをダウンロード」で保存します。ダウンロードできない場合は、このサイトをSafariなどのブラウザーで開き、写真の確認後にもう一度作成してください。';
      status.textContent=`${documents.length===2?'両眼136':'1眼68'}点の学習用ZIPができました。保存方法を選んでください。`;
    }catch(error){
      if(current!==generation||job!==active)return;
      status.textContent=error?.code==='TRAINING_TIMEOUT'
        ?'ZIPの作成に時間がかかったため停止しました。判定は保持されています。「学習用ZIPを作成」で再度お試しください。'
        :`学習用ZIPを作成できませんでした。${error?.message||'写真と判定を確認し、もう一度お試しください。'}`;
    }finally{
      clearTimeout(active.timer);active.controller.signal.removeEventListener('abort',rejectAbort);if(job===active){job=null;render(currentState());}
    }
  }
  create.addEventListener('click',()=>void prepare());
  cancel.addEventListener('click',()=>{invalidate('ZIPの作成を中止しました。写真と確認済みの判定は保持されています。');render(currentState());});
  group.addEventListener('input',()=>update());
  download.addEventListener('click',event=>{update();if(!prepared)event.preventDefault();});
  share.addEventListener('click',()=>{
    update();if(!prepared?.file||sharing)return;
    const current=generation,file=prepared.file;sharing=true;share.disabled=true;
    const settle=error=>{
      if(current!==generation||prepared?.file!==file)return;
      sharing=false;share.disabled=false;
      if(error?.name==='AbortError')status.textContent='共有は完了していません。ZIPは引き続き保存できます。';
      else if(error)status.textContent='共有画面を開けませんでした。「ZIPをダウンロード」をお試しください。';
      else status.textContent='ZIPは引き続き保存できます。保存先のアプリでファイルを確認してください。';
    };
    try{
      // The File already exists: retain the direct tap's user activation.
      Promise.resolve(navigator.share({files:[file],title:'10-2 学習用データ'})).then(()=>settle(),settle);
    }catch(error){settle(error);}
  });
  function reset(){
    invalidate();key=null;chartIds=new WeakMap();pixelIds=new WeakMap();pixelSequence=0;
    group.value=randomId('grp');panel.open=false;update();
  }
  reset();
  return {update,reset};
}
