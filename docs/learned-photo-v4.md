# Local 10-2 binary image model v4

## What changed

The selected model is `fo-10-2-binary-20261126-v4`, a logistic classifier with 960 ink-occupancy features. It classifies a raw numeric crop as below 26 dB or at least 26 dB. It does not estimate an exact dB value.

The update changes the learned coefficients and adds confirmed development examples. The feature extractor, crop-quality checks, nine training augmentation views and automatic-review score thresholds are unchanged. An image prediction is trusted only when its crop passes the existing quality checks and its model score is at least 0.99 or at most 0.01. These are model decision scores, not calibrated probabilities of clinical correctness.

The model was trained on 3,672 source images from 27 paired exports, representing 26 chart families. Two exports are different captures of the same printed chart pair. Those captures remain in one validation fold and receive a base weight of 0.5 each. Every other capture receives weight 1. The total effective original-image weight is 3,536. Each of the nine augmentation views receives one ninth of its original image's base weight.

Two additional exports, containing 272 images, are excluded from training, parameter selection and development stress checks. They were inspected under earlier software versions. The final reserved evaluation is described as reserved for this change, not as blind external validation; its results are recorded below and in `photo-ocr-v18-validation.json`.

## Fixed training configuration

| Item | Selected setting |
|---|---|
| Model | L2 logistic regression, `lbfgs`, C = 8, maximum 1,000 iterations |
| Feature shape | 40 × 24, 960 values |
| Original crop | 240 × 144 opaque RGBA |
| Label boundary | At least 26 dB versus below 26 dB |
| Training views | Original; rotations −1.5° and +1.5°; x shifts −0.25 and +0.25 pixels; y shifts −0.25 and +0.25 pixels; scales 0.97 and 1.03 |
| Augmentation location | Normalized feature image, training folds only |
| Interpolation | Bilinear, constant zero outside, no prefilter |
| Scale center | `(shape − 1) / 2`, inverse output-to-input affine mapping |
| Fold unit | Entire chart family, including both eyes and all recaptures |
| BLAS threads | One |
| Python / NumPy | 3.12.14 / 2.3.5 |
| SciPy / scikit-learn / Pillow | 1.17.0 / 1.8.0 / 13.0.0 |

The coefficient module's SHA256 is `9374077ae909fd316a640d53c1ec31b6cbde40b23bc15f3336373a0e539318ca`.

## Development model selection

Only two settings were considered: C = 8 and C = 16, both with the same nine augmentation views, feature extractor, source ordering, family folds and sample weights. The selection rule was frozen before candidate results were inspected: candidates must have zero trusted-image errors and zero wrong nonpending decisions on the original held-out images and all four predetermined stress conditions. Among passing candidates, select the lowest family-weighted pending count; ties favor C = 8.

The policy evaluation used the actual frozen v17 JavaScript consensus, image-evidence, separate 29-verification and review-queue functions. It retained each source export's original OCR history and separately stored verification evidence. No new OCR reading was generated for model selection. User-reviewed final values were used as reference labels, not as inputs to the automatic policy.

| Paired family-held-out result | C = 8, selected | C = 16, rejected |
|---|---:|---:|
| Original images | 3,672 | 3,672 |
| Quality-supported images | 3,664 | 3,664 |
| Supported-image binary errors | 0 | 0 |
| Trusted-image binary errors | 0 | 0 |
| Pending points | 300 | 285 |
| Family-weighted pending points | 287 | 271 |
| Nonpending points | 3,372 | 3,387 |
| Wrong nonpending decisions | 0 | 0 |
| Existing emitted OCR binary errors retained for review | 17 of 17 | 17 of 17 |
| Trusted-image errors under the −2° stress | 0 | 1 |

C = 16 was rejected because it failed the predeclared trusted-image stress gate, despite a smaller review queue. The ordinary OCR disagreement rule kept that stressed example under review, so it did not become a wrong automatic decision. The failure still disqualified the candidate. No additional C values, threshold adjustments or augmentation sweeps were performed.

One original image is misclassified by the raw held-out image classifier before quality gating. That image fails the unchanged crop-quality guard. Supported-image errors and automatic-policy errors are reported separately rather than hiding this raw error.

## Selected-model stress checks

Each transformed development crop was evaluated with the model trained without its entire chart family. Original saved OCR and verification readings were held fixed. Where a saved verification record existed, its geometry was recomputed on the transformed crop. This measures the image model and the behavior of its guards; it is not a complete OCR rerun on transformed photographs.

| Raw-image transformation | Quality-supported | Supported-image errors | Trusted-image errors | Pending | Wrong nonpending decisions |
|---|---:|---:|---:|---:|---:|
| Rotate −2° | 3,664 | 2 | 0 | 336 | 0 |
| Rotate +2° | 3,664 | 3 | 0 | 327 | 0 |
| Gaussian blur, sigma 0.6 pixels | 3,664 | 0 | 0 | 299 | 0 |
| Multiply all RGB values by 0.85 | 1,027 | 0 | 0 | 1,682 | 0 |

The brightness stress also darkens the originally white padding. The existing quality check consequently abstains on many crops. This is a conservative synthetic stress result; it should not be interpreted as a measured rate for ordinary camera photographs. All 17 existing emitted OCR binary errors remain under review in every condition.

## Refit and fixed-v3 diagnostics

The selected C = 8 model was refitted once on all development families. On those same development examples it produces 287 pending points, with family-weighted count 274, and 3,385 correct nonpending decisions. These are resubstitution results, not an independent accuracy estimate.

The fixed previous v3 model produces 319 pending points on the same saved OCR evidence. That diagnostic combines some of its original training examples with newer sources and must not be presented as a fair held-out baseline. Relative to that diagnostic, the selected refit releases 42 points and adds 10 points to review, for a net reduction of 32. One family has a one-point net increase. The family-held-out C = 8 predictions release 34 and add 15, for a net reduction of 19; three families have net review increases. Detailed identities remain in private audit records.

## Reproduction and audit

Use `scripts/train-photo-learned-v4.py` with an explicit, private JSON registry. Each `archives` entry contains `path`, `zip_sha256`, `family`, `per_original_point_weight` and `split: "development"`. Entries are processed in the supplied order, followed by manifest chart order and ascending point number. No ZIP directory glob is used. Each family's capture weights must sum to one.

```bash
OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 \
python scripts/train-photo-learned-v4.py \
  --inputs-json /private/development-inputs.json \
  --excluded-source-sha256 RESERVED_ZIP_SHA256_A RESERVED_ZIP_SHA256_B \
  --output-dir /private/v4-reproduction \
  --with-cv \
  --write-parity
```

The excluded-source hashes are a separately frozen list of whole-ZIP hashes. The trainer checks declared source hashes before extraction and checks actual source-byte hashes as well. It never opens reserved image or label files. It also verifies ZIP integrity, source hashes, binary-label attestations, crop dimensions, opacity, point uniqueness and complete 68-point charts.

The feature cache is reused only when its source, preprocessing and row-identity provenance matches. Raw parity buffers, source registries, source hashes linked to cases, per-point scores, family fold models and label records remain private. Publish only the aggregated coefficient module, this method description, aggregate validation and the reusable trainer source.

A clean standalone reproduction produced identical final coefficient-module bytes, every held-out fold coefficient and bias, and every OOF and refit score. Python and browser extraction matched exactly for all 3,525,120 feature values and all quality flags. JavaScript and scikit-learn OOF scores differed by at most 1.11 × 10⁻¹⁵, with no class or trust-boundary disagreement. Calling the selected browser classifier on all 3,672 raw crops reproduced the evaluation bridge exactly, including all review decisions.

For any release, separately verify the actual current JavaScript review policy, with all ordinary automatic decisions included in the error denominator. Preserve old OCR candidate history, keep units-glyph verification separate from dB candidates, and never substitute manual corrections into the automatic baseline. Freeze model, preprocessing and OCR-policy bytes before the one-time reserved evaluation. Do not tune a new candidate against reserved results.

## Runtime metadata and cache refresh

The module exports version `fo-10-2-binary-20261126-v4`, type `logistic-ink-40x24`, width 40, height 24, threshold 26, reliable score 0.99, `examples: 3672` and `groups: 26`. Here, `groups` means chart families, not independent people. The classifier algorithm itself is unchanged.

This Site has no service worker. When replacing the coefficient asset, update the application-to-classifier/weight import query versions together. An old cached weight import must not silently pair with the new application. Confirm the loaded runtime model version and coefficient hash in the release smoke check. Any additional OCR-policy update has its own validation results and should be reported separately from the weight-only results above.

## Final reserved evaluation after the combined policy freeze

The frozen model alone, with the same saved v17 OCR evidence, changed the review queue from 34 to 30 across the 272 reserved points. It released eight points and added four to review; all 242 nonpending binary decisions were correct. After the separately validated additional OCR stage, the combined release had 21 pending points and 251 correct nonpending decisions. Seventeen points were newly accepted relative to v17 and four were newly pending. All 17 newly accepted originals were visually checked. There were no post-freeze model or rule changes. These sources were previously inspected under older software and are not a blind external cohort. The existing ordinary OCR histories were replayed; 72 additional crop readings were actually executed. See the Japanese release report for exact-number limitations.
