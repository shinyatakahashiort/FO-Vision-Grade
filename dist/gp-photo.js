import {detectGpCalibration,createGpCalibration,gpPoint,gpDirectionAngles,analyseGpImage} from './gp-photo-engine.js?v=27';
import {prepareGpTrainingImages,redactGpTrainingImage,createGpTrainingArchive} from './gp-photo-training.js?v=31';
import {gpTrainingRevisionKey} from './gp-photo-provenance.js?v=27';
import {createGpTraceEditor,hasGpTraceWork} from './gp-trace-editor.js?v=31';
import {createEmptyGpTraces,measureGpTraces} from './gp-trace-geometry.js?v=31';
import {GP_SCOTOMA_DEPTH_OPTIONS,gpScotomaDepthOption} from './gp-scotoma-depth.js?v=27';
import {gpScotomaCandidateStatus,gpSelectedScotomaIntervals,applyGpScotomaCandidateDepths} from './gp-scotoma-candidates.js?v=27';
import {roundGpNetAngle,GP_ANGLE_ROUNDING_RULE} from './gp-angle-rounding.js?v=31';

const EYES=['right','left'];
const SIDES={right:'右眼',left:'左眼'};
const HANDLES={up:'上30°',right:'右30°',down:'下30°',left:'左30°'};
const KINDS={central:{name:'Ⅰ／2',color:'#b63244'},peripheral:{name:'Ⅰ／4',color:'#315da8'}};
const DIRECTIONS=['上','内上','内','内下','下','外下','外','外上'];
const fmt=value=>Number.isFinite(value)?String(Number(value.toFixed(4))):'—';
const asNumber=input=>input.value.trim()===''?null:input.validity.valid?Number(input.value):NaN;
const pause=()=>new Promise(resolve=>requestAnimationFrame(()=>setTimeout(resolve,0)));
const bounded=(v,min,max)=>Math.max(min,Math.min(max,v));

// Invalidating numeric measurements must retain the explicitly reviewed findings.
export function invalidateGpTraceCalculation(entry){if(!entry)return;entry.traceAppliedRevision=null;entry.traceMeasurement=null;}
export function isGpTraceResultCurrent(entry){return Boolean(entry?.traceUsing&&entry.traceMeasurement&&entry.traceAppliedRevision===entry.traceData?.revision&&!entry.traceDraftPending);}
export function canUseGpAutomaticReading(entry){return !['central','peripheral'].some(kind=>entry?.traceData?.[kind]?.central10Absent||entry?.traceData?.[kind]?.absent);}

function rowValid(row){return ['central','peripheral'].every(kind=>{const outer=row?.[kind]?.outer,deduct=row?.[kind]?.deduct;return Number.isFinite(outer)&&outer>=0&&outer<=100&&Number.isFinite(deduct)&&deduct>=0&&deduct<=outer;});}
function rawRowNet(row,kind){const outer=row?.[kind]?.outer,deduct=row?.[kind]?.deduct;return Number.isFinite(outer)&&outer>=0&&outer<=100&&Number.isFinite(deduct)&&deduct>=0&&deduct<=outer?Number((outer-deduct).toFixed(4)):null;}
function rowNet(row,kind){return roundGpNetAngle(row?.[kind]?.outer,row?.[kind]?.deduct);}
function rowTotalsValid(rows){return ['central','peripheral'].every(kind=>[rawRowNet,rowNet].every(net=>Number(rows.reduce((sum,row)=>sum+net(row,kind),0).toFixed(4))<=720));}

/** Eligibility for an explicit, active-eye review; never fills missing measurements. */
export function canConfirmGpPhotoReview(entry,{busy=false,groupId}={}){
  if(busy||!entry?.aligned||entry.traceDraftPending||entry.scotomaDeductionsStale||!Array.isArray(entry.rows)||entry.rows.length!==8)return false;
  if(groupId!==undefined&&entry.groupId!==groupId)return false;
  for(let i=0;i<8;i++)if(!rowValid(entry.rows[i]))return false;
  if(entry.traceUsing&&(!isGpTraceResultCurrent(entry)||!['central','peripheral','scotomas'].every(kind=>entry.traceData?.[kind]?.reviewed===true)))return false;
  return rowTotalsValid(entry.rows);
}

export function setGpPhotoReviewConfirmed(entry,confirmed,options={}){
  if(!entry||!(entry.reviewed instanceof Set)||typeof confirmed!=='boolean'||options.busy||confirmed&&!canConfirmGpPhotoReview(entry,options))return false;
  entry.confirmed=confirmed;
  if(confirmed){entry.reviewed.clear();for(let i=0;i<8;i++)entry.reviewed.add(i);}
  return true;
}


/** Browser-local GP photograph measurement with explicit, reviewed training-file export. */
export function initGPPhoto({mount,onApply}){
  if(!mount||typeof onApply!=='function')throw new Error('GP写真の表示先と反映処理が必要です。');
  const entries={right:null,left:null};
  let queue=[],queueIndex=0,current=null,session=0,selectedHandle='up',selectedDirection=0,zoom=1,dragging=false,panGesture=null,panMode=false,colourTarget=null,opener=null,previousOverflow='',busy=false,captureSequence=0;
  let groupSequence=1;try{groupSequence=Math.max(1,Math.min(999999,Number.parseInt(localStorage.getItem('fo-gp-anonymous-sequence'),10)||1));}catch{}
  let groupId=`gp-${String(groupSequence).padStart(6,'0')}`;
  let collectionId;try{collectionId=localStorage.getItem('fo-gp-anonymous-collection');}catch{}
  if(!/^gpcol-[a-f0-9]{16}$/.test(collectionId||'')){const bytes=new Uint8Array(8);if(globalThis.crypto?.getRandomValues)crypto.getRandomValues(bytes);else for(let i=0;i<bytes.length;i++)bytes[i]=Math.floor(Math.random()*256);collectionId='gpcol-'+[...bytes].map(v=>v.toString(16).padStart(2,'0')).join('');try{localStorage.setItem('fo-gp-anonymous-collection',collectionId);}catch{}}
  const training={prepared:null,key:null,url:null,file:null,controller:null,serial:0};
  const loadVersion={right:0,left:0};
  mount.classList.add('gpp-launch');
  mount.innerHTML=`<div class="gpp-launch-head"><div><span class="gpp-kicker">GP TRACE</span><h3>写真をなぞってGPを入力</h3></div><span class="gpp-badge">作画ガイド v31</span></div>
    <p class="gpp-lead">写真の上で赤いⅠ／2・青いⅠ／4・暗点を囲むと、8方向の角度を計算できます。右眼・左眼を続けて作画できます。</p>
    <div class="gpp-eye-picks">${EYES.map(eye=>`<section class="gpp-pick" data-gpp-pick="${eye}" aria-label="${SIDES[eye]}のGP写真"><div class="gpp-pick-title"><strong>${SIDES[eye]}</strong><span data-gpp-pick-status="${eye}">写真なし</span></div><canvas width="240" height="160" data-gpp-preview="${eye}" aria-label="${SIDES[eye]}の選択写真" hidden></canvas><div class="gpp-pick-actions"><label class="gpp-button">写真を選ぶ<input class="gpp-file" type="file" accept="image/*" data-gpp-file="${eye}" aria-label="${SIDES[eye]}のGP写真を選ぶ"></label><label class="gpp-button">撮影する<input class="gpp-file" type="file" accept="image/*" capture="environment" data-gpp-file="${eye}" aria-label="${SIDES[eye]}のGPを撮影する"></label></div><button type="button" class="gpp-text-button" data-gpp-remove="${eye}" hidden>この写真を外す</button></section>`).join('')}</div>
    <p class="gpp-note">中心と上下左右の30°の円が写るように撮影してください。写真はこの端末内で処理します。</p>
    <div class="gpp-launch-actions"><button type="button" class="gpp-button gpp-primary" data-gpp-start disabled>写真から作画を始める</button><span data-gpp-launch-status role="status"></span></div><p class="gpp-error" data-gpp-launch-error role="alert" hidden></p>
    <details class="gpp-training" data-gppt-panel><summary>確認済みの作画データを保存</summary><p>修正した角度・確認済みトレース・写真をZIPにまとめます。この操作だけでモデルが学習することはありません。外部への自動送信は行いません。</p>
      <div class="gpp-training-group"><label>これから取り込む写真の匿名番号<select data-gppt-group aria-label="GP学習用の匿名番号"></select></label><button type="button" class="gpp-button" data-gppt-new-group>別の人の番号にする</button></div><p class="gpp-note">同じ人の右眼・左眼・撮り直しは、取り込む前に同じ番号を選びます。すでにある写真の番号は変わりません。現在の番号と一致する確認済み写真だけ保存します。氏名や患者番号の入力は不要です。別の人の等級計算を始める前には、「全入力をクリア」で前の人の検査値も消去してください。</p>
      <div class="gpp-training-eyes">${EYES.map(eye=>`<label class="gpp-check"><input type="checkbox" data-gppt-eye="${eye}" disabled>${SIDES[eye]} <span data-gppt-eye-state="${eye}">未確認</span></label>`).join('')}</div>
      <button type="button" class="gpp-button" data-gppt-preview-button disabled>保存する画像を確認する</button><p data-gppt-status role="status"></p><div data-gppt-previews></div>
      <label class="gpp-check"><input type="checkbox" data-gppt-privacy disabled>保存する画像をすべて見て、氏名・患者番号・日付などの識別情報が写っていないことを確認しました。</label>
      <button type="button" class="gpp-button gpp-primary" data-gppt-create disabled>確認済みデータのZIPを作る</button><div class="gpp-training-download" data-gppt-ready hidden><a class="gpp-button gpp-primary" data-gppt-download download>ZIPを端末に保存</a><button type="button" class="gpp-button" data-gppt-share hidden>共有・ファイルに保存</button><p>保存したZIPを、このチャットに添付して学習用データとしてお渡しください。</p></div>
    </details>`;

  const dialog=document.createElement('dialog');
  dialog.className='gpp-dialog';dialog.setAttribute('aria-labelledby','gpp-title');
  dialog.innerHTML=`<div class="gpp-modal-head"><div><span class="gpp-kicker" data-gpp-step>GP写真の確認</span><h2 id="gpp-title">写真の読取り</h2></div><button type="button" class="gpp-button gpp-close" data-gpp-close aria-label="GP写真の確認を閉じる">閉じる</button></div>
    <nav class="gpp-workflow-nav" aria-label="GP作画の手順">
      <button type="button" data-gpp-flow="align"><span>1</span><strong>30°を合わせる</strong><small data-gpp-flow-status="align">位置合わせ</small></button>
      <button type="button" data-gpp-flow="draw" disabled><span>2</span><strong>線を描く</strong><small data-gpp-flow-status="draw">赤・青・暗点</small></button>
      <button type="button" data-gpp-flow="review" disabled><span>3</span><strong>角度を確認</strong><small data-gpp-flow-status="review">8方向を反映</small></button>
    </nav><div class="gpp-modal-content"><p class="gpp-intro" data-gpp-workflow-help>水色の4点を写真の上下左右の30°に合わせ、作画へ進んでください。</p>
    <p class="gpp-progress" data-gpp-progress role="status" aria-live="polite"></p><p class="gpp-error" data-gpp-error role="alert" hidden></p>
    <section class="gpp-calibration" aria-labelledby="gpp-align-title"><h3 id="gpp-align-title" data-gpp-workflow-title>30°の目盛りを合わせる</h3>
      <div class="gpp-align-layout"><div class="gpp-image-column"><div class="gpp-image-tools"><span data-gpp-image-label></span><button type="button" class="gpp-button" data-gpp-open-trace hidden>作画へ戻る</button><button type="button" class="gpp-button" data-gpp-pan aria-pressed="false">画像を動かす</button><div class="gpp-zoom-control" role="group" aria-label="写真の拡大縮小"><button type="button" class="gpp-button" data-gpp-zoom-out aria-label="写真を縮小">−</button><label><span class="gpp-visually-hidden">表示倍率</span><select data-gpp-zoom aria-label="GP写真の表示倍率"><option value="1">100%</option><option value="1.5">150%</option><option value="2">200%</option><option value="3">300%</option><option value="4">400%</option></select></label><button type="button" class="gpp-button" data-gpp-zoom-in aria-label="写真を拡大">＋</button><button type="button" class="gpp-text-button" data-gpp-zoom-fit>全体表示</button></div></div><div class="gpt-toolbar-host" data-gpp-trace-toolbar hidden></div><div class="gpp-stage"><canvas data-gpp-canvas tabindex="0" aria-label="GP写真。水色の4点で30度を合わせ、確認後に輪郭を描きます"></canvas></div><p class="gpp-caption" data-gpp-canvas-caption>水色の丸：上下左右の30°。拡大して目盛りに合わせてください。</p><div data-gpp-trace-mount hidden></div></div>
      <div class="gpp-controls"><p data-gpp-align-status class="gpp-align-status"></p><p class="gpp-note">合わせる位置を選び、写真の同じ30°の目盛りを押してください。丸い点を直接動かすこともできます。</p><div class="gpp-anchor-grid">${Object.entries(HANDLES).map(([key,label])=>`<button type="button" class="gpp-button gpp-anchor gpp-anchor-${key}" data-gpp-handle="${key}" aria-pressed="${key==='up'}">${label}</button>`).join('')}<span>30°</span></div><p class="gpp-nudge-label"><strong data-gpp-selected-handle>上30°</strong>を1pxずつ調整</p><div class="gpp-nudges"><button type="button" class="gpp-button" data-gpp-nudge="0,-1">上へ</button><button type="button" class="gpp-button" data-gpp-nudge="-1,0">左へ</button><button type="button" class="gpp-button" data-gpp-nudge="1,0">右へ</button><button type="button" class="gpp-button" data-gpp-nudge="0,1">下へ</button></div><button type="button" class="gpp-button" data-gpp-auto-align>目盛りを自動で合わせ直す</button><p class="gpp-note gpp-alignment-note">中心と4つの30°が合っていることを確認してから進みます。</p><button type="button" class="gpp-button gpp-primary" data-gpp-align-confirm>この30°で作画を始める</button></div></div>
      <details class="gpp-colour-panel gpp-auto-options" data-gpp-auto-options><summary>補助機能：自動読取りを使う</summary><p>必要な場合だけ赤線・青線・暗点の候補を読み取れます。候補は原図と照合してください。作画した輪郭は保持します。</p><button type="button" class="gpp-button" data-gpp-read>自動読取りの候補を出す</button><p class="gpp-note">線の色を指定する場合は、黒い目盛りと重ならない、はっきりした所を選んでください。</p><div class="gpp-colour-controls">${['central','peripheral'].map(kind=>`<div><button type="button" class="gpp-button gpp-${kind}" data-gpp-colour="${kind}">${kind==='central'?'赤いⅠ／2':'青いⅠ／4'}の線を指定</button><span data-gpp-colour-status="${kind}">自動</span><button type="button" class="gpp-text-button" data-gpp-colour-clear="${kind}" hidden>指定を外す</button></div>`).join('')}</div><p class="gpp-note" data-gpp-colour-instruction>指定したい色のボタンを押してから、写真の線を1点押してください。</p><button type="button" class="gpp-button gpp-primary" data-gpp-colour-read>指定した色で読み取り直す</button></details>
    </section>
    <section class="gpp-review" data-gpp-review hidden aria-labelledby="gpp-review-title"><div class="gpp-review-head"><div><h3 id="gpp-review-title">計算した8方向の角度を確認</h3><p class="gpp-note">${GP_ANGLE_ROUNDING_RULE} 外側・差引き区間の小数は計算過程として残します。原図と照合してください。</p></div><div class="gpp-review-actions"><span class="gpp-review-count" data-gpp-review-count></span><button type="button" class="gpp-button" data-gpp-edit-trace>作画へ戻って修正</button></div></div>
      <div class="gpp-dark-box"><strong data-gpp-dark-title>作画した暗点の差引き</strong><p data-gpp-dark-summary></p><p class="gpp-note" data-gpp-auto-depth-help>Ⅰ／2以上：Ⅰ／2では見えず、Ⅰ／4では見える暗点。赤から差し引きます。<br>Ⅰ／4以上：Ⅰ／4でも見えない暗点。赤・青の両方から差し引きます。黒い塗りの濃さから深さは判定しません。</p><div class="gpp-dark-depths" data-gpp-dark-depths></div><p class="gpp-note" data-gpp-dark-depth-status role="status"></p><button type="button" class="gpp-button gpp-primary" data-gpp-use-dark>選んだ深さで差引き欄を更新</button><button type="button" class="gpp-button" data-gpp-clear-dark>差引き欄をすべて0にする</button></div>
      <p class="gpp-warnings" data-gpp-warnings hidden></p>
      <div class="gpp-confirm-all-panel"><div><strong>8方向をまとめて確認</strong><p data-gpp-confirm-all-status>原図と全8方向の角度・暗点の差引き・島状視野の扱いを照合したら、まとめて確認できます。</p></div><button type="button" class="gpp-button gpp-primary" data-gpp-confirm-all disabled>すべて確認した</button></div>
      <div class="gpp-direction-list" data-gpp-directions></div>
    </section>
    <section class="gpp-finish" data-gpp-finish hidden><h3 data-gpp-finish-title>確認した値を反映する</h3><p data-gpp-finish-status aria-live="polite"></p><div class="gpp-sums"><span>赤 Ⅰ／2の総和 <strong data-gpp-sum="central">—</strong>°</span><span>青 Ⅰ／4の総和 <strong data-gpp-sum="peripheral">—</strong>°</span></div><label class="gpp-check"><input type="checkbox" data-gpp-final-confirm>写真の左右眼・全8方向の赤と青の角度・暗点の差引きと島状視野の扱いを確認しました。</label><p class="gpp-note">赤・青の輪郭が中心の視野と連続していることも確認してください。未検出の箇所は、原図を確認して入力します。</p><button type="button" class="gpp-button gpp-primary gpp-apply" data-gpp-apply disabled>確認した値を反映</button><button type="button" class="gpp-text-button" data-gpp-training-open disabled>確認を閉じて作画データの保存へ</button></section></div>`;
  document.body.append(dialog);
  const q=selector=>dialog.querySelector(selector);
  const qs=selector=>[...dialog.querySelectorAll(selector)];
  const mq=selector=>mount.querySelector(selector);
  const canvas=q('[data-gpp-canvas]'),ctx=canvas.getContext('2d');
  const launchError=mq('[data-gpp-launch-error]');
  const error=q('[data-gpp-error]');
  const clonePoints=points=>Object.fromEntries(Object.entries(points).map(([k,v])=>[k,{x:v.x,y:v.y}]));
  const traceEditor=createGpTraceEditor({mount:q('[data-gpp-trace-mount]'),toolbarMount:q('[data-gpp-trace-toolbar]'),canvas,getEntry:active,redraw:draw,
    onModeChange(editing){dragging=false;panGesture=null;for(const control of qs('[data-gpp-handle],[data-gpp-nudge],[data-gpp-auto-align]'))control.disabled=busy||editing;colourTarget=null;panMode=true;for(const button of qs('[data-gpp-colour]'))button.setAttribute('aria-pressed','false');canvas.style.touchAction=editing?'none':'pan-x pan-y';canvas.style.cursor=editing?'crosshair':'grab';q('[data-gpp-pan]').setAttribute('aria-pressed','true');q('[data-gpp-pan]').textContent=editing?'描画をやめて目盛り調整':'目盛りの位置を調整';dialog.classList.toggle('gpt-drawing',editing);},
    onChange(reason){const entry=active();if(!entry)return;invalidateTraining();entry.traceMeasurement=null;entry.rows=null;entry.reviewed.clear();entry.confirmed=false;entry.applied=false;q('[data-gpp-final-confirm]').checked=false;q('[data-gpp-review]').hidden=true;q('[data-gpp-finish]').hidden=true;message('');updateTrainingAvailability();updateWorkflowStatus();},
    onApply(data){const entry=active();if(!entry?.aligned)throw new Error('「30°を合わせる」で位置を確認してから作画へ進んでください。');const measured=measureGpTraces(data,{points:entry.points,eye:current,width:entry.source.width,height:entry.source.height});invalidateTraining();entry.rows=measured.rows;entry.scotomaDeductionsApplied=false;entry.scotomaAutoUpdate=false;entry.scotomaDeductionsStale=false;entry.traceMeasurement=measured;entry.traceAppliedRevision=data.revision;entry.traceUsing=true;entry.reviewed.clear();entry.confirmed=false;entry.applied=false;q('[data-gpp-final-confirm]').checked=false;renderRows();refreshReview();setWorkflow('review');draw();message('トレースから8方向の角度と差引き区間を計算しました。下の各方向を原図と確認してください。');q('[data-gpp-review]').scrollIntoView({block:'start',behavior:'instant'});},
    onUseAuto(){return useAutomaticReading();}
  });
  q('[data-gpp-open-trace]').addEventListener('click',()=>startTrace());
  q('[data-gpp-edit-trace]').addEventListener('click',()=>startTrace());
  function updateWorkflowStatus(){
    const entry=active();if(!entry)return;
    const step=entry.workStep||'align',layers=['central','peripheral','scotomas'],done=layers.filter(layer=>entry.traceData?.[layer]?.reviewed).length;
    for(const button of qs('[data-gpp-flow]')){const target=button.dataset.gppFlow;button.setAttribute('aria-current',target===step?'step':'false');button.disabled=busy||(target==='draw'&&!entry.aligned)||(target==='review'&&!entry.rows);}
    q('[data-gpp-flow-status="align"]').textContent=entry.aligned?'確認済み':'位置合わせ';
    q('[data-gpp-flow-status="draw"]').textContent=done===3?'3種類の確認済み':`確認済み ${done} / 3`;
    q('[data-gpp-flow-status="review"]').textContent=entry.confirmed?'確認済み':entry.rows?`${entry.reviewed.size} / 8方向`:'8方向を反映';
    q('[data-gpp-open-trace]').disabled=busy||!entry.aligned;
    q('[data-gpp-align-confirm]').disabled=busy;
    q('[data-gpp-read]').disabled=busy||!entry.aligned;
    q('[data-gpp-colour-read]').disabled=busy||!entry.aligned;
  }
  function setWorkflow(step){
    const entry=active();if(!entry)return;
    if(step==='draw'&&!entry.aligned)step='align';
    if(step==='review'&&!entry.rows)step=entry.aligned?'draw':'align';
    entry.workStep=step;dialog.dataset.gppWorkflow=step;
    if(step!=='draw'&&traceEditor.isEditing())traceEditor.stopEditing();
    q('.gpp-controls').hidden=step!=='align';q('[data-gpp-trace-mount]').hidden=step!=='draw';
    q('[data-gpp-trace-toolbar]').hidden=step!=='draw';
    q('[data-gpp-open-trace]').hidden=step!=='review';
    q('[data-gpp-review]').hidden=step!=='review'||!entry.rows;q('[data-gpp-finish]').hidden=step!=='review'||!entry.rows;
    q('[data-gpp-workflow-title]').textContent=step==='align'?'30°の目盛りを合わせる':step==='draw'?'写真の上で赤・青・暗点を描く':entry.traceUsing?'原図と計算した角度を照合':'自動読取りの候補を原図と照合';
    q('[data-gpp-workflow-help]').textContent=step==='align'?'水色の4点を写真の上下左右の30°に合わせ、作画へ進んでください。':step==='draw'?'赤線・青線・暗点の順に囲みます。写真を押して点を置くか、指やペンでなぞってください。':entry.traceUsing?'描いた輪郭から計算した8方向の角度を確認します。線を直すときは「作画へ戻る」を押してください。':'自動読取りの候補を8方向で照合します。必要な角度や暗点を修正するか、作画へ戻って囲んでください。';
    q('[data-gpp-canvas-caption]').textContent=step==='align'?'水色の丸：上下左右の30°。拡大して目盛りに合わせてください。':'赤：Ⅰ／2　青：Ⅰ／4　橙：暗点。画像を動かすときは移動の操作に切り替えます。';
    q('[data-gpp-align-confirm]').textContent=hasGpTraceWork(entry.traceData,entry.traceDraftPending)?'30°を確認して作画へ戻る':'この30°で作画を始める';
    q('[data-gpp-pan]').hidden=step==='draw';
    updateWorkflowStatus();
  }
  function startTrace({resume=false}={}){
    const entry=active();if(!entry||busy)return;
    if(!entry.aligned){setWorkflow('align');message('先に30°の位置を確認してから作画へ進んでください。',true);return;}
    if(!entry.traceUsing){invalidateTraining();invalidateGpTraceCalculation(entry);entry.rows=null;entry.reviewed.clear();entry.confirmed=false;entry.applied=false;q('[data-gpp-final-confirm]').checked=false;}
    entry.traceUsing=true;setPanMode(true);setWorkflow('draw');traceEditor.open({start:true});draw();
    message('');
    q('.gpp-image-column').scrollIntoView({block:'start',behavior:'instant'});
  }
  function useAutomaticReading(){
    const entry=active();if(!entry||busy)return false;
    if(!entry.aligned){setWorkflow('align');message('先に30°の位置を確認してください。',true);return false;}
    if(entry.traceDraftPending){traceEditor.notify('描きかけの輪郭を閉じるか、取り消してから切り替えてください。',true);return false;}
    if(!canUseGpAutomaticReading(entry)){const text='視野なし・中心10°以内に視野なしの所見を保持しています。作画から計算し直してください。';message(text,true);traceEditor.notify(text,true);return false;}
    traceEditor.stopEditing();invalidateTraining();entry.traceUsing=false;invalidateGpTraceCalculation(entry);
    entry.analysis=null;entry.rows=null;entry.confirmed=false;entry.applied=false;entry.reviewed.clear();entry.scotomaDepths={};entry.scotomaDeductionsApplied=false;entry.scotomaAutoUpdate=false;entry.scotomaDeductionsStale=false;q('[data-gpp-final-confirm]').checked=false;
    setWorkflow('draw');q('[data-gpp-auto-options]').open=true;readImage();return true;
  }
  for(const button of qs('[data-gpp-flow]'))button.addEventListener('click',()=>{const entry=active();if(!entry||busy)return;const step=button.dataset.gppFlow;if(step==='draw'){startTrace();return;}if(step==='review'&&!entry.rows)return;setWorkflow(step);setPanMode(step!=='align');draw();q('.gpp-modal-content').scrollTo({top:0,behavior:'instant'});});
  function traceCurrent(entry){return isGpTraceResultCurrent(entry);}
  function traceStale(entry){return Boolean(hasGpTraceWork(entry?.traceData,entry?.traceDraftPending)&&(!traceCurrent(entry)||!['central','peripheral','scotomas'].every(kind=>entry.traceData[kind].reviewed)));}
  function directionsFor(entry){return traceCurrent(entry)?entry.traceMeasurement.directions:entry.analysis?.directions||gpDirectionAngles(current).map((angle,index)=>({angle,index,central:{status:'missing'},peripheral:{status:'missing'},scotomas:[]}));}
  function message(text,isError=false){error.hidden=!isError;error.textContent=isError?text:'';q('[data-gpp-progress]').textContent=isError?'':text;}
  function updateLaunch(){
    let count=0;
    for(const eye of EYES){const entry=entries[eye],matches=entry?.groupId===groupId;if(matches)count++;mq(`[data-gpp-pick-status="${eye}"]`).textContent=entry?(!matches?`別番号（匿名 ${Number(entry.groupId.slice(3))}）：対象外`:entry.applied?'反映済み':'写真の準備完了'):'写真なし';mq(`[data-gpp-remove="${eye}"]`).hidden=!entry;mq(`[data-gpp-preview="${eye}"]`).hidden=!entry;}
    mq('[data-gpp-start]').disabled=count===0;mq('[data-gpp-start]').textContent=count===2?'右眼・左眼を順番に作画する':'写真から作画を始める';
    mq('[data-gpp-launch-status]').textContent=count===2?'右眼の確認後に左眼の作画へ進みます。':count===1?'1眼分から作画できます。':'';
    updateTrainingAvailability();
  }
  async function loadPhoto(file,eye){
    if(!file)return;const version=++loadVersion[eye],selectedGroupId=groupId;launchError.hidden=true;
    if(file.size>30*1024*1024){launchError.textContent='写真が大きすぎます。30MB以下の画像を選んでください。';launchError.hidden=false;return;}
    mq(`[data-gpp-pick-status="${eye}"]`).textContent='写真を準備中…';
    let url;
    try{
      url=URL.createObjectURL(file);const img=new Image();img.decoding='async';
      await new Promise((resolve,reject)=>{img.onload=resolve;img.onerror=reject;img.src=url;});
      if(version!==loadVersion[eye])return;
      if(!img.naturalWidth||!img.naturalHeight)throw new Error('empty');
      const scale=Math.min(1,1600/Math.max(img.naturalWidth,img.naturalHeight));
      const source=document.createElement('canvas');source.width=Math.max(1,Math.round(img.naturalWidth*scale));source.height=Math.max(1,Math.round(img.naturalHeight*scale));
      const sourceCtx=source.getContext('2d',{willReadFrequently:true});sourceCtx.drawImage(img,0,0,source.width,source.height);
      const pixels=sourceCtx.getImageData(0,0,source.width,source.height);
      invalidateTraining();entries[eye]={source,pixels,points:null,initialPoints:null,analysis:null,rows:null,scotomaDepths:{},scotomaDeductionsApplied:false,scotomaAutoUpdate:false,scotomaDeductionsStale:false,reviewed:new Set(),aligned:false,confirmed:false,applied:false,colourSamples:{central:[],peripheral:[]},traceData:createEmptyGpTraces(),traceAppliedRevision:null,traceDraftPending:false,traceMeasurement:null,traceUsing:true,workStep:'align',groupId:selectedGroupId,chartId:`gp_${eye}_${Date.now().toString(36)}_${++captureSequence}`};
      const thumb=mq(`[data-gpp-preview="${eye}"]`),tctx=thumb.getContext('2d');tctx.fillStyle='#f0f4f7';tctx.fillRect(0,0,thumb.width,thumb.height);
      const ratio=Math.min(thumb.width/source.width,thumb.height/source.height);tctx.drawImage(source,(thumb.width-source.width*ratio)/2,(thumb.height-source.height*ratio)/2,source.width*ratio,source.height*ratio);
      updateLaunch();
    }catch{if(version===loadVersion[eye]){launchError.textContent='写真を開けませんでした。JPEG・PNGなどの画像を選び直してください。';launchError.hidden=false;updateLaunch();}}
    finally{if(url)URL.revokeObjectURL(url);}
  }
  for(const input of mount.querySelectorAll('[data-gpp-file]'))input.addEventListener('change',()=>{loadPhoto(input.files?.[0],input.dataset.gppFile);input.value='';});
  for(const button of mount.querySelectorAll('[data-gpp-remove]'))button.addEventListener('click',()=>{const eye=button.dataset.gppRemove;loadVersion[eye]++;entries[eye]=null;invalidateTraining();updateLaunch();});
  function finishSession(){traceEditor.stopEditing();session++;busy=false;current=null;queue=[];document.body.style.overflow=previousOverflow;if(dialog.open)dialog.close();opener?.focus?.();}
  q('[data-gpp-close]').addEventListener('click',finishSession);
  dialog.addEventListener('cancel',event=>{event.preventDefault();finishSession();});
  dialog.addEventListener('click',event=>{if(event.target===dialog){const r=dialog.getBoundingClientRect();if(event.clientX<r.left||event.clientX>r.right||event.clientY<r.top||event.clientY>r.bottom)finishSession();}});
  mq('[data-gpp-start]').addEventListener('click',()=>{queue=EYES.filter(eye=>entries[eye]?.groupId===groupId);if(!queue.length)return;queueIndex=0;opener=document.activeElement;previousOverflow=document.body.style.overflow;document.body.style.overflow='hidden';dialog.showModal();openEye(queue[0]);});
  function active(){return current?entries[current]:null;}
  function fallbackPoints(entry){const {width,height}=entry.source,cx=width/2,cy=height/2,r=Math.min(width,height)*.22;return {up:{x:cx,y:cy-r},right:{x:cx+r,y:cy},down:{x:cx,y:cy+r},left:{x:cx-r,y:cy}};}
  function setPanMode(value){traceEditor.stopEditing();panMode=value;dragging=false;colourTarget=null;for(const button of qs('[data-gpp-colour]'))button.setAttribute('aria-pressed','false');q('[data-gpp-pan]').setAttribute('aria-pressed',String(panMode));q('[data-gpp-pan]').textContent=panMode?'目盛りの位置を調整':'画像を見る・スクロール';canvas.style.touchAction=panMode?'pan-x pan-y':'none';canvas.style.cursor=panMode?'grab':'crosshair';}
  function selectHandle(handle){selectedHandle=handle;setPanMode(false);for(const el of qs('[data-gpp-handle]'))el.setAttribute('aria-pressed',String(el.dataset.gppHandle===handle));q('[data-gpp-selected-handle]').textContent=HANDLES[handle];draw();}
  async function openEye(eye){
    traceEditor.stopEditing();current=eye;const token=++session;const entry=active();busy=false;setBusy(false);zoom=1;setPanMode(false);q('[data-gpp-zoom]').value='1';q('[data-gpp-zoom-out]').disabled=true;q('[data-gpp-zoom-in]').disabled=false;q('[data-gpp-auto-options]').open=false;selectedDirection=0;
    q('#gpp-title').textContent=`${SIDES[eye]}のGP写真`;q('[data-gpp-step]').textContent=queue.length===2?`両眼の作画 ${queueIndex+1} / 2`:'GP写真の作画';q('[data-gpp-image-label]').textContent=SIDES[eye];
    canvas.width=entry.source.width;canvas.height=entry.source.height;q('[data-gpp-review]').hidden=true;q('[data-gpp-finish]').hidden=true;q('[data-gpp-final-confirm]').checked=false;
    q('.gpp-modal-content').scrollTop=0;selectHandle('up');message('30°の目盛りの位置を準備しています…');await pause();if(token!==session)return;
    if(!entry.points){detectAlignment(entry);}else{q('[data-gpp-align-status]').textContent='前回合わせた30°の位置です。目盛りとの一致を確認してください。';}
    setPanMode(entry.aligned);updateColourStatus();
    traceEditor.refresh();
    if(entry.rows&&(entry.analysis||traceCurrent(entry))){renderRows();q('[data-gpp-final-confirm]').checked=entry.confirmed;refreshReview();setWorkflow(entry.aligned?'review':'align');draw();message('前回の確認内容を保持しています。作画へ戻って修正できます。');}
    else if(entry.aligned){startTrace({resume:true});}
    else{setWorkflow('align');draw();message('');}
  }
  function detectAlignment(entry){
    let detection;try{detection=detectGpCalibration(entry.pixels);}catch{detection=null;}
    entry.points=detection?.points?clonePoints(detection.points):fallbackPoints(entry);entry.aligned=false;entry.confirmed=false;
    if(!entry.initialPoints&&detection?.points)entry.initialPoints=clonePoints(detection.points);
    q('[data-gpp-final-confirm]').checked=false;
    q('[data-gpp-align-status]').textContent=detection?.status==='suggested'?'30°の位置を推定しました。水色の丸が目盛りに合っているか確認してください。':'30°の位置を自動で確定できませんでした。上下左右の4点を写真の30°に合わせてください。';
    draw();
  }
  function invalidateGeometry(){const entry=active();if(!entry)return;invalidateTraining();entry.traceAppliedRevision=null;entry.traceMeasurement=null;entry.aligned=false;entry.confirmed=false;entry.applied=false;entry.analysis=null;entry.rows=null;entry.scotomaDepths={};entry.scotomaDeductionsApplied=false;entry.scotomaAutoUpdate=false;entry.scotomaDeductionsStale=false;entry.reviewed.clear();q('[data-gpp-final-confirm]').checked=false;q('[data-gpp-review]').hidden=true;q('[data-gpp-finish]').hidden=true;message('');q('[data-gpp-align-status]').textContent='30°の位置を変更しました。4点と中心の一致を確認して作画へ進んでください。';traceEditor.refresh();updateTrainingAvailability();setWorkflow('align');draw();}
  q('[data-gpp-auto-align]').addEventListener('click',()=>{if(busy||!active())return;invalidateGeometry();detectAlignment(active());});
  for(const button of qs('[data-gpp-handle]'))button.addEventListener('click',()=>selectHandle(button.dataset.gppHandle));
  function moveHandle(x,y){const entry=active();if(!entry?.points||busy||traceEditor.isEditing())return;const next={x:bounded(x,0,canvas.width-1),y:bounded(y,0,canvas.height-1)},old=entry.points[selectedHandle];if(Math.hypot(old.x-next.x,old.y-next.y)<.01)return;entry.points[selectedHandle]=next;invalidateGeometry();}
  for(const button of qs('[data-gpp-nudge]'))button.addEventListener('click',()=>{const point=active()?.points?.[selectedHandle];if(!point)return;const [dx,dy]=button.dataset.gppNudge.split(',').map(Number);moveHandle(point.x+dx,point.y+dy);});
  function eventPoint(event){const rect=canvas.getBoundingClientRect();return {x:(event.clientX-rect.left)*canvas.width/rect.width,y:(event.clientY-rect.top)*canvas.height/rect.height};}
  canvas.addEventListener('pointerdown',event=>{if(!active()?.points||busy)return;if(colourTarget){const point=eventPoint(event),kind=colourTarget;active().colourSamples[kind]=[point];invalidateColour();setPanMode(true);updateColourStatus();draw();message(`${kind==='central'?'赤いⅠ／2':'青いⅠ／4'}の色を指定しました。「指定した色で読み取り直す」を押してください。`);event.preventDefault();return;}if(panMode){if(event.pointerType==='mouse'){const stage=q('.gpp-stage');panGesture={id:event.pointerId,x:event.clientX,y:event.clientY,left:stage.scrollLeft,top:stage.scrollTop};canvas.setPointerCapture(event.pointerId);event.preventDefault();}return;}const p=eventPoint(event),tolerance=20*canvas.width/canvas.getBoundingClientRect().width;const nearest=Object.entries(active().points).map(([key,v])=>[key,Math.hypot(v.x-p.x,v.y-p.y)]).sort((a,b)=>a[1]-b[1])[0];if(nearest[1]<tolerance)selectHandle(nearest[0]);dragging=true;canvas.setPointerCapture(event.pointerId);moveHandle(p.x,p.y);event.preventDefault();});
  canvas.addEventListener('pointermove',event=>{if(panGesture){const stage=q('.gpp-stage');stage.scrollLeft=panGesture.left+panGesture.x-event.clientX;stage.scrollTop=panGesture.top+panGesture.y-event.clientY;return;}if(!dragging)return;const p=eventPoint(event);moveHandle(p.x,p.y);});
  canvas.addEventListener('pointerup',()=>{dragging=false;panGesture=null;});canvas.addEventListener('pointercancel',()=>{dragging=false;panGesture=null;});
  canvas.addEventListener('keydown',event=>{if(panMode||traceEditor.isEditing())return;const deltas={ArrowUp:[0,-1],ArrowDown:[0,1],ArrowLeft:[-1,0],ArrowRight:[1,0]},delta=deltas[event.key];if(!delta)return;event.preventDefault();const p=active()?.points?.[selectedHandle];if(p)moveHandle(p.x+delta[0],p.y+delta[1]);});
  function setZoom(value){
    const stage=q('.gpp-stage'),before=canvas.getBoundingClientRect(),viewport=stage.getBoundingClientRect();
    const cx=viewport.left+stage.clientWidth/2,cy=viewport.top+stage.clientHeight/2;
    const px=before.width?(cx-before.left)/before.width:.5,py=before.height?(cy-before.top)/before.height:.5;
    zoom=bounded(value,1,4);q('[data-gpp-zoom]').value=String(zoom);draw();
    const after=canvas.getBoundingClientRect();stage.scrollLeft+=after.left+px*after.width-cx;stage.scrollTop+=after.top+py*after.height-cy;
    q('[data-gpp-zoom-out]').disabled=zoom<=1;q('[data-gpp-zoom-in]').disabled=zoom>=4;
  }
  q('[data-gpp-zoom]').addEventListener('change',event=>setZoom(Number(event.target.value)));
  const zoomLevels=[1,1.5,2,3,4];
  q('[data-gpp-zoom-in]').addEventListener('click',()=>setZoom(zoomLevels.find(value=>value>zoom)||4));
  q('[data-gpp-zoom-out]').addEventListener('click',()=>setZoom(zoomLevels.filter(value=>value<zoom).at(-1)||1));
  q('[data-gpp-zoom-fit]').addEventListener('click',()=>{setZoom(1);q('.gpp-stage').scrollTo({top:0,left:0});});
  q('[data-gpp-pan]').addEventListener('click',()=>setPanMode(!panMode));
  function updateColourStatus(){const entry=active();for(const kind of ['central','peripheral']){const has=Boolean(entry?.colourSamples?.[kind]?.length);q(`[data-gpp-colour-status="${kind}"]`).textContent=has?'写真の色を指定済み':'自動';q(`[data-gpp-colour-clear="${kind}"]`).hidden=!has;}}
  function invalidateColour(){const entry=active();if(!entry)return;invalidateTraining();entry.traceAppliedRevision=null;entry.traceMeasurement=null;entry.confirmed=false;entry.applied=false;entry.analysis=null;entry.rows=null;entry.scotomaDepths={};entry.scotomaDeductionsApplied=false;entry.scotomaAutoUpdate=false;entry.scotomaDeductionsStale=false;entry.reviewed.clear();q('[data-gpp-final-confirm]').checked=false;q('[data-gpp-review]').hidden=true;q('[data-gpp-finish]').hidden=true;updateTrainingAvailability();setWorkflow(entry.aligned?'draw':'align');}
  for(const button of qs('[data-gpp-colour]'))button.addEventListener('click',()=>{if(busy||!active())return;setPanMode(false);colourTarget=button.dataset.gppColour;button.setAttribute('aria-pressed','true');q('[data-gpp-colour-instruction]').textContent=`写真の${colourTarget==='central'?'赤いⅠ／2':'青いⅠ／4'}の線を1点押してください。目盛りの位置は変わりません。`;q('.gpp-image-column').scrollIntoView({block:'start',behavior:'instant'});canvas.focus({preventScroll:true});});
  for(const button of qs('[data-gpp-colour-clear]'))button.addEventListener('click',()=>{if(busy||!active())return;active().colourSamples[button.dataset.gppColourClear]=[];invalidateColour();setPanMode(true);updateColourStatus();draw();message('指定した色を外しました。読み取り直してから角度を確認してください。');});
  q('[data-gpp-colour-read]').addEventListener('click',useAutomaticReading);
  function draw(){
    const entry=active();if(!entry)return;const stage=q('.gpp-stage');stage.style.maxHeight='';
    let heightCap=Number.parseFloat(getComputedStyle(stage).maxHeight)||window.innerHeight*.55;
    if(entry.workStep==='draw'){
      const available=q('.gpp-modal-content').clientHeight-q('.gpp-image-tools').getBoundingClientRect().height-q('[data-gpp-trace-toolbar]').getBoundingClientRect().height-q('[data-gpp-canvas-caption]').getBoundingClientRect().height-36;
      heightCap=Math.min(heightCap,Math.max(180,available));stage.style.maxHeight=`${heightCap}px`;
    }
    const fit=Math.min(Math.max(1,stage.clientWidth-2)/canvas.width,Math.max(1,heightCap-4)/canvas.height);
    canvas.style.width=`${canvas.width*fit*zoom}px`;canvas.style.marginInline=canvas.width*fit*zoom<stage.clientWidth?'auto':'0';ctx.clearRect(0,0,canvas.width,canvas.height);ctx.drawImage(entry.source,0,0);
    const unit=canvas.width/800;ctx.lineWidth=2*unit;let calibration;try{calibration=createGpCalibration(entry.points);}catch{calibration=null;}
    if(calibration){
      ctx.save();ctx.strokeStyle=entry.workStep==='align'?'rgba(0,138,162,.85)':'rgba(0,138,162,.22)';ctx.setLineDash([6*unit,5*unit]);ctx.beginPath();for(let a=0;a<=360;a+=3){const p=gpPoint(calibration,a,30);if(a===0)ctx.moveTo(p.x,p.y);else ctx.lineTo(p.x,p.y);}ctx.stroke();
      for(const a of [0,45,90,135]){const p=gpPoint(calibration,a,30),p2=gpPoint(calibration,a+180,30);ctx.beginPath();ctx.moveTo(p.x,p.y);ctx.lineTo(p2.x,p2.y);ctx.stroke();}ctx.setLineDash([]);
      const center=gpPoint(calibration,0,0);ctx.fillStyle='#0094ac';ctx.beginPath();ctx.arc(center.x,center.y,4*unit,0,Math.PI*2);ctx.fill();ctx.restore();
      if(entry.analysis&&!entry.traceUsing&&!traceEditor.isEditing()){
        for(const kind of ['central','peripheral']){const trace=entry.analysis.traces?.[kind];if(!Array.isArray(trace))continue;ctx.save();ctx.strokeStyle=kind==='central'?'rgba(191,46,65,.6)':'rgba(42,87,169,.6)';ctx.lineWidth=1.5*unit;ctx.setLineDash([4*unit,5*unit]);ctx.beginPath();const tracks=new Map();for(const p of trace){const key=p.track??0;if(!tracks.has(key))tracks.set(key,[]);tracks.get(key).push(p);}for(const points of tracks.values()){let previous=null;for(const p of points.sort((a,b)=>a.angle-b.angle)){if(!p.supported||!Number.isFinite(p.x)||!Number.isFinite(p.y)||!Number.isFinite(p.angle)){previous=null;continue;}const connected=previous&&p.angle>previous.angle&&p.angle-previous.angle<=2.01&&Number.isFinite(p.radius)&&Number.isFinite(previous.radius)&&Math.abs(p.radius-previous.radius)<=4;if(connected)ctx.lineTo(p.x,p.y);else ctx.moveTo(p.x,p.y);previous=p;}}ctx.stroke();ctx.restore();}
        for(const [index,component] of (entry.analysis.scotomaComponents||[]).entries()){const box=component.bbox;if(!box)continue;const decision=entry.scotomaDepths?.[component.id],depth=gpScotomaDepthOption(decision),excluded=decision==='excluded',selected=entry.highlightScotoma===component.id;ctx.strokeStyle=excluded?'#7a8790':'#a85c00';ctx.fillStyle=excluded?'rgba(130,140,150,.08)':'rgba(255,179,54,.15)';ctx.lineWidth=(selected?4:2)*unit;ctx.fillRect(box.x,box.y,box.width,box.height);ctx.strokeRect(box.x,box.y,box.width,box.height);const label=`候補${index+1}：${excluded?'除外':depth?.label||'深さ未指定'}`;ctx.font=`600 ${12*unit}px system-ui,sans-serif`;const w=ctx.measureText(label).width,x=bounded(box.x,3*unit,Math.max(3*unit,canvas.width-w-5*unit)),y=Math.max(17*unit,box.y-5*unit);ctx.fillStyle='rgba(255,255,255,.96)';ctx.fillRect(x-2*unit,y-13*unit,w+4*unit,17*unit);ctx.fillStyle=excluded?'#58656e':'#80500c';ctx.fillText(label,x,y);}
      }
      if(entry.rows&&entry.workStep==='review'){directionsFor(entry).forEach((direction,i)=>{
          for(const kind of ['central','peripheral']){const radius=entry.rows?.[i]?.[kind]?.outer;if(!Number.isFinite(radius))continue;const p=gpPoint(calibration,direction.angle,radius);ctx.beginPath();ctx.arc(p.x,p.y,(i===selectedDirection?6:4)*unit,0,Math.PI*2);ctx.fillStyle=KINDS[kind].color;ctx.fill();ctx.lineWidth=1.5*unit;ctx.strokeStyle='#fff';ctx.stroke();}
          if(i===selectedDirection){const end=gpPoint(calibration,direction.angle,Math.min(100,Math.max(entry.rows[i].central.outer||0,entry.rows[i].peripheral.outer||0,30)+5));ctx.save();ctx.setLineDash([6*unit,4*unit]);ctx.strokeStyle='rgba(224,117,0,.9)';ctx.lineWidth=2*unit;ctx.beginPath();ctx.moveTo(center.x,center.y);ctx.lineTo(end.x,end.y);ctx.stroke();ctx.restore();}
        });
      }
    }
    if(entry.points&&entry.workStep==='align')for(const [key,p]of Object.entries(entry.points)){
      const selected=key===selectedHandle;ctx.beginPath();ctx.arc(p.x,p.y,(selected?8:6)*unit,0,Math.PI*2);ctx.fillStyle=selected?'#007f99':'#fff';ctx.fill();ctx.lineWidth=2.5*unit;ctx.strokeStyle='#007f99';ctx.stroke();
      ctx.font=`600 ${14*unit}px system-ui,sans-serif`;const label=HANDLES[key],width=ctx.measureText(label).width,x=bounded(p.x+10*unit,0,canvas.width-width-6*unit),y=bounded(p.y-10*unit,18*unit,canvas.height-6*unit);ctx.fillStyle='rgba(255,255,255,.93)';ctx.fillRect(x-3*unit,y-15*unit,width+6*unit,20*unit);ctx.fillStyle='#00667d';ctx.fillText(label,x,y);
    }
    traceEditor.draw(ctx);
    for(const kind of ['central','peripheral'])for(const point of entry.colourSamples?.[kind]||[]){ctx.beginPath();ctx.arc(point.x,point.y,8*unit,0,Math.PI*2);ctx.strokeStyle='#fff';ctx.lineWidth=4*unit;ctx.stroke();ctx.strokeStyle=KINDS[kind].color;ctx.lineWidth=2*unit;ctx.stroke();}
  }
  async function readImage(){
    const entry=active();if(!entry||busy)return;const token=session;busy=true;setBusy(true);message('赤・青の線と暗点の候補を読み取っています…');await pause();if(token!==session)return;
    try{
      const analysis=analyseGpImage(entry.pixels,{points:clonePoints(entry.points),eye:current,colourSamples:entry.colourSamples});
      if(token!==session)return;invalidateTraining();entry.analysis=analysis;entry.scotomaDepths={};entry.scotomaDeductionsApplied=false;entry.scotomaAutoUpdate=false;entry.scotomaDeductionsStale=false;entry.highlightScotoma=null;entry.confirmed=false;entry.applied=false;entry.reviewed.clear();
      entry.traceAppliedRevision=null;entry.traceMeasurement=null;
      if(entry.traceUsing&&hasGpTraceWork(entry.traceData,entry.traceDraftPending)){entry.rows=null;q('[data-gpp-review]').hidden=true;q('[data-gpp-finish]').hidden=true;traceEditor.refresh();draw();message('自動読取りの候補を更新しました。手動トレースは保持しています。各層を確認してトレースから角度を計算し直してください。');return;}
      entry.rows=analysis.directions.map(direction=>Object.fromEntries(['central','peripheral'].map(kind=>[kind,{outer:Number.isFinite(direction[kind].value)?direction[kind].value:null,deduct:0}])));
      q('[data-gpp-final-confirm]').checked=false;renderRows();refreshReview();setWorkflow('review');setPanMode(true);draw();message('読取りが終わりました。30°の目盛り、赤・青の角度、黒い暗点の順に確認してください。');
    }catch(e){entry.analysis=null;entry.rows=null;q('[data-gpp-review]').hidden=true;q('[data-gpp-finish]').hidden=true;setWorkflow(entry.aligned?'draw':'align');traceEditor.open();message('この位置では読み取れませんでした。上下左右の4点を、それぞれ30°の目盛りに合わせ直してください。',true);}
    finally{if(token===session){busy=false;setBusy(false);}}
  }
  function setBusy(value){traceEditor.setBusy(value);for(const button of qs('[data-gpp-read],[data-gpp-auto-align],[data-gpp-nudge],[data-gpp-handle],[data-gpp-colour],[data-gpp-colour-clear],[data-gpp-colour-read],[data-gpp-open-trace]'))button.disabled=value;q('[data-gpp-align-confirm]').disabled=value;q('[data-gpp-apply]').disabled=true;q('[data-gpp-confirm-all]').disabled=true;q('[data-gpp-final-confirm]').disabled=true;if(!value){renderScotomaDepths();q('[data-gpp-clear-dark]').disabled=Boolean(active()?.traceUsing);refreshReview();}updateWorkflowStatus();}
  q('[data-gpp-read]').addEventListener('click',useAutomaticReading);
  q('[data-gpp-align-confirm]').addEventListener('click',()=>{const entry=active();if(!entry||busy)return;try{createGpCalibration(entry.points);}catch{message('上下左右の30°の位置を合わせ直してください。',true);return;}invalidateTraining();entry.aligned=true;startTrace();});

  function renderScotomaDepths(){
    const entry=active(),host=q('[data-gpp-dark-depths]'),note=q('[data-gpp-dark-depth-status]');host.replaceChildren();
    if(!entry)return;const status=gpScotomaCandidateStatus(entry.analysis,entry.scotomaDepths);
    host.hidden=Boolean(entry.traceUsing);note.hidden=Boolean(entry.traceUsing);q('[data-gpp-use-dark]').hidden=Boolean(entry.traceUsing);q('[data-gpp-clear-dark]').hidden=Boolean(entry.traceUsing);q('[data-gpp-auto-depth-help]').hidden=Boolean(entry.traceUsing);q('[data-gpp-dark-title]').textContent=entry.traceUsing?'作画した暗点の差引き':'暗点ごとに深さを選ぶ';
    q('[data-gpp-use-dark]').disabled=busy||entry.traceUsing||!status.complete;
    if(entry.traceUsing)return;
    note.textContent=!status.compatible?'暗点の個別対応を更新するため、写真を読み取り直すか手動でトレースしてください。':!status.components.length?'暗点がある場合は「手動トレースで修正」から囲んで深さを指定できます。':status.unresolved.length?`深さが未指定の候補：${status.unresolved.length}個。各候補で2つの深さから選ぶか、印刷文字などを除外してください。`:entry.scotomaDeductionsApplied?'選択した深さを差引き欄に反映済みです。各方向を原図と確認してください。':entry.scotomaDeductionsStale?'深さの変更を差引き欄に反映してください。':'深さの選択が終わりました。「選んだ深さで差引き欄を更新」を押してください。';
    status.components.forEach((component,index)=>{
      const chosen=entry.scotomaDepths?.[component.id],card=document.createElement('section');card.className='gpp-dark-depth-card';
      card.innerHTML=`<div class="gpp-dark-depth-head"><strong>暗点候補 ${index+1}</strong><button type="button" class="gpp-text-button" data-gpp-show-scotoma="${component.id}">画像の位置を見る</button></div><div class="gpt-depth-buttons" role="group" aria-label="暗点候補 ${index+1}の深さ">${GP_SCOTOMA_DEPTH_OPTIONS.map(option=>`<button type="button" class="gpp-button" data-gpp-depth-id="${component.id}" data-gpp-depth="${option.value}" aria-pressed="${chosen===option.value}"><strong>${option.label}</strong><span>${option.appliesTo==='central'?'赤 Ⅰ／2から差引き':'赤 Ⅰ／2・青 Ⅰ／4から差引き'}</span></button>`).join('')}</div><label class="gpp-check"><input type="checkbox" data-gpp-exclude-scotoma="${component.id}" ${chosen==='excluded'?'checked':''}><span>候補から除外（印刷文字など）</span></label>`;
      for(const button of card.querySelectorAll('[data-gpp-depth]')){button.disabled=busy;button.addEventListener('click',()=>selectScotomaDepth(component.id,button.dataset.gppDepth));}
      card.querySelector('[data-gpp-exclude-scotoma]').disabled=busy;
      card.querySelector('[data-gpp-exclude-scotoma]').addEventListener('change',event=>selectScotomaDepth(component.id,event.target.checked?'excluded':null));
      card.querySelector('[data-gpp-show-scotoma]').addEventListener('click',()=>{entry.highlightScotoma=component.id;setPanMode(true);draw();q('.gpp-image-column').scrollIntoView({block:'start',behavior:'instant'});canvas.focus({preventScroll:true});});
      host.append(card);
    });
  }
  function selectScotomaDepth(id,depth){
    const entry=active();if(!entry?.rows||entry.traceUsing||busy)return;
    if(!gpScotomaCandidateStatus(entry.analysis).components.some(component=>component.id===id))return;
    if((entry.scotomaDepths?.[id]??null)===depth)return;const recalculate=entry.scotomaAutoUpdate===true;
    invalidateTraining();entry.scotomaDepths??={};if(depth===null)delete entry.scotomaDepths[id];else entry.scotomaDepths[id]=depth;
    entry.reviewed.clear();entry.confirmed=false;entry.applied=false;q('[data-gpp-final-confirm]').checked=false;
    if(recalculate){
      const ready=gpScotomaCandidateStatus(entry.analysis,entry.scotomaDepths).complete;
      if(ready)entry.rows=applyGpScotomaCandidateDepths(entry.analysis,entry.scotomaDepths,entry.rows);
      entry.scotomaDeductionsApplied=ready;entry.scotomaDeductionsStale=!ready;
    }else{entry.scotomaDeductionsApplied=false;entry.scotomaDeductionsStale=true;}
    renderRows();refreshReview();draw();message(recalculate&&!entry.scotomaDeductionsStale?'暗点の深さを変更し、差引き欄を再計算しました。8方向を確認してください。':'暗点の深さを変更しました。各候補を選び、差引き欄を更新してください。');
  }
  function renderRows(){
    const entry=active();if(!entry?.rows)return;const manual=traceCurrent(entry),tracePending=Boolean(entry.traceUsing&&!manual),directions=directionsFor(entry);q('[data-gpp-review]').hidden=false;q('[data-gpp-finish]').hidden=false;
    q('[data-gpp-directions]').innerHTML=directions.map((direction,i)=>`<article class="gpp-direction" data-gpp-direction="${i}" tabindex="-1"><div class="gpp-direction-head"><h4>${DIRECTIONS[i]}</h4><span data-gpp-direction-state="${i}">未確認</span><button type="button" class="gpp-text-button" data-gpp-show-direction="${i}">画像の位置を見る</button></div><div class="gpp-angle-pair">${['central','peripheral'].map(kind=>`<div class="gpp-angle-kind gpp-${kind}"><strong>${kind==='central'?'赤':'青'} ${KINDS[kind].name}</strong><div class="gpp-angle-fields"><label>外側の角度<input type="number" min="0" max="100" step="any" inputmode="decimal" data-gpp-value="${i},${kind},outer" value="${Number.isFinite(entry.rows[i][kind].outer)?entry.rows[i][kind].outer:''}" placeholder="未検出" aria-label="${SIDES[current]} ${DIRECTIONS[i]} ${KINDS[kind].name} 外側の角度"></label><span class="gpp-minus" aria-hidden="true">−</span><label>差引く区間<input type="number" min="0" max="100" step="any" inputmode="decimal" data-gpp-value="${i},${kind},deduct" value="${entry.rows[i][kind].deduct}" aria-label="${SIDES[current]} ${DIRECTIONS[i]} ${KINDS[kind].name} 差引く区間の角度"></label><span class="gpp-equals" aria-hidden="true">＝</span><span class="gpp-net"><small>使う角度（四捨五入）</small><strong data-gpp-net="${i},${kind}">—</strong><small>°</small></span></div><p class="gpp-candidate" data-gpp-candidates="${i},${kind}"></p></div>`).join('')}</div><p class="gpp-direction-dark" data-gpp-direction-dark="${i}"></p><button type="button" class="gpp-button" data-gpp-confirm-direction="${i}">この方向を確認して次へ</button></article>`).join('');
    directions.forEach((direction,i)=>{
      for(const kind of ['central','peripheral']){const found=direction[kind],el=q(`[data-gpp-candidates="${i},${kind}"]`),values=(found.candidates||[]).filter(c=>Number.isFinite(c.value)).map(c=>`${fmt(c.value)}°`);el.textContent=tracePending?'トレースと数値の再照合が必要です。輪郭から再計算してください。':manual?`トレース：外側 ${fmt(found.outer)}° − 間の空白 ${fmt(found.gapDeduction)}° − 暗点 ${fmt(found.scotomaDeduction)}° ＝ ${fmt(found.net)}° → 四捨五入 ${fmt(rowNet(entry.rows[i],kind))}°。原図と照合してください。`:found.status==='missing'?'線を読み取れませんでした。原図から入力してください。':found.status==='ambiguous'?`複数の候補があります${values.length?`：${values.join('、')}`:''}。採用する角度を確認してください。`:'写真と読取り位置を照合してください。';}
      const spans=direction.scotomas||[];q(`[data-gpp-direction-dark="${i}"]`).textContent=entry.scotomaDeductionsApplied?['central','peripheral'].map(kind=>{const intervals=gpSelectedScotomaIntervals(direction,entry.scotomaDepths,kind);return `${KINDS[kind].name}の選択した暗点：${intervals.length?intervals.map(span=>`${fmt(span.from)}〜${fmt(span.to)}°`).join('、'):'なし'}（差引き ${fmt(entry.rows[i][kind].deduct)}°）`;}).join(' ／ '):manual?['central','peripheral'].map(kind=>{const intervals=direction[kind].scotomaIntervals||[];return `${KINDS[kind].name}の暗点区間：${intervals.length?intervals.map(s=>`${fmt(s.from)}〜${fmt(s.to)}°`).join('、'):'なし'}`;}).join(' ／ '):spans.length?`黒の候補区間：${spans.map(s=>`${fmt(s.from)}〜${fmt(s.to)}°`).join('、')}（差引きには確認が必要です）`:'この方向に黒の候補区間はありません。原図の暗点も確認してください。';
    });
    const spans=entry.analysis?.directions.filter(d=>d.scotomas?.length).length||0,components=entry.analysis?.scotomaComponents?.length||0;
    q('[data-gpp-dark-summary]').textContent=tracePending?'トレース計算後に変更があります。暗点・中心10°以内の所見を保持し、再計算まで反映を止めています。':manual?'手動で囲んだ暗点を、指定した視標の見える区間から差し引きました。重なる暗点を二重に差し引くことはありません。輪郭の間の見えない区間も差引きに含めています。':spans?`${spans}方向に、差引く区間の候補があります。写真の橙色の枠と照合してください。`:components?'黒い領域の候補を検出しました。8方向と重なる暗点は検出できていません。必要な差引きは入力してください。':'塗りつぶされた暗点の候補は検出できていません。暗点がないという判定ではありません。';
    renderScotomaDepths();q('[data-gpp-clear-dark]').disabled=busy||entry.traceUsing;const warnings=(manual?[]:entry.analysis?.warnings||[]).filter(x=>typeof x==='string');q('[data-gpp-warnings]').hidden=!warnings.length;q('[data-gpp-warnings]').textContent=warnings.join(' ');
    for(const input of qs('[data-gpp-value]')){input.readOnly=manual;input.title=manual?'作画から計算した値です。修正は「作画へ戻って修正」から行います。':'';}
    for(const input of qs('[data-gpp-value]'))input.addEventListener('input',()=>{const [index,kind,field]=input.dataset.gppValue.split(','),i=Number(index);invalidateTraining();const fromTrace=Boolean(entry.traceUsing);invalidateGpTraceCalculation(entry);entry.rows[i][kind][field]=asNumber(input);entry.scotomaDeductionsApplied=false;entry.scotomaAutoUpdate=false;renderScotomaDepths();if(fromTrace){const text='トレース計算後に数値を変更したため、反映を止めています。輪郭を修正し「トレースから角度を計算」を押してください。中心10°以内の所見は保持しています。';q('[data-gpp-dark-summary]').textContent=text;q('[data-gpp-clear-dark]').disabled=true;q('[data-gpp-use-dark]').disabled=true;for(const el of qs('[data-gpp-candidates]'))el.textContent='数値とトレースの再照合が必要です。輪郭から再計算して確認してください。';traceEditor.notify(text,true);message(text);} entry.reviewed.delete(i);entry.confirmed=false;entry.applied=false;q('[data-gpp-final-confirm]').checked=false;refreshReview();draw();});
    for(const button of qs('[data-gpp-show-direction]'))button.addEventListener('click',()=>{selectedDirection=Number(button.dataset.gppShowDirection);setPanMode(true);draw();q('.gpp-image-column').scrollIntoView({block:'start',behavior:'instant'});canvas.focus({preventScroll:true});});
    for(const button of qs('[data-gpp-confirm-direction]'))button.addEventListener('click',()=>{const i=Number(button.dataset.gppConfirmDirection);if(!rowValid(entry.rows[i])){focusInvalid(i);return;}entry.reviewed.add(i);refreshReview();const next=entry.rows.findIndex((_,idx)=>!entry.reviewed.has(idx));if(next<0){focusFinish();}else{selectedDirection=next;draw();const row=q(`[data-gpp-direction="${next}"]`);row.scrollIntoView({block:'start',behavior:'instant'});row.focus({preventScroll:true});}});
  }
  function focusInvalid(index){const row=q(`[data-gpp-direction="${index}"]`);row?.scrollIntoView({block:'center',behavior:'instant'});const input=row?.querySelector('[aria-invalid="true"]')||row?.querySelector('input');input?.focus({preventScroll:true});}
  function focusFinish(){q('[data-gpp-finish]').scrollIntoView({block:'start',behavior:'instant'});q('[data-gpp-final-confirm]').focus({preventScroll:true});}
  function refreshReview(){
    const entry=active();if(!entry?.rows){for(const control of qs('[data-gpp-confirm-all],[data-gpp-final-confirm],[data-gpp-apply],[data-gpp-training-open]'))control.disabled=true;return;}const valid=entry.rows.length===8&&Array.from({length:8},(_,i)=>entry.rows[i]).every(rowValid)&&!entry.scotomaDeductionsStale&&(!entry.traceUsing||traceCurrent(entry));
    for(let i=0;i<entry.rows.length;i++){
      const row=entry.rows[i],ok=rowValid(row),el=q(`[data-gpp-direction="${i}"]`);if(!el)continue;el.classList.toggle('gpp-reviewed',entry.reviewed.has(i));el.classList.toggle('gpp-incomplete',!ok);
      q(`[data-gpp-direction-state="${i}"]`).textContent=entry.reviewed.has(i)?'確認済み':ok?'未確認':'入力を確認';
      for(const kind of ['central','peripheral']){
        q(`[data-gpp-net="${i},${kind}"]`).textContent=fmt(rowNet(row,kind));
        for(const field of ['outer','deduct']){const input=q(`[data-gpp-value="${i},${kind},${field}"]`),v=row[kind][field],fieldOK=Number.isFinite(v)&&v>=0&&v<=100&&(field!=='deduct'||Number.isFinite(row[kind].outer)&&v<=row[kind].outer);input?.setAttribute('aria-invalid',String(!fieldOK));}
      }
    }
    q('[data-gpp-review-count]').textContent=`確認済み ${entry.reviewed.size} / 8方向`;
    let sumsValid=valid&&rowTotalsValid(entry.rows);for(const kind of ['central','peripheral']){const sum=valid?Number(entry.rows.reduce((s,row)=>s+rowNet(row,kind),0).toFixed(4)):null;if(sum!==null&&sum>720)sumsValid=false;q(`[data-gpp-sum="${kind}"]`).textContent=fmt(sum);}
    const ready=canConfirmGpPhotoReview(entry,{busy,groupId});
    q('[data-gpp-final-confirm]').disabled=!ready;
    q('[data-gpp-confirm-all]').disabled=!ready||entry.confirmed;
    q('[data-gpp-confirm-all]').textContent=entry.confirmed?'すべて確認済み':'すべて確認した';
    q('[data-gpp-confirm-all-status]').textContent=entry.confirmed?'全8方向と暗点の確認が完了しました。確認した角度を反映して次へ進めます。':'原図と全8方向の角度・暗点の差引き・島状視野の扱いを照合したら、まとめて確認できます。';
    const completion=valid&&entry.reviewed.size===8;
    q('[data-gpp-finish-title]').textContent=completion?'全8方向の確認が終わりました':'確認した値を反映する';
    q('[data-gpp-finish-status]').textContent=entry.scotomaDeductionsStale?'暗点の深さを変更しています。各候補の深さを選ぶか除外し、差引き欄を更新してください。':entry.traceUsing&&!traceCurrent(entry)?'トレースと数値が一致していません。輪郭を修正して「トレースから角度を計算」を押し、確認し直してください。中心10°以内の所見は保持しています。':!valid?'未検出、未入力、または差引きが外側の角度を超える箇所があります。修正してから進んでください。':!sumsValid?'8方向の総和が720°を超えています。角度と目盛りの位置を確認してください。':entry.groupId!==groupId?'現在とは別の匿名番号の写真です。対象の番号を選び直してください。':!entry.aligned?'「30°を合わせる」に戻り、位置を確認して作画へ進んでください。':entry.confirmed?'すべて確認済みです。下のボタンで角度を反映して次へ進めます。':completion?'これ以上の未確認の方向はありません。最後の確認にチェックを入れるか、「すべて確認した」を押してください。':'原図と全8方向を照合したら、「すべて確認した」を押すか、下の確認にチェックを入れてください。';
    const next=queue[queueIndex+1];q('[data-gpp-apply]').textContent=next?`${SIDES[current]}を反映して${SIDES[next]}の確認へ`:`${SIDES[current]}の角度を反映して計算へ`;
    q('[data-gpp-apply]').disabled=!ready||!entry.confirmed;
    q('[data-gpp-training-open]').disabled=!ready||!entry.confirmed;updateTrainingAvailability();updateWorkflowStatus();
  }
  function updateDeductions(useCandidates){
    const entry=active();if(!entry?.rows||entry.traceUsing||busy)return;
    let next;try{next=useCandidates?applyGpScotomaCandidateDepths(entry.analysis,entry.scotomaDepths,entry.rows):entry.rows.map(row=>Object.fromEntries(['central','peripheral'].map(kind=>[kind,{...row[kind],deduct:0}])));}catch(error){message(error.message,true);return;}
    invalidateTraining();invalidateGpTraceCalculation(entry);entry.rows=next;entry.scotomaDeductionsApplied=useCandidates;entry.scotomaAutoUpdate=useCandidates;entry.scotomaDeductionsStale=false;
    entry.reviewed.clear();entry.confirmed=false;entry.applied=false;q('[data-gpp-final-confirm]').checked=false;renderRows();refreshReview();draw();
    message(useCandidates?'各暗点の深さに合わせて差引き欄を更新しました。Ⅰ／2以上は赤、Ⅰ／4以上は赤・青から差し引いています。8方向を確認してください。':'差引き欄を0にしました。深さの選択は保持しています。原図で暗点の扱いを確認してください。');
  }
  q('[data-gpp-use-dark]').addEventListener('click',()=>updateDeductions(true));q('[data-gpp-clear-dark]').addEventListener('click',()=>updateDeductions(false));
  function confirmReview(confirmed){
    const entry=active();if(!entry?.rows)return;
    if(!setGpPhotoReviewConfirmed(entry,confirmed,{busy,groupId})){q('[data-gpp-final-confirm]').checked=Boolean(entry.confirmed);refreshReview();if(!busy)message(q('[data-gpp-finish-status]').textContent,true);return;}
    invalidateTraining();q('[data-gpp-final-confirm]').checked=entry.confirmed;refreshReview();
    if(entry.confirmed&&!q('[data-gpp-apply]').disabled){q('[data-gpp-apply]').scrollIntoView({block:'center',behavior:'instant'});q('[data-gpp-apply]').focus({preventScroll:true});}
  }
  q('[data-gpp-final-confirm]').addEventListener('change',event=>confirmReview(event.target.checked));
  q('[data-gpp-confirm-all]').addEventListener('click',()=>confirmReview(true));
  q('[data-gpp-apply]').addEventListener('click',async()=>{
    const entry=active();if(!entry?.confirmed||!canConfirmGpPhotoReview(entry,{busy,groupId}))return;
    if(entry.groupId!==groupId){message('現在とは別の匿名番号の写真です。確認を閉じて、対象の番号を選び直してください。',true);return;}
    const eye=current,token=session;busy=true;refreshReview();message('確認した角度を入力欄に反映しています…');
    const values=Object.fromEntries(['central','peripheral'].map(kind=>[kind,entry.rows.map(row=>rowNet(row,kind))]));
    try{
      const manual=traceCurrent(entry);if(entry.traceUsing&&!manual)throw new Error('トレースから角度を計算し直してください。');
      const result=await onApply({eye,...values,metadata:{eye,groupId:entry.groupId,collectionId,reviewed:true,calibrationConfirmed:true,scotomasConfirmed:true,source:manual?'gp-manual-trace':'gp-photo',...(manual?{traceConfirmed:true,traceRevision:entry.traceAppliedRevision,center10Absent:entry.traceMeasurement.center10Absent}:{}),calibration:'four-point-30deg',measuredAt:new Date().toISOString(),outerAngles:Object.fromEntries(['central','peripheral'].map(kind=>[kind,entry.rows.map(row=>row[kind].outer)])),scotomaDeductions:Object.fromEntries(['central','peripheral'].map(kind=>[kind,entry.rows.map(row=>row[kind].deduct)]))}});
      if(token!==session)return;if(result!==true){message(typeof result?.message==='string'?result.message:'角度を反映できませんでした。入力内容を確認して、もう一度お試しください。',true);return;}
      entry.applied=true;updateLaunch();const next=queue[queueIndex+1];if(next){queueIndex++;await openEye(next);}else{finishSession();mq('[data-gpp-launch-status]').textContent=queueIndex>0?'両眼の確認した角度を反映しました。':'確認した角度を反映しました。';}
    }catch{if(token===session)message('角度の反映中にエラーが発生しました。確認内容は保持しています。もう一度お試しください。',true);}
    finally{if(token===session){busy=false;refreshReview();}}
  });
  function trainingEligible(eye){const e=entries[eye];return Boolean(e?.groupId===groupId&&e.confirmed&&e.aligned&&!e.scotomaDeductionsStale&&!traceStale(e)&&(e.analysis||traceCurrent(e))&&e.rows?.length===8&&e.rows.every(rowValid)&&rowTotalsValid(e.rows));}
  function updateTrainingAvailability(){
    if(training.key&&training.key!==trainingKey())invalidateTraining();
    for(const eye of EYES){const input=mq(`[data-gppt-eye="${eye}"]`),eligible=trainingEligible(eye);if(eligible&&input.dataset.eligible!=='true')input.checked=true;if(!eligible)input.checked=false;input.disabled=!eligible;input.dataset.eligible=String(eligible);mq(`[data-gppt-eye-state="${eye}"]`).textContent=entries[eye]&&entries[eye].groupId!==groupId?`別番号（匿名 ${Number(entries[eye].groupId.slice(3))}）のため対象外`:eligible?'確認済み':traceStale(entries[eye])?'トレースの確認・再計算が必要':entries[eye]?'角度・暗点の確認が必要':'写真なし';}
    mq('[data-gppt-preview-button]').disabled=!EYES.some(eye=>trainingEligible(eye)&&mq(`[data-gppt-eye="${eye}"]`).checked);
  }
  function trainingDocuments(){return EYES.filter(eye=>mq(`[data-gppt-eye="${eye}"]`).checked&&trainingEligible(eye)).map(eye=>{const e=entries[eye];return {eye,groupId:e.groupId,collectionId,chartId:e.chartId,sourcePixels:e.pixels,points:e.points,initialPoints:e.initialPoints,rows:e.rows,analysis:e.analysis,scotomaDepths:e.scotomaDepths,scotomaDeductionsApplied:e.scotomaDeductionsApplied,colourSamples:e.colourSamples,traceData:e.traceData,traceAppliedRevision:e.traceAppliedRevision,traceDraftPending:e.traceDraftPending,confirmed:e.confirmed,aligned:e.aligned};});}
  function trainingKey(){return gpTrainingRevisionKey(trainingDocuments());}
  function clearTrainingDownload(){training.serial++;training.controller?.abort();training.controller=null;if(training.url)URL.revokeObjectURL(training.url);training.url=null;training.file=null;mq('[data-gppt-ready]').hidden=true;mq('[data-gppt-download]').removeAttribute('href');mq('[data-gppt-share]').hidden=true;mq('[data-gppt-share]').disabled=false;mq('[data-gppt-create]').disabled=!training.prepared||!mq('[data-gppt-privacy]').checked;}
  function invalidateTraining(){const existed=Boolean(training.prepared||training.url);clearTrainingDownload();training.prepared=null;training.key=null;mq('[data-gppt-previews]').replaceChildren();mq('[data-gppt-privacy]').checked=false;mq('[data-gppt-privacy]').disabled=true;mq('[data-gppt-create]').disabled=true;if(existed)mq('[data-gppt-status]').textContent='内容が変わりました。確認後に、保存する画像をもう一度表示してください。';}
  function renderGroupOptions(){const select=mq('[data-gppt-group]');select.replaceChildren();const start=Math.max(1,groupSequence-999);for(let value=start;value<=groupSequence;value++){const option=document.createElement('option');option.value=`gp-${String(value).padStart(6,'0')}`;option.textContent=`匿名 ${String(value).padStart(3,'0')}`;select.append(option);}select.value=groupId;}
  mq('[data-gppt-group]').addEventListener('change',event=>{groupId=event.target.value;invalidateTraining();updateLaunch();});
  mq('[data-gppt-new-group]').addEventListener('click',()=>{if(groupSequence>=999999){mq('[data-gppt-status]').textContent='匿名番号が上限に達しています。';return;}groupSequence++;groupId=`gp-${String(groupSequence).padStart(6,'0')}`;try{localStorage.setItem('fo-gp-anonymous-sequence',String(groupSequence));}catch{}invalidateTraining();renderGroupOptions();updateLaunch();mq('[data-gppt-status]').textContent='次に取り込む写真から、新しい人の番号を使います。既存の写真の番号は変わりません。';});
  for(const input of mount.querySelectorAll('[data-gppt-eye]'))input.addEventListener('change',()=>{invalidateTraining();updateTrainingAvailability();});
  function paintTrainingPreviews(){
    const area=mq('[data-gppt-previews]');area.replaceChildren();
    training.prepared.forEach((prepared,index)=>{
      const card=document.createElement('section');card.className='gpp-training-preview';card.innerHTML=`<h4>${SIDES[prepared.eye]}：保存される画像</h4><p>図の中にも識別情報がある場合は「範囲を白く隠す」を押し、隠す部分を四角く囲んでください。</p><div class="gpp-training-mask-tools"><button type="button" class="gpp-button" data-gppt-mask aria-pressed="false">範囲を白く隠す</button><button type="button" class="gpp-button" data-gppt-undo disabled>最後の非表示を戻す</button><span data-gppt-mask-count>非表示 0か所</span></div><canvas aria-label="${SIDES[prepared.eye]}の保存画像プレビュー"></canvas>`;area.append(card);
      const preview=card.querySelector('canvas'),pctx=preview.getContext('2d'),back=document.createElement('canvas'),bctx=back.getContext('2d');preview.width=back.width=prepared.image.width;preview.height=back.height=prepared.image.height;let masking=false,start=null,drag=null;
      function base(){const p=training.prepared?.[index];if(!p)return;const data=bctx.createImageData(p.image.width,p.image.height);data.data.set(p.image.data);bctx.putImageData(data,0,0);pctx.drawImage(back,0,0);card.querySelector('[data-gppt-undo]').disabled=!p.redactions.length;card.querySelector('[data-gppt-mask-count]').textContent=`非表示 ${p.redactions.length}か所`;}
      function point(event){const rect=preview.getBoundingClientRect();return {x:bounded((event.clientX-rect.left)*preview.width/rect.width,0,preview.width),y:bounded((event.clientY-rect.top)*preview.height/rect.height,0,preview.height)};}
      function changed(rectangles){if(!training.prepared?.[index])return;clearTrainingDownload();training.prepared[index]=redactGpTrainingImage(training.prepared[index],rectangles);mq('[data-gppt-privacy]').checked=false;mq('[data-gppt-create]').disabled=true;base();mq('[data-gppt-status]').textContent='白く隠した画像も含めて見直し、識別情報が写っていないことを確認してください。';}
      card.querySelector('[data-gppt-mask]').addEventListener('click',event=>{masking=!masking;event.currentTarget.setAttribute('aria-pressed',String(masking));event.currentTarget.textContent=masking?'非表示の範囲指定を終える':'範囲を白く隠す';preview.style.touchAction=masking?'none':'auto';preview.style.cursor=masking?'crosshair':'default';});
      card.querySelector('[data-gppt-undo]').addEventListener('click',()=>changed(training.prepared[index].redactions.slice(0,-1)));
      preview.addEventListener('pointerdown',event=>{if(!masking)return;start=point(event);drag=start;preview.setPointerCapture(event.pointerId);event.preventDefault();});
      preview.addEventListener('pointermove',event=>{if(!start)return;drag=point(event);pctx.drawImage(back,0,0);pctx.strokeStyle='#c6602f';pctx.fillStyle='rgba(255,255,255,.7)';pctx.lineWidth=3*preview.width/600;pctx.fillRect(start.x,start.y,drag.x-start.x,drag.y-start.y);pctx.strokeRect(start.x,start.y,drag.x-start.x,drag.y-start.y);});
      preview.addEventListener('pointerup',event=>{if(!start)return;drag=point(event);const rect={x:Math.min(start.x,drag.x),y:Math.min(start.y,drag.y),width:Math.abs(start.x-drag.x),height:Math.abs(start.y-drag.y)};start=null;drag=null;if(rect.width>=2&&rect.height>=2)changed([...training.prepared[index].redactions,rect]);else base();});
      preview.addEventListener('pointercancel',()=>{start=null;drag=null;base();});base();
    });
  }
  mq('[data-gppt-preview-button]').addEventListener('click',async()=>{
    invalidateTraining();const token=training.serial;mq('[data-gppt-preview-button]').disabled=true;mq('[data-gppt-status]').textContent='保存用に図の部分だけを準備しています…';await pause();if(token!==training.serial)return;
    try{const documents=trainingDocuments();training.prepared=prepareGpTrainingImages(documents,groupId);training.key=trainingKey();paintTrainingPreviews();mq('[data-gppt-privacy]').disabled=false;mq('[data-gppt-status]').textContent=`${training.prepared.length}眼の保存画像です。図の中を含め、氏名・患者番号・日付などがないか確認してください。`;mq('[data-gppt-previews]').scrollIntoView({block:'start',behavior:'instant'});}
    catch(e){training.prepared=null;training.key=null;mq('[data-gppt-status]').textContent=e instanceof Error?e.message:'保存用画像を準備できませんでした。';}
    finally{updateTrainingAvailability();}
  });
  mq('[data-gppt-privacy]').addEventListener('change',()=>{clearTrainingDownload();mq('[data-gppt-create]').disabled=!training.prepared||!mq('[data-gppt-privacy]').checked;});
  mq('[data-gppt-create]').addEventListener('click',async()=>{
    if(!training.prepared||!mq('[data-gppt-privacy]').checked)return;if(training.key!==trainingKey()){invalidateTraining();return;}
    clearTrainingDownload();const token=training.serial;training.controller=new AbortController();mq('[data-gppt-create]').disabled=true;mq('[data-gppt-status]').textContent='確認済みの画像と角度をZIPにまとめています…';
    try{const result=await createGpTrainingArchive({prepared:training.prepared,privacyConfirmed:true,signal:training.controller.signal});if(token!==training.serial||training.key!==trainingKey())return;training.url=URL.createObjectURL(result.blob);const link=mq('[data-gppt-download]');link.href=training.url;link.download=result.filename;mq('[data-gppt-ready]').hidden=false;
      try{const file=new File([result.blob],result.filename,{type:'application/zip'});if(typeof navigator.canShare==='function'&&navigator.canShare({files:[file]})){training.file=file;mq('[data-gppt-share]').hidden=false;}}catch{}
      mq('[data-gppt-status]').textContent='ZIPを作成しました。下のボタンから端末に保存できます。このZIPの保存による再学習は行っていません。';mq('[data-gppt-ready]').scrollIntoView({block:'center',behavior:'instant'});link.focus({preventScroll:true});
    }catch(e){if(token===training.serial&&e?.name!=='AbortError')mq('[data-gppt-status]').textContent=e instanceof Error?e.message:'ZIPを作成できませんでした。';}
    finally{if(token===training.serial){training.controller=null;mq('[data-gppt-create]').disabled=false;}}
  });
  mq('[data-gppt-download]').addEventListener('click',event=>{if(training.key!==trainingKey()){event.preventDefault();invalidateTraining();updateTrainingAvailability();}});
  mq('[data-gppt-share]').addEventListener('click',async()=>{if(!training.file||typeof navigator.share!=='function')return;if(training.key!==trainingKey()){invalidateTraining();updateTrainingAvailability();return;}const button=mq('[data-gppt-share]');button.disabled=true;try{await navigator.share({files:[training.file],title:'GP 学習用データ'});}catch(e){if(e?.name!=='AbortError')mq('[data-gppt-status]').textContent='共有を開けませんでした。「ZIPを端末に保存」をお使いください。';}finally{button.disabled=false;}});
  q('[data-gpp-training-open]').addEventListener('click',()=>{if(q('[data-gpp-training-open]').disabled)return;finishSession();const panel=mq('[data-gppt-panel]');panel.open=true;updateTrainingAvailability();panel.scrollIntoView({block:'start',behavior:'instant'});mq('[data-gppt-preview-button]').focus({preventScroll:true});});
  function invalidateReview(eye){const entry=entries[eye];if(!entry)return;invalidateTraining();invalidateGpTraceCalculation(entry);entry.confirmed=false;entry.applied=false;entry.reviewed.clear();if(current===eye){q('[data-gpp-final-confirm]').checked=false;refreshReview();}updateLaunch();}
  function reset(){finishSession();invalidateTraining();for(const eye of EYES){loadVersion[eye]++;entries[eye]=null;const thumb=mq(`[data-gpp-preview="${eye}"]`);thumb.getContext('2d').clearRect(0,0,thumb.width,thumb.height);}canvas.width=1;canvas.height=1;q('[data-gpp-directions]').replaceChildren();q('[data-gpp-review]').hidden=true;q('[data-gpp-finish]').hidden=true;launchError.hidden=true;updateLaunch();}
  function focusCapture(){mount.scrollIntoView({block:'start',behavior:'instant'});const input=mount.querySelector('[data-gpp-file="right"][capture]')||mount.querySelector('[data-gpp-file="right"]');input?.focus({preventScroll:true});}
  function resizeCanvas(){if(dialog.open)draw();}
  window.addEventListener('resize',resizeCanvas);
  renderGroupOptions();updateTrainingAvailability();
  return {reset,focusCapture,invalidateReview,destroy(){reset();window.removeEventListener('resize',resizeCanvas);traceEditor.destroy();dialog.remove();mount.replaceChildren();mount.classList.remove('gpp-launch');}};
}
