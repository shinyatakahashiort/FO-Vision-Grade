import test from 'node:test';
import assert from 'node:assert/strict';
import {deflateSync} from 'node:zlib';
import {spawnSync} from 'node:child_process';
import {validateGpTrainingDocuments,prepareGpTrainingImages,redactGpTrainingImage,createGpTrainingArchive} from '../dist/gp-photo-training.js';
import {photoTrainingCrc32} from '../dist/photo-training-export.js';
import {createEmptyGpTraces,measureGpTraces} from '../dist/gp-trace-geometry.js';
import {gpMaskRgba,buildGpTraceMasks} from '../dist/gp-trace-training-masks.js';
import {GP_PHOTO_DETECTOR_VERSION,GP_PHOTO_MODEL_INFO} from '../dist/gp-photo-engine.js';
import {snapshotGpAutomaticPrediction,gpTrainingRevisionKey} from '../dist/gp-photo-provenance.js';
import {resolveGpTraceContours,GP_TRACE_CURVE_ALGORITHM,GP_TRACE_CURVE_TOLERANCE} from '../dist/gp-trace-curves.js';

const groupId='gp-000001',collectionId='gpcol-0123456789abcdef';
function fixture(eye='right'){
  const width=400,height=320,data=new Uint8ClampedArray(width*height*4).fill(255);
  for(let i=0;i<data.length;i+=4){data[i]=35;data[i+1]=70;data[i+2]=105;}
  const points={up:{x:200,y:70},right:{x:290,y:160},down:{x:200,y:250},left:{x:110,y:160}};
  const angles=eye==='right'?[90,135,180,225,270,315,0,45]:[90,45,0,315,270,225,180,135];
  return {eye,groupId,collectionId,chartId:`gp_${eye}_test`,sourcePixels:{width,height,data},points,initialPoints:{...points,up:{x:203,y:72}},confirmed:true,aligned:true,
    rows:angles.map(()=>({central:{outer:12,deduct:2},peripheral:{outer:36,deduct:2}})),
    analysis:{directions:angles.map(angle=>({angle,central:{value:10,status:'found',confidence:.8,candidates:[{value:10,confidence:.8}]},peripheral:{value:35,status:'found',candidates:[{value:35,confidence:.9}]},scotomas:[{from:1,to:4,confidence:.7}]}))},colourSamples:{central:[{x:190,y:125}],peripheral:[]}};
}
function pngChunk(type,content){const name=Buffer.from(type),chunk=Buffer.alloc(content.length+12);chunk.writeUInt32BE(content.length);name.copy(chunk,4);content.copy(chunk,8);chunk.writeUInt32BE(photoTrainingCrc32(Buffer.concat([name,content])),8+content.length);return chunk;}
function encodePng(image){const header=Buffer.alloc(13);header.writeUInt32BE(image.width);header.writeUInt32BE(image.height,4);header[8]=8;header[9]=6;const raw=Buffer.alloc((image.width*4+1)*image.height);for(let y=0;y<image.height;y++)Buffer.from(image.data.buffer,image.data.byteOffset+y*image.width*4,image.width*4).copy(raw,y*(image.width*4+1)+1);return new Uint8Array(Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),pngChunk('IHDR',header),pngChunk('IDAT',deflateSync(raw)),pngChunk('IEND',Buffer.alloc(0))]));}
const noYield=async()=>{};
const rectangle=(x0,y0,x1,y1)=>[{x:x0,y:y0},{x:x1,y:y0},{x:x1,y:y1},{x:x0,y:y1},{x:x0,y:y0}];
function tracedFixture(eye='right'){
  const doc=fixture(eye),traces=createEmptyGpTraces();traces.revision=7;
  const circle=radius=>{const points=Array.from({length:16},(_,i)=>({x:200+3*radius*Math.cos(i*Math.PI/8),y:160-3*radius*Math.sin(i*Math.PI/8)}));return [...points,{...points[0]}];};
  traces.central={...traces.central,polygons:[circle(12)],reviewed:true};
  traces.peripheral={...traces.peripheral,polygons:[circle(24)],reviewed:true,calculationRegionIndex:0};
  traces.scotomas={reviewed:true,absent:false,regions:[
    {points:rectangle(206,154,218,166),appliesTo:'central'},
    {points:rectangle(212,157,224,163),appliesTo:'both'},
  ]};
  doc.traceData=traces;doc.traceAppliedRevision=traces.revision;
  doc.rows=measureGpTraces(traces,{points:doc.points,eye,width:400,height:320}).rows;
  return doc;
}
function sourcePixel(prepared,x,y){
  const first=prepared.traces.central.polygons[0][0],left=236-first.x,top=160-first.y;
  return {x:Math.floor(x-left),y:Math.floor(y-top)};
}
function maskPixel(prepared,name,x,y){const p=sourcePixel(prepared,x,y);return prepared.masks[name][p.y*prepared.image.width+p.x];}

test('requires explicit geometry and all-angle confirmation; missing numbers never become zero',()=>{
  for(const field of ['confirmed','aligned']){const doc=fixture();doc[field]=false;assert.throws(()=>validateGpTrainingDocuments([doc],groupId),/確認/);}
  for(const value of [null,undefined,NaN,Infinity,'12',-1,101]){const doc=fixture();doc.rows[2].central.outer=value;assert.throws(()=>validateGpTrainingDocuments([doc],groupId),/角度/);}
  const doc=fixture();doc.rows[3].peripheral.deduct=37;assert.throws(()=>validateGpTrainingDocuments([doc],groupId),/角度/);
});

test('rejects different people, collections, duplicate eyes and nonanonymous identifiers',()=>{
  const right=fixture(),left=fixture('left');left.groupId='gp-000002';assert.throws(()=>validateGpTrainingDocuments([right,left],groupId),/同じ匿名/);
  left.groupId=groupId;left.collectionId='gpcol-fedcba9876543210';assert.throws(()=>validateGpTrainingDocuments([right,left],groupId),/異なるデータ収集/);
  assert.throws(()=>validateGpTrainingDocuments([right,fixture()],groupId),/重複/);
  assert.throws(()=>validateGpTrainingDocuments([right],'patient-12345'),/匿名/);
});

test('learning export rejects a confirmed intersection outside the source photograph',()=>{
  const doc=fixture();doc.rows[0].peripheral.outer=80;
  assert.throws(()=>prepareGpTrainingImages([doc],groupId),/交点が写真の外/);
});

test('diagram crop is opaque white outside the circle and flattens transparent content to white',()=>{
  const doc=fixture();const offset=(160*doc.sourcePixels.width+200)*4;doc.sourcePixels.data.set([235,15,170,0],offset);
  const [prepared]=prepareGpTrainingImages([doc],groupId);const {image}=prepared;
  assert.ok(image.width<doc.sourcePixels.width&&image.height<doc.sourcePixels.height);
  assert.deepEqual([...image.data.slice(0,4)],[255,255,255,255]);
  const center=((image.height/2)*image.width+image.width/2)*4;
  assert.deepEqual([...image.data.slice(center,center+4)],[255,255,255,255]);
  assert.ok([...image.data.filter((_,i)=>i%4===3)].every(alpha=>alpha===255));
});

test('human labels, original predictions and initial calibration remain distinct snapshots',()=>{
  const doc=fixture();doc.analysis.directions[1].central={value:null,status:'missing',candidates:[]};
  const [prepared]=prepareGpTrainingImages([doc],groupId);
  assert.equal(prepared.labels[0].outer_angle_deg,12);assert.equal(prepared.labels[0].net_angle_deg,10);assert.equal(prepared.prediction.directions[0].central.value,10);
  assert.equal(prepared.prediction.directions[1].central.value,null);assert.equal(prepared.labels[2].outer_angle_deg,12);
  assert.notDeepEqual(prepared.prediction.calibration_points_initial.up,prepared.calibrationPoints.up);
  doc.rows[0].central.outer=99;doc.analysis.directions[0].central.value=99;doc.points.up.x=50;doc.sourcePixels.data.fill(0);
  assert.equal(prepared.labels[0].outer_angle_deg,12);assert.equal(prepared.prediction.directions[0].central.value,10);assert.equal(prepared.calibrationPoints.up.x,prepared.image.width/2);
  assert.ok(prepared.image.data.some(v=>v===105));
});

test('redaction destroys underlying RGB and excludes all overlapping point crops',async()=>{
  const [base]=prepareGpTrainingImages([fixture()],groupId);
  const target=base.labels[0].point,masked=redactGpTrainingImage(base,[{x:target.x-6,y:target.y-6,width:12,height:12}]);
  const offset=(Math.floor(target.y)*masked.image.width+Math.floor(target.x))*4;assert.deepEqual([...masked.image.data.slice(offset,offset+4)],[255,255,255,255]);
  assert.notDeepEqual([...base.image.data.slice(offset,offset+4)],[255,255,255,255]);
  const result=await createGpTrainingArchive({prepared:[masked],privacyConfirmed:true,encodePng,yieldTask:noYield});
  const label=result.manifest.charts[0].labels.points[0];assert.equal(label.image_path,null);assert.equal(label.image_exclusion_reason,'privacy-redaction');
  assert.equal(result.manifest.charts[0].labels.segmentation_mask,null);assert.equal(result.manifest.prediction_is_ground_truth,false);assert.equal(result.manifest.training_performed,false);
});

test('privacy attestation is required before encoding, including when no manual masks were used',async()=>{
  const prepared=prepareGpTrainingImages([fixture()],groupId);let encodes=0;
  await assert.rejects(createGpTrainingArchive({prepared,encodePng:()=>{encodes++;return new Uint8Array();}}),/写っていない/);assert.equal(encodes,0);
});

test('two-eye ZIP is independently readable and contains no original filename, EXIF, extra source fields or contour mask',async()=>{
  const right=fixture(),left=fixture('left');right.filename='PRIVATE-ID.jpg';right.exif={name:'PRIVATE-NAME'};right.analysis.directions[0].central.candidates[0].patient='PRIVATE-NAME';
  const prepared=prepareGpTrainingImages([right,left],groupId),result=await createGpTrainingArchive({prepared,privacyConfirmed:true,encodePng,yieldTask:noYield,date:new Date('2026-11-28T10:00:00Z')});
  const script="import sys,io,json,zipfile;z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()));print(json.dumps({'bad':z.testzip(),'names':z.namelist(),'manifest':json.loads(z.read('manifest.json')),'csv':z.read('labels.csv').decode(),'readme':z.read('README.txt').decode()}))";
  const run=spawnSync('python3',['-c',script],{input:Buffer.from(await result.blob.arrayBuffer()),maxBuffer:2*1024*1024});assert.equal(run.status,0,run.stderr?.toString());const zip=JSON.parse(run.stdout.toString());
  assert.equal(zip.bad,null);assert.equal(zip.names.length,37);assert.equal(zip.csv.trim().split('\r\n').length,33);
  assert.deepEqual(zip.manifest.charts.map(c=>c.eye),['right','left']);assert.equal(zip.manifest.group_key,`${collectionId}/${groupId}`);assert.equal(zip.manifest.detector_version,GP_PHOTO_DETECTOR_VERSION);
  assert.ok(zip.manifest.charts.every(c=>c.prediction.detector_version===null&&c.prediction.model_info===null),'legacy predictions must not inherit the exporter model');
  assert.doesNotMatch(JSON.stringify(zip),/PRIVATE|\.jpg|exif/);assert.ok(zip.manifest.charts.every(c=>c.labels.segmentation_mask===null));assert.match(zip.readme,/学習・更新は行いません/);
});

test('cancellation prevents a partially generated archive',async()=>{
  const controller=new AbortController(),prepared=prepareGpTrainingImages([fixture()],groupId);let count=0;
  await assert.rejects(createGpTrainingArchive({prepared,privacyConfirmed:true,signal:controller.signal,encodePng:image=>{count++;if(count===3)controller.abort();return encodePng(image);},yieldTask:noYield}),{name:'AbortError'});
  assert.equal(count,3);
});

test('unstarted traces stay point-only; automatic contours never become full ground truth',async()=>{
  const doc=fixture();doc.traceData=createEmptyGpTraces();doc.analysis.traces={central:[{x:1,y:2}],peripheral:[{x:2,y:3}]};
  const prepared=prepareGpTrainingImages([doc],groupId);assert.equal(prepared[0].traces,null);assert.equal(prepared[0].masks,null);
  const result=await createGpTrainingArchive({prepared,privacyConfirmed:true,encodePng,yieldTask:noYield});
  assert.equal(result.manifest.schema_version,2);assert.equal(result.manifest.charts[0].labels.segmentation_mask,null);
  assert.equal(result.manifest.charts[0].labels.points[0].deduction_breakdown_known,false);
  assert.equal(result.manifest.charts[0].labels.points[0].scotoma_total_deg,result.manifest.charts[0].labels.points[0].invisible_total_deg);
});

test('open drafts, unreviewed layers, stale revisions and hand-edited angles block mask export',()=>{
  const draft=fixture();draft.traceDraftPending=true;assert.throws(()=>prepareGpTrainingImages([draft],groupId),/描きかけ/);
  const unreviewed=tracedFixture();unreviewed.traceData.scotomas.reviewed=false;assert.throws(()=>prepareGpTrainingImages([unreviewed],groupId),/確認/);
  const stale=tracedFixture();stale.traceAppliedRevision=6;assert.throws(()=>prepareGpTrainingImages([stale],groupId),/未反映|修正/);
  const edited=tracedFixture();edited.rows[0].central.outer+=.0001;assert.throws(()=>prepareGpTrainingImages([edited],groupId),/一致/);
  const unclosed=tracedFixture();unclosed.traceData.central.polygons[0].pop();assert.throws(()=>prepareGpTrainingImages([unclosed],groupId));
});

test('confirmed masks preserve scotoma assignment, overlaps and the original source pixels',()=>{
  const doc=tracedFixture(),pixels=doc.sourcePixels.data.slice(),[prepared]=prepareGpTrainingImages([doc],groupId);
  assert.equal(maskPixel(prepared,'central_region',208,160),255);
  assert.equal(maskPixel(prepared,'central_scotoma',208,160),255);
  assert.equal(maskPixel(prepared,'central_visible',208,160),0);
  assert.equal(maskPixel(prepared,'peripheral_scotoma',208,160),0);
  assert.equal(maskPixel(prepared,'peripheral_visible',208,160),255);
  assert.equal(maskPixel(prepared,'central_scotoma',215,160),255);
  assert.equal(maskPixel(prepared,'peripheral_scotoma',215,160),255);
  assert.equal(maskPixel(prepared,'central_visible',200,160),255);
  assert.equal(maskPixel(prepared,'peripheral_visible',274,160),0);
  const right=prepared.labels.filter(label=>label.angle_deg===0);
  assert.equal(right.find(label=>label.kind==='central').scotoma_total_deg,6);
  assert.equal(right.find(label=>label.kind==='peripheral').scotoma_total_deg,4);
  assert.equal(right.find(label=>label.kind==='central').gap_total_deg,0);
  assert.deepEqual(doc.sourcePixels.data,pixels);
  assert.equal(prepared.prediction.directions[0].central.value,10,'automatic predictions stay separate');
});

test('crop retains off-axis I/4 islands; all-region and selected-calculation masks stay distinct',()=>{
  const doc=tracedFixture();doc.traceData.peripheral.polygons.push(rectangle(332,117,345,129));
  doc.rows=measureGpTraces(doc.traceData,{points:doc.points,eye:doc.eye,width:400,height:320}).rows;
  const [prepared]=prepareGpTrainingImages([doc],groupId);
  assert.ok(prepared.crop.radius_deg>45,'off-axis island must enlarge the training crop');
  assert.equal(maskPixel(prepared,'peripheral_region',337,123),255);
  assert.equal(maskPixel(prepared,'peripheral_visible',337,123),255);
  assert.equal(maskPixel(prepared,'peripheral_calculation_region',337,123),0);
  assert.equal(maskPixel(prepared,'peripheral_calculation_visible',337,123),0);
  assert.equal(prepared.traces.peripheral.calculationRegionIndex,0);
  for(const p of prepared.traces.peripheral.polygons[1]){
    assert.ok(p.x>0&&p.x<prepared.image.width&&p.y>0&&p.y<prepared.image.height);
    assert.equal(prepared.validity[Math.floor(p.y)*prepared.image.width+Math.floor(p.x)],255);
  }
});

test('privacy redactions and outside-diagram pixels are ignored, never negative mask labels',async()=>{
  const [base]=prepareGpTrainingImages([tracedFixture()],groupId),vertex=base.traces.central.polygons[0][0];
  const masked=redactGpTrainingImage(base,[{x:vertex.x-4,y:vertex.y-4,width:8,height:8}]);
  const p=sourcePixel(base,234,160),index=p.y*base.image.width+p.x;
  assert.equal(base.validity[index],255);assert.equal(base.masks.central_region[index],255);
  assert.equal(masked.validity[index],0);assert.equal(masked.validity[0],0);
  const output=gpMaskRgba(masked.masks.central_region,masked.validity,masked.image.width,masked.image.height);
  assert.deepEqual([...output.data.slice(index*4,index*4+4)],[0,0,0,255]);
  const result=await createGpTrainingArchive({prepared:[masked],privacyConfirmed:true,encodePng,yieldTask:noYield});
  const chart=result.manifest.charts[0];assert.equal(chart.labels.points.find(p=>p.angle_deg===0&&p.kind==='central').point_visible,false);
  assert.equal(chart.labels.points.find(p=>p.angle_deg===0&&p.kind==='central').image_exclusion_reason,'privacy-redaction');
  assert.equal(chart.labels.segmentation_mask.values.ignore,'validity=0');
  const run=spawnSync('python3',['-c',"import sys,io,json,zipfile;z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()));m=json.loads(z.read('manifest.json'));print(z.read(m['charts'][0]['labels']['manual_annotation_path']).decode())"],{input:Buffer.from(await result.blob.arrayBuffer())});
  assert.equal(run.status,0);const annotations=JSON.parse(run.stdout.toString());assert.equal(annotations.central.vertex_visible[0][0],false);
});

test('manual masks remain available without a successful automatic prediction',()=>{
  const doc=tracedFixture();doc.analysis=null;const [prepared]=prepareGpTrainingImages([doc],groupId);
  assert.ok(prepared.masks);assert.ok(prepared.prediction.directions.every(d=>d.central.status==='missing'&&d.central.value===null));
  assert.equal(prepared.prediction.detector_version,null);assert.equal(prepared.prediction.model_info,null);
});

test('per-eye detector and learned model identities stay actual, allowlisted and independent of later changes',async()=>{
  const right=fixture(),left=fixture('left');
  right.analysis.detectorVersion=GP_PHOTO_DETECTOR_VERSION;
  right.analysis.modelInfo={...GP_PHOTO_MODEL_INFO,privatePatient:'PRIVATE-NAME',weights:[99],sourceFilename:'PRIVATE-ID.jpg'};
  left.analysis.detectorVersion='gp-photo-other';
  left.analysis.modelInfo={id:'other-model',kind:'future-supervised-kind',trainingGroups:3,trainingEyes:5,independentValidation:false};
  const prepared=prepareGpTrainingImages([right,left],groupId),rightPrediction=prepared[0].prediction;
  assert.deepEqual(rightPrediction.model_info,{id:GP_PHOTO_MODEL_INFO.id,kind:GP_PHOTO_MODEL_INFO.kind,training_groups:GP_PHOTO_MODEL_INFO.trainingGroups,training_eyes:GP_PHOTO_MODEL_INFO.trainingEyes,training_charts:GP_PHOTO_MODEL_INFO.trainingCharts,independent_validation:GP_PHOTO_MODEL_INFO.independentValidation,score_is_accuracy:false});
  assert.equal(prepared[1].prediction.model_info.id,'other-model');assert.equal(prepared[1].prediction.model_info.kind,'future-supervised-kind');
  right.analysis.detectorVersion='changed-detector';right.analysis.modelInfo.id='changed-model';right.analysis.modelInfo.trainingEyes=99;
  right.analysis.directions[0].central.value=99;right.analysis.directions[0].scotomas[0].to=99;
  left.analysis.modelInfo.id='changed-left';
  assert.equal(rightPrediction.detector_version,GP_PHOTO_DETECTOR_VERSION);assert.equal(rightPrediction.model_info.id,GP_PHOTO_MODEL_INFO.id);
  assert.equal(rightPrediction.directions[0].central.value,10);assert.equal(rightPrediction.directions[0].scotoma_candidates[0].to,4);
  const result=await createGpTrainingArchive({prepared,privacyConfirmed:true,encodePng,yieldTask:noYield});
  assert.equal(result.manifest.detector_version,GP_PHOTO_DETECTOR_VERSION);
  assert.equal(result.manifest.charts[0].prediction.detector_version,GP_PHOTO_DETECTOR_VERSION);
  assert.equal(result.manifest.charts[1].prediction.detector_version,'gp-photo-other');
  assert.equal(result.manifest.charts[1].prediction.model_info.id,'other-model');
  assert.equal(result.manifest.training_performed,false);assert.equal(result.manifest.prediction_is_ground_truth,false);
  assert.doesNotMatch(JSON.stringify(result.manifest),/PRIVATE|weights|sourceFilename|changed-model/);
});

test('unknown or malformed inference metadata does not claim the current learned model',()=>{
  for(const analysis of [null,{}, {detectorVersion:'',modelInfo:{}},{detectorVersion:'private name',modelInfo:{id:'private id'}}]){
    const value=snapshotGpAutomaticPrediction(analysis);assert.equal(value.detector_version,null);assert.equal(value.model_info,null);
  }
  const value=snapshotGpAutomaticPrediction({detectorVersion:'gp-photo-v22',modelInfo:{id:'known-model',kind:12,trainingGroups:-1,trainingEyes:NaN,independentValidation:'true',privateName:'PRIVATE'}});
  assert.equal(value.detector_version,'gp-photo-v22');
  assert.deepEqual(value.model_info,{id:'known-model',kind:null,training_groups:null,training_eyes:null,training_charts:null,independent_validation:null,score_is_accuracy:false});
  assert.doesNotMatch(JSON.stringify(value),/PRIVATE/);
});

test('preview revision changes for inference identity and prediction changes even if human labels stay the same',()=>{
  const doc=fixture();doc.analysis.detectorVersion=GP_PHOTO_DETECTOR_VERSION;doc.analysis.modelInfo={...GP_PHOTO_MODEL_INFO};
  const before=gpTrainingRevisionKey([doc]);assert.equal(gpTrainingRevisionKey([structuredClone(doc)]),before);
  for(const mutate of [
    d=>d.analysis.detectorVersion='gp-photo-next',d=>d.analysis.modelInfo.id='model-next',d=>d.analysis.modelInfo.kind='changed-kind',
    d=>d.analysis.modelInfo.trainingEyes++,d=>d.analysis.modelInfo.independentValidation=true,
    d=>d.analysis.directions[0].central.value=11,d=>d.analysis.directions[0].central.status='ambiguous',
    d=>d.analysis.directions[0].central.candidates[0].confidence=.4,d=>d.analysis.directions[0].peripheral.candidates.push({value:38,confidence:.5}),
    d=>d.analysis.directions[0].scotomas[0].to=5,d=>d.analysis=null,d=>d.initialPoints.up.x++,
  ]){
    const changed=structuredClone(doc);mutate(changed);assert.notEqual(gpTrainingRevisionKey([changed]),before);
    assert.deepEqual(changed.rows,doc.rows,'prediction-only changes must not change reviewed labels');
  }
  const unrelated=structuredClone(doc);unrelated.analysis.privateName='PRIVATE';assert.equal(gpTrainingRevisionKey([unrelated]),before,'only exported inference metadata participates');
});

test('binary masks have exact pixel-centre areas, union overlaps once and preserve excluded I/4 islands',()=>{
  const traces=createEmptyGpTraces();
  traces.central={polygons:[rectangle(10,10,30,30)],reviewed:true,absent:false};
  traces.peripheral={polygons:[rectangle(5,5,45,45),rectangle(47,47,49,49)],reviewed:true,absent:false,calculationRegionIndex:0};
  traces.scotomas={reviewed:true,absent:false,regions:[
    {points:rectangle(20,15,40,25),appliesTo:'central'},
    {points:rectangle(25,20,35,30),appliesTo:'both'},
  ]};
  const masks=buildGpTraceMasks(traces,50,50),area=name=>masks[name].reduce((sum,v)=>sum+(v===255?1:0),0);
  assert.deepEqual(Object.fromEntries(Object.keys(masks).map(name=>[name,area(name)])),{
    central_region:400,peripheral_region:1604,central_visible:275,peripheral_visible:1504,
    central_scotoma:125,peripheral_scotoma:100,all_dark_annotations:250,
    peripheral_calculation_region:1600,peripheral_calculation_visible:1500,
  });
  traces.peripheral.calculationRegionIndex=null;
  assert.throws(()=>buildGpTraceMasks(traces,50,50),/計算対象/);
});

test('the human central-10-degree absence finding preserves nonzero measured angles and contour masks',async()=>{
  const doc=tracedFixture();
  doc.traceData.central={polygons:[rectangle(236,154,254,166)],reviewed:true,absent:false,central10Absent:true};
  doc.traceData.scotomas={reviewed:true,absent:true,regions:[]};
  doc.rows=measureGpTraces(doc.traceData,{points:doc.points,eye:doc.eye,width:400,height:320}).rows;
  const prepared=prepareGpTrainingImages([doc],groupId),right=prepared[0].labels.find(p=>p.kind==='central'&&p.angle_deg===0);
  assert.equal(right.outer_angle_deg,18);assert.equal(right.net_angle_deg,6);assert.equal(right.gap_total_deg,12);
  assert.equal(right.scotoma_total_deg,0);assert.ok(prepared[0].masks.central_visible.some(v=>v===255));
  const result=await createGpTrainingArchive({prepared,privacyConfirmed:true,encodePng,yieldTask:noYield});
  assert.deepEqual(result.manifest.charts[0].labels.central10_absent,{central:true,peripheral:false});
  assert.equal(result.manifest.charts[0].labels.points.find(p=>p.kind==='central'&&p.angle_deg===0).net_angle_deg,6);
});

test('manual contour ZIP contains valid registered binary PNGs, vectors and explicit absence labels',async()=>{
  const doc=tracedFixture();doc.traceData.scotomas={reviewed:true,absent:true,regions:[]};
  doc.rows=measureGpTraces(doc.traceData,{points:doc.points,eye:doc.eye,width:400,height:320}).rows;
  const prepared=prepareGpTrainingImages([doc],groupId),result=await createGpTrainingArchive({prepared,privacyConfirmed:true,encodePng,yieldTask:noYield});
  const script=`import sys,io,json,zipfile
from PIL import Image
z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))
m=json.loads(z.read('manifest.json'));c=m['charts'][0];a=json.loads(z.read(c['labels']['manual_annotation_path']))
stats={}
for name,path in c['labels']['segmentation_mask']['paths'].items():
 im=Image.open(io.BytesIO(z.read(path)));im.load()
 assert im.size==(c['image_size']['width'],c['image_size']['height'])
 assert set(im.convert('L').getdata())<=set([0,255])
 stats[name]=sum(1 for v in im.convert('L').getdata() if v==255)
print(json.dumps({'bad':z.testzip(),'files':len(z.namelist()),'stats':stats,'annotation':a,'manifest':m}))`;
  const run=spawnSync('python3',['-c',script],{input:Buffer.from(await result.blob.arrayBuffer()),maxBuffer:3*1024*1024});
  assert.equal(run.status,0,run.stderr?.toString());const zip=JSON.parse(run.stdout.toString());
  assert.equal(zip.bad,null);assert.equal(zip.files,33);assert.equal(zip.stats.central_scotoma,0);assert.equal(zip.stats.peripheral_scotoma,0);
  assert.equal(zip.stats.central_region,zip.stats.central_visible);assert.equal(zip.stats.peripheral_region,zip.stats.peripheral_visible);
  assert.equal(zip.annotation.scotomas.absent,true);assert.equal(zip.annotation.annotation_source,'human-confirmed-manual-contours');
  assert.equal(zip.manifest.training_performed,false);assert.equal(zip.manifest.prediction_is_ground_truth,false);assert.equal(zip.manifest.manual_annotation_version,2);
  assert.equal(zip.annotation.schema_version,2);assert.equal(zip.annotation.scotomas.depth_labels_complete,true);
  assert.equal(zip.stats.scotoma_depth_i2_only,0);assert.equal(zip.stats.scotoma_depth_i4_or_more,0);
});

test('explicit depth survives crop translation and exports exclusive masks with deeper overlap precedence',async()=>{
  const doc=tracedFixture();
  doc.traceData.scotomas.regions[0].depth='i2-or-more';doc.traceData.scotomas.regions[1].depth='i4-or-more';
  const [prepared]=prepareGpTrainingImages([doc],groupId);
  assert.equal(prepared.traces.scotomas.regions[0].depth,'i2-or-more');
  assert.equal(prepared.traces.scotomas.regions[1].depth,'i4-or-more');
  assert.notEqual(prepared.traces.scotomas.regions[0].points[0].x,doc.traceData.scotomas.regions[0].points[0].x);
  assert.equal(maskPixel(prepared,'scotoma_depth_i2_only',208,160),255);
  assert.equal(maskPixel(prepared,'scotoma_depth_i4_or_more',208,160),0);
  assert.equal(maskPixel(prepared,'scotoma_depth_i2_only',215,160),0);
  assert.equal(maskPixel(prepared,'scotoma_depth_i4_or_more',215,160),255);
  assert.ok(prepared.masks.scotoma_depth_i2_only.every((v,i)=>!v||!prepared.masks.scotoma_depth_i4_or_more[i]));
  const result=await createGpTrainingArchive({prepared:[prepared],privacyConfirmed:true,encodePng,yieldTask:noYield});
  const labels=result.manifest.charts[0].labels;
  assert.equal(labels.scotoma_depth.labels_complete,true);assert.equal(labels.scotoma_depth.explicit_region_count,2);
  assert.equal(labels.scotoma_depth.legacy_assignment_region_count,0);assert.equal(labels.segmentation_mask.depth_labels_complete,true);
  assert.ok(labels.segmentation_mask.paths.scotoma_depth_i2_only);assert.ok(labels.segmentation_mask.paths.scotoma_depth_i4_or_more);
  const run=spawnSync('python3',['-c',"import sys,io,json,zipfile;z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()));m=json.loads(z.read('manifest.json'));print(z.read(m['charts'][0]['labels']['manual_annotation_path']).decode())"],{input:Buffer.from(await result.blob.arrayBuffer())});
  assert.equal(run.status,0);const annotations=JSON.parse(run.stdout.toString());
  assert.deepEqual(annotations.scotomas.regions.map(r=>[r.depth,r.appliesTo]),[['i2-or-more','central'],['i4-or-more','both']]);
  assert.deepEqual(annotations.scotomas.regions[0].points,prepared.traces.scotomas.regions[0].points);
});

test('legacy or partially specified depth stays incomplete and never creates negative depth masks',async()=>{
  for(const explicitFirst of [false,true]){
    const doc=tracedFixture();if(explicitFirst)doc.traceData.scotomas.regions[0].depth='i2-or-more';
    const [prepared]=prepareGpTrainingImages([doc],groupId);
    assert.equal(prepared.masks.scotoma_depth_i2_only,undefined);assert.equal(prepared.masks.scotoma_depth_i4_or_more,undefined);
    assert.ok(prepared.masks.all_dark_annotations.some(value=>value===255));
    assert.equal(Object.hasOwn(prepared.traces.scotomas.regions[1],'depth'),false);
    const result=await createGpTrainingArchive({prepared:[prepared],privacyConfirmed:true,encodePng,yieldTask:noYield});
    const labels=result.manifest.charts[0].labels;
    assert.equal(labels.scotoma_depth.labels_complete,false);assert.equal(labels.segmentation_mask.depth_labels_complete,false);
    assert.equal(labels.scotoma_depth.explicit_region_count,explicitFirst?1:0);
    assert.equal(labels.scotoma_depth.legacy_assignment_region_count,explicitFirst?1:2);
    assert.equal(labels.segmentation_mask.paths.scotoma_depth_i2_only,undefined);
  }
});

test('depth changes invalidate old calculated labels until revised rows match the new stimulus assignment',()=>{
  const doc=tracedFixture();
  doc.traceData.scotomas.regions[0]={...doc.traceData.scotomas.regions[0],depth:'i4-or-more',appliesTo:'both'};
  assert.throws(()=>prepareGpTrainingImages([doc],groupId),/角度が一致しません/);
  doc.rows=measureGpTraces(doc.traceData,{points:doc.points,eye:doc.eye,width:400,height:320}).rows;
  assert.equal(prepareGpTrainingImages([doc],groupId)[0].traces.scotomas.regions[0].depth,'i4-or-more');
  doc.traceData.revision++;
  assert.throws(()=>prepareGpTrainingImages([doc],groupId),/未反映|修正/);
});

test('automatic candidate depth choices stay separate from predictions and never become segmentation labels',async()=>{
  const doc=fixture();doc.analysis.scotomaComponents=[{id:'dark-1'},{id:'dark-2'},{id:'dark-3'}];
  doc.scotomaDepths={'dark-3':'excluded','dark-2':'i4-or-more','dark-1':'i2-or-more'};doc.scotomaDeductionsApplied=true;
  const [prepared]=prepareGpTrainingImages([doc],groupId),choices=prepared.scotomaDepthChoices;
  assert.deepEqual(choices.choices,[
    {candidate_id:'dark-1',depth:'i2-or-more',excluded:false,applies_to:'central'},
    {candidate_id:'dark-2',depth:'i4-or-more',excluded:false,applies_to:'both'},
    {candidate_id:'dark-3',depth:null,excluded:true,applies_to:null},
  ]);
  assert.equal(choices.geometry_is_automatic,true);assert.equal(choices.segmentation_ground_truth,false);assert.equal(choices.applied_to_numeric_deductions,true);
  doc.scotomaDepths['dark-1']='i4-or-more';
  assert.equal(choices.choices[0].depth,'i2-or-more','prepared choices are an independent snapshot');
  const result=await createGpTrainingArchive({prepared:[prepared],privacyConfirmed:true,encodePng,yieldTask:noYield}),labels=result.manifest.charts[0].labels;
  assert.deepEqual(labels.automatic_scotoma_depth_choices,choices);assert.equal(labels.segmentation_mask,null);assert.equal(labels.scotoma_depth,null);
  assert.equal(result.manifest.charts[0].prediction.directions[0].scotoma_candidates[0].to,4);
});

test('stale, invalid and incomplete applied candidate depth choices cannot be exported as confirmed',()=>{
  const doc=fixture();doc.analysis.scotomaComponents=[{id:'dark-1'},{id:'dark-2'}];
  doc.scotomaDepths={'dark-1':'i2-or-more'};doc.scotomaDeductionsApplied=false;
  assert.equal(prepareGpTrainingImages([doc],groupId)[0].scotomaDepthChoices.applied_to_numeric_deductions,false);
  doc.scotomaDeductionsApplied=true;assert.throws(()=>prepareGpTrainingImages([doc],groupId),/すべて/);
  doc.scotomaDeductionsApplied=false;doc.scotomaDepths={'dark-3':'i4-or-more'};
  assert.throws(()=>prepareGpTrainingImages([doc],groupId),/更新/);
  doc.scotomaDepths={'dark-1':'both'};assert.throws(()=>prepareGpTrainingImages([doc],groupId),/深さ/);
  doc.scotomaDepths={};const choices=prepareGpTrainingImages([doc],groupId)[0].scotomaDepthChoices;
  assert.deepEqual(choices.choices,[]);assert.equal(choices.applied_to_numeric_deductions,false);
});

function curvedFixture(){
  const doc=tracedFixture();doc.analysis=null;
  doc.traceData.central.polygons=[rectangle(160,120,240,200)];doc.traceData.central.smoothing=[.65];
  doc.traceData.peripheral.polygons.push(rectangle(330,100,345,112));doc.traceData.peripheral.smoothing=[.65,.65];
  doc.traceData.scotomas.regions[0]={...doc.traceData.scotomas.regions[0],smoothing:.65,depth:'i2-or-more'};
  doc.traceData.scotomas.regions[1]={...doc.traceData.scotomas.regions[1],smoothing:.65,depth:'i4-or-more'};
  doc.rows=measureGpTraces(doc.traceData,{points:doc.points,eye:doc.eye,width:400,height:320}).rows;
  return doc;
}

test('curved masks include the interpolated bulge and keep scotoma depths and islands separate',()=>{
  const doc=curvedFixture(),original=structuredClone(doc.traceData),curved=buildGpTraceMasks(doc.traceData,400,320);
  const straight=structuredClone(doc.traceData);delete straight.central.smoothing;delete straight.peripheral.smoothing;
  for(const region of straight.scotomas.regions)delete region.smoothing;
  const linear=buildGpTraceMasks(straight,400,320),pixel=(mask,x,y)=>mask[y*400+x];
  assert.equal(pixel(linear.central_region,200,118),0,'the point lies above the straight top edge');
  assert.equal(pixel(curved.central_region,200,118),255,'the rounded boundary includes this point');
  assert.equal(pixel(curved.peripheral_region,337,105),255);
  assert.equal(pixel(curved.peripheral_calculation_region,337,105),0,'the disconnected island is not used for the grade');
  assert.equal(pixel(curved.scotoma_depth_i2_only,208,160),255);
  assert.equal(pixel(curved.scotoma_depth_i4_or_more,208,160),0);
  assert.equal(pixel(curved.scotoma_depth_i4_or_more,215,160),255);
  assert.ok(curved.scotoma_depth_i2_only.every((v,i)=>!v||!curved.scotoma_depth_i4_or_more[i]));
  assert.deepEqual(doc.traceData,original,'sampling masks does not replace the editable anchors');
});

test('curved export uses sampled boundaries for crops, angles and masks while retaining editable controls',async()=>{
  const doc=curvedFixture(),original=structuredClone(doc.traceData),[checked]=validateGpTrainingDocuments([doc],groupId);
  const dense=resolveGpTraceContours(doc.traceData);
  assert.deepEqual(checked.traces,dense);
  assert.deepEqual(checked.traceEditingControls,original);
  assert.ok(checked.traces.central.polygons[0].length>original.central.polygons[0].length);
  assert.equal(checked.traces.central.smoothing,undefined);
  assert.equal(checked.traces.scotomas.regions[0].smoothing,undefined);
  assert.deepEqual(measureGpTraces(dense,{points:doc.points,eye:doc.eye,width:400,height:320}).rows,doc.rows);
  const [prepared]=prepareGpTrainingImages([doc],groupId);
  const offset={x:original.central.polygons[0][0].x-prepared.traceEditingControls.central.polygons[0][0].x,y:original.central.polygons[0][0].y-prepared.traceEditingControls.central.polygons[0][0].y};
  const translate=p=>({x:p.x-offset.x,y:p.y-offset.y});
  assert.deepEqual(prepared.traces.central.polygons[0],dense.central.polygons[0].map(translate));
  assert.deepEqual(prepared.traceEditingControls.central.polygons[0],original.central.polygons[0].map(translate));
  for(const p of prepared.traces.peripheral.polygons[1]){
    assert.ok(p.x>=0&&p.y>=0&&p.x<prepared.image.width&&p.y<prepared.image.height);
    assert.equal(prepared.validity[Math.floor(p.y)*prepared.image.width+Math.floor(p.x)],255,'the full curved island remains inside the crop');
  }
  const result=await createGpTrainingArchive({prepared:[prepared],privacyConfirmed:true,encodePng,yieldTask:noYield});
  const run=spawnSync('python3',['-c',"import sys,io,json,zipfile;z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()));m=json.loads(z.read('manifest.json'));print(z.read(m['charts'][0]['labels']['manual_annotation_path']).decode())"],{input:Buffer.from(await result.blob.arrayBuffer())});
  assert.equal(run.status,0,run.stderr?.toString());const annotation=JSON.parse(run.stdout.toString());
  assert.deepEqual(annotation.central.polygons,prepared.traces.central.polygons);
  assert.deepEqual(annotation.peripheral.polygons,prepared.traces.peripheral.polygons);
  assert.deepEqual(annotation.scotomas.regions.map(r=>r.points),prepared.traces.scotomas.regions.map(r=>r.points));
  assert.equal(annotation.editing_controls.algorithm,GP_TRACE_CURVE_ALGORITHM);
  assert.equal(annotation.editing_controls.sampling_tolerance_source_px,GP_TRACE_CURVE_TOLERANCE);
  assert.deepEqual(annotation.editing_controls.central.control_polygons,prepared.traceEditingControls.central.polygons);
  assert.deepEqual(annotation.editing_controls.central.smoothing,[.65]);
  assert.deepEqual(annotation.editing_controls.scotomas.regions.map(r=>r.smoothing),[.65,.65]);
  assert.deepEqual(annotation.numeric_measurement.totals,prepared.traceMeasurement.totals);
  assert.equal(result.manifest.training_performed,false);
  assert.equal(result.manifest.charts[0].prediction.detector_version,null);
  assert.deepEqual(doc.traceData,original);
});

test('curved editing anchors and sampled boundaries both retain privacy visibility flags',async()=>{
  const doc=curvedFixture(),[base]=prepareGpTrainingImages([doc],groupId),anchor=base.traceEditingControls.central.polygons[0][0];
  const masked=redactGpTrainingImage(base,[{x:anchor.x-3,y:anchor.y-3,width:6,height:6}]);
  const result=await createGpTrainingArchive({prepared:[masked],privacyConfirmed:true,encodePng,yieldTask:noYield});
  const run=spawnSync('python3',['-c',"import sys,io,json,zipfile;z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()));m=json.loads(z.read('manifest.json'));print(z.read(m['charts'][0]['labels']['manual_annotation_path']).decode())"],{input:Buffer.from(await result.blob.arrayBuffer())});
  assert.equal(run.status,0,run.stderr?.toString());const annotation=JSON.parse(run.stdout.toString());
  assert.equal(annotation.central.vertex_visible[0][0],false);
  assert.equal(annotation.editing_controls.central.vertex_visible[0][0],false);
  assert.equal(annotation.editing_controls.central.vertex_visible[0][1],true);
  const output=gpMaskRgba(masked.masks.central_region,masked.validity,masked.image.width,masked.image.height);
  const index=(Math.floor(anchor.y)*masked.image.width+Math.floor(anchor.x))*4;
  assert.deepEqual([...output.data.slice(index,index+4)],[0,0,0,255]);
});

test('legacy straight exports do not acquire curve controls or alter segmentation boundaries',()=>{
  const doc=tracedFixture(),[checked]=validateGpTrainingDocuments([doc],groupId),[prepared]=prepareGpTrainingImages([doc],groupId);
  assert.equal(checked.traceEditingControls,null);assert.equal(prepared.traceEditingControls,null);
  assert.deepEqual(checked.traces.central.polygons,doc.traceData.central.polygons);
  assert.deepEqual(checked.traces.scotomas.regions.map(r=>r.points),doc.traceData.scotomas.regions.map(r=>r.points));
  assert.equal(maskPixel(prepared,'central_scotoma',208,160),255);
  assert.equal(maskPixel(prepared,'peripheral_scotoma',208,160),0);
});

test('changed curve amount cannot export old straight or differently rounded angle labels',()=>{
  const doc=curvedFixture(),revisionKey=gpTrainingRevisionKey([doc]);
  doc.traceData.central.smoothing[0]=0;
  assert.notEqual(gpTrainingRevisionKey([doc]),revisionKey,'curve settings participate in the export preview revision');
  assert.throws(()=>prepareGpTrainingImages([doc],groupId),/角度が一致しません/);
  doc.rows=measureGpTraces(doc.traceData,{points:doc.points,eye:doc.eye,width:400,height:320}).rows;
  assert.ok(prepareGpTrainingImages([doc],groupId)[0].masks.central_region);
});
