#!/usr/bin/env python3
"""Train the browser-local 10-2 binary classifier from confirmed export ZIPs.

Inputs and per-point diagnostics are private. Only copy the generated coefficient
module and aggregate validation report into the Site; never publish the source
ZIPs, per-point metadata, or optional parity buffers.
"""
from pathlib import Path
import argparse,json,zipfile,io,hashlib,inspect,platform,subprocess
import numpy as np
import scipy,sklearn,PIL
from PIL import Image
from scipy.ndimage import label, rotate, shift, affine_transform
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import confusion_matrix
W,H=40,24
VERSION='fo-10-2-binary-20261126-v3'
MODEL_C=None
AUGMENTATION=None

def otsu(gray):
    a=gray[gray<245]
    hist=np.bincount(a, minlength=256).astype(float)
    n=hist.sum();s=np.dot(hist,np.arange(256));w=np.cumsum(hist);p=np.cumsum(hist*np.arange(256))
    good=(w>0)&(w<n);v=np.zeros(256);v[good]=(s*w[good]-n*p[good])**2/(w[good]*(n-w[good]))
    return int(np.argmax(v))

def normalize(img):
    a=np.array(img.convert('RGB'),dtype=float)
    gray=np.floor(a[:,:,0]*.299+a[:,:,1]*.587+a[:,:,2]*.114+.5).astype(np.uint8)
    h,w=gray.shape
    t=otsu(gray)
    mask=gray<=t
    labs,n=label(mask) # 4-connectivity, same as existing frontend
    components=[]
    for i in range(1,n+1):
        yy,xx=np.where(labs==i);area=len(xx)
        if area<12:continue
        x0,x1=int(xx.min()),int(xx.max());y0,y1=int(yy.min()),int(yy.max())
        cw,ch=x1-x0+1,y1-y0+1;cx=(x0+x1)/2;cy=(y0+y1)/2
        if ch>h*.5 and cw<ch*.18:continue
        if ch<8 or abs(cx-w/2)>w*.36 or abs(cy-h/2)>h*.32:continue
        components.append(dict(i=i,area=area,x0=x0,x1=x1,y0=y0,y1=y1,cw=cw,ch=ch,cx=cx,cy=cy))
    if not components:return np.zeros((H,W),np.float32),dict(valid=False,threshold=t,reason='empty')
    # Digit-sized center component chooses the text baseline; tick fragments at the crop edge stay out.
    anchor=max(components,key=lambda c:c['area']/(1+(abs(c['cy']-h/2)/(h*.2))**2))
    keep=[c for c in components if c['area']>=max(12,anchor['area']*.06) and c['ch']>=max(8,anchor['ch']*.32) and abs(c['cy']-anchor['cy'])<=max(14,anchor['ch']*.55)]
    x0=min(c['x0'] for c in keep);x1=max(c['x1'] for c in keep);y0=min(c['y0'] for c in keep);y1=max(c['y1'] for c in keep)
    bw=x1-x0+1;bh=y1-y0+1
    sel=np.isin(labs,[c['i'] for c in keep]).astype(float)
    # Occupancy area sampling, centered, preserving original glyph aspect ratio.
    scale=min((W-4)/bw,(H-4)/bh);dw=bw*scale;dh=bh*scale;ox=(W-dw)/2;oy=(H-dh)/2
    feat=np.zeros((H,W),np.float32)
    # Four-by-four deterministic supersampling; frontend can reproduce arithmetic.
    for sy in [.125,.375,.625,.875]:
      yy=np.floor((np.arange(H)+sy-oy)/scale).astype(int)+y0
      vy=(yy>=y0)&(yy<=y1)&(yy>=0)&(yy<h)
      for sx in [.125,.375,.625,.875]:
        xx=np.floor((np.arange(W)+sx-ox)/scale).astype(int)+x0
        vx=(xx>=x0)&(xx<=x1)&(xx>=0)&(xx<w)
        feat += sel[np.clip(yy,0,h-1)[:,None],np.clip(xx,0,w-1)[None,:]]*(vy[:,None]&vx[None,:])/16
    support_y,support_x=np.where(gray<250)
    support=[int(support_x.min()),int(support_y.min()),int(support_x.max()),int(support_y.max())]
    meta=dict(valid=True,support=support,threshold=t,bbox=[x0,y0,bw,bh],components=len(keep),area=int(sel.sum()),contrast=float(np.percentile(gray[gray<245],90)-np.percentile(gray[mask],10)))
    return feat,meta

def quality_ok(m):
    if not m.get("valid"):return False
    x,y,w,h=m["bbox"]; density=m["area"]/(w*h)
    sx0,sy0,sx1,sy1=m["support"]
    if min(x-sx0,y-sy0,sx1-(x+w-1),sy1-(y+h-1))<3:return False
    return 1<=m["components"]<=2 and m["contrast"]>=70 and 100<=m["area"]<=5000 and 8<=w<=160 and 12<=h<=96 and x>=20 and y>=12 and x+w<=220 and y+h<=132 and .12<=density<=.9

def load_data(paths):
    bundles=[];sources=[]
    for path in paths:
        with zipfile.ZipFile(path) as z:
            if z.testzip() is not None:raise ValueError('Bad ZIP CRC: '+str(path))
            manifest=json.loads(z.read('manifest.json'))
            if manifest.get('threshold_db')!=26:raise ValueError('Expected 26 dB labels')
            bundles.append((manifest['created_at'],path,manifest))
        sources.append(dict(file=path.name,sha256=hashlib.sha256(path.read_bytes()).hexdigest()))
    records=[];images=[];seen={};groups={}
    for _,path,m in sorted(bundles,key=lambda x:(x[0],str(x[1]))):
        gid=m['group_id'];groups.setdefault(gid,len(groups))
        with zipfile.ZipFile(path) as z:
            for chart in m['charts']:
                if not chart['type_confirmed'] or not chart['whole_chart_review_confirmed']:raise ValueError('Unconfirmed chart')
                if len(chart['points'])!=68:raise ValueError('Each chart must have 68 points')
                for point in chart['points']:
                    if point['class_label'] not in ('above','below') or point['label_source'] not in ('point_review','whole_chart_review'):raise ValueError('Missing human binary label')
                    if point.get('exact_text'):raise ValueError('This trainer expects binary labels only')
                    key=(chart['chart_id'],point['point_index']);raw=z.read(point['image_path'])
                    digest=hashlib.sha256(raw).hexdigest();signature=(gid,chart['eye'],point['class_label'],digest)
                    if key in seen:
                        if seen[key]!=signature:raise ValueError('Conflicting duplicate chart/point')
                        continue
                    seen[key]=signature
                    image=Image.open(io.BytesIO(raw)).convert('RGB')
                    if image.size!=(240,144):raise ValueError('Unsupported image size')
                    records.append(dict(group=groups[gid],group_id=gid,chart_id=chart['chart_id'],eye=chart['eye'],point=point['point_index'],label=int(point['class_label']=='above'),candidates=point['ocr_candidates']))
                    images.append(image)
    if len(groups)<3:raise ValueError('At least 3 separate export group IDs are required')
    if len({r['label'] for r in records})!=2:raise ValueError('Both binary classes are required')
    return records,images,sources

def baseline_from_site(records,site_dir):
    # Pass patient-derived candidate data through stdin, never shell commands.
    code="""
import path from 'node:path';import {pathToFileURL} from 'node:url';
let text='';for await(const part of process.stdin)text+=part;
const root=process.argv[1],records=JSON.parse(text);
const {resolveOCRCandidates}=await import(pathToFileURL(path.join(root,'dist/photo-ocr-consensus.js')));
const {photoReviewQueue}=await import(pathToFileURL(path.join(root,'dist/photo-review-queue.js')));
const {classifyPhotoThreshold}=await import(pathToFileURL(path.join(root,'dist/photo-threshold.js')));
const result=records.map(r=>{const ocr=resolveOCRCandidates(r.candidates);return {group:r.group,eye:r.eye,point:r.point,label:r.label,ocr,ocrLabel:classifyPhotoThreshold(ocr.value),pending:photoReviewQueue([ocr.value],[ocr.status],'pending',[ocr.options.map(x=>x.value)]).length>0};});
process.stdout.write(JSON.stringify(result));
"""
    result=subprocess.run(['node','--input-type=module','--eval',code,str(site_dir.resolve())],input=json.dumps(records),capture_output=True,text=True,check=True)
    return json.loads(result.stdout)

def review_metrics_base(scores,y,quality,ocr,group_count):
    trusted=quality&((scores>=.99)|(scores<=.01));pending=[];automatic=[];released=[];disagreements=[]
    for i,row in enumerate(ocr):
        eligible=trusted[i] and row['ocr']['status'] in ('agreement','above','below') and not row['ocr']['crossesThreshold'] and row['ocrLabel'] in ('above','below')
        matches=bool((scores[i]>=.5)==(row['ocrLabel']=='above'))
        clear=bool(eligible and matches);different=bool(eligible and not matches)
        automatic.append(clear);released.append(bool(row['pending'] and clear));disagreements.append(different);pending.append(bool(row['pending'] and not clear or different))
    errors=[i for i,r in enumerate(ocr) if r['ocrLabel'] in ('above','below') and (r['ocrLabel']=='above')!=bool(r['label'])]
    return dict(qualityAccepted=int(quality.sum()),trusted=int(trusted.sum()),allImageErrors=int(np.sum((scores>=.5)!=y)),trustedImageErrors=int(np.sum(((scores>=.5)!=y)&trusted)),baselinePending=sum(r['pending'] for r in ocr),newPending=sum(pending),released=sum(released),autoConfirmed=sum(automatic),autoConfirmErrors=int(np.sum(np.array(automatic)&((scores>=.5)!=y))),disagreements=sum(disagreements),knownOCRErrors=len(errors),knownOCRErrorsStillPending=sum(pending[i] for i in errors),folds=[dict(group=i,baselinePending=sum(r['pending'] for r in ocr if r['group']==i),newPending=sum(p for p,r in zip(pending,ocr) if r['group']==i),released=sum(p for p,r in zip(released,ocr) if r['group']==i)) for i in range(group_count)])

POLICY_JS = "\nimport path from 'node:path';import {pathToFileURL} from 'node:url';\nlet input='';for await(const p of process.stdin)input+=p;\nconst {scores,quality,ocr}=JSON.parse(input),root=process.argv[1];\nconst {applyLearnedPhotoEvidence,isTrustedPhotoPrediction}=await import(pathToFileURL(path.join(root,'dist/photo-learned-policy.js')));\nconst {photoReviewQueue}=await import(pathToFileURL(path.join(root,'dist/photo-review-queue.js')));\nconst {classifyPhotoThreshold}=await import(pathToFileURL(path.join(root,'dist/photo-threshold.js')));\nconst results=scores.map((score,i)=>{\n const prediction={label:score>=.5?'above':'below',scoreAbove:score,reliable:quality[i]&&(score>=.99||score<=.01),quality:quality[i],modelVersion:'v3-development'};\n const resolved=applyLearnedPhotoEvidence(ocr[i].ocr,prediction);\n const pending=photoReviewQueue([resolved.value],[resolved.status],'pending',[resolved.options.map(x=>x.value)]).length>0;\n return {pending,learned:resolved.status==='learned',class:classifyPhotoThreshold(resolved.value),trusted:isTrustedPhotoPrediction(prediction),reason:resolved.learnedReason??null};\n});process.stdout.write(JSON.stringify(results));\n"

def review_metrics(scores,y,quality,ocr,group_count,site_dir):
    report=review_metrics_base(scores,y,quality,ocr,group_count)
    run=subprocess.run(['node','--input-type=module','--eval',POLICY_JS,str(site_dir.resolve())],input=json.dumps(dict(scores=scores.tolist(),quality=quality.tolist(),ocr=ocr)),capture_output=True,text=True,check=True)
    policy=json.loads(run.stdout)
    pending=np.array([p['pending'] for p in policy]);learned=np.array([p['learned'] for p in policy])
    truth=['above' if value else 'below' for value in y]
    errors=np.array([p['class']!=label for p,label in zip(policy,truth)])
    if int(pending.sum())!=report['newPending'] or int(learned.sum())!=report['autoConfirmed']:raise ValueError('Python/JavaScript review policy mismatch')
    report.update(qualitySupportedImageErrors=int(np.sum(((scores>=.5)!=y)&quality)),allNonpending=int((~pending).sum()),allNonpendingErrors=int(np.sum((~pending)&errors)),allNonpendingUnknown=int(sum(not p['pending'] and p['class']=='unknown' for p in policy)))
    return report


def augment_features(X,y,groups):
    count=AUGMENTATION['variants']
    images=X.reshape(-1,24,40)
    variants=[X]
    for angle in [-1.5,1.5]:
        variants.append(np.array([rotate(im,angle,reshape=False,order=1,mode='constant',cval=0,prefilter=False) for im in images]).reshape(-1,960))
    for dx in [-.25,.25]:
        variants.append(np.array([shift(im,(0,dx),order=1,mode='constant',cval=0,prefilter=False) for im in images]).reshape(-1,960))
    if count==9:
        for dy in [-.25,.25]:
            variants.append(np.array([shift(im,(dy,0),order=1,mode='constant',cval=0,prefilter=False) for im in images]).reshape(-1,960))
        center=(np.array([24,40])-1)/2
        for scale in [.97,1.03]:
            matrix=np.eye(2)/scale;offset=center-center/scale
            variants.append(np.array([affine_transform(im,matrix,offset=offset,output_shape=(24,40),order=1,mode='constant',cval=0,prefilter=False) for im in images]).reshape(-1,960))
    assert len(variants)==count
    return np.concatenate(variants),np.tile(y,count),np.tile(groups,count),np.full(len(X)*count,1/count)

def main():
    global MODEL_C,AUGMENTATION
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--c',type=float,choices=[2.,4.,8.],required=True,help='Preselected regularization coefficient; select using development groups only.')
    parser.add_argument('--augmentation-views',type=int,choices=[5,9],required=True,help='Preselected training-only augmentation configuration.')
    parser.add_argument('--data-dir',type=Path,required=True)
    parser.add_argument('--output-dir',type=Path,required=True)
    parser.add_argument('--site-dir',type=Path,required=True)
    parser.add_argument('--inputs',nargs='+',required=True,help='Explicit DEVELOPMENT ZIP names relative to data-dir. Exclude the reserved evaluation ZIP; no directory glob is used.')
    parser.add_argument('--write-parity',action='store_true',help='Write private raw RGBA/features buffers for offline parity verification; never publish them.')
    args=parser.parse_args();out=args.output_dir;out.mkdir(parents=True,exist_ok=True)
    MODEL_C=args.c;views=args.augmentation_views
    AUGMENTATION=dict(variants=views,rotationDegrees=[-1.5,1.5],shiftPixelsX=[-.25,.25],shiftPixelsY=[-.25,.25] if views==9 else [],scaleFactors=[.97,1.03] if views==9 else [],sampleWeight=1/views,scaleCenter='(shape-1)/2; inverse output-to-input affine',interpolation='bilinear constant0 prefilterFalse',location='normalized features; training fold only')
    paths=[args.data_dir/name for name in args.inputs]
    if not paths:parser.error('No training ZIP files found')
    records,images,sources=load_data(paths)
    preprocessing_hash=hashlib.sha256((inspect.getsource(otsu)+inspect.getsource(normalize)+str((W,H))).encode()).hexdigest()
    signature=dict(preprocess_sha256=preprocessing_hash,sources=sources)
    cache=out/'features.private.npz';meta_path=out/'records.private.json';cache_manifest=out/'cache-provenance.private.json'
    if cache.exists() and meta_path.exists() and cache_manifest.exists() and json.loads(cache_manifest.read_text())==signature:
        X=np.load(cache)['X'];cached=json.loads(meta_path.read_text())
        if len(cached)!=len(records):raise ValueError('Cache row count mismatch')
        for r,c in zip(records,cached):
            if any(r[k]!=c[k] for k in ('group_id','chart_id','point','label')):raise ValueError('Cache identity mismatch')
            r['meta']=c['meta']
    else:
        features=[]
        for record,image in zip(records,images):
            feature,meta=normalize(image);record['meta']=meta;features.append(feature.ravel())
        X=np.array(features);np.savez_compressed(cache,X=X);meta_path.write_text(json.dumps(records));cache_manifest.write_text(json.dumps(signature,indent=2))
    y=np.array([r['label'] for r in records]);group=np.array([r['group'] for r in records]);quality=np.array([quality_ok(r['meta']) for r in records]);group_count=len(set(group.tolist()))
    A,ay,ag,aw=augment_features(X,y,group)
    oof=np.zeros(len(y));folds=[]
    for held_out in sorted(set(group.tolist())):
        test=group==held_out
        if len(set(y[~test].tolist()))!=2:raise ValueError('A training fold lacks one class')
        model=LogisticRegression(C=MODEL_C,max_iter=1000);train=ag!=held_out;model.fit(A[train],ay[train],sample_weight=aw[train]);oof[test]=model.predict_proba(X[test])[:,1]
        folds.append(dict(group=held_out,points=int(test.sum()),errors=int(np.sum((oof[test]>=.5)!=y[test]))))
    model=LogisticRegression(C=MODEL_C,max_iter=1000);model.fit(A,ay,sample_weight=aw);refit=model.predict_proba(X)[:,1]
    obj=dict(version=VERSION,type='logistic-ink-40x24',width=W,height=H,thresholdDb=26,reliableScore=.99,examples=len(records),groups=group_count,bias=float(model.intercept_[0]),weights=[float(v) for v in model.coef_[0]])
    weights_path=out/'photo-learned-weights.js';weights_path.write_text('// Aggregated learned coefficients; no source crops or per-chart records.\nexport const PHOTO_LEARNED_MODEL = Object.freeze('+json.dumps(obj,separators=(',',':'))+');\n')
    ocr=baseline_from_site(records,args.site_dir)
    report=dict(modelVersion=VERSION,dataset=dict(points=len(y),below=int((y==0).sum()),above=int((y==1).sum()),groups=group_count,charts=len({r['chart_id'] for r in records})),selectedModel=f'logistic-C{MODEL_C:g}-aug{AUGMENTATION["variants"]}',augmentation=AUGMENTATION,evaluation='development leave-one-export-group-out; model and augmentation settings selected only with explicitly specified development groups; reserved evaluation excluded; prior inspection prevents claiming blinded external validation',scoreIsCalibrated=False,qualityPolicy=dict(source='raw240x144opaque screen crop',maxComponents=2,minContrast=70,minInnerEdgeClearance=3),developmentOOF=review_metrics(oof,y,quality,ocr,group_count,args.site_dir),refitResubstitution=review_metrics(refit,y,quality,ocr,group_count,args.site_dir),imageClassificationOOF=dict(confusion=confusion_matrix(y,oof>=.5).tolist(),folds=folds),libraries=dict(python=platform.python_version(),numpy=np.__version__,scipy=scipy.__version__,sklearn=sklearn.__version__,Pillow=PIL.__version__))
    (out/'validation-summary.json').write_text(json.dumps(report,indent=2))
    provenance=dict(**signature,quality_sha256=hashlib.sha256(inspect.getsource(quality_ok).encode()).hexdigest(),weights_sha256=hashlib.sha256(weights_path.read_bytes()).hexdigest(),configuration=dict(C=MODEL_C,augmentation=AUGMENTATION,scoreCutoff=.99),augmentation_sha256=hashlib.sha256(inspect.getsource(augment_features).encode()).hexdigest(),libraries=report['libraries'],group_ids=list(dict.fromkeys(r['group_id'] for r in records)))
    (out/'training-provenance.private.json').write_text(json.dumps(provenance,indent=2))
    np.savez_compressed(out/'scores.private.npz',oof=oof,refit=refit)
    if args.write_parity:
        with (out/'rgba.private.bin').open('wb') as f:
            for image in images:f.write(image.convert('RGBA').tobytes())
        X.astype('<f4').tofile(out/'features.private.bin')
    print(json.dumps(report,indent=2))
if __name__=='__main__':main()
