#!/usr/bin/env python3
"""Fit a small GP dark-appearance forest from human-reviewed schema-2 ZIPs.

Example:
  python scripts/train-gp-dark.py --zip PRIVATE_TRAINING.zip --output dist/gp-dark-learned-model.js

Requires numpy, scipy, Pillow, scikit-learn. Writes aggregate parameters only.
Validity=0 pixels are excluded from every supervised target. Multiple charts or
patches from one collection/group are NOT an independent validation set. A new
release still needs separate-patient validation; this command does not deploy.
Synthetic charts provide software guard cases, not clinical validation.

Optional --base-model reads an eight-tree aggregate parameter export and combines
its votes equally with eight newly fitted trees. Supply the earlier reviewed
training examples as well as the new examples: counts refer to that complete ZIP
set, not to the sum of old and new model counts. Aggregate weights contain no
case IDs, so this command cannot verify membership of the earlier training set.
"""
import argparse, hashlib, io, json, math, re, zipfile
from pathlib import Path, PurePosixPath
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from scipy.ndimage import uniform_filter
from sklearn.ensemble import RandomForestClassifier

def box(a,r):return uniform_filter(a,size=2*r+1,mode='nearest')
def features(im,ppd):
 gray=im@np.array([.299,.587,.114]); bg=np.stack([box(im[:,:,c],max(10,round(ppd*6))) for c in range(3)],axis=2)
 nr=im/np.maximum(bg,35); dark=np.clip(1-nr@np.array([.299,.587,.114]),0,1); chroma=np.sqrt((nr[:,:,0]-nr[:,:,1])**2+(nr[:,:,2]-nr[:,:,1])**2)
 ratio=chroma/np.maximum(.06,dark); neutral=(np.clip((.6-ratio)/.45,0,1)*dark)
 xs=[dark,chroma,np.clip(ratio,0,2),neutral]
 names=['dark','chroma','ratio','neutral']
 for rad in [.3,.7,1.3,2.3]:
  r=max(1,round(ppd*rad));mean=box(neutral,r);xs.extend([mean,box((neutral>.15).astype(float),r),np.sqrt(np.maximum(0,box(neutral**2,r)-mean**2))]);names.extend([f'mean_{rad}',f'density_{rad}',f'std_{rad}'])
 return np.stack(xs,axis=-1).astype('float32'),names

def drawing(dark=None,shadow=False,color=True,noise=False):
 n=800;ppd=5;im=Image.new('RGB',(n,n),(240,240,240));dr=ImageDraw.Draw(im);gt=Image.new('L',(n,n));dg=ImageDraw.Draw(gt)
 for rad in [5,10,20,30,40,50,60,70]:
  r=rad*ppd;dr.ellipse((400-r,400-r,400+r,400+r),outline=(30,30,30),width=4 if rad==30 else 1)
 for a in range(0,360,15):
  t=a*np.pi/180;dr.line((400+25*np.cos(t),400-25*np.sin(t),400+375*np.cos(t),400-375*np.sin(t)),fill=(30,30,30),width=1)
 try:font=ImageFont.truetype('DejaVuSans.ttf',14)
 except:font=None
 for rad in [10,20,30,40,50,60,70]:
  for a in [0,90,180,270]:
   t=a*np.pi/180;dr.text((400+ppd*rad*np.cos(t)-8,400-ppd*rad*np.sin(t)-18),str(rad),fill=(30,30,30),font=font)
 if color:
  dr.ellipse((325,325,475,475),outline=(180,30,40),width=4)
  dr.ellipse((185,185,615,615),outline=(25,45,155),width=4)
 if dark is not None:
  dr.ellipse((472,375,498,425),fill=(dark,dark,dark));dg.ellipse((472,375,498,425),fill=255)
 im=np.array(im,dtype=float);gt=np.array(gt)>0
 if shadow:
  fac=np.linspace(.50,.95,n)[None,:,None];im*=fac*np.array([1,.97,.86])
 if noise:
  rng=np.random.default_rng(22);im+=rng.normal(0,2,im.shape)
 im=np.clip(im,0,255)
 return im,gt,ppd


def calibrated_ppd(points):
    """Match createGpCalibration's projective centre and mean 30-degree radius."""
    names = ["right", "up", "left", "down"]
    if not isinstance(points, dict) or any(
        not isinstance(points.get(name), dict)
        or any(not isinstance(points[name].get(axis), (int, float))
               or not math.isfinite(points[name][axis]) for axis in ["x", "y"])
        for name in names
    ):
        raise ValueError("Four finite 30-degree calibration points are required")
    rows, values = [], []
    for name, (x, y) in zip(names, [(30, 0), (0, 30), (-30, 0), (0, -30)]):
        p = points[name]
        rows.extend([[x, y, 1, 0, 0, 0, -p["x"] * x, -p["x"] * y],
                     [0, 0, 0, x, y, 1, -p["y"] * x, -p["y"] * y]])
        values.extend([p["x"], p["y"]])
    try:
        matrix = np.linalg.solve(np.array(rows, dtype=float), np.array(values, dtype=float))
    except np.linalg.LinAlgError as error:
        raise ValueError("Calibration points do not define a valid projective centre") from error
    return sum(math.hypot(points[n]["x"] - matrix[2], points[n]["y"] - matrix[5]) for n in names) / 120


def canonical_image(im, gt, valid, ppd):
    """Match browser preparation at 1600px, then the 1000px feature cap.

    Sample image, reviewed mask and validity at exactly the same nearest-neighbour
    source indices. Excluded pixels remain excluded from supervised targets.
    This scale mapping alone is not end-to-end validation of larger photographs.
    """
    for longest in [1600, 1000]:
        factor = max(1, max(im.shape[:2]) / longest)
        if factor == 1:
            continue
        h, w = math.floor(im.shape[0] / factor), math.floor(im.shape[1] / factor)
        if h < 1 or w < 1:
            raise ValueError("Unsupported image dimensions after resizing")
        yy = np.minimum(im.shape[0] - 1, np.floor((np.arange(h) + .5) * factor).astype(int))
        xx = np.minimum(im.shape[1] - 1, np.floor((np.arange(w) + .5) * factor).astype(int))
        im = im[yy[:, None], xx[None, :]]
        gt = gt[yy[:, None], xx[None, :]]
        valid = valid[yy[:, None], xx[None, :]]
        ppd /= factor
    if not math.isfinite(ppd) or ppd < 1.5 or ppd > 50:
        raise ValueError("Unsupported calibrated image scale after the feature cap")
    return im, gt, valid, ppd


def read_charts(zip_paths):
    charts, groups, seen = [], set(), set()
    for archive_path in zip_paths:
        with zipfile.ZipFile(archive_path) as archive:
            infos = archive.infolist()
            if len(infos) > 2000 or sum(i.file_size for i in infos) > 200_000_000:
                raise ValueError("Archive exceeds the training size limit")
            names = [i.filename for i in infos]
            if len(set(names)) != len(names) or any(PurePosixPath(n).is_absolute() or ".." in PurePosixPath(n).parts or "\\" in n for n in names):
                raise ValueError("Unsafe or duplicate archive paths")
            if archive.testzip() is not None:
                raise ValueError("Archive CRC check failed")
            manifest = json.loads(archive.read("manifest.json"))
            if manifest.get("schema_version") != 2 or manifest.get("prediction_is_ground_truth") is not False:
                raise ValueError("Expected schema-2 human annotations")
            group = (manifest.get("collection_id"), manifest.get("group_id"))
            if not all(isinstance(x, str) and x for x in group):
                raise ValueError("A collection and anonymous group are required")
            groups.add(group)
            for chart in manifest.get("charts", []):
                key = (*group, chart.get("chart_id"))
                if key in seen:
                    raise ValueError("Duplicate chart; do not train twice on the same export")
                seen.add(key)
                if not all(chart.get("review", {}).get(k) is True for k in ["calibration", "all_directions", "scotomas", "manual_contours"]):
                    raise ValueError("All chart reviews must be complete")
                labels = chart["labels"]; segmentation = labels["segmentation_mask"]
                if segmentation.get("source") != "human-confirmed-manual-contours":
                    raise ValueError("Only human-confirmed masks can be supervised targets")
                paths = segmentation["paths"]
                def read_image(path, mode):
                    im = Image.open(io.BytesIO(archive.read(path)))
                    if im.width * im.height > 4_000_000:
                        raise ValueError("Chart is too large")
                    return np.asarray(im.convert(mode))
                im = read_image(chart["diagram_path"], "RGB").astype(float)
                gt = read_image(paths["all_dark_annotations"], "L") > 0
                valid = read_image(paths["validity"], "L") > 0
                if gt.shape != im.shape[:2] or valid.shape != gt.shape:
                    raise ValueError("Image and masks must share the same coordinate grid")
                a = labels["calibration_points_30deg"]
                ppd = calibrated_ppd(a)
                if not math.isfinite(ppd) or ppd < 1.5 or ppd > 50:
                    raise ValueError("Unsupported calibrated image scale")
                charts.append(canonical_image(im, gt, valid, ppd))
    if not charts:
        raise ValueError("No reviewed charts")
    return charts, len(groups)


def read_base_model(filename, expected_features):
    """Read data from the known parameter-JS wrapper; never evaluate JavaScript.

    Restrict the transferred forest to eight well-formed, bounded-depth trees,
    so its vote has the same total weight as the eight newly fitted trees.
    """
    path = Path(filename)
    if path.stat().st_size > 4_000_000:
        raise ValueError("Base parameter file exceeds the size limit")
    raw = path.read_bytes()
    if len(raw) > 4_000_000:
        raise ValueError("Base parameter file exceeds the size limit")
    match = re.fullmatch(
        r"\s*(?:/\*.*?\*/\s*)?export\s+const\s+GP_DARK_LEARNED_MODEL\s*=\s*(\{.*\})\s*;\s*",
        raw.decode("utf-8"), re.DOTALL)
    if match is None:
        raise ValueError("Expected the aggregate GP_DARK_LEARNED_MODEL parameter export")

    def invalid_constant(_value):
        raise ValueError("Base parameters must contain only finite JSON numbers")

    base = json.loads(match.group(1), parse_constant=invalid_constant)
    number = lambda value: type(value) in (int, float) and math.isfinite(value)
    integer = lambda value: type(value) is int
    if (not isinstance(base, dict) or base.get("kind") != "supervised-local-appearance"
        or not isinstance(base.get("id"), str)
        or re.fullmatch(r"[A-Za-z0-9_.-]{1,128}", base["id"]) is None
        or base.get("featureNames") != expected_features
        or not number(base.get("threshold")) or not 0 < base["threshold"] < 1
        or not isinstance(base.get("independentValidation"), bool)):
        raise ValueError("Base model metadata or feature definitions are incompatible")
    for field in ["trainingGroups", "trainingEyes", "syntheticTrainingCharts"]:
        if not integer(base.get(field)) or not (0 if field == "syntheticTrainingCharts" else 1) <= base[field] <= 100000:
            raise ValueError("Invalid base model training-count metadata")
    if base["trainingGroups"] > base["trainingEyes"]:
        raise ValueError("Base training groups cannot exceed chart exports")
    if "trainingCharts" in base and (not integer(base["trainingCharts"]) or base["trainingCharts"] != base["trainingEyes"]):
        raise ValueError("Base chart-count metadata is inconsistent")
    trees = base.get("trees")
    if not isinstance(trees, list) or len(trees) != 8:
        raise ValueError("The base must contain exactly eight trees for the equal 8+8 ensemble")
    for tree in trees:
        if not isinstance(tree, list) or not 1 <= len(tree) <= 8191:
            raise ValueError("Invalid base tree size")
        parents = [0] * len(tree)
        for index, node in enumerate(tree):
            if (not isinstance(node, list) or len(node) != 5 or not integer(node[0])
                or not number(node[1]) or not integer(node[2]) or not integer(node[3])
                or not number(node[4]) or not 0 <= node[4] <= 1):
                raise ValueError("Invalid base tree node")
            feature, _threshold, left, right, _vote = node
            if feature == -2:
                if left != -1 or right != -1:
                    raise ValueError("A base leaf cannot have child nodes")
            else:
                if not 0 <= feature < len(expected_features) or left == right or not all(index < child < len(tree) for child in [left, right]):
                    raise ValueError("Invalid feature or child index in base tree")
                parents[left] += 1
                parents[right] += 1
        if parents[0] != 0 or any(count != 1 for count in parents[1:]):
            raise ValueError("Base tree has unreachable or multiply-parented nodes")
        pending = [(0, 0)]
        while pending:
            index, depth = pending.pop()
            if depth > 12:
                raise ValueError("Base tree exceeds the supported depth")
            node = tree[index]
            if node[0] >= 0:
                pending.extend([(node[2], depth + 1), (node[3], depth + 1)])
    return base, hashlib.sha256(raw).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--zip", action="append", required=True, help="Private schema-2 training ZIP; repeat for more groups")
    parser.add_argument("--output", required=True, help="Aggregate JavaScript model file")
    parser.add_argument("--model-id", default="gp-dark-v27-1", help="Use a new version ID for each newly trained release")
    parser.add_argument("--threshold", type=float, default=.7, help="Classifier vote threshold; not a diagnostic probability")
    parser.add_argument("--max-leaf-nodes", type=int, default=0, help="Optional per-tree leaf cap; 0 keeps the depth/leaf-size limits only")
    parser.add_argument("--base-model", help="Optional eight-tree aggregate JS export; supplied ZIPs must include its earlier training examples")
    args = parser.parse_args()
    if not math.isfinite(args.threshold) or not 0 < args.threshold < 1:
        parser.error("--threshold must be finite and strictly between 0 and 1")
    if args.max_leaf_nodes != 0 and args.max_leaf_nodes < 2:
        parser.error("--max-leaf-nodes must be 0 or at least 2")
    expected_features = ["dark", "chroma", "ratio", "neutral"] + [f"{kind}_{radius}" for radius in [.3, .7, 1.3, 2.3] for kind in ["mean", "density", "std"]]
    base_model, base_sha = read_base_model(args.base_model, expected_features) if args.base_model else (None, None)
    charts, groups = read_charts(args.zip)
    if base_model and (base_model["trainingEyes"] > len(charts) or base_model["trainingGroups"] > groups):
        raise ValueError("Supply the complete reviewed training set, including the base model's earlier examples")
    rng = np.random.default_rng(2401); xs, ys = [], []
    for im, gt, valid, ppd in charts:
        f, names = features(im, ppd)
        if names != expected_features:
            raise ValueError("Feature definitions have changed; verify compatibility before transferring a model")
        pos, neg = np.flatnonzero(gt & valid), np.flatnonzero(~gt & valid)
        idx = np.r_[rng.choice(pos, min(len(pos), 12000), replace=False), rng.choice(neg, min(len(neg), 80000), replace=False)]
        xs.append(f.reshape(-1, f.shape[-1])[idx]); ys.append(gt.ravel()[idx])
    # Ten analytic software guard charts. These are not additional patients.
    for dark in [None, 10, 60, 120, 170]:
        for shadow in [False, True]:
            im, gt, ppd = drawing(dark, shadow, noise=True)
            f, _ = features(im, ppd); pos, neg = np.flatnonzero(gt), np.flatnonzero(~gt)
            idx = np.r_[rng.choice(pos, min(len(pos), 800), replace=False), rng.choice(neg, 8000, replace=False)]
            xs.append(f.reshape(-1, f.shape[-1])[idx]); ys.append(gt.ravel()[idx])
    x, y = np.concatenate(xs), np.concatenate(ys)
    model = RandomForestClassifier(n_estimators=8, max_depth=12, min_samples_leaf=40, max_leaf_nodes=args.max_leaf_nodes or None,
        n_jobs=2, class_weight={False: 1, True: 1.3}, random_state=24)
    model.fit(x, y)
    result = {"id": args.model_id, "kind": "supervised-local-appearance", "trainingGroups": groups,
        "trainingEyes": len(charts), "independentValidation": False, "syntheticTrainingCharts": 10,
        "featureNames": names, "threshold": args.threshold}
    if base_model:
        result["ensemble"] = {"method": "equal-mean-vote", "transferredModelId": base_model["id"],
            "transferredTrees": len(base_model["trees"]), "retrainedTrees": len(model.estimators_),
            "baseTrainingChartExports": base_model["trainingEyes"], "newTrainingChartExports": len(charts),
            "note": f"Earlier examples are included in the {len(charts)}-chart fit; these counts do not add to {base_model['trainingEyes'] + len(charts)} independent charts."}
    result["trees"] = list(base_model["trees"]) if base_model else []
    for estimator in model.estimators_:
        tree = estimator.tree_; nodes = []
        for i in range(tree.node_count):
            counts = tree.value[i][0]; score = counts[1] / counts.sum()
            nodes.append([int(tree.feature[i]), round(float(tree.threshold[i]), 9),
                int(tree.children_left[i]), int(tree.children_right[i]), round(float(score), 9)])
        result["trees"].append(nodes)
    out = Path(args.output); out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("/** Aggregate learned parameters only. Training images and patient coordinates are not included. */\nexport const GP_DARK_LEARNED_MODEL = " + json.dumps(result, separators=(",", ":")) + ";\n")
    print(json.dumps({"trainingGroups": groups, "trainingEyes": len(charts), "syntheticTrainingCharts": 10,
        "independentValidation": False, "sampledPixels": len(y), "trees": len(result["trees"]),
        "nodes": sum(len(t) for t in result["trees"]), "outputBytes": out.stat().st_size,
        "samplingSeed": 2401, "forestSeed": 24, "canonicalLongest": 1000,
        "threshold": args.threshold, "maxLeafNodes": args.max_leaf_nodes,
        "transferredTrees": len(base_model["trees"]) if base_model else 0,
        "retrainedTrees": len(model.estimators_), "baseModelSha256": base_sha,
        "sha256": hashlib.sha256(out.read_bytes()).hexdigest()}))

if __name__ == "__main__":
    main()
