import {createPhotoAlignment,mapPhotoPoint} from './photo-alignment.js';
import {samplePhotoCell} from './photo-sampling.js';
import {resolveOCRCandidates} from './photo-ocr-consensus.js';
import {createGuidedCamera} from './photo-camera.js';
import {createPhotoPair} from './photo-pair.js';
import {photoReviewQueue,nextPhotoReviewPoint,photoReviewProgress} from './photo-review-queue.js?v=15';
import {PHOTO_GRID_ROWS,PHOTO_POINTS,photoCellGeometry} from './photo-grid.js';
import {parsePhotoThreshold,countPhotoThresholds,classifyPhotoThreshold} from './photo-threshold.js';
import {analyzePhoto} from './photo-ocr-engine.js?v=18';
import {decodePhotoDocument,alignPhotoDocument} from './photo-document.js?v=15';
import {createPhotoTrainingPanel} from './photo-training-ui.js?v=18';

// HFA 10-2: 68 fixed test locations. Only the printed image is aligned.
// Photos and OCR results remain in browser memory; no image upload occurs.
// Confirmed digit crops can be explicitly exported by the user for later training.
export {PHOTO_GRID_ROWS,PHOTO_POINTS,parsePhotoThreshold,countPhotoThresholds};
const ANCHORS=['top','right','bottom','left'];
const LABELS={top:'上',right:'右',bottom:'下',left:'左',all:'4点全体'};
const emptyAnchors=()=>({top:null,right:null,bottom:null,left:null});

export function createPhotoTool(container,{onApply,onClose}={}){
  let source=null,sourcePixels=null,screenMode=true,anchors=emptyAnchors(),alignment=createPhotoAlignment(null);
  let values=Array(68).fill(''),candidates=Array.from({length:68},()=>[]),reviewStatus=Array(68).fill('unread'),learnedChecks=Array(68).fill(null),eye='right',busy=false,runId=0,imageLoadId=0;
  let selectedAnchor='top',selected=0,zoom=1,panMode=false,pointer=null,gapX=1,gapY=1,windowSize='wide',history=[];
  let autoRunning=false,autoMessage='',cameraOpen=false,analysisController=null,preparationController=null;
  let reviewMode='pending',reviewNotice='',activeDocument=null,trainingPanel=null;
  const eyeDocuments={right:null,left:null};
  const pair=createPhotoPair();
  const cells=[];
  container.innerHTML=`
    <div class="photo-head"><div><p class="photo-eyebrow">10-2の写真から入力</p><h2 id="photo-title">26 dB未満・以上で確認する</h2></div><button type="button" class="photo-icon-button" data-photo-action="close" aria-label="写真入力を閉じる">×</button></div>
    <p class="photo-lead" data-photo-lead>写真を選ぶと、上下左右の10°目盛りを自動で探します。青い枠が数値図に合っているか確認し、必要に応じて微調整してください。</p>
    <div class="photo-mode-row"><span class="photo-test-name">ハンフリー 10-2・絶対閾値（dB）</span><label class="photo-eye-control">対象眼 <select data-photo-eye><option value="right">右眼 R</option><option value="left">左眼 L</option></select></label></div>
    <section class="photo-pair-status" data-photo-pair hidden aria-label="左右の連続撮影"><div class="photo-pair-heading"><strong data-photo-pair-title></strong><button type="button" class="photo-button" data-photo-action="restart-pair">両眼を撮り直す</button></div><div class="photo-pair-eyes">${['right','left'].map(side=>`<button type="button" class="photo-pair-card" data-photo-select-eye="${side}" aria-label="${side==='right'?'右眼':'左眼'}の画像と解析結果を確認"><canvas width="160" height="100" data-photo-pair-preview="${side}" aria-hidden="true"></canvas><span data-photo-pair-${side}></span><progress max="100" value="0" data-photo-pair-progress="${side}" aria-label="${side==='right'?'右眼':'左眼'}の解析進捗" hidden></progress></button>`).join('')}</div><p data-photo-pair-message role="status" aria-live="polite"></p></section>
    <div class="photo-upload"><div><strong data-photo-upload-title>写真またはスクリーンショットを選択</strong><p>氏名・IDを除いた、dBの数値図を使います。</p></div><div class="photo-upload-buttons"><label class="photo-button photo-primary"><span data-photo-file-label>写真を選ぶ</span><input class="photo-file" type="file" accept="image/*" data-photo-file></label><button type="button" class="photo-button" data-photo-action="camera">ガイド付き撮影</button></div></div>
    <div data-photo-guided-camera></div>
    <p class="photo-local-note">画像と数値は端末内で処理します。学習用の切り抜き画像は、確認後に自分でファイルに保存できます。自動送信・自動保存はしません。</p>
    <div class="photo-error" data-photo-error role="alert" hidden></div>
    <section class="photo-workspace" data-photo-workspace hidden>
      <div class="photo-auto-bar"><div><strong>10°目盛りの自動位置合わせ</strong><p data-photo-auto-status role="status" aria-live="polite"></p></div><button type="button" class="photo-button" data-photo-action="auto-align">自動で合わせ直す</button><button type="button" class="photo-button" data-photo-action="cancel-align" hidden>位置合わせを中止</button></div>
      <div class="photo-image-heading"><h3>4か所の目盛りと枠を確認</h3><div class="photo-toolbar"><label class="photo-zoom-control">拡大 <select data-photo-zoom><option value="1">1×</option><option value="1.5">1.5×</option><option value="2">2×</option><option value="3">3×</option><option value="4">4×</option></select></label><button type="button" class="photo-button" data-photo-action="pan" aria-pressed="false">画像を移動</button><button type="button" class="photo-button" data-photo-action="rotate">90°回転</button><button type="button" class="photo-button" data-photo-action="clear-image">画像を外す</button></div></div>
      <div class="photo-align-layout">
        <div class="photo-image-area"><div class="photo-stage"><canvas data-photo-canvas tabindex="0" aria-label="検査画像。上・右・下・左の10度目盛りを順に指定。指定点はドラッグ、矢印キーで微調整できます。"></canvas></div><p class="photo-help photo-target-help" data-photo-target role="status" aria-live="polite"></p><p class="photo-help">「10」の文字ではなく、軸の端にある<strong>10°の目盛りと軸の交点</strong>を指定します。</p></div>
        <div class="photo-align-panel">
          <div class="photo-anchor-group"><h4>合わせる目盛り</h4><div class="photo-anchor-buttons" role="group" aria-label="合わせる目盛り">${ANCHORS.map(key=>`<button type="button" class="photo-anchor photo-anchor-${key}" data-photo-anchor="${key}" aria-label="${LABELS[key]}10度の目盛りを指定">${LABELS[key]} 10°<span data-anchor-status="${key}">未指定</span></button>`).join('')}<button type="button" class="photo-anchor photo-anchor-all" data-photo-anchor="all">全体<span>まとめて移動</span></button></div></div>
          <div class="photo-fine-group"><div class="photo-fine-heading"><h4>位置の微調整</h4><label>調整幅 <select data-photo-step aria-label="1回の微調整幅"><option value=".25">0.25 px</option><option value="1" selected>1 px</option><option value="5">5 px</option></select></label></div><div class="photo-nudge" role="group" aria-label="選択した目盛りを微調整"><button type="button" class="photo-button nudge-top" data-photo-nudge="up" aria-label="選択した目盛りを上へ微調整">上へ</button><button type="button" class="photo-button nudge-left" data-photo-nudge="left" aria-label="選択した目盛りを左へ微調整">左へ</button><span data-photo-selected>上 10°</span><button type="button" class="photo-button nudge-right" data-photo-nudge="right" aria-label="選択した目盛りを右へ微調整">右へ</button><button type="button" class="photo-button nudge-bottom" data-photo-nudge="down" aria-label="選択した目盛りを下へ微調整">下へ</button></div><p class="photo-help">画像上の点をドラッグしても調整できます。</p></div>
          <div class="photo-loupe-wrap"><canvas data-photo-loupe width="480" height="200" aria-label="選択した目盛りの拡大表示"></canvas><span data-photo-loupe-label>指定した目盛りを拡大表示</span></div>
          <div class="photo-align-actions"><button type="button" class="photo-button" data-photo-action="undo-align">1操作戻す</button><button type="button" class="photo-button" data-photo-action="reset-align">4点を指定し直す</button></div>
          <details class="photo-spacing"><summary>数字の配置・読取り範囲</summary><p class="photo-help">中央の軸を挟む間隔が狭い図では、数字に合わせて調整します。</p><label>中央の上下間隔 <output data-photo-gap-y-value>100%</output><input type="range" min="20" max="180" step="5" value="100" data-photo-gap-y></label><label>中央の左右間隔 <output data-photo-gap-x-value>100%</output><input type="range" min="20" max="180" step="5" value="100" data-photo-gap-x></label><label class="photo-window-label">数字の読取り枠 <select data-photo-window><option value="wide">広め</option><option value="standard">標準</option><option value="narrow">狭め</option></select></label><p class="photo-help">青い枠の中に数字全体を入れてください。検査点の座標・点数は変わりません。</p></details>
        </div>
      </div>
      <p class="photo-alignment-status" data-photo-alignment-status role="status"></p>
      <label class="photo-check"><input type="checkbox" data-photo-type-confirm><span data-photo-type-label>10-2の閾値（dB）の図で、青い枠が数字に合っていることを確認しました。</span></label>
      <label class="photo-check photo-screen-option"><input type="checkbox" data-photo-descreen checked><span>画面撮影の縞を抑える<span class="photo-option-help">モニターを撮影した写真向け。小さい文字では、自動でぼかしを抑えて二値化します。学習した画像判定も、この設定が有効なときに使います。</span></span></label>
      <div class="photo-ocr-actions"><button type="button" class="photo-button photo-primary" data-photo-action="ocr">68点を読み取る</button><button type="button" class="photo-button" data-photo-action="manual">画像を見ながら判定</button><button type="button" class="photo-button" data-photo-action="cancel" hidden>読取りを中止</button></div>
      <p class="photo-help">集計するのは26 dB以上の点です。文字の読取りと学習した画像判定が一致した点は、自動で振り分けます。不一致や不確かな点を順番に確認できます。</p>
      <div class="photo-progress" data-photo-progress-wrap hidden><progress max="136" value="0" data-photo-progress></progress><p data-photo-progress-text role="status" aria-live="polite"></p></div>
    </section>
    <section class="photo-review" data-photo-review hidden>
      <div class="photo-image-heading"><div><h3>読取り結果を確認</h3><p class="photo-help">元画像を見て、26 dB未満か以上かを確認します。未判定の点は0として数えません。</p></div><div class="photo-review-tally"><span>26 dB以上 <strong data-photo-count>0</strong> 点</span><span data-photo-missing></span></div></div>
      <div class="photo-review-summary photo-review-stats"><p data-photo-review-summary role="status"></p></div>
      <div class="photo-review-nav"><label>確認する点 <select data-photo-review-mode><option value="pending">要確認のみ</option><option value="unresolved">未判定のみ</option><option value="single">単独候補のみ</option><option value="all">全68点</option></select></label><div class="photo-review-nav-actions"><button type="button" class="photo-button" data-photo-action="previous-review">前の点</button><button type="button" class="photo-button photo-primary" data-photo-action="next-review">確認して次へ</button><button type="button" class="photo-button" data-photo-action="first-remaining" hidden>残りの先頭へ</button></div><p data-photo-queue-status role="status" aria-live="polite"></p></div>
      <div class="photo-detail"><div class="photo-detail-image"><canvas data-photo-detail width="240" height="100" aria-label="選択した点の元画像を拡大"></canvas><span>元画像の数字</span></div><div class="photo-detail-body"><strong data-photo-coordinate></strong><p data-photo-candidate-status></p><div class="photo-classify-group" role="group" aria-label="26 dB未満・以上の判定"><button type="button" class="photo-classify-button" data-photo-action="classify-below" data-photo-classification="below" aria-label="26 dB未満" aria-pressed="false"><span>26 dB未満</span><small data-photo-choice-status>判定して次へ</small></button><button type="button" class="photo-classify-button" data-photo-action="classify-above" data-photo-classification="above" aria-label="26 dB以上" aria-pressed="false"><span>26 dB以上</span><small data-photo-choice-status>判定して次へ</small></button></div><p class="photo-detail-help">「26 dB未満」か「26 dB以上」を押すと、判定を保存して次の未確認点へ進みます。修正するときは下の一覧で点を選び直してください。</p><details class="photo-candidate-details"><summary>読取り候補を見る</summary><div class="photo-candidates" data-photo-candidates></div></details><p class="photo-review-notice" data-photo-review-notice role="status" aria-live="polite"></p></div></div>
      <div class="photo-grid-key"><span><i class="photo-swatch photo-high"></i>26 dB以上</span><span><i class="photo-swatch photo-low"></i>26 dB未満</span><span><i class="photo-swatch photo-uncertain"></i>未読・要照合</span></div>
      <div class="photo-grid-scroll"><div class="photo-grid" data-photo-grid role="group" aria-label="10-2の68点の閾値"></div></div>
      <div class="photo-review-finish" data-photo-review-finish>
        <div class="photo-review-complete" data-photo-review-complete role="status" aria-live="polite" hidden><h4>確認する点はこれ以上ありません。</h4><p data-photo-complete-message></p></div>
        <label class="photo-check"><input type="checkbox" data-photo-review-confirm><span><strong>68点すべてを元画像と照合</strong>し、25・26 dB付近の読み違い、左右眼、検査種類を確認しました。</span></label>
        <div class="photo-footer"><span data-photo-footer-note></span><button type="button" class="photo-button photo-primary" data-photo-action="apply" disabled>確認した数値を反映</button></div>
      </div>
      <div data-photo-training></div>
    </section>`;
  const q=s=>container.querySelector(s),qa=s=>[...container.querySelectorAll(s)];
  const canvas=q('[data-photo-canvas]'),ctx=canvas.getContext('2d'),stage=q('.photo-stage');
  const camera=createGuidedCamera(q('[data-photo-guided-camera]'),{onCapture:file=>acceptImage(file,true),onOpenChange:open=>{cameraOpen=open;updateControls();}});
  for(let i=0;i<68;i++){
    const p=PHOTO_POINTS[i],cell=document.createElement('button');cell.type='button';cell.className='photo-cell';cell.style.gridRow=String(p.row+1);cell.style.gridColumn=String(p.col+1);cell.dataset.photoValue=String(i);
    cell.innerHTML=`<canvas width="100" height="52" aria-hidden="true"></canvas><strong class="photo-cell-value">未判定</strong><span class="photo-cell-tag" aria-hidden="true"></span>`;
    cell.setAttribute('aria-label',`${i+1}点目、${p.row+1}行 ${p.col+1}列の判定を確認`);q('[data-photo-grid]').append(cell);cells.push(cell);
  }
  trainingPanel=createPhotoTrainingPanel(q('[data-photo-training]'),{getState:()=>{
    persistActive();
    return {documents:Object.values(eyeDocuments).filter(Boolean),busy:busy||cameraOpen,paired:pair.getState().phase!=='idle'};
  }});
  function error(message=''){q('[data-photo-error]').textContent=message;q('[data-photo-error]').hidden=!message;}
  function allAnchorsSet(){return ANCHORS.every(key=>anchors[key]);}
  function snapshot(){return {anchors:structuredClone(anchors),gapX,gapY,windowSize};}
  function remember(){history.push(snapshot());if(history.length>60)history.shift();}
  function persistActive(){
    if(!activeDocument)return;
    Object.assign(activeDocument,{source,sourcePixels,anchors,alignment,gapX,gapY,windowSize,screenMode,values,candidates,statuses:reviewStatus,learnedChecks,selected,reviewMode,autoMessage,history,selectedAnchor,reviewNotice,typeConfirmed:q('[data-photo-type-confirm]').checked,reviewConfirmed:q('[data-photo-review-confirm]').checked,reviewOpen:q('[data-photo-review]').dataset.open==='true'});
  }
  function invalidateEye(side=eye){
    const state=pair.getState();if(state.phase.startsWith('review-')||state.phase==='complete')pair.invalidate(side);
    if(eyeDocuments[side])eyeDocuments[side].reviewConfirmed=false;
    if(side===eye)q('[data-photo-review-confirm]').checked=false;
  }
  function clearReadings(){
    values=Array(68).fill('');candidates=Array.from({length:68},()=>[]);reviewStatus=Array(68).fill('unread');learnedChecks=Array(68).fill(null);reviewMode='pending';reviewNotice='';q('[data-photo-review-mode]').value=reviewMode;q('[data-photo-review]').dataset.open='false';q('[data-photo-review]').hidden=true;q('[data-photo-review-confirm]').checked=false;
    if(activeDocument){activeDocument.analysisState='idle';activeDocument.percent=0;activeDocument.learnedState='idle';activeDocument.learnedModel=null;}invalidateEye();updateReview();
  }
  function cellGeometry(index){return photoCellGeometry(index,{gapX,gapY,windowSize});}
  function clearTypeConfirmation(){
    q('[data-photo-type-confirm]').checked=false;
    for(const doc of Object.values(eyeDocuments))if(doc)doc.typeConfirmed=false;
  }
  function geometryChanged(){
    alignment=createPhotoAlignment(anchors);
    if(activeDocument)activeDocument.prepared=true;
    if(alignment.valid&&source){
      const outside=PHOTO_POINTS.some((_,i)=>{const {u,v}=cellGeometry(i),p=mapPhotoPoint(alignment.matrix,u,v);return !Number.isFinite(p.x)||p.x<0||p.x>=source.width||p.y<0||p.y>=source.height;});
      if(outside)alignment={valid:false,matrix:null,error:'数字の位置が画像の外に出ています。4点と間隔を調整してください。'};
    }
    if(values.some(v=>v!=='')||q('[data-photo-review]').dataset.open==='true')clearReadings();
    clearTypeConfirmation();invalidateEye();q('[data-photo-progress-wrap]').hidden=true;
    updateControls();draw();
  }
  function updateControls(){
    persistActive();
    const paired=pair.getState().phase!=='idle',bothReady=!!eyeDocuments.right&&!!eyeDocuments.left;
    q('[data-photo-workspace]').hidden=!source||cameraOpen;q('[data-photo-eye]').value=eye;
    q('[data-photo-review]').hidden=cameraOpen||q('[data-photo-review]').dataset.open!=='true';q('.photo-footer').hidden=cameraOpen;
    q('[data-photo-action="camera"]').disabled=busy||cameraOpen;
    q('[data-photo-action="auto-align"]').disabled=busy||!source;
    q('[data-photo-action="cancel-align"]').hidden=!autoRunning;
    q('[data-photo-auto-status]').textContent=autoMessage||'目盛りの位置を確認してください。手で4点を指定することもできます。';
    const ready=!!source&&alignment.valid&&q('[data-photo-type-confirm]').checked;
    q('[data-photo-action="ocr"]').disabled=busy||!ready||(paired&&(!bothReady||!Object.values(eyeDocuments).every(doc=>doc?.alignment.valid&&doc.typeConfirmed)));
    q('[data-photo-action="ocr"]').textContent=paired?'両眼をまとめて解析':'68点を解析';
    q('[data-photo-action="manual"]').disabled=busy||!ready;
    q('[data-photo-type-label]').textContent=paired?'両眼とも10-2の閾値（dB）の図で、青い枠が数字に合っていることを確認しました。':'10-2の閾値（dB）の図で、青い枠が数字に合っていることを確認しました。';
    q('[data-photo-action="cancel"]').hidden=!busy||autoRunning;
    qa('[data-photo-file],[data-photo-eye],[data-photo-type-confirm],[data-photo-review-confirm],[data-photo-value],[data-photo-descreen],[data-photo-gap-x],[data-photo-gap-y],[data-photo-window],[data-photo-review-mode]').forEach(el=>el.disabled=busy);
    updateReviewNavigation();
    for(const action of ['rotate','clear-image','reset-align'])q(`[data-photo-action="${action}"]`).disabled=busy;
    q('[data-photo-action="undo-align"]').disabled=busy||!history.length;
    qa('[data-photo-anchor]').forEach(el=>{const key=el.dataset.photoAnchor;el.disabled=busy||(key==='all'&&!allAnchorsSet());el.setAttribute('aria-pressed',String(key===selectedAnchor));if(key!=='all')q(`[data-anchor-status="${key}"]`).textContent=anchors[key]?'指定済み':'未指定';});
    qa('[data-photo-nudge]').forEach(el=>el.disabled=busy||!source||(selectedAnchor==='all'?!allAnchorsSet():!anchors[selectedAnchor]));
    q('[data-photo-selected]').textContent=selectedAnchor==='all'?'全体':LABELS[selectedAnchor]+' 10°';
    q('[data-photo-gap-x]').value=String(Math.round(gapX*100));q('[data-photo-gap-y]').value=String(Math.round(gapY*100));
    q('[data-photo-gap-x-value]').textContent=Math.round(gapX*100)+'%';q('[data-photo-gap-y-value]').textContent=Math.round(gapY*100)+'%';q('[data-photo-window]').value=windowSize;
    const count=ANCHORS.filter(key=>anchors[key]).length;
    q('[data-photo-target]').textContent=panMode?'画像をドラッグして移動できます。「画像を移動」を解除すると目盛りを指定できます。':selectedAnchor==='all'?'青い枠に各数字が入るか確認し、必要に応じて微調整してください。':`${LABELS[selectedAnchor]}10°の目盛りを${anchors[selectedAnchor]?'タップして指定し直すか、微調整してください。':'タップしてください。'}（${count} / 4か所）`;
    const status=q('[data-photo-alignment-status]');status.textContent=alignment.valid?'4か所の目盛りから位置合わせ済み。傾き・台形の歪みを補正して読み取ります。':alignment.error;status.classList.toggle('is-valid',alignment.valid);status.classList.toggle('is-error',count===4&&!alignment.valid);
    const valid=values.every((v,i)=>parsePhotoThreshold(v)!==null&&['agreement','below','above','single','learned','reviewed'].includes(reviewStatus[i]));
    q('[data-photo-action="apply"]').disabled=busy||!source||!alignment.valid||!valid||!q('[data-photo-type-confirm]').checked||!q('[data-photo-review-confirm]').checked;
    q('[data-photo-footer-note]').textContent=`反映先：${eye==='right'?'右眼 R':'左眼 L'}の中心視野視認点数`;
    q('[data-photo-action="pan"]').setAttribute('aria-pressed',String(panMode));
    updatePairControls();
    trainingPanel?.update();
  }
  function pendingFor(doc){return doc?photoReviewQueue(doc.values.map(parsePhotoThreshold),doc.statuses,'pending',doc.candidates.map(options=>resolveOCRCandidates(options).options.map(option=>option.value))):[];}
  function updatePairControls(){
    const state=pair.getState(),active=state.phase!=='idle',label=eye==='right'?'右眼 R':'左眼 L',other=eye==='right'?'left':'right';
    q('[data-photo-pair]').hidden=!active;q('[data-photo-eye]').disabled=busy||active;
    q('#photo-title').textContent=active?(state.phase.startsWith('capture')?'右眼・左眼を続けて撮影':'両眼の写真を解析・確認'):'26 dB未満・以上で確認する';
    q('[data-photo-lead]').textContent=active?'右眼、左眼の順に続けて撮影します。両眼がそろったら位置を確認し、まとめて解析します。撮影済みの写真も選べます。':'写真を選ぶと、上下左右の10°目盛りを自動で探します。青い枠が数値図に合っているか確認し、必要に応じて微調整してください。';
    q('[data-photo-action="restart-pair"]').disabled=busy;
    q('[data-photo-upload-title]').textContent=active?`${label}の数値図を選択`:'写真またはスクリーンショットを選択';
    q('[data-photo-file-label]').textContent=active?`${eye==='right'?'右眼':'左眼'}の写真を${state.photos[eye]?'選び直す':'選ぶ'}`:'写真を選ぶ';
    q('[data-photo-action="camera"]').textContent=active?`${eye==='right'?'右眼':'左眼'}をガイド付き撮影`:'ガイド付き撮影';
    const docs=Object.values(eyeDocuments),bothDone=docs.every(doc=>doc?.analysisState==='done'),analyzing=docs.some(doc=>doc?.analysisState==='reading');
    let message=state.phase==='capture-right'?'① 右眼の写真を用意してください。続けて左眼を撮影します。':state.phase==='capture-left'?'① 右眼を取り込みました。続けて左眼の写真を用意してください。':autoRunning?'② 左右の10°目盛りを探しています…':analyzing?'③ 左右を同時に解析しています。各眼の進み具合を下に表示しています。':bothDone?'④ 両眼の解析が完了しました。右眼・左眼のカードで切り替えて確認できます。':'② 両眼の写真がそろいました。カードで左右の枠を確認し、「両眼をまとめて解析」を押してください。';
    if(state.phase==='complete')message='両眼の確認が完了しました。';
    q('[data-photo-pair-title]').textContent=state.phase.startsWith('capture')?'両眼を続けて撮影':'両眼をまとめて解析・確認';q('[data-photo-pair-message]').textContent=message;
    for(const side of ['right','left']){
      const doc=eyeDocuments[side],result=state.results[side],card=q(`[data-photo-select-eye="${side}"]`),element=q(`[data-photo-pair-${side}]`),progress=q(`[data-photo-pair-progress="${side}"]`);
      let detail=!doc?'写真待ち':!doc.prepared?(autoRunning?'位置合わせ中':'位置合わせ待ち'):!doc.alignment.valid?'位置の指定が必要':doc.analysisState==='reading'?`解析中 ${Math.round(doc.percent)}%`:doc.analysisState==='cancelled'?'解析を中止・続きは要確認':doc.analysisState==='error'?'解析未完了・要確認':doc.analysisState==='done'?`26 dB以上 ${countPhotoThresholds(doc.values)}点 · 要確認 ${pendingFor(doc).length}点`:'写真あり・位置を確認';
      if(result)detail=`26 dB以上 ${result.count}点 · 確認済み`;
      element.textContent=`${side==='right'?'右眼 R':'左眼 L'}
${detail}`;
      card.disabled=busy||!doc||!state.photos.right||!state.photos.left;card.classList.toggle('is-current',active&&side===eye);card.classList.toggle('is-done',!!result);card.setAttribute('aria-pressed',String(active&&side===eye));
      progress.hidden=doc?.analysisState!=='reading';progress.value=doc?.percent||0;
      const preview=q(`[data-photo-pair-preview="${side}"]`),c=preview.getContext('2d');c.fillStyle='#f0f5f8';c.fillRect(0,0,preview.width,preview.height);
      if(doc?.source){let x=0,y=0,w=doc.source.width,h=doc.source.height;if(doc.alignment.valid){const points=Object.values(doc.anchors),margin=Math.max(12,(Math.max(...points.map(p=>p.x))-Math.min(...points.map(p=>p.x)))*.08);x=Math.max(0,Math.min(...points.map(p=>p.x))-margin);y=Math.max(0,Math.min(...points.map(p=>p.y))-margin);w=Math.min(doc.source.width-x,Math.max(...points.map(p=>p.x))-x+margin);h=Math.min(doc.source.height-y,Math.max(...points.map(p=>p.y))-y+margin);}const fit=Math.min(preview.width/w,preview.height/h);c.drawImage(doc.source,x,y,w,h,(preview.width-w*fit)/2,(preview.height-h*fit)/2,w*fit,h*fit);}
    }
    q('[data-photo-action="apply"]').textContent=active?(state.results[other]||state.phase==='complete'?'両眼を反映して計算':`${eye==='right'?'右眼':'左眼'}を確定して${other==='right'?'右眼':'左眼'}へ`):'確認した判定を反映';
    if(active)q('[data-photo-footer-note]').textContent='各眼を確認してから、左右の点数をまとめて反映します。';
    camera.setContext({eyeLabel:label,captureLabel:state.phase==='capture-right'?'右眼を撮影して左眼へ':state.phase==='capture-left'?'左眼を撮影して解析へ':'撮影して位置合わせ'});
  }
  function selectedPoint(){return selectedAnchor==='all'?(alignment.valid?mapPhotoPoint(alignment.matrix,0,0):null):anchors[selectedAnchor];}
  function drawLoupe(){
    const el=q('[data-photo-loupe]'),c=el.getContext('2d');c.fillStyle='#f1f5f8';c.fillRect(0,0,el.width,el.height);const p=selectedPoint();
    q('[data-photo-loupe-label]').textContent=p?(selectedAnchor==='all'?'中心の拡大表示':LABELS[selectedAnchor]+'10°の目盛りを拡大表示'):'指定した目盛りを拡大表示';
    if(!source||!p)return;c.imageSmoothingEnabled=false;c.drawImage(source,p.x-48,p.y-20,96,40,0,0,el.width,el.height);
    c.strokeStyle='#c64029';c.lineWidth=2;c.beginPath();c.moveTo(el.width/2-18,el.height/2);c.lineTo(el.width/2+18,el.height/2);c.moveTo(el.width/2,el.height/2-18);c.lineTo(el.width/2,el.height/2+18);c.stroke();
  }
  function draw(){
    if(!source){ctx.clearRect(0,0,canvas.width,canvas.height);drawLoupe();return;}
    const maxHeight=window.innerWidth<740?370:550,stageWidth=Math.max(180,stage.clientWidth-12),fitWidth=Math.min(source.width,stageWidth,maxHeight*source.width/source.height);
    canvas.style.width=`${Math.round(fitWidth*zoom)}px`;canvas.style.height='auto';canvas.style.maxWidth='none';canvas.style.maxHeight='none';canvas.style.cursor=panMode?'grab':'crosshair';
    ctx.drawImage(source,0,0);const scale=source.width/(canvas.getBoundingClientRect().width||fitWidth),line=1.2*scale;
    if(alignment.valid){
      ctx.strokeStyle='rgba(0,108,151,.8)';ctx.lineWidth=line;
      PHOTO_POINTS.forEach((_,i)=>{const {u,v,bounds:b}=cellGeometry(i);const points=[[u-b.left,v-b.top],[u+b.right,v-b.top],[u+b.right,v+b.bottom],[u-b.left,v+b.bottom]].map(([x,y])=>mapPhotoPoint(alignment.matrix,x,y));ctx.beginPath();points.forEach((p,j)=>j?ctx.lineTo(p.x,p.y):ctx.moveTo(p.x,p.y));ctx.closePath();ctx.stroke();});
      ctx.save();ctx.strokeStyle='rgba(0,108,151,.6)';ctx.setLineDash([5*scale,5*scale]);for(const ends of [['top','bottom'],['left','right']]){ctx.beginPath();ctx.moveTo(anchors[ends[0]].x,anchors[ends[0]].y);ctx.lineTo(anchors[ends[1]].x,anchors[ends[1]].y);ctx.stroke();}ctx.restore();
    }
    for(const key of ANCHORS){const p=anchors[key];if(!p)continue;const active=selectedAnchor===key;ctx.beginPath();ctx.arc(p.x,p.y,7*scale,0,2*Math.PI);ctx.fillStyle=active?'#c64029':'#006c97';ctx.fill();ctx.strokeStyle='#fff';ctx.lineWidth=2*scale;ctx.stroke();ctx.font=`600 ${12*scale}px sans-serif`;ctx.textAlign='center';ctx.textBaseline='middle';const lx=Math.max(29*scale,Math.min(source.width-29*scale,p.x)),ly=p.y>32*scale?p.y-21*scale:p.y+21*scale;ctx.fillStyle='rgba(255,255,255,.96)';ctx.fillRect(lx-28*scale,ly-10*scale,56*scale,20*scale);ctx.fillStyle=active?'#a73823':'#125675';ctx.fillText(LABELS[key]+' 10°',lx,ly);}
    drawLoupe();
  }
  function imagePoint(event){const rect=canvas.getBoundingClientRect();return {x:Math.max(0,Math.min(source.width-1,(event.clientX-rect.left)*source.width/rect.width)),y:Math.max(0,Math.min(source.height-1,(event.clientY-rect.top)*source.height/rect.height))};}
  function moveSelected(direction,multiplier=1){
    if(busy||!source)return;const keys=selectedAnchor==='all'?ANCHORS:[selectedAnchor];if(keys.some(key=>!anchors[key]))return;
    const step=Number(q('[data-photo-step]').value)*multiplier;let dx=direction==='left'?-step:direction==='right'?step:0,dy=direction==='up'?-step:direction==='down'?step:0;
    dx=Math.max(-Math.min(...keys.map(k=>anchors[k].x)),Math.min(source.width-1-Math.max(...keys.map(k=>anchors[k].x)),dx));dy=Math.max(-Math.min(...keys.map(k=>anchors[k].y)),Math.min(source.height-1-Math.max(...keys.map(k=>anchors[k].y)),dy));
    if(dx===0&&dy===0)return;remember();for(const key of keys)anchors[key]={x:anchors[key].x+dx,y:anchors[key].y+dy};geometryChanged();
  }
  canvas.addEventListener('pointerdown',event=>{
    if(!source||busy||event.button!==0)return;event.preventDefault();canvas.focus({preventScroll:true});canvas.setPointerCapture(event.pointerId);
    if(panMode){pointer={kind:'pan',x:event.clientX,y:event.clientY,left:stage.scrollLeft,top:stage.scrollTop};return;}
    const p=imagePoint(event),radius=15*source.width/canvas.getBoundingClientRect().width,hit=ANCHORS.find(key=>anchors[key]&&Math.hypot(anchors[key].x-p.x,anchors[key].y-p.y)<=radius);
    if(hit){selectedAnchor=hit;remember();pointer={kind:'anchor',key:hit,advance:false};updateControls();draw();return;}
    if(selectedAnchor==='all')return;const advance=!allAnchorsSet();remember();anchors[selectedAnchor]=p;pointer={kind:'anchor',key:selectedAnchor,advance};geometryChanged();
  });
  canvas.addEventListener('pointermove',event=>{if(!pointer||busy)return;if(pointer.kind==='pan'){stage.scrollLeft=pointer.left-(event.clientX-pointer.x);stage.scrollTop=pointer.top-(event.clientY-pointer.y);return;}anchors[pointer.key]=imagePoint(event);geometryChanged();});
  function endPointer(event){const old=pointer;pointer=null;if(canvas.hasPointerCapture(event.pointerId))canvas.releasePointerCapture(event.pointerId);if(old?.kind==='anchor'&&old.advance){selectedAnchor=ANCHORS.find(key=>!anchors[key])||'all';updateControls();draw();}}
  canvas.addEventListener('pointerup',endPointer);canvas.addEventListener('pointercancel',event=>{pointer=null;if(canvas.hasPointerCapture(event.pointerId))canvas.releasePointerCapture(event.pointerId);});
  function nudgeKey(event){if(!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(event.key))return;event.preventDefault();moveSelected(event.key.slice(5).toLowerCase(),event.shiftKey?10:1);}
  canvas.addEventListener('keydown',nudgeKey);q('.photo-nudge').addEventListener('keydown',nudgeKey);
  qa('[data-photo-anchor]').forEach(button=>button.addEventListener('click',()=>{selectedAnchor=button.dataset.photoAnchor;panMode=false;updateControls();draw();}));
  qa('[data-photo-nudge]').forEach(button=>button.addEventListener('click',()=>moveSelected(button.dataset.photoNudge)));
  for(const axis of ['x','y']){const el=q(`[data-photo-gap-${axis}]`);el.addEventListener('pointerdown',()=>{if(source&&!busy)remember();});el.addEventListener('keydown',event=>{if(source&&!busy&&['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key))remember();});el.addEventListener('input',()=>{if(!source||busy)return;if(axis==='x')gapX=Number(el.value)/100;else gapY=Number(el.value)/100;geometryChanged();});}
  q('[data-photo-window]').addEventListener('change',event=>{if(!source||busy)return;remember();windowSize=event.target.value;geometryChanged();});
  q('[data-photo-zoom]').addEventListener('change',event=>{const ratio=Number(event.target.value)/zoom,cx=(stage.scrollLeft+stage.clientWidth/2)*ratio,cy=(stage.scrollTop+stage.clientHeight/2)*ratio;zoom=Number(event.target.value);draw();stage.scrollLeft=cx-stage.clientWidth/2;stage.scrollTop=cy-stage.clientHeight/2;});

  function sampleCell(index,outWidth=240,outHeight=144){
    const {u,v,bounds}=cellGeometry(index);sourcePixels??=source.getContext('2d').getImageData(0,0,source.width,source.height);
    const result=samplePhotoCell(sourcePixels,alignment.matrix,u,v,outWidth,outHeight,bounds),cell=document.createElement('canvas');cell.width=result.width;cell.height=result.height;cell.getContext('2d').putImageData(new ImageData(result.data,result.width,result.height),0,0);return cell;
  }
  function reviewQueue(mode=reviewMode){return photoReviewQueue(values.map(parsePhotoThreshold),reviewStatus,mode,candidates.map(options=>resolveOCRCandidates(options).options.map(option=>option.value)));}
  function unconfirmedQueue(){return reviewQueue().filter(index=>reviewStatus[index]!=='reviewed');}
  function updateReviewNavigation(){
    const queue=reviewQueue(),pending=reviewQueue('pending'),parsed=values.map(parsePhotoThreshold),missing=parsed.filter(v=>v===null).length,singles=reviewQueue('single').length,remaining=unconfirmedQueue(),progress=photoReviewProgress(remaining,selected),browseProgress=photoReviewProgress(queue,selected),ready=!!source&&alignment.valid;
    q('[data-photo-review-mode] option[value="unresolved"]').textContent=`未判定のみ（${missing}点）`;
    q('[data-photo-review-mode] option[value="single"]').textContent=`単独候補のみ（${singles}点）`;
    q('[data-photo-review-mode] option[value="pending"]').textContent=`要確認のみ（${pending.length}点）`;
    q('[data-photo-action="previous-review"]').disabled=busy||!ready||browseProgress.previousIndex===null;
    const next=q('[data-photo-action="next-review"]'),canConfirm=parsed[selected]!==null&&reviewStatus[selected]!=='reviewed';
    next.textContent=parsed[selected]===null?'保留して次へ':progress.nextIndex===null&&canConfirm?'この点を確認して終了':progress.nextIndex===null?'この範囲の最後です':'確認して次へ';
    next.disabled=busy||!ready||(!canConfirm&&progress.nextIndex===null&&parsed[selected]!==null);
    qa('[data-photo-classification]').forEach(button=>button.disabled=busy||!ready);
    const returnButton=q('[data-photo-action="first-remaining"]');returnButton.hidden=busy||!ready||!(progress.earlierRemaining>0&&progress.nextIndex===null||!remaining.length&&pending.length>0);returnButton.textContent=remaining.length?'残りの先頭へ':'残りの要確認点へ';
    const position=queue.indexOf(selected);let status=reviewMode==='all'?`全68点の ${selected+1} / 68 点目 · 未確認 ${remaining.length}点`:`この範囲の残り ${queue.length} 点${position<0?'':` · ${position+1}点目を表示`}`;
    if(!remaining.length)status=pending.length?`この範囲の確認は完了しました。全体ではあと ${pending.length}点の確認が必要です。`:'この範囲の確認は完了しました。';
    else if(progress.atEnd&&progress.earlierRemaining)status+=`。前に保留した ${progress.earlierRemaining}点が残っています。`;
    else if(progress.atEnd&&reviewMode==='all')status+=' · 最後の未確認点です。';
    q('[data-photo-queue-status]').textContent=status;
    q('[data-photo-review-notice]').textContent=reviewNotice;q('[data-photo-review-notice]').hidden=!reviewNotice;
    const complete=!busy&&ready&&q('[data-photo-review]').dataset.open==='true'&&missing===0&&pending.length===0&&(reviewMode!=='all'||remaining.length===0);
    q('[data-photo-review-complete]').hidden=!complete;
    q('[data-photo-review]').classList.toggle('is-complete',complete);
    const other=eye==='right'?'left':'right',otherPending=pendingFor(eyeDocuments[other]);
    q('[data-photo-complete-message]').textContent=`${eye==='right'?'右眼':'左眼'}の未判定0点・要確認0点です。全68点を元画像と照合したら、下のチェックを入れて確定してください。${pair.getState().phase!=='idle'&&otherPending.length?` ${other==='right'?'右眼':'左眼'}には要確認の点が${otherPending.length}点あります。`:''}`;
  }
  function focusDetail(choice=classifyPhotoThreshold(values[selected])){q('.photo-detail').scrollIntoView({behavior:'instant',block:'center'});q(`[data-photo-classification="${choice==='above'?'above':'below'}"]`).focus({preventScroll:true});}
  function focusReviewFinish(){
    const confirmation=q('[data-photo-review-confirm]'),apply=q('[data-photo-action="apply"]');
    q('[data-photo-review-finish]').scrollIntoView({behavior:'instant',block:'start'});
    (confirmation.checked&&!apply.disabled?apply:confirmation).focus({preventScroll:true});
  }
  function moveReview(direction=1,focusChoice){
    if(busy||!source||!alignment.valid)return false;
    const next=nextPhotoReviewPoint(direction>0?unconfirmedQueue():reviewQueue(),selected,direction);
    if(next===null){updateReviewNavigation();return false;}
    reviewNotice='';showDetail(next);persistActive();focusDetail(focusChoice);return true;
  }
  function confirmAndNext(raw){
    if(busy||!source||!alignment.valid)return;
    const hasChoice=raw!==undefined,value=hasChoice?raw:values[selected];
    if(parsePhotoThreshold(value)!==null&&(hasChoice||reviewStatus[selected]!=='reviewed'))recordManual(selected,value);
    if(!moveReview(1,hasChoice?classifyPhotoThreshold(value):undefined)){
      const remaining=unconfirmedQueue(),pending=reviewQueue('pending'),earlier=remaining.filter(index=>index<selected).length;
      reviewNotice=earlier?`この範囲の最後です。この点より前に未確認の点が${earlier}点残っています。「残りの先頭へ」で続けてください。`:remaining.length?'この点は未判定のままです。元画像を確認し、「26 dB未満」か「26 dB以上」を選んでください。':pending.length?`この範囲の確認は完了しました。全体ではあと${pending.length}点の確認が必要です。`:'確認する点はこれ以上ありません。';
      updateReviewNavigation();persistActive();
      if(!remaining.length&&!pending.length)focusReviewFinish();
    }
  }
  function paintThumbnails(){if(!source||!alignment.valid)return;for(let i=0;i<68;i++)cells[i].querySelector('canvas').getContext('2d').drawImage(sampleCell(i,100,52),0,0);showDetail(selected);}
  function showDetail(i){
    if(!source||!alignment.valid)return;selected=i;q('[data-photo-detail]').getContext('2d').drawImage(sampleCell(i,240,100),0,0);const p=PHOTO_POINTS[i];q('[data-photo-coordinate]').textContent=`${i+1} / 68 点目 · ${p.row+1}行 ${p.col+1}列（横 ${p.x}°・縦 ${p.y}°）`;cells.forEach((cell,index)=>{cell.classList.toggle('is-selected',index===i);cell.setAttribute('aria-pressed',String(index===i));});showCandidates();updateReviewNavigation();
  }
  function showCandidates(){
    const result=resolveOCRCandidates(candidates[selected]),status=reviewStatus[selected],category=classifyPhotoThreshold(values[selected]);
    const messages={agreement:'読取りが一致しています。元画像でも未満・以上を確認してください。',below:'候補はすべて26 dB未満です。カウント対象外として扱います。',above:'候補はすべて26 dB以上です。1点として数えます。',learned:'文字の読取りと学習した画像判定が一致し、自動で振り分けました。全体を照合するときに、この点も確認できます。',conflict:'判定が一致していません。元画像を見て、未満・以上を判定してください。',single:'候補が1つのため仮判定しています。元画像で確認してください。',unread:'まだ判定できていません。元画像を見て「未満」か「以上」のボタンを選んでください。',reviewed:'この点は確認済みです。判定を直す場合は、もう一方のボタンを選んでください。'};
    const learned=learnedChecks[selected],imageDisagrees=status==='conflict'&&learned?.reliable&&learned?.quality&&result.value!==null&&learned.label!==classifyPhotoThreshold(result.value);
    const verification=learned?.boundaryVerification??learned?.digitVerification,verified=status==='learned'&&['digit-verification','boundary-verification','number-verification'].includes(learned?.decisionReason)&&verification?.outcome==='confirmed';
    q('[data-photo-candidate-status]').textContent=verified?
      (learned.decisionReason==='number-verification'?'数字全体と一の位を再確認し、18 dBに修正しました。26 dB未満として扱います。':`数字全体と一の位の再読取りが画像判定と一致し、26 dB${category==='above'?'以上':'未満'}に振り分けました。`)+ '全体を照合するときに、この点も確認できます。':
      (messages[status]||messages.unread)+(imageDisagrees?' 文字の読取りと画像からの判定が異なります。':'')+(result.reason==='teens'&&!imageDisagrees?' 2桁で十の位が1のため、10〜19 dBの「未満」です。':'')+(result.crossesThreshold?' 26 dBの境界をまたぐ候補です。':'');
    const list=q('[data-photo-candidates]');list.replaceChildren();
    if(!result.options.length)list.textContent='読取り候補はありません。';
    for(const option of result.options){const span=document.createElement('span');span.textContent=`${option.value} dB`;list.append(span);}
    if(verification){
      for(const [label,passes] of [['再読取り・数字全体',verification.fullCandidates],['再読取り・一の位',verification.unitCandidates]]){
        const span=document.createElement('span');
        span.textContent=label+'：'+passes.map(pass=>`${pass.method==='lstm'?'方式A':'方式B'} ${pass.raw.trim()||'未読'}`).join(' ／ ');
        list.append(span);
      }
    }
    qa('[data-photo-classification]').forEach(button=>{const chosen=button.dataset.photoClassification===category;button.setAttribute('aria-pressed',String(chosen));button.querySelector('[data-photo-choice-status]').textContent=chosen?'この判定で次へ':'判定して次へ';});
  }
  function updateReview(){
    const parsed=values.map(parsePhotoThreshold),missing=parsed.filter(v=>v===null).length,high=countPhotoThresholds(parsed),pending=(reviewMode==='all'?unconfirmedQueue():reviewQueue('pending')).length;
    q('[data-photo-count]').textContent=String(high);q('[data-photo-missing]').textContent=missing?`未判定 ${missing} 点`:'68点すべて判定済み';
    const learnedCount=reviewStatus.filter(status=>status==='learned').length;
    q('[data-photo-review-summary]').textContent=`26 dB以上 ${high}点 ／ 26 dB未満 ${68-missing-high}点 ／ 未判定 ${missing}点${learnedCount?` · 学習判定一致 ${learnedCount}点`:''} · あと ${pending}点の確認`;
    cells.forEach((cell,i)=>{const category=classifyPhotoThreshold(parsed[i]);cell.classList.toggle('is-high',category==='above');cell.classList.toggle('is-low',category==='below');cell.classList.toggle('is-uncertain',category==='unknown'||reviewStatus[i]==='single');cell.querySelector('.photo-cell-value').textContent=category==='above'?'以上':category==='below'?'未満':'未判定';const labels={agreement:'読取一致',below:'未満判定',above:'以上判定',learned:'自動',conflict:'判定不一致',single:'要確認',unread:'未読',reviewed:'確認済み'};cell.querySelector('.photo-cell-tag').textContent=labels[reviewStatus[i]]||'未読';cell.querySelector('.photo-cell-tag').title=reviewStatus[i]==='learned'?'学習判定一致':'';cell.setAttribute('aria-label',`${i+1}点目、${PHOTO_POINTS[i].row+1}行 ${PHOTO_POINTS[i].col+1}列、${category==='above'?'26 dB以上':category==='below'?'26 dB未満':'未判定'}を確認`);});showCandidates();updateControls();
  }
  function recordManual(i,value){if(busy)return;const parsed=parsePhotoThreshold(value);if(parsed===null)return;values[i]=String(parsed);reviewStatus[i]='reviewed';reviewNotice='';invalidateEye();updateReview();}
  qa('[data-photo-value]').forEach(button=>button.addEventListener('click',()=>{reviewNotice='';showDetail(Number(button.dataset.photoValue));persistActive();focusDetail();}));
  q('[data-photo-review-mode]').addEventListener('change',event=>{reviewMode=event.target.value;reviewNotice='';const queue=reviewQueue();if(queue.length&&!queue.includes(selected))showDetail(queue[0]);updateReview();persistActive();if(queue.length)focusDetail();});
  q('[data-photo-type-confirm]').addEventListener('change',event=>{if(pair.getState().phase!=='idle')for(const doc of Object.values(eyeDocuments))if(doc)doc.typeConfirmed=event.target.checked;updateControls();});
  q('[data-photo-review-confirm]').addEventListener('change',event=>{
    if(!event.target.checked)invalidateEye();updateControls();
    const apply=q('[data-photo-action="apply"]');
    if(event.target.checked&&!apply.disabled){q('.photo-footer').scrollIntoView({behavior:'instant',block:'center'});apply.focus({preventScroll:true});}
  });
  q('[data-photo-eye]').addEventListener('change',event=>{const oldEye=eye;eye=event.target.value;if(activeDocument){eyeDocuments[oldEye]=null;eyeDocuments[eye]=activeDocument;activeDocument.eye=eye;}q('[data-photo-review-confirm]').checked=false;updateControls();});
  q('[data-photo-descreen]').addEventListener('change',event=>{screenMode=event.target.checked;clearReadings();q('[data-photo-progress-wrap]').hidden=true;});
  qa('[data-photo-select-eye]').forEach(button=>button.addEventListener('click',()=>selectEye(button.dataset.photoSelectEye)));
  function activateDocument(doc,{save=true}={}){
    if(save)persistActive();activeDocument=doc;eye=doc.eye;source=doc.source;sourcePixels=doc.sourcePixels;anchors=doc.anchors;alignment=doc.alignment;gapX=doc.gapX;gapY=doc.gapY;windowSize=doc.windowSize;screenMode=doc.screenMode;values=doc.values;candidates=doc.candidates;reviewStatus=doc.statuses;learnedChecks=doc.learnedChecks??Array(68).fill(null);selected=doc.selected??0;reviewMode=doc.reviewMode||'pending';reviewNotice=doc.reviewNotice||'';autoMessage=doc.autoMessage||'';history=doc.history||[];selectedAnchor=doc.selectedAnchor||(alignment.valid?'all':'top');pointer=null;zoom=1;panMode=false;
    canvas.width=source.width;canvas.height=source.height;q('[data-photo-zoom]').value='1';q('[data-photo-descreen]').checked=screenMode;q('[data-photo-review-mode]').value=reviewMode;q('[data-photo-review]').dataset.open=String(!!doc.reviewOpen);q('[data-photo-review-confirm]').checked=!!doc.reviewConfirmed;
    q('[data-photo-type-confirm]').checked=pair.getState().phase==='idle'?!!doc.typeConfirmed:Object.values(eyeDocuments).every(item=>item?.typeConfirmed);
    q('[data-photo-progress-wrap]').hidden=!['reading','done','cancelled','error'].includes(doc.analysisState);renderProgress();paintThumbnails();updateReview();draw();
  }
  function selectEye(side){if(busy||!eyeDocuments[side])return;persistActive();try{pair.selectEye(side);}catch{return;}activateDocument(eyeDocuments[side],{save:false});error();}
  function clearDisplay(){
    activeDocument=null;source=null;sourcePixels=null;screenMode=true;anchors=emptyAnchors();alignment=createPhotoAlignment(null);selectedAnchor='top';pointer=null;history=[];gapX=1;gapY=1;windowSize='wide';zoom=1;panMode=false;autoMessage='';selected=0;q('[data-photo-zoom]').value='1';q('[data-photo-descreen]').checked=true;q('[data-photo-type-confirm]').checked=false;q('[data-photo-progress-wrap]').hidden=true;clearReadings();draw();
  }
  async function acceptImage(file,fromCamera=false){
    if(!file||busy)return;camera.close();error();persistActive();const state=pair.getState(),paired=state.phase!=='idle',target=paired?state.eye:eye,id=++imageLoadId;preparationController?.abort();const controller=new AbortController();preparationController=controller;busy=true;updateControls();
    try{
      const doc=await decodePhotoDocument(file,{eye:target,signal:controller.signal});if(id!==imageLoadId||controller.signal.aborted)return;
      if(paired){if(pair.getState().phase==='complete')pair.selectEye(target);const next=pair.acceptPhoto(file);eyeDocuments[target]=doc;eye=next.eye;if(next.phase.startsWith('capture-')){clearDisplay();busy=false;updateControls();if(fromCamera)void camera.open();else q('[data-photo-pair]').scrollIntoView({behavior:'instant',block:'start'});return;}}
      else eyeDocuments[target]=doc;
      clearTypeConfirmation();activateDocument(eyeDocuments[eye],{save:false});autoRunning=true;autoMessage='10°の目盛りを探しています…';updateControls();
      const documents=paired?Object.values(eyeDocuments).filter(item=>item&&!item.prepared):[doc];
      const results=await Promise.allSettled(documents.map(async item=>{const fit=await alignPhotoDocument(item,{signal:controller.signal});if(id!==imageLoadId||controller.signal.aborted)return;Object.assign(item,fit,{selectedAnchor:fit.alignment.valid?'all':'top'});if(activeDocument===item)activateDocument(item,{save:false});else updatePairControls();}));
      if(id!==imageLoadId||controller.signal.aborted)return;
      if(results.some(result=>result.status==='rejected'))error('一部の写真を自動で位置合わせできませんでした。各眼の10°目盛りを手で指定できます。');
      activateDocument(eyeDocuments[eye],{save:false});if(paired)q('[data-photo-pair]').scrollIntoView({behavior:'instant',block:'start'});
    }catch(cause){if(id===imageLoadId&&cause?.name!=='AbortError')error(cause?.message||'この画像を開けませんでした。JPEGまたはPNGで選び直してください。');}
    finally{if(id===imageLoadId){busy=false;autoRunning=false;preparationController=null;updateControls();draw();}}
  }
  qa('[data-photo-file]').forEach(el=>el.addEventListener('change',event=>{void acceptImage(event.target.files[0]);el.value='';}));
  async function runAutoAlign(){
    if(busy||!source||cameraOpen)return;error();persistActive();const doc=activeDocument,id=++runId;preparationController?.abort();const controller=new AbortController();preparationController=controller;busy=true;autoRunning=true;autoMessage='軸と4つの目盛りを探しています…';updateControls();
    try{const fit=await alignPhotoDocument(doc,{signal:controller.signal});if(id!==runId||activeDocument!==doc)return;remember();Object.assign(doc,fit);anchors=doc.anchors;gapX=doc.gapX;gapY=doc.gapY;autoMessage=doc.autoMessage;selectedAnchor=doc.alignment.valid?'all':'top';geometryChanged();}
    catch(cause){if(id===runId&&cause?.name!=='AbortError')autoMessage='自動位置合わせを完了できませんでした。10°目盛りを手で指定できます。';}
    finally{if(id===runId){busy=false;autoRunning=false;preparationController=null;updateControls();draw();}}
  }
  function showReview(){if(!alignment.valid)return;q('[data-photo-review]').dataset.open='true';q('[data-photo-review]').hidden=false;paintThumbnails();updateReview();}
  function renderProgress(){
    const doc=activeDocument;if(!doc)return;const state=pair.getState(),docs=state.phase==='idle'?[doc]:Object.values(eyeDocuments).filter(Boolean),running=docs.some(item=>item.analysisState==='reading'),progress=q('[data-photo-progress]');progress.max=100;progress.value=docs.reduce((sum,item)=>sum+(item.percent||0),0)/docs.length;
    q('[data-photo-progress-wrap]').hidden=!docs.some(item=>['reading','done','cancelled','error'].includes(item.analysisState));
    const label=item=>`${item.eye==='right'?'右眼':'左眼'} ${item.analysisState==='done'?'解析完了':item.analysisState==='cancelled'?'中止':item.analysisState==='error'?'未完了':item.progress?.stage==='checking'?'学習した画像判定と照合中':item.progress?.stage==='verifying-number'?'数字全体を再確認中':item.progress?.stage==='verifying-units'?'一の位を切り出して照合中':item.progress?.stage==='recovering-digits'?'数字部分を拡大して再読取り中':item.progress?.stage==='recovering'?'不確かな点を再解析中':item.progress?.stage==='preparing'?'準備中':'読取り中'} ${Math.round(item.percent||0)}%`;
    q('[data-photo-progress-text]').textContent=running?docs.map(label).join(' ／ '):docs.every(item=>item.analysisState==='done')?`解析が完了しました。残っている確認点を順番に確認してください。${docs.some(item=>item.learnedState==='unavailable')?' 学習した画像判定を利用できなかったため、通常の読取り結果を確認対象にしています。':''}`:docs.map(label).join(' ／ ');
  }
  async function runOCR(){
    if(q('[data-photo-action="ocr"]').disabled||busy)return;error();persistActive();const paired=pair.getState().phase!=='idle',documents=paired?[eyeDocuments.right,eyeDocuments.left]:[activeDocument],id=++runId;analysisController?.abort();const controller=new AbortController();analysisController=controller;
    for(const doc of documents){invalidateEye(doc.eye);doc.values=Array(68).fill('');doc.candidates=Array.from({length:68},()=>[]);doc.statuses=Array(68).fill('unread');doc.learnedChecks=Array(68).fill(null);doc.learnedState='pending';doc.learnedModel=null;doc.reviewConfirmed=false;doc.reviewOpen=true;doc.reviewMode='pending';doc.reviewNotice='';doc.selected=0;doc.analysisState='reading';doc.percent=0;doc.failures=[];}
    busy=true;activateDocument(activeDocument,{save:false});q('[data-photo-progress-wrap]').hidden=false;renderProgress();updateControls();
    const results=await Promise.allSettled(documents.map(async doc=>{
      try{
        const result=await analyzePhoto({sourcePixels:doc.sourcePixels,matrix:doc.alignment.matrix,gapX:doc.gapX,gapY:doc.gapY,windowSize:doc.windowSize,screenMode:doc.screenMode,signal:controller.signal,
          onProgress:progress=>{if(id!==runId||eyeDocuments[doc.eye]!==doc)return;doc.progress=progress;const passFraction=((progress.method==='legacy'?1:0)+(progress.position||0)/Math.max(1,progress.passTotal))/2;const percent=progress.stage==='done'?100:progress.stage==='checking'?85+Math.min(68,progress.position||0)/68*8:progress.stage==='recovering-digits'?93+passFraction*4:progress.stage==='verifying-number'?97+passFraction:progress.stage==='verifying-units'?98+passFraction:progress.completed<=136?progress.completed/136*65:65+(progress.completed-136)/Math.max(1,progress.total-136)*20;doc.percent=Math.max(doc.percent,Math.min(100,percent));renderProgress();updatePairControls();},
          onReading:reading=>{if(id!==runId||eyeDocuments[doc.eye]!==doc)return;doc.values[reading.index]=reading.value;doc.candidates[reading.index]=reading.candidates;doc.statuses[reading.index]=reading.status;if(reading.learned)doc.learnedChecks[reading.index]=reading.learned;if(activeDocument===doc)updateReview();else updatePairControls();}
        });
        if(id!==runId||controller.signal.aborted)return;doc.failures=result.failures;doc.learnedChecks=result.learnedChecks;doc.learnedState=result.learnedState;doc.learnedModel=result.learnedModel;if(activeDocument===doc)learnedChecks=doc.learnedChecks;doc.analysisState=result.failures.length?'error':'done';doc.percent=100;doc.selected=pendingFor(doc)[0]??0;return result;
      }catch(cause){if(id===runId)doc.analysisState=cause?.name==='AbortError'?'cancelled':'error';throw cause;}
    }));
    if(id!==runId)return;busy=false;analysisController=null;
    const failed=documents.filter(doc=>doc.analysisState==='error');if(failed.length)error(`${failed.map(doc=>doc.eye==='right'?'右眼':'左眼').join('・')}の解析を一部完了できませんでした。取得済みの判定は残しています。未判定の点を確認するか、もう一度解析してください。`);
    if(results.some(result=>result.status==='rejected')&&!failed.length)error('解析を中止しました。取得済みの判定は確認・修正できます。');
    activateDocument(activeDocument,{save:false});renderProgress();updateControls();
  }
  function stopOCR(message='解析を中止しました。取得済みの判定は確認・修正できます。'){
    ++runId;++imageLoadId;analysisController?.abort();analysisController=null;preparationController?.abort();preparationController=null;busy=false;
    for(const doc of Object.values(eyeDocuments))if(doc?.analysisState==='reading')doc.analysisState='cancelled';
    if(autoRunning){autoMessage='自動位置合わせを中止しました。10°目盛りを手で指定できます。';autoRunning=false;}
    q('[data-photo-progress-text]').textContent=message;updateControls();
  }
  function reset(){stopOCR('');camera.close();pair.reset();eyeDocuments.right=null;eyeDocuments.left=null;clearDisplay();error();updateControls();trainingPanel?.reset();}
  async function applyPhoto(){
    if(q('[data-photo-action="apply"]').disabled)return;persistActive();const parsed=values.map(parsePhotoThreshold);if(parsed.some(value=>value===null))return;
    const result={type:'10-2',eye,values:parsed,count:countPhotoThresholds(parsed),confirmed:true};if(pair.getState().phase==='idle'){onApply?.(result);return;}
    try{const next=pair.getState().phase==='complete'?pair.getState():pair.confirm(result);if(next.payload){if(onApply?.(next.payload)===false)error('両眼の結果を反映できませんでした。確認済みの結果は保持しています。再度反映できます。');updateControls();return;}activateDocument(eyeDocuments[next.eye],{save:false});q('[data-photo-review]').scrollIntoView({behavior:'instant',block:'start'});}
    catch{error('左右の確認状態を確認してください。68点の判定と元画像の照合後に反映できます。');}
  }
  container.addEventListener('click',event=>{
    const action=event.target.closest('[data-photo-action]')?.dataset.photoAction;if(!action)return;
    if(action==='close'){camera.close();stopOCR();onClose?.();}
    else if(action==='camera'&&!busy)void camera.open();
    else if(action==='auto-align')void runAutoAlign();
    else if(action==='cancel-align')stopOCR();
    else if(action==='pan'){panMode=!panMode;updateControls();draw();}
    else if(action==='clear-image'&&!busy){const paired=pair.getState().phase!=='idle';if(paired)pair.removeCurrent();eyeDocuments[eye]=null;clearDisplay();error();updateControls();}
    else if(action==='restart-pair'&&!busy){reset();pair.start();eye='right';updateControls();void camera.open();}
    else if(action==='reset-align'&&source&&!busy){remember();anchors=emptyAnchors();selectedAnchor='top';gapX=gapY=1;autoMessage='上下左右の10°目盛りを順番に指定してください。';geometryChanged();}
    else if(action==='undo-align'&&!busy&&history.length){const previous=history.pop();anchors=previous.anchors;gapX=previous.gapX;gapY=previous.gapY;windowSize=previous.windowSize;if(!allAnchorsSet())selectedAnchor=ANCHORS.find(key=>!anchors[key]);geometryChanged();}
    else if(action==='rotate'&&source&&!busy){const rotated=document.createElement('canvas');rotated.width=source.height;rotated.height=source.width;const c=rotated.getContext('2d');c.translate(rotated.width,0);c.rotate(Math.PI/2);c.drawImage(source,0,0);source=rotated;sourcePixels=source.getContext('2d').getImageData(0,0,source.width,source.height);canvas.width=source.width;canvas.height=source.height;anchors=emptyAnchors();history=[];selectedAnchor='top';gapX=gapY=1;geometryChanged();void runAutoAlign();}
    else if(action==='manual'&&!busy&&alignment.valid&&q('[data-photo-type-confirm]').checked){showReview();q('[data-photo-review]').scrollIntoView({behavior:'smooth',block:'start'});}
    else if(action==='ocr')void runOCR();
    else if(action==='next-review')confirmAndNext();
    else if(action==='previous-review')moveReview(-1);
    else if(action==='first-remaining'){let queue=unconfirmedQueue();if(!queue.length){reviewMode='pending';q('[data-photo-review-mode]').value=reviewMode;queue=unconfirmedQueue();}if(queue.length){reviewNotice='';showDetail(queue[0]);persistActive();focusDetail();}}
    else if(action==='classify-below')confirmAndNext('<26');
    else if(action==='classify-above')confirmAndNext('>=26');
    else if(action==='cancel')stopOCR();
    else if(action==='apply')void applyPhoto();
  });
  container.closest('dialog')?.addEventListener('cancel',()=>{camera.close();stopOCR();});
  container.closest('dialog')?.addEventListener('close',()=>reset());
  const resizeObserver=typeof ResizeObserver==='function'?new ResizeObserver(()=>draw()):null;resizeObserver?.observe(stage);
  updateControls();
  return {open(options={}){reset();if(options.paired){pair.start();eye='right';}else eye=options.eye==='left'?'left':'right';updateControls();if(options.camera)void camera.open();},reset};
}
