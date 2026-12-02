import {evaluateAuto,evaluateGP,evaluateAcuity,combineResults} from './calc.js';
import {createPhotoTool} from './photo.js?v=20';
import {preparePhotoResult} from './photo-result.js';
import {setupReportPrinting} from './report-print.js?v=19';
import {updatePension,pensionResultLabel,pensionReportLines,healingLabel} from './pension-ui.js?v=19';
import {DISCLAIMER_SUMMARY,DISCLAIMER_OCR,DISCLAIMER_LIABILITY} from './disclaimer.js?v=21';
import {initGPPhoto} from './gp-photo.js?v=31';
import {prepareGpPhotoResult,gpPhotoGroupAfterApply} from './gp-photo-result.js?v=31';
import {gpCalculationLines,renderGpCalculation} from './gp-calculation.js?v=31';
import {roundGpAngle,GP_ANGLE_ROUNDING_RULE} from './gp-angle-rounding.js?v=31';

const $=id=>document.getElementById(id);
const all=selector=>[...document.querySelectorAll(selector)];
const directions=['上','内上','内','内下','下','外下','外','外上'];
const state={tab:'auto',scheme:'handbook',fieldMethod:'auto',estMode:'seen',gpMode:'directions',photo:{right:null,left:null},gpPhoto:{right:null,left:null},gpPhotoGroup:null};
const acuityOptions=[['','選択してください'],['NLP','光覚なし（NLP）'],['LP','光覚弁（LP）'],['HM','手動弁（HM）'],['CF','指数弁（CF）'],...['0.01','0.02','0.03','0.04','0.05','0.06','0.07','0.08','0.09','0.1','0.15','0.2','0.3','0.4','0.5','0.6'].map(v=>[v,v]),['0.7plus','0.7以上']];
let latest={};
let toastTimer;
function toast(message){$('toast').textContent=message;$('toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,4500);}
function fmt(value){return value===null||value===undefined||!Number.isFinite(value)?'—':String(Number(value.toFixed(4)));}
function numberValue(input){
  if(input.validity?.badInput)return NaN;
  if(input.value.trim()==='')return null;
  const value=Number(input.value);
  return Number.isFinite(value)&&input.validity.valid?value:NaN;
}
function markInput(input){if(input.disabled){input.removeAttribute('aria-invalid');return;}const n=numberValue(input);input.setAttribute('aria-invalid',String(Number.isNaN(n)));}
function angleCard(kind,eye){
  const side=eye==='right'?'右眼':'左眼';
  const short=eye==='right'?'R':'L';
  const title=kind==='peripheral'?'Ⅰ／4':'Ⅰ／2';
  const base=`gp-${kind}-${eye}`;
  return `<div class="gp-eye" id="${base}-card"><div class="gp-eye-head"><span><span class="eye-symbol">${short}</span> ${side}</span><span class="total-label">総和 <strong id="${base}-sum">—</strong> °</span></div><div class="direction-grid" data-gp-directions>${directions.map((d,i)=>`<label for="${base}-${i}">${d}<input id="${base}-${i}" class="angle-input" type="number" inputmode="decimal" min="0" max="100" step="any" placeholder="—" autocomplete="off" aria-label="${side}${title} ${d}の視野角度"></label>`).join('')}</div><div class="gp-total-input" data-gp-totals hidden><label for="${base}-total">8方向の総和</label><div class="input-with-unit"><input id="${base}-total" type="number" inputmode="decimal" min="0" max="720" step="any" placeholder="—" autocomplete="off" aria-label="${side}${title} 8方向の総和"><span>°</span></div></div><label class="absence-label"><input id="${base}-absent" type="checkbox">${title}で中心10°以内に視野なし</label></div>`;
}
for(const kind of ['peripheral','central'])$('gp-'+kind).innerHTML=['right','left'].map(eye=>angleCard(kind,eye)).join('');
for(const eye of ['right','left'])$('acuity-'+eye).innerHTML=acuityOptions.map(([v,l])=>`<option value="${v}">${l}</option>`).join('');

function angleValue(kind,eye,mode=state.gpMode){
  const base=`gp-${kind}-${eye}`;
  if($(base+'-absent').checked)return null;
  if(mode==='totals')return numberValue($(base+'-total'));
  const vals=directions.map((_,i)=>numberValue($(base+'-'+i)));
  if(vals.some(v=>Number.isNaN(v)))return NaN;
  if(vals.some(v=>v===null))return null;
  return vals.reduce((sum,value)=>sum+roundGpAngle(value),0);
}
function autoData(){const count=numberValue($('est-count'));return {esterman:count===null?null:state.estMode==='seen'?count:120-count,right:numberValue($('auto-right')),left:numberValue($('auto-left'))};}
function gpData(){return {peripheralRight:angleValue('peripheral','right'),peripheralLeft:angleValue('peripheral','left'),centralRight:angleValue('central','right'),centralLeft:angleValue('central','left'),peripheralRightAbsent:$('gp-peripheral-right-absent').checked,peripheralLeftAbsent:$('gp-peripheral-left-absent').checked,centralRightAbsent:$('gp-central-right-absent').checked,centralLeftAbsent:$('gp-central-left-absent').checked,halfLoss:$('gp-half-loss').value===''?null:$('gp-half-loss').value==='yes'};}
function gpCalculationOptions(input,result){
  const values=state.gpMode==='directions'?Object.fromEntries(['peripheral','central'].map(kind=>[kind,Object.fromEntries(['right','left'].map(eye=>[eye,directions.map((_,i)=>{const value=numberValue($(`gp-${kind}-${eye}-${i}`));return Number.isFinite(value)?roundGpAngle(value):value;})]))])):null;
  return {input,result,directions:values};
}
function gpCalculationText(input,result){return gpCalculationLines(gpCalculationOptions(input,result)).map(row=>`${row.label}：${row.value}`);}
function gpPhotoReportLines(){return ['right','left'].filter(eye=>state.gpPhoto[eye]).map(eye=>`GP ${eye==='right'?'右眼':'左眼'}：${state.gpPhoto[eye].source==='gp-manual-trace'?'手動トレースしたⅠ／2・Ⅰ／4の輪郭と暗点から8方向を計算し、目盛り・中心10°の所見を確認して反映':'写真の目盛り位置、Ⅰ／2・Ⅰ／4の8方向と暗点を目視確認して反映'}`);}
function acuityData(){return {right:$('acuity-right').value,left:$('acuity-left').value};}
function resultLabel(r,short=false){
  if(r.status==='complete')return r.grade===null?(short?'該当なし':'基準に該当しません'):`${r.grade}級`;
  if(r.status==='empty')return '未入力';
  if(r.status==='invalid')return '入力を確認';
  const g=r.possibleGrades;
  if(g.length>1&&!g.includes(null))return g.join('・')+'級の範囲';
  return '判定保留';
}
function showFeedback(id,r){
  const el=$(id);el.classList.toggle('error',r.status==='invalid');
  if(r.status==='empty'){el.replaceChildren();return;}
  const strong=document.createElement('strong');strong.textContent=`手帳：${resultLabel(r)}`;
  const text=document.createElement('span');text.textContent=r.status==='invalid'?r.errors.join(' '):r.reason;
  el.replaceChildren(strong,text);
}
function weightedFormula(r,left,right,unit){
  if(r.details.centralRaw===null||r.details.centralRaw===undefined||left===null||right===null)return `（大きい方 × 3 ＋ 小さい方）÷ 4　→ 四捨五入`;
  return `（${fmt(Math.max(left,right))} × 3 ＋ ${fmt(Math.min(left,right))}）÷ 4 ＝ ${fmt(r.details.centralRaw)} → ${fmt(r.details.central)}${unit}`;
}
function update(){
  const a=autoData(),g=gpData(),v=acuityData();
  const auto=evaluateAuto(a),gp=evaluateGP(g),acuity=evaluateAcuity(v);
  const field=state.fieldMethod==='auto'?auto:gp;
  const combined=combineResults(acuity,field);
  const pension=updatePension({a,g,v,fieldMethod:state.fieldMethod});
  latest={auto,gp,acuity,field,combined,pension,a,g,v};
  all('input[type=number]').forEach(markInput);
  const seen=auto.details.esterman;
  $('est-other').textContent=fmt(state.estMode==='seen'?auto.details.unseen:seen);
  $('est-seen').textContent=fmt(seen);
  $('est-bar').style.width=seen===null?'0':`${seen/120*100}%`;
  $('auto-central').textContent=fmt(auto.details.central);
  $('auto-formula').textContent=weightedFormula(auto,a.left,a.right,'点');
  $('gp-weighted').textContent=fmt(gp.details.central);
  $('gp-formula').textContent=weightedFormula(gp,gp.details.centralLeft,gp.details.centralRight,'°');
  renderGpCalculation($('gp-calculation'),gpCalculationOptions(g,gp));
  $('gp-photo-source').textContent=gpPhotoReportLines().join('。');
  $('gp-photo-source').hidden=!state.gpPhoto.right&&!state.gpPhoto.left;
  for(const kind of ['peripheral','central'])for(const eye of ['right','left']){
    const base=`gp-${kind}-${eye}`,absent=$(base+'-absent').checked;
    $(base+'-sum').textContent=absent?(kind==='central'?'0':'80以下の扱い'):fmt(angleValue(kind,eye));
    all(`#${base}-card input[type=number]`).forEach(el=>{el.disabled=absent;markInput(el);});
  }
  if(v.right&&v.left){
    const rank=code=>acuityOptions.findIndex(x=>x[0]===code);
    const better=rank(v.right)>=rank(v.left)?v.right:v.left;
    const worse=better===v.right?v.left:v.right;
    const label=code=>code==='0.7plus'?'0.7以上':code;
    $('acuity-better').textContent=label(better);$('acuity-worse').textContent=label(worse);
  }else{$('acuity-better').textContent='—';$('acuity-worse').textContent='—';}
  $('right-source').hidden=!state.photo.right;$('left-source').hidden=!state.photo.left;
  showFeedback('auto-feedback',auto);showFeedback('gp-feedback',gp);showFeedback('acuity-feedback',acuity);
  for(const [id,r]of [['field-result',field],['acuity-result',acuity]]){const el=$(id);el.textContent=resultLabel(r,true);el.className=r.status;}
  const grade=$('combined-grade');grade.className='grade';
  if(combined.status==='complete'){
    if(combined.grade===null){grade.textContent='該当なし';grade.classList.add('text-grade');}
    else{grade.replaceChildren(document.createTextNode(String(combined.grade)));const small=document.createElement('small');small.textContent='級';grade.append(small);}
  }else if(combined.status==='invalid'){grade.textContent='入力を確認';grade.classList.add('text-grade');}
  else if(combined.status==='empty'){grade.textContent='—';}
  else{grade.textContent='判定保留';grade.classList.add('text-grade');}
  $('combined-reason').textContent=combined.reason;
  $('combined-index').hidden=combined.details.totalIndex===null;
  $('combined-index').textContent=combined.details.totalIndex===null?'':`視力 ${combined.details.acuityIndex} ＋ 視野 ${combined.details.fieldIndex} ＝ 指数 ${combined.details.totalIndex}`;
  $('field-reason').textContent=field.status==='invalid'?field.errors.join(' '):field.reason;
}
function setTab(tab){
  state.tab=tab;
  $('photo-main-label').textContent=tab==='gp'?'GPの写真を撮影・選択':'右眼・左眼を続けて撮影';
  all('[data-tab]').forEach(b=>{const active=b.dataset.tab===tab;b.classList.toggle('active',active);b.setAttribute('aria-selected',String(active));b.tabIndex=active?0:-1;});
  for(const t of ['auto','gp','acuity'])$('panel-'+t).hidden=t!==tab;
  if(tab==='auto'||tab==='gp'){state.fieldMethod=tab;$('field-method').value=tab;}
  update();
}
all('[data-tab]').forEach(b=>{
  b.addEventListener('click',()=>setTab(b.dataset.tab));
  b.addEventListener('keydown',e=>{const tabs=all('[data-tab]'),i=tabs.indexOf(b);let next;if(e.key==='ArrowRight')next=(i+1)%3;else if(e.key==='ArrowLeft')next=(i+2)%3;else if(e.key==='Home')next=0;else if(e.key==='End')next=2;else return;e.preventDefault();setTab(tabs[next].dataset.tab);tabs[next].focus();});
});
$('field-method').addEventListener('change',()=>{state.fieldMethod=$('field-method').value;update();});
function setScheme(scheme){
  state.scheme=scheme;
  for(const name of ['handbook','pension']){
    const active=name===scheme;
    $('scheme-'+name).setAttribute('aria-selected',String(active));
    $('scheme-'+name).tabIndex=active?0:-1;
    $(name+'-results').hidden=!active;
  }
}
all('[data-scheme]').forEach(button=>{
  button.addEventListener('click',()=>setScheme(button.dataset.scheme));
  button.addEventListener('keydown',event=>{
    if(!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
    event.preventDefault();
    const next=event.key==='Home'?'handbook':event.key==='End'?'pension':state.scheme==='handbook'?'pension':'handbook';
    setScheme(next);$('scheme-'+next).focus();
  });
});
all('[data-est-mode]').forEach(b=>b.addEventListener('click',()=>{
  if(state.estMode===b.dataset.estMode)return;
  const n=numberValue($('est-count'));
  if(n!==null&&Number.isInteger(n)&&n>=0&&n<=120)$('est-count').value=String(120-n);
  state.estMode=b.dataset.estMode;
  renderModes();update();
}));
function renderModes(){
  all('[data-est-mode]').forEach(b=>{const sel=b.dataset.estMode===state.estMode;b.classList.toggle('selected',sel);b.setAttribute('aria-pressed',String(sel));});
  $('est-label').textContent=state.estMode==='seen'?'見えた点数':'見えなかった点数';
  $('est-other-label').textContent=state.estMode==='seen'?'見えなかった点数':'見えた点数';
  all('[data-gp-mode]').forEach(b=>{const sel=b.dataset.gpMode===state.gpMode;b.classList.toggle('selected',sel);b.setAttribute('aria-pressed',String(sel));});
  all('[data-gp-directions]').forEach(el=>el.hidden=state.gpMode!=='directions');
  all('[data-gp-totals]').forEach(el=>el.hidden=state.gpMode!=='totals');
}
all('[data-gp-mode]').forEach(b=>b.addEventListener('click',()=>{
  const next=b.dataset.gpMode;if(next===state.gpMode)return;
  let clearNotice=false;
  for(const kind of ['peripheral','central'])for(const eye of ['right','left']){
    const base=`gp-${kind}-${eye}`,sum=angleValue(kind,eye,'directions');
    if(next==='totals'){
      if(!$(base+'-absent').checked)$(base+'-total').value=Number.isFinite(sum)?String(sum):'';
    }else{
      const total=numberValue($(base+'-total'));
      if(!$(base+'-absent').checked&&total!==sum){directions.forEach((_,i)=>$(base+'-'+i).value='');state.gpPhoto[eye]=null;gpPhotoTool.invalidateReview(eye);if(total!==null)clearNotice=true;}
    }
  }
  state.gpMode=next;renderModes();update();
  if(clearNotice)toast('総和から8方向への自動分配は行いません。各方向の角度を入力してください。');
}));
all('input[type=number],select,input[type=checkbox]').filter(el=>!el.closest('#photo-dialog')).forEach(el=>{
  if(el.id==='field-method')return;
  el.addEventListener('input',()=>{
    if(el.id==='auto-right')state.photo.right=null;
    if(el.id==='auto-left')state.photo.left=null;
    const gpEye=el.id.match(/^gp-(?:central|peripheral)-(right|left)-/);
    if(gpEye){state.gpPhoto[gpEye[1]]=null;gpPhotoTool.invalidateReview(gpEye[1]);}
    update();
  });
});
// Finish a directional entry visibly, rather than changing it while typing.
// A directly entered total is already an aggregate and retains its precision.
all('.angle-input').forEach(input=>input.addEventListener('change',()=>{
  const value=numberValue(input);
  if(Number.isFinite(value)){input.value=String(roundGpAngle(value));update();}
}));

const photoDialog=$('photo-dialog');
const photoTool=createPhotoTool($('photo-tool'),{
  onClose:()=>photoDialog.close(),
  onApply:data=>{
    try{
      const result=preparePhotoResult(data);
      const inputs=Object.entries(result.eyes).map(([eye,reading])=>{
        const input=$('auto-'+eye);if(!input)throw new Error('反映先の入力欄を確認してください。');
        return {input,reading};
      });
      // Both eye results and both destinations have passed validation before
      // changing any input or stored photo result.
      for(const {input,reading} of inputs)input.value=String(reading.count);
      state.photo={...state.photo,...result.eyes};
      setTab('auto');photoDialog.close();
      toast(result.paired?`両眼の10-2を反映しました：26 dB以上 右眼 ${result.eyes.right.count}点・左眼 ${result.eyes.left.count}点`:`${data.eye==='right'?'右眼':'左眼'}の10-2を反映しました：26 dB以上 ${result.eyes[data.eye].count}点`);
      return true;
    }catch(error){toast(error.message);return false;}
  }
});
function openPhoto(options){if(!photoDialog.open)photoDialog.showModal();photoTool.open(options);}
$('photo-main').addEventListener('click',()=>{if(state.tab==='gp')gpPhotoTool.focusCapture();else openPhoto({type:'10-2',eye:'right',paired:true,camera:true});});
$('photo-both').addEventListener('click',()=>openPhoto({type:'10-2',eye:'right',paired:true,camera:true}));
all('button[data-photo-eye]').forEach(b=>b.addEventListener('click',()=>openPhoto({type:'10-2',eye:b.dataset.photoEye})));

const gpPhotoTool=initGPPhoto({mount:$('gp-photo-mount'),onApply:data=>{
  try{
    const result=prepareGpPhotoResult(data);
    const nextGroup=gpPhotoGroupAfterApply(result,state.gpPhotoGroup);
    // Validate both isopters and all destinations before changing the form.
    const targets=['peripheral','central'].map(kind=>({kind,base:`gp-${kind}-${result.eye}`}));
    for(const {base} of targets){
      if(!$(base+'-total')||!$(base+'-absent')||directions.some((_,i)=>!$(base+'-'+i)))throw new Error('GPの反映先を確認してください。');
    }
    for(const {kind,base} of targets){
      result[kind].forEach((value,i)=>$(base+'-'+i).value=String(value));
      $(base+'-total').value=String(result.totals[kind]);
      $(base+'-absent').checked=result.metadata.center10Absent?.[kind]===true;
    }
    state.gpPhoto[result.eye]=result.metadata;
    state.gpPhotoGroup=nextGroup;
    // Keep the current input mode: a photograph of one eye must not erase a
    // total that was entered manually for the other eye.
    setTab('gp');
    const summary=kind=>result.metadata.center10Absent?.[kind]===true?'中心10°以内に視野なし':`${fmt(result.totals[kind])}°`;
    toast(`${result.eye==='right'?'右眼':'左眼'}のGPを反映しました：Ⅰ／4 ${summary('peripheral')}・Ⅰ／2 ${summary('central')}`);
    return true;
  }catch(error){toast(error.message);return {ok:false,message:error.message};}
}});

function makeReport(){
  update();const {auto,gp,acuity,field,combined,pension,a,g,v}=latest;
  const date=new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date());
  const label=code=>code?acuityOptions.find(x=>x[0]===code)?.[1]||'未入力':'未入力';
  const value=(x,unit='')=>x===null||Number.isNaN(x)?'未入力':fmt(x)+unit;
  const lines=['FO 視覚障害 等級チェック','身体障害者手帳・障害年金／入力値に基づく参考結果',`作成：${date}（日本時間）`,'',`採用した視野検査：${state.fieldMethod==='auto'?'エスターマン＋10-2':'GP（ゴールドマン）'}`];
  if(state.fieldMethod==='auto'){
    lines.push(`エスターマン両眼開放視認点数：${value(auto.details.esterman,'点')} / 120点`, `未視認点数：${value(auto.details.unseen,'点')}`,`10-2（26dB以上）右：${value(a.right,'点')} / 68点、左：${value(a.left,'点')} / 68点`,`両眼中心視野視認点数：${value(auto.details.central,'点')}`);
    if(auto.details.centralRaw!==null)lines.push(`計算：${weightedFormula(auto,a.left,a.right,'点')}`);
    for(const eye of ['right','left'])if(state.photo[eye])lines.push(`10-2 ${eye==='right'?'右眼':'左眼'}：写真の読取り候補68点を目視確認して反映`);
  }else{
    for(const kind of ['peripheral','central'])for(const eye of ['right','left']){
      const base=`gp-${kind}-${eye}`,title=kind==='peripheral'?'Ⅰ/4':'Ⅰ/2',side=eye==='right'?'右':'左';
      if($(base+'-absent').checked)lines.push(`${title} ${side}：中心10°以内に視野なし（${kind==='peripheral'?'総和80°以下として扱う':'総和0°として扱う'}）`);
      else lines.push(`${title} ${side} 総和：${value(angleValue(kind,eye),'°')}`);
      if(state.gpMode==='directions'&&!$(base+'-absent').checked)lines.push(`  ${directions.map((d,i)=>`${d} ${value(roundGpAngle(numberValue($(base+'-'+i))),'°')}`).join(' / ')}`);
    }
    lines.push('GPの計算過程',...(state.gpMode==='directions'?[GP_ANGLE_ROUNDING_RULE]:[]),...gpCalculationText(g,gp),...gpPhotoReportLines());
    lines.push(`両眼による視野1/2以上欠損：${g.halfLoss===null?'未評価':g.halfLoss?'はい':'いいえ'}`);
  }
  lines.push('','【身体障害者手帳】',`視野障害：${resultLabel(field)}`,field.status==='invalid'?field.errors.join(' '):field.reason,'',`矯正視力：右 ${label(v.right)} / 左 ${label(v.left)}`,`視力障害：${resultLabel(acuity)}`,acuity.status==='invalid'?acuity.errors.join(' '):acuity.reason,'',`重複を考慮した参考等級：${resultLabel(combined)}`,combined.reason);
  if(combined.details.totalIndex!==null)lines.push(`視力指数${combined.details.acuityIndex} ＋ 視野指数${combined.details.fieldIndex} ＝ ${combined.details.totalIndex}`);
  lines.push('',...pensionReportLines(pension));
  lines.push('','認定基準の確認日：2026年11月27日','手帳出典：厚生労働省 身体障害認定基準・認定要領・等級表','https://www.mhlw.go.jp/content/000615256.pdf','https://www.mhlw.go.jp/content/0000172197.pdf','年金出典：日本年金機構 眼の障害・併合等認定基準・基本的事項','https://www.nenkin.go.jp/service/jukyu/seido/shougainenkin/ninteikijun/20140604.files/3-1-1.pdf','https://www.nenkin.go.jp/service/jukyu/seido/shougainenkin/ninteikijun/20140604.files/3-2-1.pdf','','この記録は入力値の照合結果です。検査の信頼性と個別の認定判断は医師と各制度の認定機関が確認します。');
  lines.push('','【免責事項】',DISCLAIMER_SUMMARY,DISCLAIMER_OCR,DISCLAIMER_LIABILITY);
  return lines.join('\n');
}
$('copy-report').addEventListener('click',async()=>{const report=makeReport();try{if(!navigator.clipboard?.writeText)throw new Error();await navigator.clipboard.writeText(report);toast('計算記録をコピーしました。');}catch{$('report-text').value=report;$('report-dialog').showModal();$('report-text').focus();$('report-text').select();}});
$('close-report').addEventListener('click',()=>$('report-dialog').close());
function makeReportData(){
  const plainText=makeReport();
  const {auto,gp,acuity,field,combined,pension,a,g,v}=latest;
  const date=new Intl.DateTimeFormat('ja-JP',{timeZone:'Asia/Tokyo',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date());
  const label=code=>code?acuityOptions.find(option=>option[0]===code)?.[1]||'未入力':'未入力';
  const val=(n,unit='')=>n===null||n===undefined||!Number.isFinite(n)?'未入力':fmt(n)+unit;
  const inputs=[{label:'矯正視力',value:`右 ${label(v.right)} ／ 左 ${label(v.left)}`}];
  if(state.fieldMethod==='auto'){
    inputs.push({label:'エスターマン視認点数',value:`${val(auto.details.esterman,'点')} ／ 120点`},{label:'10-2（26 dB以上）',value:`右 ${val(a.right,'点')} ／ 左 ${val(a.left,'点')}（各68点）`},{label:'両眼中心視野視認点数',value:val(auto.details.central,'点')});
    if(auto.details.centralRaw!==null)inputs.push({label:'中心視野の計算',value:weightedFormula(auto,a.left,a.right,'点')});
  }else{
    for(const kind of ['peripheral','central']){
      const part=eye=>g[kind+eye+'Absent']?(kind==='central'?'中心10°内なし → 0°':'中心10°内なし → 80°以下扱い'):val(g[kind+eye],'°');
      inputs.push({label:kind==='peripheral'?'Ⅰ／4 周辺視野の総和':'Ⅰ／2 中心視野の総和',value:`右 ${part('Right')} ／ 左 ${part('Left')}`});
    }
    inputs.push({label:'両眼中心視野角度',value:val(gp.details.central,'°')},{label:'両眼視野1/2以上欠損',value:g.halfLoss===null?'未評価':g.halfLoss?'あり':'なし'},{label:'年金：GPの5°面積条件',value:pension.gpExtras.centralFiveDegreeEquivalent===null?'未確認':pension.gpExtras.centralFiveDegreeEquivalent?'該当する':'該当しない'});
    if(pension.gpExtras.requiresClinicalReview)inputs.push({label:'年金：GPの総合認定',value:'Ⅴ／4を含む医師の確認が必要'});
  }
  const note=result=>result.status==='invalid'?result.errors.join(' '):result.reason;
  const pRef=result=>result.details.measurementStatus==='complete'?`併合判定参考表：${result.details.referenceNumber===null?'該当番号なし':result.details.referenceNumber+'号'}`:'入力・所見の確認が必要';
  const gpSteps=state.fieldMethod==='gp'?[...(state.gpMode==='directions'?[GP_ANGLE_ROUNDING_RULE]:[]),...gpCalculationText(g,gp),...gpPhotoReportLines()]:[];
  return {
    title:'FO 視覚障害 等級チェック',createdAt:`${date}（日本時間）`,method:state.fieldMethod==='auto'?'エスターマン＋10-2':'GP（ゴールドマン）',inputs,
    handbook:{title:'身体障害者手帳',acuity:{grade:resultLabel(acuity,true),detail:note(acuity)},field:{grade:resultLabel(field,true),detail:note(field)},combined:{grade:resultLabel(combined,true),detail:note(combined)},calculation:[...gpSteps,...(combined.details.totalIndex===null?[]:[`視力 指数${combined.details.acuityIndex} ＋ 視野 指数${combined.details.fieldIndex} ＝ 合計指数${combined.details.totalIndex}`])],reasons:[]},
    pension:{title:'障害年金',acuity:{grade:pensionResultLabel(pension.acuity),detail:pRef(pension.acuity)},field:{grade:pensionResultLabel(pension.field),detail:pRef(pension.field)},combined:{grade:pensionResultLabel(pension.combined),detail:note(pension.combined)},calculation:[],reasons:pension.combined.status==='partial'?[`確認前の候補：${pension.combined.possibleGrades.map(grade=>grade==='allowance'?'障害手当金相当':grade===null?'数値基準に該当なし':grade+'級相当').join(' ／ ')}`]:[],basic:pension.benefits.basic,employee:pension.benefits.employee,allowance:pension.benefits.showAllowance?pension.benefits.allowance:'',healing:healingLabel(pension.options.healingStatus)},
    notes:['基準確認日：2026年11月27日。',DISCLAIMER_SUMMARY,DISCLAIMER_OCR,'年金の初診日・加入制度・納付要件・認定日、他の障害・前発障害は計算対象外です。',...([v.right,v.left].includes('0.15')?['視力0.15：手帳は0.1に換算、年金は原値0.15で照合。']:[]),DISCLAIMER_LIABILITY],
    sources:[{label:'厚生労働省｜身体障害認定基準',url:'https://www.mhlw.go.jp/content/000615256.pdf'},{label:'日本年金機構｜眼の障害・併合等認定基準',url:'https://www.nenkin.go.jp/service/jukyu/seido/shougainenkin/ninteikijun/20140604.html'}],plainText,
  };
}
setupReportPrinting({makeReport,makeReportData});
$('reset-all').addEventListener('click',()=>$('reset-dialog').showModal());
$('cancel-reset').addEventListener('click',()=>$('reset-dialog').close());
$('confirm-reset').addEventListener('click',()=>{
  all('.inputs-column input[type=number]').forEach(el=>el.value='');
  all('.inputs-column input[type=checkbox]').forEach(el=>el.checked=false);
  $('gp-half-loss').value='';$('acuity-right').value='';$('acuity-left').value='';
  $('pension-gp-five').value='';$('pension-gp-clinical').checked=false;$('pension-healing').value='unknown';
  state.photo={right:null,left:null};state.gpPhoto={right:null,left:null};state.gpPhotoGroup=null;state.estMode='seen';state.gpMode='directions';state.fieldMethod='auto';$('field-method').value='auto';
  photoTool.reset();gpPhotoTool.reset();renderModes();setTab('auto');$('reset-dialog').close();toast('すべての入力をクリアしました。');
});
$('open-guide').addEventListener('click',()=>{$(state.scheme==='pension'?'pension-criteria-details':'criteria-details').open=true;$('reference-section').scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth',block:'start'});});
renderModes();update();
