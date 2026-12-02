import {createGpCalibration,gpPoint,gpDirectionAngles,GP_PHOTO_DETECTOR_VERSION} from './gp-photo-engine.js?v=27';
import {createPhotoTrainingZip} from './photo-training-export.js';
import {validateGpTraces,measureGpTraces,gpTraceImageToField} from './gp-trace-geometry.js?v=31';
import {buildGpTraceMasks,gpMaskRgba,GP_TRACE_MASK_MEANINGS} from './gp-trace-training-masks.js?v=28';
import {snapshotGpAutomaticPrediction} from './gp-photo-provenance.js?v=27';
import {GP_SCOTOMA_DEPTH_OPTIONS,gpScotomaDepthOption,hasCompleteGpScotomaDepths} from './gp-scotoma-depth.js?v=27';
import {resolveGpTraceContours,GP_TRACE_CURVE_ALGORITHM,GP_TRACE_CURVE_TOLERANCE} from './gp-trace-curves.js?v=28';

export const GP_TRAINING_SCHEMA_VERSION=2;
const KINDS=['central','peripheral'];
const LABELS=['上','内上','内','内下','下','外下','外','外上'];
const finite=value=>typeof value==='number'&&Number.isFinite(value);
const round=value=>Number(value.toFixed(4));
const copyPoints=points=>Object.fromEntries(['up','right','down','left'].map(key=>[key,{x:round(points[key].x),y:round(points[key].y)}]));
function active(signal){if(signal?.aborted)throw new DOMException('保存を中止しました。','AbortError');}
function validPixels(image){return image&&Number.isInteger(image.width)&&Number.isInteger(image.height)&&image.width>=32&&image.height>=32&&image.width<=2500&&image.height<=2500&&image.data instanceof Uint8ClampedArray&&image.data.length===image.width*image.height*4;}
function validGroup(groupId){if(!/^gp-[0-9]{6}$/.test(groupId))throw new Error('学習用の匿名番号が正しくありません。');}
function validCollection(id){if(!/^gpcol-[a-f0-9]{16}$/.test(id||''))throw new Error('データ収集の匿名番号が正しくありません。');}
function hasManualAnnotation(traces){return Boolean(traces&&(KINDS.some(kind=>traces[kind]?.polygons?.length||traces[kind]?.reviewed||traces[kind]?.absent||traces[kind]?.central10Absent)||traces.scotomas?.regions?.length||traces.scotomas?.reviewed||traces.scotomas?.absent));}
function hasCurvedContours(traces){return Boolean(traces&&(KINDS.some(kind=>traces[kind].smoothing?.some(value=>value>0))||traces.scotomas.regions.some(region=>region.smoothing>0)));}
function confirmedCandidateDepths(doc){
  if(doc.scotomaDepths===undefined)return null;
  if(!doc.scotomaDepths||typeof doc.scotomaDepths!=='object'||Array.isArray(doc.scotomaDepths))throw new Error('暗点候補の深さの確認内容が正しくありません。');
  const entries=Object.entries(doc.scotomaDepths);
  if(entries.length>256)throw new Error('暗点候補の数が多すぎます。');
  const identifiers=new Set((Array.isArray(doc.analysis?.scotomaComponents)?doc.analysis.scotomaComponents:[]).map(candidate=>candidate?.id).filter(id=>/^dark-[1-9][0-9]{0,5}$/.test(id)));
  if(doc.scotomaDeductionsApplied===true&&(!entries.length||entries.length!==identifiers.size))throw new Error('差引きに使うすべての暗点候補の深さを確認してください。');
  const choices=entries.map(([id,depth])=>{
    if(!identifiers.has(id))throw new Error('暗点候補が更新されています。深さを確認し直してから保存してください。');
    const option=gpScotomaDepthOption(depth),excluded=depth==='excluded';
    if(!option&&!excluded)throw new Error('暗点候補の深さを「Ⅰ／2以上」「Ⅰ／4以上」から選んでください。');
    return {candidate_id:id,depth:option?option.value:null,excluded,applies_to:option?option.appliesTo:null};
  }).sort((a,b)=>a.candidate_id.localeCompare(b.candidate_id,undefined,{numeric:true}));
  return {source:'human-selected-depth-for-automatic-candidates',geometry_is_automatic:true,segmentation_ground_truth:false,
    applied_to_numeric_deductions:doc.scotomaDeductionsApplied===true,choices};
}
function checkedManualTraces(doc,source){
  if(doc.traceDraftPending===true)throw new Error('描きかけのトレースがあります。輪郭を閉じて確認し、トレースから角度を計算し直してください。');
  if(!doc.traceData)return {traces:null,traceMeasurement:null};
  const traces=validateGpTraces(doc.traceData,{width:source.width,height:source.height,requireReviewed:false});
  if(!hasManualAnnotation(traces))return {traces:null,traceMeasurement:null};
  if(doc.traceAppliedRevision!==traces.revision)throw new Error('トレースが未反映、または修正されています。トレースから角度を計算し直し、8方向を確認してから保存してください。');
  validateGpTraces(traces,{width:source.width,height:source.height,requireReviewed:true});
  const traceMeasurement=measureGpTraces(traces,{points:doc.points,eye:doc.eye,width:source.width,height:source.height,maxDegrees:100});
  for(let i=0;i<8;i++)for(const kind of KINDS)for(const field of ['outer','deduct']){
    const actual=doc.rows?.[i]?.[kind]?.[field],expected=traceMeasurement.rows[i][kind][field];
    if(!finite(actual)||Math.abs(actual-expected)>1e-7)throw new Error('トレースと確認した角度が一致しません。トレースから角度を計算し直してから保存してください。');
  }
  // All downstream cropping, masks and primary polygon annotations use the
  // sampled curve. Original control points are kept separately for editing.
  return {traces:resolveGpTraceContours(traces),traceMeasurement,traceEditingControls:hasCurvedContours(traces)?traces:null};
}

export function validateGpTrainingDocuments(documents,groupId){
  validGroup(groupId);
  if(!Array.isArray(documents)||!documents.length||documents.length>2)throw new Error('確認済みの右眼・左眼を1〜2眼選んでください。');
  const collectionId=documents[0]?.collectionId;validCollection(collectionId);
  const used=new Set();
  return documents.map(doc=>{
    if(!['right','left'].includes(doc?.eye)||used.has(doc.eye))throw new Error('左右眼が重複しているか、選択されていません。');used.add(doc.eye);
    if(doc.groupId!==groupId)throw new Error('同じ匿名番号の画像だけを一緒に保存できます。');
    if(doc.collectionId!==collectionId)throw new Error('異なるデータ収集の画像は一緒に保存できません。');
    if(doc.confirmed!==true||doc.aligned!==true)throw new Error('目盛り・全8方向・暗点の確認が終わった写真だけ保存できます。');
    if(!/^[a-z0-9_-]{1,48}$/.test(doc.chartId||''))throw new Error('画像の匿名番号が正しくありません。');
    const source=doc.sourcePixels;if(!validPixels(source))throw new Error('写真の画像データを読み込めません。');
    const calibration=createGpCalibration(doc.points);
    for(const p of Object.values(doc.points))if(p.x<0||p.y<0||p.x>=source.width||p.y>=source.height)throw new Error('30°の位置が写真の外にあります。');
    if(!Array.isArray(doc.rows)||doc.rows.length!==8)throw new Error('8方向の読取り・確認データが必要です。');
    const angles=gpDirectionAngles(doc.eye),predictions=doc.analysis?.directions;
    if(predictions&&(!Array.isArray(predictions)||predictions.length!==8||predictions.some((d,i)=>d.angle!==angles[i])))throw new Error('読取り結果の左右・8方向が一致しません。');
    const rows=[...doc.rows].map((row,index)=>{
      const angle=angles[index];
      const values=Object.fromEntries(KINDS.map(kind=>{const v=row?.[kind];if(!finite(v?.outer)||!finite(v?.deduct)||v.outer<0||v.outer>100||v.deduct<0||v.deduct>v.outer)throw new Error('未入力または不正な角度があるため保存できません。');return [kind,{outer:round(v.outer),deduct:round(v.deduct),net:round(v.outer-v.deduct)}];}));
      return {label:LABELS[index],angle,...values};
    });
    for(const kind of KINDS)if(rows.reduce((sum,row)=>sum+row[kind].net,0)>720.0000001)throw new Error('角度の総和が範囲を超えています。');
    for(const row of rows)for(const kind of KINDS){const p=gpPoint(calibration,row.angle,row[kind].outer);if(!finite(p.x)||!finite(p.y)||p.x<0||p.y<0||p.x>=source.width||p.y>=source.height)throw new Error('線の交点が写真の外です。写真全体が入る画像で確認してから学習用に保存してください。');}
    const {traces,traceMeasurement,traceEditingControls}=checkedManualTraces(doc,source);
    const automatic=snapshotGpAutomaticPrediction(doc.analysis,angles);
    return {eye:doc.eye,groupId,collectionId,chartId:doc.chartId,sourcePixels:source,calibration,points:copyPoints(doc.points),rows,traces,traceMeasurement,traceEditingControls:traceEditingControls||null,scotomaDepthChoices:confirmedCandidateDepths(doc),
      prediction:{...automatic,calibration_points_initial:doc.initialPoints?copyPoints(doc.initialPoints):null,calibration_points_used:copyPoints(doc.points),directions:automatic.directions.map((direction,i)=>({label:LABELS[i],...direction})),colour_samples:Object.fromEntries(KINDS.map(kind=>[kind,(doc.colourSamples?.[kind]||[]).filter(p=>finite(p.x)&&finite(p.y)).slice(0,8).map(p=>({x:round(p.x),y:round(p.y)}))]))}};
  });
}

function translatePoints(points,box){return points?Object.fromEntries(Object.entries(points).map(([key,p])=>[key,{x:round(p.x-box.x),y:round(p.y-box.y)}])):null;}
function traceVertices(traces){return traces?[...KINDS.flatMap(kind=>traces[kind].polygons.flat()),...traces.scotomas.regions.flatMap(region=>region.points)]:[];}
function convexHull(points){
  const sorted=points.filter(p=>finite(p?.x)&&finite(p?.y)).map(p=>({x:p.x,y:p.y})).sort((a,b)=>a.x-b.x||a.y-b.y);
  const cross=(a,b,c)=>(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x),lower=[],upper=[];
  for(const p of sorted){while(lower.length>1&&cross(lower[lower.length-2],lower[lower.length-1],p)<=0)lower.pop();lower.push(p);}
  for(let i=sorted.length-1;i>=0;i--){const p=sorted[i];while(upper.length>1&&cross(upper[upper.length-2],upper[upper.length-1],p)<=0)upper.pop();upper.push(p);}
  lower.pop();upper.pop();return lower.concat(upper);
}
function translateTraces(traces,box){
  if(!traces)return null;const point=p=>({x:p.x-box.x,y:p.y-box.y});
  return {schemaVersion:traces.schemaVersion,revision:traces.revision,
    ...Object.fromEntries(KINDS.map(kind=>[kind,{polygons:traces[kind].polygons.map(p=>p.map(point)),reviewed:traces[kind].reviewed,absent:traces[kind].absent,central10Absent:traces[kind].central10Absent===true,...(traces[kind].smoothing!==undefined?{smoothing:[...traces[kind].smoothing]}:{}),...(kind==='peripheral'?{calculationRegionIndex:traces[kind].calculationRegionIndex??(traces[kind].polygons.length===1?0:null)}:{})}])),
    scotomas:{reviewed:traces.scotomas.reviewed,absent:traces.scotomas.absent,regions:traces.scotomas.regions.map(region=>({points:region.points.map(point),appliesTo:region.appliesTo,...(region.depth!==undefined?{depth:region.depth}:{}),...(region.smoothing!==undefined?{smoothing:region.smoothing}:{})}))}};
}

/** Only the calibrated diagram area survives; all excluded pixels become opaque white. */
export function prepareGpTrainingImages(documents,groupId){
  return validateGpTrainingDocuments(documents,groupId).map(doc=>{
    const source=doc.sourcePixels,vertices=traceVertices(doc.traces);
    let radius=Math.max(34,...doc.rows.flatMap(row=>KINDS.map(kind=>row[kind].outer+4)));
    for(const vertex of vertices){const p=gpTraceImageToField(doc.calibration,vertex);radius=Math.max(radius,Math.hypot(p.x,p.y)+4);}
    radius=Math.min(100,radius);
    let polygon=Array.from({length:120},(_,i)=>gpPoint(doc.calibration,i*3,radius));
    if(polygon.some(p=>!finite(p?.x)||!finite(p?.y)))throw new Error('図を切り抜けません。30°の位置を確認してください。');
    // Include off-axis islands and every confirmed boundary, not just the eight
    // measured rays. A two-pixel hull margin keeps labels inside the crop even
    // at a 100 degree edge or between sampled points of the circular guide.
    if(vertices.length)polygon=convexHull([...polygon,...vertices.flatMap(p=>[{x:p.x-2,y:p.y-2},{x:p.x+2,y:p.y-2},{x:p.x+2,y:p.y+2},{x:p.x-2,y:p.y+2}])]);
    const left=Math.max(0,Math.floor(Math.min(...polygon.map(p=>p.x)))),top=Math.max(0,Math.floor(Math.min(...polygon.map(p=>p.y))));
    const right=Math.min(source.width,Math.ceil(Math.max(...polygon.map(p=>p.x)))),bottom=Math.min(source.height,Math.ceil(Math.max(...polygon.map(p=>p.y))));
    if(right-left<32||bottom-top<32)throw new Error('図を切り抜けません。30°の位置を確認してください。');
    const box={x:left,y:top,width:right-left,height:bottom-top},data=new Uint8ClampedArray(box.width*box.height*4).fill(255),validity=new Uint8Array(box.width*box.height);
    for(let y=0;y<box.height;y++){
      const sy=y+top+.5,crossings=[];
      for(let i=0,j=polygon.length-1;i<polygon.length;j=i++){const a=polygon[i],b=polygon[j];if((a.y>sy)!==(b.y>sy))crossings.push(a.x+(sy-a.y)*(b.x-a.x)/(b.y-a.y));}
      crossings.sort((a,b)=>a-b);
      for(let i=0;i+1<crossings.length;i+=2)for(let x=Math.max(0,Math.ceil(crossings[i]-left-.5));x<Math.min(box.width,Math.ceil(crossings[i+1]-left-.5));x++){const from=((y+top)*source.width+x+left)*4,to=(y*box.width+x)*4,alpha=source.data[from+3]/255;for(let c=0;c<3;c++)data[to+c]=Math.round(source.data[from+c]*alpha+255*(1-alpha));if(alpha===1)validity[y*box.width+x]=255;}
    }
    const image={width:box.width,height:box.height,data};
    const labels=doc.rows.flatMap((row,index)=>KINDS.map(kind=>{const p=gpPoint(doc.calibration,row.angle,row[kind].outer),details=doc.traceMeasurement?.directions[index]?.[kind];return {index:index+1,direction:row.label,angle_deg:row.angle,kind,stimulus:kind==='central'?'I/2':'I/4',outer_angle_deg:row[kind].outer,invisible_total_deg:row[kind].deduct,scotoma_total_deg:details?round(details.scotomaDeduction):row[kind].deduct,gap_total_deg:details?round(details.gapDeduction):null,deduction_breakdown_known:Boolean(details),net_angle_deg:row[kind].net,point:{x:round(p.x-left),y:round(p.y-top)}};}));
    const traces=translateTraces(doc.traces,box),traceEditingControls=translateTraces(doc.traceEditingControls,box);
    return {eye:doc.eye,groupId,collectionId:doc.collectionId,chartId:doc.chartId,baseImage:image,image:{...image,data:data.slice()},baseValidity:validity,validity:validity.slice(),crop:{width:box.width,height:box.height,radius_deg:radius,includes_all_manual_contours:Boolean(traces)},calibrationPoints:translatePoints(doc.points,box),labels,traces,traceEditingControls,masks:traces?buildGpTraceMasks(traces,box.width,box.height):null,traceMeasurement:doc.traceMeasurement?JSON.parse(JSON.stringify({directions:doc.traceMeasurement.directions,totals:doc.traceMeasurement.totals,center10Absent:doc.traceMeasurement.center10Absent})):null,redactions:[],scotomaDepthChoices:doc.scotomaDepthChoices,prediction:{...doc.prediction,calibration_points_initial:translatePoints(doc.prediction.calibration_points_initial,box),calibration_points_used:translatePoints(doc.points,box),colour_samples:Object.fromEntries(KINDS.map(kind=>[kind,doc.prediction.colour_samples[kind].map(p=>({x:round(p.x-left),y:round(p.y-top)}))]))},review:{calibration:true,all_directions:true,scotomas:true,...(traces?{manual_contours:true}:{})}};
  });
}

export function redactGpTrainingImage(prepared,rectangles=[]){
  const base=prepared.baseImage;if(!validPixels(base)||!Array.isArray(rectangles)||rectangles.length>100)throw new Error('非表示範囲が正しくありません。');
  const data=base.data.slice(),redactions=[],validity=prepared.baseValidity.slice();
  for(const rect of rectangles){if(!rect||![rect.x,rect.y,rect.width,rect.height].every(finite)||rect.width<=0||rect.height<=0)throw new Error('非表示範囲が正しくありません。');const x=Math.max(0,Math.floor(rect.x)),y=Math.max(0,Math.floor(rect.y)),r=Math.min(base.width,Math.ceil(rect.x+rect.width)),b=Math.min(base.height,Math.ceil(rect.y+rect.height));if(r<=x||b<=y)continue;redactions.push({x,y,width:r-x,height:b-y});for(let yy=y;yy<b;yy++){data.fill(255,(yy*base.width+x)*4,(yy*base.width+r)*4);validity.fill(0,yy*base.width+x,yy*base.width+r);}}
  return {...prepared,image:{width:base.width,height:base.height,data},validity,redactions};
}

function pointCrop(prepared,label){
  const size=96,x=Math.round(label.point.x-size/2),y=Math.round(label.point.y-size/2);
  if(label.point.x<0||label.point.y<0||label.point.x>=prepared.image.width||label.point.y>=prepared.image.height)return {excluded:'outside-image'};
  const touchesRedaction=prepared.redactions.some(r=>x<r.x+r.width&&x+size>r.x&&y<r.y+r.height&&y+size>r.y);
  if(touchesRedaction)return {excluded:'privacy-redaction'};
  if(!visiblePixel(prepared,label.point))return {excluded:'excluded-image-region'};
  const image=prepared.image,data=new Uint8ClampedArray(size*size*4).fill(255);
  for(let yy=0;yy<size;yy++)for(let xx=0;xx<size;xx++){const sx=x+xx,sy=y+yy;if(sx<0||sy<0||sx>=image.width||sy>=image.height)continue;const from=(sy*image.width+sx)*4,to=(yy*size+xx)*4;data.set(image.data.subarray(from,from+4),to);}
  return {image:{width:size,height:size,data},box:{x,y,width:size,height:size}};
}
function visiblePixel(prepared,point){const x=Math.floor(point.x),y=Math.floor(point.y);return x>=0&&y>=0&&x<prepared.image.width&&y<prepared.image.height&&prepared.validity[y*prepared.image.width+x]===255;}
function traceEditingDocument(chart){
  const controls=chart.traceEditingControls;if(!controls)return null;
  const visible=points=>points.map(point=>visiblePixel(chart,point));
  return {algorithm:GP_TRACE_CURVE_ALGORITHM,sampling_tolerance_source_px:GP_TRACE_CURVE_TOLERANCE,
    usage:'Editing controls only. Use the primary sampled polygons and masks as segmentation boundaries; do not connect these control points with straight lines.',
    ...Object.fromEntries(KINDS.map(kind=>[kind,{control_polygons:controls[kind].polygons,smoothing:controls[kind].polygons.map((_,index)=>controls[kind].smoothing?.[index]??0),vertex_visible:controls[kind].polygons.map(visible)}])),
    scotomas:{regions:controls.scotomas.regions.map(region=>({control_points:region.points,smoothing:region.smoothing??0,vertex_visible:visible(region.points)}))}};
}
function traceAnnotationDocument(chart){
  const traces=chart.traces,visible=points=>points.map(p=>visiblePixel(chart,p));
  return {schema_version:2,annotation_source:'human-confirmed-manual-contours',trace_revision:traces.revision,
    coordinate_system:{x:'right in diagram.png',y:'down in diagram.png',units:'pixels',polygon_closure:'last vertex repeats the first'},
    image_size:{width:chart.image.width,height:chart.image.height},
    central:{...traces.central,vertex_visible:traces.central.polygons.map(visible)},
    peripheral:{...traces.peripheral,vertex_visible:traces.peripheral.polygons.map(visible),calculation_region_index:traces.peripheral.calculationRegionIndex},
    scotomas:{...traces.scotomas,depth_labels_complete:hasCompleteGpScotomaDepths(traces.scotomas),regions:traces.scotomas.regions.map(region=>({...region,vertex_visible:visible(region.points)}))},
    numeric_measurement:chart.traceMeasurement,
    ...(chart.traceEditingControls?{editing_controls:traceEditingDocument(chart)}:{}),
    privacy:{manual_redactions:chart.redactions,excluded_pixels:'Use the validity mask. Contour coordinates remain annotations, but redacted or otherwise excluded image pixels are not training examples.'}};
}
function validatePng(bytes,image){if(!(bytes instanceof Uint8Array)||bytes.length<33||[137,80,78,71,13,10,26,10].some((v,i)=>bytes[i]!==v))throw new Error('PNG画像を保存できません。');const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);if(view.getUint32(16)!==image.width||view.getUint32(20)!==image.height)throw new Error('PNG画像の大きさが一致しません。');return bytes;}
export async function encodeGpTrainingPng(image,{signal,createCanvas=()=>document.createElement('canvas')}={}){
  active(signal);const canvas=createCanvas();canvas.width=image.width;canvas.height=image.height;
  try{const ctx=canvas.getContext('2d');if(!ctx)throw new Error('画像保存を利用できません。');const pixels=ctx.createImageData(image.width,image.height);pixels.data.set(image.data);ctx.putImageData(pixels,0,0);let bytes;
    try{const blob=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('timeout')),1800);canvas.toBlob(value=>{clearTimeout(timer);value?resolve(value):reject(new Error('empty'));},'image/png');});active(signal);bytes=new Uint8Array(await blob.arrayBuffer());}
    catch(error){active(signal);const dataUrl=canvas.toDataURL('image/png');if(!dataUrl.startsWith('data:image/png;base64,')||dataUrl.length>24*1024*1024)throw new Error('PNG画像を保存できません。',{cause:error});bytes=Uint8Array.from(atob(dataUrl.split(',')[1]),c=>c.charCodeAt(0));}
    active(signal);return validatePng(bytes,image);
  }finally{canvas.width=0;canvas.height=0;}
}

function trainingReadme({groupId,collectionId,charts}){
  const traced=charts.filter(chart=>chart.labels.segmentation_mask).length;
  return `FO GP 学習用データ / schema 2

この保存操作だけではモデルの学習・更新は行いません。外部送信も行いません。
匿名グループ ${collectionId}/${groupId} の ${charts.length}眼です。手動トレースの確認済みは${traced}眼です。
同じ人の左右眼・再撮影は同じ collection_id / group_id の組にまとめ、学習用と評価用へ分散させないでください。

【保存画像】
元の写真から図の領域だけをPNG化し、領域外を不透明な白へ置換しています。原票全体・元ファイル名・EXIF情報は保存していません。
プレビューで指定した非表示範囲も白塗りにし、重なる交点の切り抜きは出力しません。すべてのPNGを確認してから共有してください。
図は手動トレースで確認した全領域を含みます。計算に含めない島状視野も、図と教師ラベルから消していません。

【数値ラベル】
labelsは人が確認した30°の4点と、赤I/2・青I/4の8方向の角度です。交点画像は96×96pxです。
invisible_total_degは外側角度から差し引く全区間です。トレースがある場合はscotoma_total_degが暗点による差引き、gap_total_degが領域間など見えない区間、deduction_breakdown_known=trueです。
トレースのない従来の数値確認だけの眼では、scotoma_total_degは旧形式互換の全差引き量（invisible_total_degと同値）です。暗点の位置や領域間の内訳の正解ではなく、gap_total_degはnull、deduction_breakdown_known=falseです。
central10_absentは利用者が確認した中心10°の所見です。実測角度や領域マスクをこの特例のために0へ書き換えていません。

【手動トレースとマスク】
人が輪郭・暗点を閉じて全層を確認し、そのトレースから計算した角度と数値が一致する眼だけ、annotations以下へcontours.jsonとマスクPNGを保存します。
中央I/2・周辺I/4の領域、暗点の視標別割当て、差引き後の可視領域を保存します。
曲線を使った場合、主輪郭のpolygons・pointsとマスクは、画面表示・角度計算と同じ補間済みの曲線です。editing_controlsには元の操作点と丸みを別に記録しています。操作点を直線でつないだ形を領域の正解にしないでください。操作点も切り抜いたdiagram.pngの座標で、vertex_visibleとvalidityの除外条件が適用されます。
暗点の深さは、明示的に選ばれたdepthだけを正解として保存します。i2-or-more（Ⅰ／2以上）はⅠ／2で見えずⅠ／4では見える領域、i4-or-more（Ⅰ／4以上）はⅠ／4でも見えず両視標から差し引く領域です。黒い描線の濃さから深さを推測していません。
従来のappliesToだけの領域は差引き先を保持しますが、深さの正解へ置き換えません。全暗点の深さが明示された眼、または暗点なしを確認した眼だけdepth_labels_complete=trueとなり、scotoma_depth_i2_only・scotoma_depth_i4_or_moreを保存します。重なる画素は深いⅠ／4以上を優先し、2つのクラスを重複させません。深さが未指定の眼では深さ用マスクを出力しません。
I/4の全領域と、等級の角度計算に選択した中心領域は別マスクです。除外した島を背景正解として扱わないでください。
マスクはdiagram.pngと同じ幅・高さ・座標で、255が対象、0が対象外です。ただしvalidity=0の画素は必ず学習・評価から除外します。円図の外、透明な元画素、白塗りした個人情報の範囲は背景の負例ではありません。
ベクトルのvertex_visible、交点のpoint_visible、校正点のcalibration_point_visibleも参照してください。白塗りで画像が見えなくなった座標を、見えている物体の検出例に使わないでください。
輪郭のラスタ化は画素中心で判定し、アンチエイリアスを付けない二値マスクです。各マスクの意味はmanifestのsegmentation_mask.meaningsに記載しています。
手動トレースのない眼のsegmentation_maskはnullです。自動認識した線・暗点から正解マスクを作っていません。

【予測と評価】
予測した角度、自動校正、暗点候補はpredictionへ分け、人の修正値で上書きしていません。
自動暗点候補に人が指定した深さ・除外はlabels.automatic_scotoma_depth_choicesへ別に保存します。applied_to_numeric_deductionsはその選択を数値の差引きへ反映したかを示します。候補の形は自動推定のままであり、この選択だけでは正解の領域マスクになりません。
各眼のprediction.detector_versionとmodel_infoは、その読取りに実際に記録された検出器・学習モデルです。情報がない旧読取りはnullです。manifest.detector_versionは書き出しに使った版で、全眼がその版で解析されたことを示しません。モデルのスコアは正答率ではありません。
未使用の人のデータを評価用に分け、輪郭・暗点の一致度、校正点の誤差、角度誤差、未検出や要確認、等級境界をまたぐ誤差を確認してください。
`;
}

/** Prepared previews are the exact image pixels written to the archive. */
export async function createGpTrainingArchive({prepared,privacyConfirmed=false,signal,encodePng=encodeGpTrainingPng,date=new Date(),yieldTask=()=>new Promise(resolve=>setTimeout(resolve,0))}={}){
  active(signal);if(privacyConfirmed!==true)throw new Error('保存する画像に氏名・患者番号などが写っていないことを確認してください。');
  if(!(date instanceof Date)||!Number.isFinite(date.getTime()))throw new Error('保存日時が正しくありません。');
  if(!Array.isArray(prepared)||!prepared.length||prepared.length>2)throw new Error('保存する確認済み画像を選んでください。');
  const groupId=prepared[0].groupId,collectionId=prepared[0].collectionId;validGroup(groupId);validCollection(collectionId);const eyes=new Set(),files=[],charts=[];
  for(const chart of prepared){
    active(signal);if(chart.groupId!==groupId||chart.collectionId!==collectionId||!['right','left'].includes(chart.eye)||eyes.has(chart.eye)||!/^gp_[a-z0-9_]+$/.test(chart.chartId)||!validPixels(chart.image)||chart.review?.calibration!==true||chart.review?.all_directions!==true||chart.review?.scotomas!==true||chart.labels?.length!==16)throw new Error('保存する確認内容が正しくありません。');eyes.add(chart.eye);
    const path=`images/${chart.chartId}/diagram.png`;files.push({name:path,data:validatePng(await encodePng(chart.image,{signal}),chart.image)});
    const labels=[];
    for(const label of chart.labels){
      active(signal);if(!KINDS.includes(label.kind)||![label.outer_angle_deg,label.invisible_total_deg,label.scotoma_total_deg,label.net_angle_deg,label.point.x,label.point.y].every(finite))throw new Error('角度ラベルが正しくありません。');
      const crop=pointCrop(chart,label),imagePath=!crop.excluded?`images/${chart.chartId}/${label.kind}_${String(label.index).padStart(2,'0')}.png`:null;
      if(!crop.excluded)files.push({name:imagePath,data:validatePng(await encodePng(crop.image,{signal}),crop.image)});
      labels.push({...label,point_visible:visiblePixel(chart,label.point),image_path:imagePath,crop_box:crop.box||null,...(crop.excluded?{image_exclusion_reason:crop.excluded}:{})});await yieldTask();active(signal);
    }
    let segmentation=null,annotationPath=null;
    if(chart.traces){
      if(chart.review.manual_contours!==true||!chart.masks||!chart.traceMeasurement)throw new Error('トレースの確認内容が正しくありません。');
      validateGpTraces(chart.traces,{width:chart.image.width,height:chart.image.height,requireReviewed:true});
      annotationPath=`annotations/${chart.chartId}/contours.json`;
      files.push({name:annotationPath,data:JSON.stringify(traceAnnotationDocument(chart),null,2)+'\n'});
      const paths={};
      for(const [name,mask]of [...Object.entries(chart.masks),['validity',chart.validity]]){
        active(signal);const image=gpMaskRgba(mask,chart.validity,chart.image.width,chart.image.height),maskPath=`annotations/${chart.chartId}/${name}.png`;
        files.push({name:maskPath,data:validatePng(await encodePng(image,{signal}),image)});paths[name]=maskPath;await yieldTask();active(signal);
      }
      segmentation={source:'human-confirmed-manual-contours',paths,values:{foreground:255,background:0,ignore:'validity=0'},meanings:Object.fromEntries(Object.keys(paths).map(name=>[name,GP_TRACE_MASK_MEANINGS[name]])),annotation_path:annotationPath,depth_labels_complete:hasCompleteGpScotomaDepths(chart.traces.scotomas)};
    }
    charts.push({chart_id:chart.chartId,eye:chart.eye,diagram_path:path,image_size:{width:chart.image.width,height:chart.image.height},privacy:{diagram_only:true,outside_diagram:'opaque-white',manual_redactions:chart.redactions,identity_absent_confirmed:true},review:{...chart.review},labels:{calibration_points_30deg:chart.calibrationPoints,calibration_point_visible:Object.fromEntries(Object.entries(chart.calibrationPoints).map(([name,p])=>[name,visiblePixel(chart,p)])),points:labels,scotomas:chart.traces?'Human-confirmed manual regions with stimulus assignment; only an explicit depth field is depth ground truth. Legacy appliesTo fields are not inferred depth. Angular deductions use the selected calculation regions':'Human-confirmed numeric total only; the legacy scotoma_total_deg equals invisible_total_deg and does not establish scotoma locations or a gap/scotoma breakdown',segmentation_mask:segmentation,manual_annotation_path:annotationPath,automatic_scotoma_depth_choices:chart.scotomaDepthChoices||null,scotoma_depth:chart.traces?{source:'human-confirmed-manual-contours',labels_complete:hasCompleteGpScotomaDepths(chart.traces.scotomas),categories:GP_SCOTOMA_DEPTH_OPTIONS.map(option=>({value:option.value,label:option.label,applies_to:option.appliesTo,meaning:option.description})),explicit_region_count:chart.traces.scotomas.regions.filter(region=>region.depth!==undefined).length,legacy_assignment_region_count:chart.traces.scotomas.regions.filter(region=>region.depth===undefined).length,overlap_rule:'Deeper I/4-unseen regions take precedence in the two exclusive depth masks; angular subtraction unions all applicable regions'}:null,central10_absent:chart.traces?{central:chart.traces.central.central10Absent,peripheral:chart.traces.peripheral.central10Absent}:null},prediction:chart.prediction});
  }
  const manifest={schema_version:GP_TRAINING_SCHEMA_VERSION,exporter:'fo-gp-training-v2',detector_version:GP_PHOTO_DETECTOR_VERSION,manual_annotation_version:2,created_at:date.toISOString(),collection_id:collectionId,group_id:groupId,group_key:`${collectionId}/${groupId}`,task:'goldmann-calibration-intersections-and-reviewed-manual-regions',coordinate_system:{x:'right in exported diagram',y:'down in exported diagram',angle_deg:'0 right, 90 up; anatomical labels depend on eye',eye_mirroring:false},labels_are:'Human-confirmed calibration points and numeric angles. Full contour/mask labels exist only for charts with explicitly reviewed manual contours. Automatic predictions are never segmentation ground truth.',prediction_is_ground_truth:false,training_performed:false,charts};
  const header=['collection_id','group_id','chart_id','eye','direction_index','direction','stimulus','angle_deg','outer_angle_deg','invisible_total_deg','scotoma_total_deg','gap_total_deg','deduction_breakdown_known','net_angle_deg','point_x','point_y','point_visible','image_path'];
  const csv=[header,...charts.flatMap(chart=>chart.labels.points.map(p=>[collectionId,groupId,chart.chart_id,chart.eye,p.index,p.direction,p.stimulus,p.angle_deg,p.outer_angle_deg,p.invisible_total_deg,p.scotoma_total_deg,p.gap_total_deg??'',p.deduction_breakdown_known,p.net_angle_deg,p.point.x,p.point.y,p.point_visible,p.image_path||'']))].map(row=>row.map(v=>`"${String(v).replaceAll('"','""')}"`).join(',')).join('\r\n')+'\r\n';
  files.push({name:'manifest.json',data:JSON.stringify(manifest,null,2)+'\n'},{name:'labels.csv',data:csv},{name:'README.txt',data:trainingReadme({groupId,collectionId,charts})});
  active(signal);return {blob:createPhotoTrainingZip(files,{date}),filename:`fo-gp-training-${collectionId.slice(6,14)}-${groupId}-${date.toISOString().slice(0,10).replaceAll('-','')}.zip`,manifest};
}
