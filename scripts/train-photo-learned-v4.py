#!/usr/bin/env python3
"""Reproduce the selected v4 image classifier from an explicit private registry.

C8, nine feature augmentation views, original v3 preprocessing and quality.
Recaptures share a held-out family and split one original-family sample weight.
Only aggregated coefficients may be published; all input and parity artifacts
contain private source information. This trainer never discovers input ZIPs.
"""
from pathlib import Path
import argparse, hashlib, inspect, io, json, platform, warnings, zipfile
import numpy as np
import scipy, sklearn, PIL
from PIL import Image
from scipy.ndimage import label, rotate, shift, affine_transform
from sklearn.linear_model import LogisticRegression
from sklearn.exceptions import ConvergenceWarning
from threadpoolctl import threadpool_limits
W,H=40,24
VERSION='fo-10-2-binary-20261126-v4'
MODEL_C=8
AUGMENTATION={'variants':9}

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

def load_development_registry(registry_path, excluded_source_hashes):
    """Explicit ordered source list; no ZIP globs or implicit holdout access."""
    registry = json.loads(registry_path.read_text())
    archives = registry['archives']
    if not archives or any(row.get('split') != 'development' for row in archives):
        raise ValueError('Every input must be explicitly marked development')
    if len({row['path'] for row in archives}) != len(archives):
        raise ValueError('Duplicate source path')
    # This guard uses a separately frozen list of whole-ZIP hashes. It never
    # opens the reserved source files, images or labels.
    if not excluded_source_hashes or any(len(value) != 64 or any(c not in '0123456789abcdef' for c in value) for value in excluded_source_hashes):
        raise ValueError('Supply explicit lowercase SHA256 hashes for excluded sources')
    if any(row['zip_sha256'] in excluded_source_hashes for row in archives):
        raise ValueError('Reserved/excluded source present in development registry')
    family_weights = {}
    for row in archives:
        weight = row['per_original_point_weight']
        if not isinstance(weight, (int, float)) or not 0 < weight <= 1:
            raise ValueError('Expected positive per-original weight at most one')
        family_weights[row['family']] = family_weights.get(row['family'], 0) + weight
    if len(family_weights) < 3 or any(abs(w - 1) > 1e-12 for w in family_weights.values()):
        raise ValueError('Each chart family must have total capture weight one')
    records, images, sources, families = [], [], [], {}
    seen_points = set()
    for row in archives:
        source = Path(row['path'])
        if not source.is_absolute():
            source = registry_path.parent / source
        sha256 = hashlib.sha256(source.read_bytes()).hexdigest()
        if sha256 in excluded_source_hashes:
            raise ValueError('Reserved/excluded source bytes encountered')
        if sha256 != row['zip_sha256']:
            raise ValueError('Source SHA256 mismatch: ' + source.name)
        family = row['family']; families.setdefault(family, len(families))
        with zipfile.ZipFile(source) as archive:
            if archive.testzip() is not None:
                raise ValueError('Invalid ZIP CRC')
            manifest = json.loads(archive.read('manifest.json'))
            if manifest['threshold_db'] != 26:
                raise ValueError('Expected 26 dB binary labels')
            for chart in manifest['charts']:
                if not chart['type_confirmed'] or not chart['whole_chart_review_confirmed'] or len(chart['points']) != 68:
                    raise ValueError('Incomplete or unconfirmed chart')
                for point in sorted(chart['points'], key=lambda point: point['point_index']):
                    if point['class_label'] not in ('above', 'below') or point['label_source'] not in ('point_review', 'whole_chart_review'):
                        raise ValueError('Missing human-confirmed binary label')
                    if point.get('exact_text'):
                        raise ValueError('Binary labels expected')
                    identity = (sha256, chart['eye'], point['point_index'])
                    if identity in seen_points:
                        raise ValueError('Duplicate source point')
                    seen_points.add(identity)
                    raw = archive.read(point['image_path'])
                    image = Image.open(io.BytesIO(raw)).convert('RGBA')
                    if image.size != (240, 144) or np.any(np.asarray(image)[:, :, 3] != 255):
                        raise ValueError('Expected opaque raw 240x144 crop')
                    records.append({'family': family, 'group': families[family], 'baseWeight': row['per_original_point_weight'],
                                    'sourceSha256': sha256, 'eye': chart['eye'], 'point': point['point_index'],
                                    'label': int(point['class_label'] == 'above'), 'pngSha256': hashlib.sha256(raw).hexdigest()})
                    images.append(image)
        sources.append({'file': source.name, 'sha256': sha256, 'family': family, 'baseWeight': row['per_original_point_weight']})
    if len({record['label'] for record in records}) != 2:
        raise ValueError('Both binary classes required')
    return records, images, sources, list(families)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--inputs-json', type=Path, required=True, help='Private ordered archives registry with path, zip_sha256, family, per_original_point_weight, split=development; no source discovery.')
    parser.add_argument('--output-dir', type=Path, required=True)
    parser.add_argument('--excluded-source-sha256', nargs='+', required=True, help='Frozen whole-ZIP SHA256 list for reserved sources. Only hashes are read; a matching development input is rejected before extraction.')
    parser.add_argument('--with-cv', action='store_true', help='Also reproduce family-excluded fold models and scores; refit remains fixed C8.')
    parser.add_argument('--write-parity', action='store_true', help='Write private raw RGBA/features buffers for actual browser parity; never publish these buffers.')
    args = parser.parse_args()
    out = args.output_dir; out.mkdir(parents=True, exist_ok=True)
    if (out / 'photo-learned-weights.js').exists():
        raise ValueError('Output weights already exist; use a new output directory')
    records, images, sources, families = load_development_registry(args.inputs_json, set(args.excluded_source_sha256))
    feature_function_hash = hashlib.sha256((inspect.getsource(otsu) + inspect.getsource(normalize) + inspect.getsource(quality_ok)).encode()).hexdigest()
    row_hash = hashlib.sha256(json.dumps(records, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    signature = {'sources': sources, 'preprocessing_sha256': feature_function_hash, 'records_sha256': row_hash}
    cache = out / 'features.private.npz'; cache_manifest = out / 'cache-provenance.private.json'
    if cache.exists() and cache_manifest.exists() and json.loads(cache_manifest.read_text()) == signature:
        cached = np.load(cache); X, quality = cached['X'], cached['quality']
        if X.shape != (len(records), 960) or quality.shape != (len(records),):
            raise ValueError('Feature cache shape mismatch')
    else:
        features, qualities, metas = [], [], []
        for index, image in enumerate(images):
            feature, meta = normalize(image)
            features.append(feature.ravel()); qualities.append(quality_ok(meta)); metas.append(meta)
            if (index + 1) % 136 == 0:
                print(json.dumps({'stage': 'features', 'points': index + 1}), flush=True)
        X = np.array(features, dtype=np.float32); quality = np.array(qualities, dtype=bool)
        np.savez_compressed(cache, X=X, quality=quality)
        cache_manifest.write_text(json.dumps(signature, indent=2))
        (out / 'feature-meta.private.json').write_text(json.dumps(metas))
    y = np.array([record['label'] for record in records]); groups = np.array([record['group'] for record in records])
    base = np.array([record['baseWeight'] for record in records])
    (out / 'records.private.json').write_text(json.dumps(records))
    with threadpool_limits(limits=1):
        A, ay, ag, aw = augment_features(X, y, groups)
        aw *= np.tile(base, 9)
        if not np.allclose(np.bincount(np.tile(np.arange(len(X)), 9), weights=aw), base, rtol=0, atol=1e-15):
            raise ValueError('Augmentation changed original-point total weights')
        if args.with_cv:
            oof = np.full(len(X), np.nan); fold_weights, fold_bias = [], []
            for group, family in enumerate(families):
                test = groups == group; train = ag != group
                with warnings.catch_warnings():
                    warnings.simplefilter('error', ConvergenceWarning)
                    model = LogisticRegression(C=MODEL_C, max_iter=1000)
                    model.fit(A[train], ay[train], sample_weight=aw[train])
                oof[test] = model.predict_proba(X[test])[:, 1]
                fold_weights.append(model.coef_[0].copy()); fold_bias.append(float(model.intercept_[0]))
                print(json.dumps({'stage': 'fold', 'family_index': group, 'test_points': int(test.sum())}), flush=True)
            np.savez_compressed(out / 'fold-models.private.npz', weights=np.array(fold_weights), bias=np.array(fold_bias), family_names=np.array(families))
            np.savez_compressed(out / 'oof-scores.private.npz', oof=oof)
        with warnings.catch_warnings():
            warnings.simplefilter('error', ConvergenceWarning)
            model = LogisticRegression(C=MODEL_C, max_iter=1000)
            model.fit(A, ay, sample_weight=aw)
        refit = model.predict_proba(X)[:, 1]
    obj = {'version': VERSION, 'type': 'logistic-ink-40x24', 'width': W, 'height': H,
           'thresholdDb': 26, 'reliableScore': .99, 'examples': len(records), 'groups': len(families),
           'bias': float(model.intercept_[0]), 'weights': model.coef_[0].tolist()}
    weights_path = out / 'photo-learned-weights.js'
    weights_path.write_text('// Aggregated learned coefficients; no source crops or per-chart records.\nexport const PHOTO_LEARNED_MODEL = Object.freeze(' + json.dumps(obj, separators=(',', ':')) + ');\n')
    np.savez_compressed(out / 'refit-model.private.npz', weights=model.coef_[0], bias=model.intercept_[0])
    np.savez_compressed(out / 'refit-scores.private.npz', refit=refit)
    provenance = {'configuration': {'modelVersion': VERSION, 'C': MODEL_C, 'augmentationViews': 9, 'scoreCutoff': .99,
                                   'familyWeights': 'Capture weights sum to one within each family; divide by 9 per augmentation'},
                  **signature, 'excluded_source_sha256': sorted(set(args.excluded_source_sha256)),
                  'weights_sha256': hashlib.sha256(weights_path.read_bytes()).hexdigest(),
                  'trainer_sha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
                  'augmentation_sha256': hashlib.sha256(inspect.getsource(augment_features).encode()).hexdigest(),
                  'libraries': {'python': platform.python_version(), 'numpy': np.__version__, 'scipy': scipy.__version__, 'sklearn': sklearn.__version__, 'Pillow': PIL.__version__}}
    (out / 'training-provenance.private.json').write_text(json.dumps(provenance, indent=2))
    if args.write_parity:
        with (out / 'rgba.private.bin').open('wb') as raw:
            for image in images:
                raw.write(image.tobytes())
        X.astype('<f4').tofile(out / 'features.private.bin')
    print(json.dumps({'weights_sha256': provenance['weights_sha256'], 'points': len(records), 'families': len(families),
                      'effectiveWeightedPoints': float(base.sum()), 'qualitySupported': int(quality.sum()),
                      'refitImageErrors': int(((refit >= .5) != y).sum()),
                      'caveat': 'Refit is resubstitution. Actual current JS OCR/review-policy and development stress gates must be validated separately.'}), flush=True)


if __name__ == '__main__':
    main()
