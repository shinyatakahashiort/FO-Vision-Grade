import {PHOTO_POINTS,photoCellGeometry} from './photo-grid.js';
import {mapPhotoPoint} from './photo-alignment.js';
import {samplePhotoCell} from './photo-sampling.js';
import {parsePhotoThreshold,classifyPhotoThreshold} from './photo-threshold.js';
import {copyPhoto29Verification,PHOTO_29_FULL_RECIPE,PHOTO_29_UNIT_RECIPE} from './photo-ocr-29-verification.js?v=17';
import {copyPhotoBoundaryVerification} from './photo-ocr-boundary-verification.js?v=18';

// This module exports human-reviewed examples. It never updates the OCR model,
// persists images automatically, or sends images to a server.
export const PHOTO_TRAINING_SCHEMA_VERSION=1;
const CROP_WIDTH=240,CROP_HEIGHT=144;
const ALLOWED_STATUSES=new Set(['agreement','below','above','single','learned','reviewed']);
const SAFE_ID=/^[A-Za-z0-9][A-Za-z0-9_-]{2,63}$/;
const encoder=new TextEncoder();
const abortError=()=>Object.assign(new Error('学習用データの作成を中止しました。'),{name:'AbortError'});
const assertActive=signal=>{if(signal?.aborted)throw abortError();};
const eyeLabel=eye=>eye==='right'?'右眼':'左眼';
const safeNumber=value=>typeof value==='number'&&Number.isFinite(value)?value:null;
const OCR_RECIPES=new Set(['screen-binary-v1','compact-binary-v1','grayscale-v1','raw-roi-binary2x-v1',PHOTO_29_FULL_RECIPE,PHOTO_29_UNIT_RECIPE]);
function pageSegMode(value){
  const parsed=typeof value==='string'&&/^\d{1,2}$/.test(value)?Number(value):value;
  return Number.isInteger(parsed)&&parsed>=0&&parsed<=13?parsed:null;
}

function copyCandidates(candidates){
  return (Array.isArray(candidates)?candidates:[]).slice(0,32).map(candidate=>({
    method:['lstm','legacy'].includes(candidate?.method)?candidate.method:'unknown',
    raw:typeof candidate?.raw==='string'?candidate.raw.replace(/\0/g,'').slice(0,128):'',
    confidence:safeNumber(candidate?.confidence),
    threshold_factor:safeNumber(candidate?.thresholdFactor),
    page_seg_mode:pageSegMode(candidate?.pageSegMode),
    ...(OCR_RECIPES.has(candidate?.recipe)?{preprocess_recipe:candidate.recipe}:{})
  }));
}

function copyLearnedPrediction(check){
  if(!check||typeof check!=='object'||typeof check.modelVersion!=='string'||!check.modelVersion.trim())return null;
  const score=safeNumber(check.scoreAbove),verification=copyPhoto29Verification(check.digitVerification),boundary=copyPhotoBoundaryVerification(check.boundaryVerification);
  return {
    model_version:check.modelVersion.replace(/\0/g,'').slice(0,80),
    class_label:['above','below'].includes(check.label)?check.label:null,
    score_above:score!==null&&score>=0&&score<=1?score:null,
    reliable:check.reliable===true,quality:check.quality===true,
    reason:typeof check.reason==='string'?check.reason.replace(/\0/g,'').slice(0,120):'',
    decision_reason:['agreement','disagreement','unchanged','digit-verification','boundary-verification','number-verification'].includes(check.decisionReason)?check.decisionReason:null,
    ...(verification?{digit_verification:{
      rule:verification.rule,recipe:verification.recipe,outcome:verification.outcome,
      full_candidates:copyCandidates(verification.fullCandidates),
      unit_candidates:copyCandidates(verification.unitCandidates)
    }}:{}),
    ...(boundary?{boundary_verification:{
      rule:boundary.rule,recipe:boundary.recipe,mode:boundary.mode,outcome:boundary.outcome,target:boundary.target,
      full_candidates:copyCandidates(boundary.fullCandidates),
      unit_candidates:copyCandidates(boundary.unitCandidates)
    }}:{})
  };
}

/** Validate every chart before writing any crop; return immutable metadata copies. */
export function validatePhotoTrainingDocuments(documents,groupId){
  if(typeof groupId!=='string'||!SAFE_ID.test(groupId))throw new Error('学習用IDは半角英数字で始まる、英数字・ハイフン・下線の3〜64文字で入力してください。氏名や患者番号は使わないでください。');
  if(!Array.isArray(documents)||documents.length<1||documents.length>2)throw new Error('保存する確認済みの眼を選んでください。');
  const eyes=new Set(),chartIds=new Set();
  return documents.map(doc=>{
    if(!['right','left'].includes(doc?.eye)||eyes.has(doc.eye))throw new Error('左右眼が重複しています。保存対象を確認してください。');
    eyes.add(doc.eye);
    if(typeof doc.chartId!=='string'||!SAFE_ID.test(doc.chartId)||chartIds.has(doc.chartId))throw new Error('画像の学習用IDが正しくありません。画像を選び直してください。');
    chartIds.add(doc.chartId);
    const label=eyeLabel(doc.eye);
    if(doc.typeConfirmed!==true||doc.reviewConfirmed!==true)throw new Error(`${label}の検査種類・枠と、68点すべての照合を確認してから保存してください。`);
    if(doc.analysisState==='reading')throw new Error(`${label}を解析中です。解析と確認を終えてから保存してください。`);
    if(!Array.isArray(doc.values)||doc.values.length!==68||!Array.isArray(doc.statuses)||doc.statuses.length!==68)throw new Error(`${label}の68点がそろっていません。`);
    const pixels=doc.sourcePixels,width=pixels?.width,height=pixels?.height;
    if(!Number.isInteger(width)||!Number.isInteger(height)||width<=0||height<=0||width>3000||height>3000||!ArrayBuffer.isView(pixels?.data)||pixels.data.BYTES_PER_ELEMENT!==1||pixels.data.length!==width*height*4)throw new Error(`${label}の画像を読み込めません。画像を選び直してください。`);
    const matrix=doc.alignment?.matrix;
    if(doc.alignment?.valid!==true||!Array.isArray(matrix)||matrix.length!==9||!matrix.every(Number.isFinite))throw new Error(`${label}の10°目盛りの位置合わせを確認してください。`);
    const [a,b,c,d,e,f,g,h,k]=matrix;
    const determinant=a*(e*k-f*h)-b*(d*k-f*g)+c*(d*h-e*g);
    if(!Number.isFinite(determinant)||Math.abs(determinant)<1e-10)throw new Error(`${label}の切り抜き位置を確認してください。`);
    const geometryOptions={gapX:doc.gapX??1,gapY:doc.gapY??1,windowSize:doc.windowSize??'wide'};
    const points=PHOTO_POINTS.map((point,index)=>{
      const value=parsePhotoThreshold(doc.values[index]),status=doc.statuses[index];
      if(value===null||!ALLOWED_STATUSES.has(status))throw new Error(`${label}の${index+1}点目が未確認です。元画像と照合してから保存してください。`);
      const geometry=photoCellGeometry(index,geometryOptions),{u,v,bounds}=geometry;
      const corners=[[u-bounds.left,v-bounds.top],[u+bounds.right,v-bounds.top],[u+bounds.right,v+bounds.bottom],[u-bounds.left,v+bounds.bottom]];
      const denominators=corners.map(([x,y])=>g*x+h*y+k);
      const sameSign=denominators.every(n=>Number.isFinite(n)&&n>1e-9)||denominators.every(n=>Number.isFinite(n)&&n< -1e-9);
      const withinImage=sameSign&&corners.every(([x,y])=>{
        const p=mapPhotoPoint(matrix,x,y);
        return Number.isFinite(p.x)&&Number.isFinite(p.y)&&p.x>=0&&p.y>=0&&p.x<=width&&p.y<=height;
      });
      if(!withinImage)throw new Error(`${label}の${index+1}点目の切り抜きが画像外に出ています。数字全体が入るように位置合わせを調整してください。`);
      // Old documents and runs that did not complete image inference retain
      // the original export shape. Never reconstruct a prediction from the
      // final human value, current status or the currently installed model.
      const learnedPrediction=doc.learnedState==='ready'?copyLearnedPrediction(doc.learnedChecks?.[index]):null;
      return {
        index,point_index:index+1,row:point.row+1,col:point.col+1,x_deg:point.x,y_deg:point.y,
        image_path:`images/${doc.chartId}/${String(index+1).padStart(2,'0')}.png`,
        class_label:classifyPhotoThreshold(value),
        label_source:status==='reviewed'?'point_review':'whole_chart_review',
        exact_text:'',decision_value:String(value),ocr_status:status,
        ocr_candidates:copyCandidates(doc.candidates?.[index]),
        ...(learnedPrediction?{learned_prediction:learnedPrediction}:{}),geometry
      };
    });
    const diagnostics=points.map(point=>point.learned_prediction).filter(Boolean);
    const learnedModel=diagnostics.length?{
      state:'ready',model_versions:[...new Set(diagnostics.map(check=>check.model_version))],
      prediction_count:diagnostics.length,predictions_are_ground_truth:false,score_is_accuracy:false
    }:null;
    return {
      chartId:doc.chartId,eye:doc.eye,sourcePixels:pixels,matrix:[...matrix],
      ...geometryOptions,screenMode:doc.screenMode===true,points,learnedModel
    };
  });
}

const CSV_COLUMNS=['group_id','chart_id','eye','point_index','row','col','x_deg','y_deg','image_path','class_label','label_source','exact_text','decision_value'];
const csvField=value=>`"${String(value??'').replace(/"/g,'""')}"`;
export function createPhotoTrainingCsv(charts,groupId){
  const rows=[CSV_COLUMNS.join(',')];
  for(const chart of charts)for(const point of chart.points){
    const row={group_id:groupId,chart_id:chart.chartId,eye:chart.eye,...point};
    rows.push(CSV_COLUMNS.map(key=>csvField(row[key])).join(','));
  }
  return rows.join('\r\n')+'\r\n';
}

const CRC_TABLE=Uint32Array.from({length:256},(_,value)=>{
  let crc=value;
  for(let bit=0;bit<8;bit++)crc=(crc&1)?0xedb88320^(crc>>>1):crc>>>1;
  return crc>>>0;
});
export function photoTrainingCrc32(bytes){
  let crc=0xffffffff;
  for(const byte of bytes)crc=CRC_TABLE[(crc^byte)&255]^(crc>>>8);
  return (crc^0xffffffff)>>>0;
}

/** Small standard ZIP writer. PNG is already compressed; STORE avoids a dependency. */
export function createPhotoTrainingZip(files,{date=new Date()}={}){
  if(!Array.isArray(files)||!files.length||files.length>65535)throw new Error('保存するファイル数が正しくありません。');
  if(!(date instanceof Date)||!Number.isFinite(date.getTime()))throw new Error('ファイルの日付が正しくありません。');
  const year=Math.min(2107,Math.max(1980,date.getUTCFullYear()));
  const dosTime=(date.getUTCHours()<<11)|(date.getUTCMinutes()<<5)|Math.floor(date.getUTCSeconds()/2);
  const dosDate=((year-1980)<<9)|((date.getUTCMonth()+1)<<5)|date.getUTCDate();
  const chunks=[],central=[],seen=new Set();let offset=0,centralSize=0;
  for(const file of files){
    if(typeof file?.name!=='string'||!file.name||file.name.startsWith('/')||/[\\\x00-\x1f]/.test(file.name)||file.name.split('/').some(part=>!part||part==='.'||part==='..')||seen.has(file.name))throw new Error('保存するファイル名が正しくありません。');
    seen.add(file.name);
    const name=encoder.encode(file.name),data=file.data instanceof Uint8Array?file.data:typeof file.data==='string'?encoder.encode(file.data):null;
    if(!data||name.length>65535||data.byteLength>0xffffffff||offset+30+name.length+data.byteLength>0xffffffff)throw new Error('学習用データが大きすぎます。');
    const crc=photoTrainingCrc32(data),local=new Uint8Array(30+name.length),lv=new DataView(local.buffer);
    lv.setUint32(0,0x04034b50,true);lv.setUint16(4,20,true);lv.setUint16(6,0x0800,true);lv.setUint16(8,0,true);
    lv.setUint16(10,dosTime,true);lv.setUint16(12,dosDate,true);lv.setUint32(14,crc,true);
    lv.setUint32(18,data.byteLength,true);lv.setUint32(22,data.byteLength,true);lv.setUint16(26,name.length,true);local.set(name,30);
    const record=new Uint8Array(46+name.length),cv=new DataView(record.buffer);
    cv.setUint32(0,0x02014b50,true);cv.setUint16(4,20,true);cv.setUint16(6,20,true);cv.setUint16(8,0x0800,true);cv.setUint16(10,0,true);
    cv.setUint16(12,dosTime,true);cv.setUint16(14,dosDate,true);cv.setUint32(16,crc,true);
    cv.setUint32(20,data.byteLength,true);cv.setUint32(24,data.byteLength,true);cv.setUint16(28,name.length,true);cv.setUint32(42,offset,true);record.set(name,46);
    chunks.push(local,data);central.push(record);centralSize+=record.byteLength;offset+=local.byteLength+data.byteLength;
  }
  if(centralSize>0xffffffff||offset+centralSize>0xffffffff)throw new Error('学習用データが大きすぎます。');
  const end=new Uint8Array(22),ev=new DataView(end.buffer);
  ev.setUint32(0,0x06054b50,true);ev.setUint16(8,files.length,true);ev.setUint16(10,files.length,true);ev.setUint32(12,centralSize,true);ev.setUint32(16,offset,true);
  return new Blob([...chunks,...central,end],{type:'application/zip'});
}

function waitWithDeadline(work,signal,timeoutMs=1800){
  return new Promise((resolve,reject)=>{
    let settled=false,timer;
    const cleanup=()=>{clearTimeout(timer);signal?.removeEventListener('abort',onAbort);};
    const finish=(callback,value)=>{if(settled)return;settled=true;cleanup();callback(value);};
    const onAbort=()=>finish(reject,abortError());
    signal?.addEventListener('abort',onAbort,{once:true});
    if(signal?.aborted){onAbort();return;}
    timer=setTimeout(()=>finish(reject,new Error('画像の変換に時間がかかっています。')),timeoutMs);
    Promise.resolve().then(work).then(value=>finish(resolve,value),error=>finish(reject,error));
  });
}

function validatePng(bytes){
  const signature=[137,80,78,71,13,10,26,10];
  if(!(bytes instanceof Uint8Array)||bytes.length<33||signature.some((byte,index)=>bytes[index]!==byte))throw new Error('切り抜き画像をPNGに変換できませんでした。');
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  if(view.getUint32(8)!==13||view.getUint32(12)!==0x49484452||view.getUint32(16)!==CROP_WIDTH||view.getUint32(20)!==CROP_HEIGHT)throw new Error('切り抜き画像のサイズが正しくありません。');
  return bytes;
}

/** Encode one crop, falling back when a browser leaves canvas.toBlob pending. */
export async function encodePhotoTrainingPng(cell,{signal,createCanvas=()=>document.createElement('canvas'),timeoutMs=1800,encodingState}={}){
  assertActive(signal);
  const canvas=createCanvas();canvas.width=cell.width;canvas.height=cell.height;
  try{
    const context=canvas.getContext('2d');if(!context)throw new Error('画像の保存に必要な描画機能を利用できません。');
    const pixels=context.createImageData(cell.width,cell.height);pixels.data.set(cell.data);context.putImageData(pixels,0,0);
    try{
      if(encodingState?.preferDataURL)throw new Error('using previously successful PNG fallback');
      if(typeof canvas.toBlob!=='function')throw new Error('toBlob unavailable');
      const blob=await waitWithDeadline(()=>new Promise((resolve,reject)=>{
        canvas.toBlob(value=>value?resolve(value):reject(new Error('empty PNG')),'image/png');
      }),signal,timeoutMs);
      const buffer=await waitWithDeadline(()=>blob.arrayBuffer(),signal,timeoutMs);
      assertActive(signal);return validatePng(new Uint8Array(buffer));
    }catch(error){
      assertActive(signal);
      const url=canvas.toDataURL('image/png');
      if(typeof url!=='string'||!url.startsWith('data:image/png;base64,')||url.length>2*1024*1024)throw new Error('切り抜き画像を保存できませんでした。もう一度お試しください。',{cause:error});
      const raw=atob(url.slice(url.indexOf(',')+1)),bytes=Uint8Array.from(raw,char=>char.charCodeAt(0));
      assertActive(signal);const png=validatePng(bytes);
      // A stalled browser encoder should delay the first crop only, not all68.
      if(encodingState)encodingState.preferDataURL=true;
      return png;
    }
  }finally{canvas.width=0;canvas.height=0;}
}

function randomSuffix(){
  if(globalThis.crypto?.getRandomValues){const bytes=new Uint8Array(6);globalThis.crypto.getRandomValues(bytes);return [...bytes].map(value=>value.toString(16).padStart(2,'0')).join('');}
  return Math.random().toString(36).slice(2,10).padEnd(8,'0');
}

function readmeText(summary){
  return `FO 視覚障害 等級チェック — 10-2 学習用データ\n\n`+
    `保存対象: ${summary.eyeCount}眼・${summary.pointCount}点（26 dB未満 ${summary.below}点 / 26 dB以上 ${summary.above}点）\n`+
    `学習用ID: ${summary.groupId}\n\n`+
    `このZIPは人が確認した画像と判定を保存するものです。モデルの学習・更新は行いません。\n`+
    `images/: 数字部分だけの240×144 PNG。元画像から位置補正して切り抜き、二値化はしていません。原票全体、元のファイル名、元画像のEXIF情報は引き継ぎません。PNGには画像サイズや色空間などの一般的な情報が含まれる場合があります。\n`+
    `labels.csv: UTF-8。class_labelはbelow（26 dB未満）/ above（26 dB以上）。境界は26 dBです。\n`+
    `label_source: point_reviewは点ごとの手動確認、whole_chart_reviewは全68点を元画像と照合した確認です。未確認の眼は保存しません。\n`+
    `exact_textは空欄です。「未満／以上」の確認から正確な印字数字を推測しません。decision_valueとmanifestのocr_candidatesは診断用情報で、文字認識の正解には使わないでください。\n`+
    `manifest.json: 左右眼・点の位置・切り抜き条件・OCR候補・ラベルの由来。row/col/point_indexは1から始まります。x_degは画像の右が正、y_degは上が正です。左右眼で反転しません。OCR候補には、実際に使ったpage_seg_modeと、記録がある場合はpreprocess_recipe（読取り前の画像処理）を保存します。古い候補に処理条件を後付けしません。\n\n`+
    `画像判定を実行できた眼では、learned_modelと各点のlearned_predictionに、実際に使用したモデル版・修正前の予測・判定理由を追加します。手動修正後も元の予測を保持し、人の正解ラベルとは分けます。score_aboveは26 dB以上に対する未校正のモデルスコアで、正答率や測定された精度ではありません。古いデータや画像判定を実行していない眼では省略されます。\n`+
    `29と23の追加確認を実行した点では、learned_predictionのdigit_verificationに実際の確認結果を保存します。full_candidatesは数字全体、unit_candidatesは切り分けた一の位のOCR候補です。一の位の「9」は文字の確認情報として扱い、感度dBの候補と区別します。境界付近の追加確認や13から18の数値修正は、boundary_verificationにmode・target・判定結果と数字全体／一の位の候補を分けて保存します。targetは実際に照合できた数字で、確認できなかった場合はnullです。元のocr_candidatesはそのまま保持し、追加確認を行っていない点に診断情報を補いません。これらも文字認識の正解には使わないでください。\n\n`+
    `学習に使う前に\n`+
    `1. 切り抜きに数字全体が入り、人が確認した判定と対応することを再確認します。読めない画像・欠けた数字は学習対象から除いてください。\n`+
    `2. 同じ人の左右眼・別の検査・撮り直しは同じgroup_idで管理し、学習用と評価用に分散させません。匿名IDを再利用し、氏名・患者番号は入れません。\n`+
    `3. 同じchart_idとpoint_indexの再保存は重複です。矛盾したラベルを混ぜず、確認して採用する版を決めてください。\n`+
    `4. 誤読例だけでなく、正しく読めた例も含めます。未使用の人・検査の画像で、26 dBをまたぐ誤判定と要確認の数を評価します。\n`+
    `5. Tesseract等の文字認識を学習する場合は、別途、実際の印字文字列（例: 25、26、<0）を人が入力する必要があります。\n`;
}

/** Build a local file only. encodeCell/yieldTask/date are injectable for verification. */
export async function createPhotoTrainingArchive({documents,groupId,signal,onProgress,encodeCell=encodePhotoTrainingPng,yieldTask=()=>new Promise(resolve=>setTimeout(resolve,0)),date=new Date()}={}){
  assertActive(signal);
  if(!(date instanceof Date)||!Number.isFinite(date.getTime()))throw new Error('保存するファイルの日付が正しくありません。');
  const charts=validatePhotoTrainingDocuments(documents,groupId),total=charts.length*68,files=[],encodingState={};
  const eyes=charts.map(chart=>({eye:chart.eye,chartId:chart.chartId,pointCount:68,below:chart.points.filter(point=>point.class_label==='below').length,above:chart.points.filter(point=>point.class_label==='above').length}));
  const summary={groupId,eyeCount:charts.length,pointCount:total,below:eyes.reduce((sum,eye)=>sum+eye.below,0),above:eyes.reduce((sum,eye)=>sum+eye.above,0),eyes};
  onProgress?.({completed:0,total});
  let completed=0;
  for(const chart of charts)for(const point of chart.points){
    assertActive(signal);
    const {u,v,bounds}=point.geometry;
    const cell=samplePhotoCell(chart.sourcePixels,chart.matrix,u,v,CROP_WIDTH,CROP_HEIGHT,bounds);
    const bytes=validatePng(await encodeCell(cell,{signal,encodingState}));
    assertActive(signal);files.push({name:point.image_path,data:bytes});completed++;
    onProgress?.({completed,total});
    if(completed%4===0){await yieldTask();assertActive(signal);}
  }
  const manifest={
    schema_version:PHOTO_TRAINING_SCHEMA_VERSION,exporter:'fo-vision-grade-photo-training-v1',created_at:date.toISOString(),
    task:'10-2-binary-threshold',threshold_db:26,group_id:groupId,summary,
    labels:{below:'<26 dB',above:'>=26 dB',exact_text:'Not provided; binary confirmation is not exact transcription'},
    crop:{width:CROP_WIDTH,height:CROP_HEIGHT,format:'PNG',processing:'raw-source-perspective-rectification-no-binarization'},
    ocr:{engine:'Tesseract.js 7.0.0',methods:['lstm','legacy'],candidates_are_ground_truth:false},
    coordinate_system:{indices:'1-based',x_deg:'positive right in printed field',y_deg:'positive up in printed field',eye_mirroring:false},
    charts:charts.map(chart=>({
      chart_id:chart.chartId,eye:chart.eye,source_width:chart.sourcePixels.width,source_height:chart.sourcePixels.height,
      type_confirmed:true,whole_chart_review_confirmed:true,
      geometry:{matrix:chart.matrix,gap_x:chart.gapX,gap_y:chart.gapY,window_size:chart.windowSize},
      ocr_screen_mode:chart.screenMode,
      ...(chart.learnedModel?{learned_model:chart.learnedModel}:{}),
      points:chart.points.map(({index,geometry,...point})=>point)
    }))
  };
  files.push({name:'labels.csv',data:createPhotoTrainingCsv(charts,groupId)});
  files.push({name:'manifest.json',data:JSON.stringify(manifest,null,2)+'\n'});
  files.push({name:'README.txt',data:readmeText(summary)});
  assertActive(signal);
  const blob=createPhotoTrainingZip(files,{date}),stamp=date.toISOString().slice(0,10).replace(/-/g,'');
  return {blob,filename:`fo-10-2-training-${stamp}-${randomSuffix()}.zip`,manifest,summary};
}
