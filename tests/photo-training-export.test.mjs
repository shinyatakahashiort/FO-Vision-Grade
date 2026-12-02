import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {deflateSync} from 'node:zlib';
import {
  validatePhotoTrainingDocuments,createPhotoTrainingCsv,photoTrainingCrc32,
  createPhotoTrainingZip,encodePhotoTrainingPng,createPhotoTrainingArchive
} from '../dist/photo-training-export.js';
import {
  PHOTO_29_VERIFICATION_RULE,PHOTO_29_VERIFICATION_RECIPE,
  PHOTO_29_FULL_RECIPE,PHOTO_29_UNIT_RECIPE,PHOTO_29_FULL_PSM,PHOTO_29_UNIT_PSM
} from '../dist/photo-ocr-29-verification.js';
import {PHOTO_BOUNDARY_RULE,PHOTO_EXACT18_RULE,PHOTO_BOUNDARY_RECIPE} from '../dist/photo-ocr-boundary-verification.js';

const W=320,H=320;
function makeDocument(eye='right',overrides={}){
  const data=new Uint8ClampedArray(W*H*4).fill(255);
  for(let i=0;i<data.length;i+=4){data[i]=30;data[i+1]=60;data[i+2]=90;}
  return {
    chartId:`chart_${eye}_one`,eye,sourcePixels:{width:W,height:H,data},
    alignment:{valid:true,matrix:[140,0,160,0,140,160,0,0,1]},gapX:1,gapY:1,windowSize:'wide',screenMode:true,
    values:Array(68).fill('25'),statuses:Array(68).fill('agreement'),candidates:Array.from({length:68},()=>[]),
    typeConfirmed:true,reviewConfirmed:true,analysisState:'done',...overrides
  };
}

function digitVerification(patch={}){
  return {
    rule:PHOTO_29_VERIFICATION_RULE,recipe:PHOTO_29_VERIFICATION_RECIPE,outcome:'confirmed',
    fullCandidates:['lstm','legacy'].map(method=>({method,raw:'29\n',confidence:94,thresholdFactor:1,pageSegMode:String(PHOTO_29_FULL_PSM),recipe:PHOTO_29_FULL_RECIPE})),
    unitCandidates:['legacy','lstm'].map(method=>({method,raw:'9\n',confidence:88,thresholdFactor:1,pageSegMode:PHOTO_29_UNIT_PSM,recipe:PHOTO_29_UNIT_RECIPE})),
    ...patch
  };
}

const verifiedPrediction=verification=>({label:'above',scoreAbove:.998,reliable:true,quality:true,modelVersion:'test-model',reason:'supported',decisionReason:'digit-verification',digitVerification:verification});

test('boundary and exact-number diagnostics retain human labels and original OCR in a separate bounded record',()=>{
  const make=(target,mode)=>{const v=digitVerification();v.rule=mode==='threshold'?PHOTO_BOUNDARY_RULE:PHOTO_EXACT18_RULE;v.recipe=PHOTO_BOUNDARY_RECIPE;v.mode=mode;v.target=target;v.fullCandidates.forEach(c=>c.raw=String(target));v.unitCandidates.forEach(c=>c.raw=String(target%10));return v;};
  const doc=makeDocument();doc.learnedState='ready';doc.learnedChecks=Array(68).fill(null);
  doc.values[0]='<26';doc.statuses[0]='reviewed';doc.candidates[0]=[{method:'lstm',raw:'25'},{method:'legacy',raw:'26'}];
  doc.learnedChecks[0]={...verifiedPrediction(undefined),label:'below',scoreAbove:.001,decisionReason:'boundary-verification',boundaryVerification:make(25,'threshold')};
  doc.values[1]='18';doc.statuses[1]='learned';doc.candidates[1]=[{method:'lstm',raw:'13'},{method:'legacy',raw:'13'}];
  doc.learnedChecks[1]={...verifiedPrediction(undefined),label:'below',scoreAbove:.001,decisionReason:'number-verification',boundaryVerification:make(18,'exact18')};
  const saved=validatePhotoTrainingDocuments([doc],'group_sample')[0].points;
  for(const [i,target,mode] of [[0,25,'threshold'],[1,18,'exact18']]){
    const v=saved[i].learned_prediction.boundary_verification;
    assert.equal(v.target,target);assert.equal(v.mode,mode);assert.equal(v.outcome,'confirmed');
    assert.deepEqual(v.full_candidates.map(c=>c.raw),[String(target),String(target)]);
    assert.deepEqual(v.unit_candidates.map(c=>c.raw),[String(target%10),String(target%10)]);
    assert.ok(v.full_candidates.every(c=>c.page_seg_mode===8));assert.ok(v.unit_candidates.every(c=>c.page_seg_mode===13));
    assert.equal(saved[i].class_label,'below');assert.equal(saved[i].exact_text,'');assert.equal(saved[i].learned_prediction.digit_verification,undefined);
  }
  assert.equal(saved[0].decision_value,'<26');assert.equal(saved[0].label_source,'point_review');assert.equal(saved[1].decision_value,'18');
  assert.deepEqual(saved[0].ocr_candidates.map(c=>c.raw),['25','26']);assert.deepEqual(saved[1].ocr_candidates.map(c=>c.raw),['13','13']);
  doc.learnedChecks[0].boundaryVerification.unitCandidates[0].raw='6';assert.equal(saved[0].learned_prediction.boundary_verification.unit_candidates[0].raw,'5');
  doc.learnedChecks[1].boundaryVerification.target=99;
  assert.equal(validatePhotoTrainingDocuments([doc],'group_sample')[0].points[1].learned_prediction.boundary_verification,undefined);
});

function pngChunk(type,content){
  const name=Buffer.from(type),chunk=Buffer.alloc(12+content.length);
  chunk.writeUInt32BE(content.length);name.copy(chunk,4);content.copy(chunk,8);
  chunk.writeUInt32BE(photoTrainingCrc32(Buffer.concat([name,content])),8+content.length);
  return chunk;
}
function encodeTestPng(cell={width:240,height:144,data:new Uint8ClampedArray(240*144*4).fill(255)}){
  const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(cell.width);ihdr.writeUInt32BE(cell.height,4);ihdr[8]=8;ihdr[9]=6;
  const raw=Buffer.alloc((cell.width*4+1)*cell.height);
  for(let y=0;y<cell.height;y++)Buffer.from(cell.data.buffer,cell.data.byteOffset+y*cell.width*4,cell.width*4).copy(raw,y*(cell.width*4+1)+1);
  return new Uint8Array(Buffer.concat([
    Buffer.from([137,80,78,71,13,10,26,10]),pngChunk('IHDR',ihdr),pngChunk('IDAT',deflateSync(raw)),pngChunk('IEND',Buffer.alloc(0))
  ]));
}
const samplePng=encodeTestPng();
const noYield=async()=>{};

async function readZipWithPython(blob){
  // Independent reader verifies CRCs, central-directory offsets, file sizes,
  // UTF-8 names and payloads; this does not reuse the writer's own parser.
  const script=`import io,json,sys,zipfile,struct\n`+
    `z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()))\n`+
    `names=z.namelist()\n`+
    `pngs=[n for n in names if n.endswith('.png')]\n`+
    `dims={n:list(struct.unpack('>II',z.read(n)[16:24])) for n in pngs}\n`+
    `texts={n:z.read(n).decode('utf-8') for n in names if not n.endswith('.png')}\n`+
    `print(json.dumps({'bad_crc':z.testzip(),'names':names,'dimensions':dims,'text':texts,'compression':[i.compress_type for i in z.infolist()]}))\n`;
  const result=spawnSync('python3',['-c',script],{input:Buffer.from(await blob.arrayBuffer()),maxBuffer:3*1024*1024});
  assert.equal(result.status,0,result.stderr?.toString());
  return JSON.parse(result.stdout.toString());
}

test('binary labels preserve 25/26 boundary and distinguish point review from whole-chart attestation',()=>{
  const doc=makeDocument();
  doc.values.splice(0,10,'<0','0','9','10','19','20','25','26','>=26','<26');
  doc.statuses[8]='reviewed';
  doc.candidates[8]=[{method:'lstm',raw:'25',confidence:92,thresholdFactor:.8,pageSegMode:7}];
  const [chart]=validatePhotoTrainingDocuments([doc],'group_sample');
  assert.deepEqual(chart.points.slice(0,10).map(point=>point.class_label),['below','below','below','below','below','below','below','above','above','below']);
  assert.equal(chart.points[8].label_source,'point_review');
  assert.equal(chart.points[7].label_source,'whole_chart_review');
  assert.equal(chart.points[8].decision_value,'>=26');
  assert.equal(chart.points[8].ocr_candidates[0].raw,'25');
  assert.ok(chart.points.every(point=>point.exact_text===''));
  assert.deepEqual([chart.points[0].point_index,chart.points[0].row,chart.points[0].col,chart.points[0].x_deg,chart.points[0].y_deg],[1,1,5,-1,9]);
  assert.equal(chart.points[67].image_path,'images/chart_right_one/68.png');
  const csv=createPhotoTrainingCsv([chart],'group_sample');
  assert.equal(csv.trimEnd().split('\r\n').length,69);
  assert.match(csv,/,"above","point_review","",">=26"\r\n/);
});

test('review and type attestations are required even when OCR agrees on all points',async()=>{
  for(const overrides of [{reviewConfirmed:false},{typeConfirmed:false},{analysisState:'reading'}]){
    let encoded=0;
    await assert.rejects(createPhotoTrainingArchive({documents:[makeDocument('right',overrides)],groupId:'group_sample',encodeCell:()=>{encoded++;return samplePng;}}),/確認|解析/);
    assert.equal(encoded,0);
  }
  const doc=makeDocument();doc.statuses.fill('reviewed');doc.reviewConfirmed=false;
  assert.throws(()=>validatePhotoTrainingDocuments([doc],'group_sample'),/68点/);
});

test('OCR provenance retains actual string PSM settings and named preprocessing without inventing legacy evidence',()=>{
  const doc=makeDocument();
  doc.candidates[0]=[
    {method:'lstm',raw:'26',pageSegMode:'7',recipe:'screen-binary-v1'},
    {method:'legacy',raw:'26',pageSegMode:'13',recipe:'raw-roi-binary2x-v1'},
    {method:'legacy',raw:'26',pageSegMode:7},
    {method:'lstm',raw:'26',pageSegMode:null,recipe:'PRIVATE-NAME'},
    {method:'lstm',raw:'26',pageSegMode:'',recipe:''},
    {method:'lstm',raw:'26',pageSegMode:'99'}
  ];
  const [chart]=validatePhotoTrainingDocuments([doc],'group_sample');
  const saved=chart.points[0].ocr_candidates;
  assert.deepEqual(saved.map(candidate=>candidate.page_seg_mode),[7,13,7,null,null,null]);
  assert.deepEqual(saved.slice(0,2).map(candidate=>candidate.preprocess_recipe),['screen-binary-v1','raw-roi-binary2x-v1']);
  assert.ok(saved.slice(2).every(candidate=>!Object.hasOwn(candidate,'preprocess_recipe')));
  assert.doesNotMatch(JSON.stringify(chart.points),/PRIVATE-NAME/);
  doc.candidates[0][0].recipe='grayscale-v1';
  assert.equal(saved[0].preprocess_recipe,'screen-binary-v1');
});

test('learned automatic decisions require whole-chart human review and are never point-review labels',()=>{
  const doc=makeDocument('right',{statuses:Array(68).fill('learned'),reviewConfirmed:false});
  assert.throws(()=>validatePhotoTrainingDocuments([doc],'group_sample'),/68点/);
  doc.reviewConfirmed=true;doc.values[0]='26';
  const [chart]=validatePhotoTrainingDocuments([doc],'group_sample');
  assert.equal(chart.points[0].class_label,'above');assert.equal(chart.points[0].ocr_status,'learned');
  assert.ok(chart.points.every(point=>point.label_source==='whole_chart_review'));
  // An explicit correction becomes a human point label, even if old model
  // evidence remains in memory for explaining the original disagreement.
  doc.values[0]='<26';doc.statuses[0]='reviewed';doc.learnedChecks=[{label:'above',reliable:true}];
  const [corrected]=validatePhotoTrainingDocuments([doc],'group_sample');
  assert.equal(corrected.points[0].class_label,'below');assert.equal(corrected.points[0].label_source,'point_review');
});

test('optional learned diagnostics preserve pre-correction predictions and actual per-eye model identities',async()=>{
  const prediction=(modelVersion,patch={})=>({label:'above',scoreAbove:.998,reliable:true,quality:true,modelVersion,reason:'supported',decisionReason:'agreement',privateName:'PRIVATE-NAME',...patch});
  const right=makeDocument('right',{learnedState:'ready',learnedModel:{state:'ready',versions:['right-model'],predictionCount:3},learnedChecks:[prediction('right-model'),prediction('right-model',{label:'below',scoreAbove:.001,decisionReason:'disagreement'}),prediction('right-model',{label:null,scoreAbove:null,reliable:false,quality:false,reason:'low-contrast',decisionReason:'unchanged'})]});
  const left=makeDocument('left',{learnedState:'ready',learnedModel:{state:'ready',versions:['left-model'],predictionCount:1},learnedChecks:[prediction('left-model')]});
  // Human corrections must not overwrite the model's earlier output.
  right.values[0]='<26';right.statuses[0]='reviewed';
  const result=await createPhotoTrainingArchive({documents:[right,left],groupId:'group_sample',encodeCell:()=>samplePng,yieldTask:noYield});
  const [r,l]=result.manifest.charts;
  assert.deepEqual(r.learned_model,{state:'ready',model_versions:['right-model'],prediction_count:3,predictions_are_ground_truth:false,score_is_accuracy:false});
  assert.deepEqual(l.learned_model.model_versions,['left-model']);assert.equal(l.learned_model.prediction_count,1);
  assert.equal(r.points[0].class_label,'below');assert.equal(r.points[0].label_source,'point_review');assert.equal(r.points[0].decision_value,'<26');
  assert.deepEqual(r.points[0].learned_prediction,{model_version:'right-model',class_label:'above',score_above:.998,reliable:true,quality:true,reason:'supported',decision_reason:'agreement'});
  assert.equal(r.points[1].learned_prediction.decision_reason,'disagreement');
  assert.equal(r.points[2].learned_prediction.class_label,null);assert.equal(r.points[2].learned_prediction.score_above,null);
  assert.equal(r.points[3].learned_prediction,undefined);assert.doesNotMatch(JSON.stringify(result.manifest),/PRIVATE-NAME/);
  right.learnedChecks[0].scoreAbove=.2;assert.equal(r.points[0].learned_prediction.score_above,.998);
  assert.equal(result.manifest.schema_version,1);assert.ok(r.points.every(point=>point.exact_text===''));
});

test('legacy, reset, unavailable and non-applicable eyes do not invent or reuse learned metadata',()=>{
  for(const learnedState of [undefined,'idle','pending','unavailable','not-applicable','disabled']){
    const doc=makeDocument('right',{learnedState,learnedModel:{state:'ready',versions:['old-model'],predictionCount:68},learnedChecks:Array(68).fill({label:'above',scoreAbove:1,reliable:true,quality:true,modelVersion:'old-model',reason:'supported',decisionReason:'agreement'})});
    const [chart]=validatePhotoTrainingDocuments([doc],'group_sample');
    assert.equal(chart.learnedModel,null);assert.ok(chart.points.every(point=>!Object.hasOwn(point,'learned_prediction')));
  }
});

test('ZIP diagnostics keep full numerals and units in separate bounded method histories without changing old OCR or human labels',async()=>{
  const verification=digitVerification(),inconclusive=digitVerification({outcome:'inconclusive'});
  verification.privateName='PRIVATE-VERIFICATION';verification.unitCandidates[0].privateName='PRIVATE-UNIT';
  inconclusive.unitCandidates[0].raw='3\n';
  const doc=makeDocument('right',{learnedState:'ready',learnedChecks:[verifiedPrediction(verification),verifiedPrediction(inconclusive)]});
  doc.values[0]='>=26';doc.statuses[0]='learned';
  doc.values[1]='<26';doc.statuses[1]='reviewed';
  doc.candidates[0]=[{method:'lstm',raw:'23\n',confidence:90,thresholdFactor:1,pageSegMode:7,recipe:'screen-binary-v1'},{method:'legacy',raw:'29\n',confidence:80,thresholdFactor:1,pageSegMode:7,recipe:'screen-binary-v1'}];
  const originalHistory=structuredClone(doc.candidates[0]);
  const result=await createPhotoTrainingArchive({documents:[doc],groupId:'group_sample',encodeCell:()=>samplePng,yieldTask:noYield});
  const points=result.manifest.charts[0].points,verificationSaved=points[0].learned_prediction.digit_verification;
  assert.equal(points[0].learned_prediction.decision_reason,'digit-verification');
  assert.deepEqual(Object.keys(verificationSaved),['rule','recipe','outcome','full_candidates','unit_candidates']);
  assert.deepEqual([verificationSaved.rule,verificationSaved.recipe,verificationSaved.outcome],[PHOTO_29_VERIFICATION_RULE,PHOTO_29_VERIFICATION_RECIPE,'confirmed']);
  assert.deepEqual(verificationSaved.full_candidates.map(c=>[c.method,c.raw,c.page_seg_mode,c.preprocess_recipe]),[['lstm','29\n',PHOTO_29_FULL_PSM,PHOTO_29_FULL_RECIPE],['legacy','29\n',PHOTO_29_FULL_PSM,PHOTO_29_FULL_RECIPE]]);
  assert.deepEqual(verificationSaved.unit_candidates.map(c=>[c.method,c.raw,c.page_seg_mode,c.preprocess_recipe]),[['legacy','9\n',PHOTO_29_UNIT_PSM,PHOTO_29_UNIT_RECIPE],['lstm','9\n',PHOTO_29_UNIT_PSM,PHOTO_29_UNIT_RECIPE]]);
  assert.ok([...verificationSaved.full_candidates,...verificationSaved.unit_candidates].every(c=>c.threshold_factor===1));
  assert.deepEqual(points[0].ocr_candidates.map(c=>c.raw),['23\n','29\n']);
  assert.deepEqual(doc.candidates[0],originalHistory);
  assert.equal(points[1].class_label,'below');assert.equal(points[1].label_source,'point_review');
  assert.equal(points[1].learned_prediction.digit_verification.outcome,'inconclusive');
  assert.equal(points[1].learned_prediction.digit_verification.unit_candidates[0].raw,'3\n');
  assert.equal(Object.hasOwn(points[2],'learned_prediction'),false);
  verification.fullCandidates[0].raw='23';verification.unitCandidates[0].raw='3';verification.fullCandidates.push({method:'lstm',raw:'23'});
  assert.equal(verificationSaved.full_candidates.length,2);assert.equal(verificationSaved.full_candidates[0].raw,'29\n');assert.equal(verificationSaved.unit_candidates[0].raw,'9\n');
  assert.doesNotMatch(JSON.stringify(result.manifest),/PRIVATE-/);
  const zip=await readZipWithPython(result.blob),manifest=JSON.parse(zip.text['manifest.json']);
  assert.deepEqual(manifest.charts[0].points[0].learned_prediction.digit_verification,verificationSaved);
  assert.match(zip.text['README.txt'],/full_candidates.*unit_candidates/);
  assert.match(zip.text['README.txt'],/一の位.*感度dB/);
});

test('missing, malformed and uncompleted verification metadata is omitted instead of inferred from decisions',()=>{
  const malformed=[
    undefined,null,{},digitVerification({rule:'PRIVATE-RULE'}),digitVerification({recipe:'PRIVATE-RECIPE'}),digitVerification({outcome:'approved'}),
    digitVerification({fullCandidates:[]}),digitVerification({unitCandidates:null}),
    digitVerification({fullCandidates:[{method:'lstm',raw:'29'}]}),
    digitVerification({unitCandidates:[{method:'lstm',raw:'9'},{method:'lstm',raw:'9'}]}),
    digitVerification({fullCandidates:[{method:'lstm',raw:'29'},{method:'legacy',raw:'29'},{method:'legacy',raw:'29'}]}),
    digitVerification({unitCandidates:[{method:'private-model',raw:'9'},{method:'legacy',raw:'9'}]}),
    digitVerification({fullCandidates:[{method:'lstm',raw:'2\0 9'},{method:'legacy',raw:'29'}]}),
    digitVerification({unitCandidates:[{method:'lstm',raw:'9'.repeat(129)},{method:'legacy',raw:'9'}]})
  ];
  for(const verification of malformed){
    const doc=makeDocument('right',{learnedState:'ready',learnedChecks:[verifiedPrediction(verification)]});
    const [chart]=validatePhotoTrainingDocuments([doc],'group_sample');
    assert.equal(Object.hasOwn(chart.points[0].learned_prediction,'digit_verification'),false);
    assert.equal(chart.points[0].class_label,'below');assert.deepEqual(chart.points[0].ocr_candidates,[]);
    assert.doesNotMatch(JSON.stringify(chart.points[0]),/PRIVATE-|private-model/);
  }
  for(const learnedState of [undefined,'idle','pending','unavailable','not-applicable','disabled']){
    const doc=makeDocument('right',{learnedState,learnedChecks:[verifiedPrediction(digitVerification())]});
    const [chart]=validatePhotoTrainingDocuments([doc],'group_sample');
    assert.equal(Object.hasOwn(chart.points[0],'learned_prediction'),false);
  }
  const doc=makeDocument('right',{learnedState:'ready',learnedChecks:[{...verifiedPrediction(digitVerification()),modelVersion:''}]});
  assert.equal(Object.hasOwn(validatePhotoTrainingDocuments([doc],'group_sample')[0].points[0],'learned_prediction'),false);
});

test('verification parameters are sanitized without inventing provenance or changing method scope',()=>{
  const verification=digitVerification({outcome:'inconclusive'});
  Object.assign(verification.fullCandidates[0],{confidence:Infinity,thresholdFactor:NaN,pageSegMode:'99',recipe:'PRIVATE-RECIPE',patientName:'PRIVATE-NAME'});
  const doc=makeDocument('right',{learnedState:'ready',learnedChecks:[verifiedPrediction(verification)]});
  const saved=validatePhotoTrainingDocuments([doc],'group_sample')[0].points[0].learned_prediction.digit_verification;
  assert.deepEqual(saved.full_candidates[0],{method:'lstm',raw:'29\n',confidence:null,threshold_factor:null,page_seg_mode:null});
  assert.equal(saved.unit_candidates[0].method,'legacy');assert.equal(saved.unit_candidates[0].raw,'9\n');
  assert.equal(saved.unit_candidates[0].preprocess_recipe,PHOTO_29_UNIT_RECIPE);
  assert.doesNotMatch(JSON.stringify(saved),/PRIVATE-/);
});

test('missing or conflicting values are never exported as zero',()=>{
  for(const missing of ['',null,undefined,'unreadable','61','<27']){
    const doc=makeDocument();doc.values[19]=missing;
    assert.throws(()=>validatePhotoTrainingDocuments([doc],'group_sample'),/20点目が未確認/);
  }
  for(const status of ['unread','conflict','unknown']){
    const doc=makeDocument();doc.statuses[0]=status;
    assert.throws(()=>validatePhotoTrainingDocuments([doc],'group_sample'),/1点目が未確認/);
  }
  assert.throws(()=>validatePhotoTrainingDocuments([makeDocument('right',{values:Array(67).fill('25')})],'group_sample'),/68点/);
});

test('training export rejects cropped edges, singular or pole-crossing transformations and invalid sampling parameters',()=>{
  const cases=[
    {alignment:{valid:true,matrix:[160,0,160,0,160,160,0,0,1]},gapX:1.8},
    {alignment:{valid:true,matrix:[0,0,160,0,0,160,0,0,1]}},
    {alignment:{valid:true,matrix:[140,0,160,0,140,160,0,12,1]}},
    {alignment:{valid:false,matrix:[140,0,160,0,140,160,0,0,1]}},
    {gapY:.1},
    {windowSize:'huge'}
  ];
  for(const options of cases)assert.throws(()=>validatePhotoTrainingDocuments([makeDocument('right',options)],'group_sample'),/切り抜き|位置合わせ|数字の配置/);
});

test('safe identifiers, distinct eyes/charts, and valid image buffers are required',()=>{
  for(const group of ['ab','../person','-group','_group','氏名','a'.repeat(65),'=SUM(1)'])assert.throws(()=>validatePhotoTrainingDocuments([makeDocument()],group),/学習用ID/);
  assert.throws(()=>validatePhotoTrainingDocuments([makeDocument(),makeDocument()],'group_ok'),/左右眼/);
  assert.throws(()=>validatePhotoTrainingDocuments([makeDocument(),makeDocument('left',{chartId:'chart_right_one'})],'group_ok'),/画像の学習用ID/);
  assert.throws(()=>validatePhotoTrainingDocuments([makeDocument('right',{chartId:'../bad'})],'group_ok'),/画像の学習用ID/);
  assert.throws(()=>validatePhotoTrainingDocuments([makeDocument('right',{sourcePixels:{width:320,height:320,data:[]}})],'group_ok'),/画像を読み込めません/);
});

test('metadata is copied and private source fields are excluded, including candidate extras',()=>{
  const doc=makeDocument();
  doc.file={name:'patient-PRIVATE-ID.jpg',exif:{patient:'PRIVATE-NAME'}};
  doc.patientName='PRIVATE-NAME';doc.candidates[0]=[{method:'lstm',raw:'25',confidence:92,patient:'PRIVATE-NAME'}];
  const [chart]=validatePhotoTrainingDocuments([doc],'group_sample');
  doc.values[0]='26';doc.candidates[0][0].raw='26';doc.alignment.matrix[2]=999;
  assert.equal(chart.points[0].decision_value,'25');assert.equal(chart.points[0].ocr_candidates[0].raw,'25');assert.equal(chart.matrix[2],160);
  const metadata=JSON.stringify({...chart,sourcePixels:null});
  assert.doesNotMatch(metadata,/PRIVATE|exif|patientName/);
});

test('ZIP writer produces standards-readable UTF-8 files with correct CRC and offsets',async()=>{
  assert.equal(photoTrainingCrc32(new TextEncoder().encode('123456789')),0xcbf43926);
  const zip=createPhotoTrainingZip([{name:'日本語.txt',data:'確認済み'},{name:'images/a.bin',data:new Uint8Array([0,1,254,255])}],{date:new Date('2026-11-26T05:00:00Z')});
  // Read the arbitrary binary entry without the PNG-oriented helper above.
  const result=spawnSync('python3',['-c',"import sys,io,zipfile,json;z=zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read()));print(json.dumps({'bad':z.testzip(),'names':z.namelist(),'text':z.read('日本語.txt').decode(),'bytes':list(z.read('images/a.bin')),'method':[i.compress_type for i in z.infolist()]}))"],{input:Buffer.from(await zip.arrayBuffer())});
  assert.equal(result.status,0,result.stderr?.toString());
  const parsed=JSON.parse(result.stdout.toString());
  assert.equal(parsed.bad,null);assert.deepEqual(parsed.names,['日本語.txt','images/a.bin']);assert.equal(parsed.text,'確認済み');assert.deepEqual(parsed.bytes,[0,1,254,255]);assert.deepEqual(parsed.method,[0,0]);
  for(const name of ['../bad','/absolute','a\\b','a//b','nul\0name'])assert.throws(()=>createPhotoTrainingZip([{name,data:'x'}]),/ファイル名/);
  assert.throws(()=>createPhotoTrainingZip([{name:'same',data:'x'},{name:'same',data:'y'}]),/ファイル名/);
});

test('both eyes export 136 PNGs, binary labels and processing metadata without original photos',async()=>{
  const right=makeDocument(),left=makeDocument('left');
  right.file={name:'PRIVATE-R.jpg'};left.file={name:'PRIVATE-L.jpg'};
  right.values[0]='26';right.statuses[0]='reviewed';left.values[0]='>=26';left.statuses[0]='reviewed';
  const progress=[],colors=[];
  const result=await createPhotoTrainingArchive({
    documents:[right,left],groupId:'group_shared',date:new Date('2026-11-26T05:00:00Z'),yieldTask:noYield,
    onProgress:value=>progress.push(value),encodeCell:cell=>{colors.push(Array.from(cell.data.slice((72*240+120)*4,(72*240+120)*4+3)));return encodeTestPng(cell);}
  });
  assert.equal(result.blob.type,'application/zip');assert.match(result.filename,/^fo-10-2-training-20261126-[a-z0-9]+\.zip$/);
  assert.deepEqual([result.summary.eyeCount,result.summary.pointCount,result.summary.below,result.summary.above],[2,136,134,2]);
  assert.ok(colors.every(color=>color[0]===30&&color[1]===60&&color[2]===90),'raw source color preserved without binarization');
  assert.deepEqual(progress[0],{completed:0,total:136});assert.deepEqual(progress.at(-1),{completed:136,total:136});
  const zip=await readZipWithPython(result.blob);
  assert.equal(zip.bad_crc,null);assert.equal(zip.names.length,139);assert.equal(Object.keys(zip.dimensions).length,136);
  assert.ok(Object.values(zip.dimensions).every(d=>d[0]===240&&d[1]===144));
  assert.equal(zip.text['labels.csv'].trimEnd().split('\r\n').length,137);
  assert.match(zip.text['README.txt'],/モデルの学習・更新は行いません/);
  assert.doesNotMatch(JSON.stringify(zip),/PRIVATE-R|PRIVATE-L|patient|exif/);
  const manifest=JSON.parse(zip.text['manifest.json']);
  assert.equal(manifest.group_id,'group_shared');assert.equal(manifest.threshold_db,26);
  assert.deepEqual(manifest.charts.map(c=>c.eye),['right','left']);
  assert.equal(manifest.charts[0].points[0].label_source,'point_review');
  assert.equal(manifest.charts[0].points[1].label_source,'whole_chart_review');
  assert.ok(manifest.charts.every(c=>c.points.every(p=>p.exact_text==='')));
  assert.equal(manifest.ocr.candidates_are_ground_truth,false);
});

test('abort before export or during crops never returns a partial ZIP',async()=>{
  const already=new AbortController();already.abort();
  await assert.rejects(createPhotoTrainingArchive({documents:[makeDocument()],groupId:'group_ok',signal:already.signal}),{name:'AbortError'});
  const mid=new AbortController();let calls=0;
  await assert.rejects(createPhotoTrainingArchive({documents:[makeDocument()],groupId:'group_ok',signal:mid.signal,yieldTask:noYield,encodeCell:()=>{calls++;return samplePng;},onProgress:({completed})=>{if(completed===2)mid.abort();}}),{name:'AbortError'});
  assert.equal(calls,2);
});

function fakeCanvas({toBlob,toDataURL}={}){
  return {
    width:0,height:0,
    getContext(){return {createImageData:(width,height)=>({data:new Uint8ClampedArray(width*height*4)}),putImageData(){}};},
    toBlob:toBlob??(callback=>callback(new Blob([samplePng],{type:'image/png'}))),
    toDataURL:toDataURL??(()=>`data:image/png;base64,${Buffer.from(samplePng).toString('base64')}`)
  };
}
const testCell={width:240,height:144,data:new Uint8ClampedArray(240*144*4).fill(255)};

test('PNG conversion falls back after stalled toBlob and releases its canvas',async()=>{
  let fallbackCalls=0;
  const canvas=fakeCanvas({toBlob(){},toDataURL(){fallbackCalls++;return `data:image/png;base64,${Buffer.from(samplePng).toString('base64')}`;}});
  const result=await encodePhotoTrainingPng(testCell,{createCanvas:()=>canvas,timeoutMs:5});
  assert.deepEqual(result,samplePng);assert.equal(fallbackCalls,1);assert.equal(canvas.width,0);assert.equal(canvas.height,0);
});

test('successful fallback is reused so a stalled browser encoder cannot delay every crop',async()=>{
  let blobCalls=0,fallbackCalls=0;const encodingState={},canvases=[];
  const createCanvas=()=>{
    const canvas=fakeCanvas({toBlob(){blobCalls++;},toDataURL(){fallbackCalls++;return `data:image/png;base64,${Buffer.from(samplePng).toString('base64')}`;}});
    canvases.push(canvas);return canvas;
  };
  await encodePhotoTrainingPng(testCell,{createCanvas,encodingState,timeoutMs:5});
  await encodePhotoTrainingPng(testCell,{createCanvas,encodingState,timeoutMs:5});
  assert.equal(blobCalls,1);assert.equal(fallbackCalls,2);assert.equal(encodingState.preferDataURL,true);
  assert.ok(canvases.every(canvas=>canvas.width===0&&canvas.height===0));
});

test('PNG conversion aborts without using a fallback and ignores late callbacks',async()=>{
  const controller=new AbortController();let callback,fallbackCalls=0;
  const canvas=fakeCanvas({toBlob(fn){callback=fn;controller.abort();},toDataURL(){fallbackCalls++;return ''}});
  await assert.rejects(encodePhotoTrainingPng(testCell,{signal:controller.signal,createCanvas:()=>canvas,timeoutMs:20}),{name:'AbortError'});
  assert.equal(fallbackCalls,0);assert.equal(canvas.width,0);
  callback(new Blob([samplePng],{type:'image/png'}));
});

test('invalid PNG conversion fails instead of creating a misleading archive',async()=>{
  await assert.rejects(createPhotoTrainingArchive({documents:[makeDocument()],groupId:'group_ok',encodeCell:()=>new Uint8Array(30),yieldTask:noYield}),/PNG/);
  const canvas=fakeCanvas({toBlob(fn){fn(null);},toDataURL(){return 'data:,';}});
  await assert.rejects(encodePhotoTrainingPng(testCell,{createCanvas:()=>canvas}),/保存できません/);
  assert.equal(canvas.width,0);
});
