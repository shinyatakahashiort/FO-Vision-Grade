# GP v27 — guided drawing

## Primary interaction

The user's request changed from improving automatic prediction to making manual drawing easy. The primary GP photograph workflow is now:

1. Choose the right and/or left photograph.
2. Check the four 30° locations and the centre, then explicitly start drawing.
3. Draw the red I/2 boundary, confirm it, and continue to the blue I/4 boundary.
4. Draw each scotoma and choose its depth, or explicitly confirm there are none.
5. Calculate from the reviewed outlines, compare the eight directions with the photograph, and apply the values. If both photographs are present, continue to the other eye.

The initial photograph opening and the manual calculation no longer call `analyseGpImage`. The existing 30° position suggestion remains, followed by user confirmation. Automatic colour/scotoma prediction is available only through the optional, collapsed automatic-reading controls.

### Drawing controls

- Persistent named layer buttons: red I/2, blue I/4, scotomas.
- Direct controls for placing points, tracing, moving vertices, and moving the photograph.
- Close-contour, undo, redo, visibility, and region management controls.
- A large confirmation/continue control for each layer.
- Each new scotoma requires its own I/2-or-more or I/4-or-more depth selection.
- Whole-photo fit plus 150%, 200%, 300%, and 400% enlargement. Zoom preserves the viewed location.
- Read-only calculated values for manual results, with an explicit return-to-drawing action.
- Per-eye photographs, outlines, pending drafts, and undo histories remain separate.

### Preserved measurement conditions

Unstarted or incomplete work does not become zero. Absence is explicit for each layer. Multiple blue regions require selection of the central region used in calculation; disconnected islands are retained without being automatically added. An unfinished contour, missing scotoma depth, unconfirmed layer, or unconfirmed calibration prevents applying a result.

Edits invalidate the affected eye's calculated measurements and confirmation. Calibration edits also require confirming the 30° positions again. No disability-grade criteria, clinical special-case rules, rounding, or trace geometry formulas were changed for this UI release.

Photographs and drawing stay in browser memory. No image upload service, analytics, or automatic persistence was introduced. The user can explicitly export reviewed data locally. A manual-only export retains null prediction detector/model identifiers and null predicted direction values with empty candidates; it does not manufacture automatic predictions or claim that saving a ZIP trains a model. Reloading the page still clears photographs and drawings.

### Validation

- The related GP, handbook calculation, and pension calculation test run passed all 179 tests. After the final add-region scroll adjustment, all 25 editor tests passed, including the new scroll regression case.
- Desktop browser verification used a synthetic GP chart only. It covered calibration confirmation, 200% enlargement, a partially drawn contour surviving close/reopen, blocking a layer change with an unfinished contour, undo/redo, red/blue outlines, two separate scotoma depths, all eight direction confirmations, and right-to-left continuation.
- The second eye used explicit red absence, two blue regions with an explicit calculation-region choice, and explicit scotoma absence. The disconnected blue island was not added to the calculation. Manual result fields were read-only; both eyes' values reached the main form separately.
- The actual downloaded synthetic export contained both reviewed eyes, the two explicit scotoma depths, and the selected blue calculation region. Its automatic prediction identifiers and values were null with empty candidates, and `training_performed` was false.
- A 390 × 844 browser frame verified the mobile layout, whole-photo fit, point drawing, layer progression, the two scotoma-depth choices, and returning to the visible drawing toolbar after adding a region. The dialog had no horizontal overflow (376px client width and scroll width). This is a responsive-layout check, not an iPhone/Safari or real-touch hardware test.
- No private photograph or user tracing data was used in browser QA. The temporary mobile test page was removed before packaging.

### Offline status

This release remains a hosted web application. Image processing, measurement, and OCR assets are local to the application, but no offline-PC launcher, installation package, or offline-start caching mechanism is provided. Cold start with the network disconnected has not been validated. A separate local distribution and launch mechanism is required before describing the application as ready for an offline PC.

## Optional automatic model included in this release

Before the user changed the objective to drawing, retraining and model comparison had completed. Those results remain available in the optional automatic-reading function; they are not required for the drawing workflow.

- Model ID: `gp-dark-v27-1`.
- SHA-256: `d9d00908733d0f4ff82a4186993e823d3671f33eeea4422f20e7cfea874f8ea1`.
- 576,917 bytes, 16 trees, 18,618 nodes, decision threshold 0.7.
- Equal average of eight transferred v26 trees and eight new trees.
- The new trees use 12 reviewed chart exports from 3 anonymous groups, including the six charts used previously; this is not 18 independent charts or 12 patients.
- Seven charts contain dark regions, five explicitly contain no dark regions, and twelve manual dark regions are present in total.
- The subsequent group-000003 `(1)` and group-000004 ZIPs were inspected for drawing cases but were not used to retrain this model after the user changed the task.
- Scotoma depth is not learned from blackness. It is still explicitly selected by the user.

### Development comparisons

| Measure | v26 | v27 ensemble |
|---|---:|---:|
| New thin right scotoma, contour IoU | 0.71257 | 0.83172 |
| Candidates for that scotoma | 2 | 1 |
| Same chart, 8-direction interval-length MAE | 0.1375° | 0.0125° |
| One-to-one matched manual dark regions | 12 / 12 | 12 / 12 |
| Unmatched predicted regions | 1 | 0 |
| False dark regions on five negative charts | 0 | 0 |
| All 12 charts, pooled IoU | 0.82308 | 0.82125 |
| Earlier left chart, contour IoU | 0.75914 | 0.71662 |
| Warm-shadow pencil synthetic, contour IoU | 0.73289 | 0.68985 |

The 12 charts were used in fitting/development; these comparisons are not independent clinical validation. The earlier left contour becomes smaller, and the warm-shadow pencil example also regresses. A previously missed short tangent interval remains missed. A printed-number/warm-shadow synthetic example still produces one false candidate (156 pixels versus 177 previously). Recognition of all GP patterns is not claimed.

A separate colour-detection correction requires at least 12 distinct projected sample positions in addition to the existing angular support. This prevents a tiny central colour fringe from masquerading as a contour. These are projected sampling positions, not necessarily 12 distinct coloured ink pixels. The change is a detection heuristic, not retraining of a colour model. Very small or ambiguous contours can still need manual confirmation.

### Reproduction

`scripts/train-gp-dark.py` now accepts an optional `--base-model`. It parses the known JS parameter wrapper as JSON without executing JavaScript and validates feature compatibility, tree structure, indices, depth, and metadata.

Use the six reviewed ZIPs in this order: original November 28, additional November 28, original December 2, December 2 `(1)`, December 2 `(2)`, and the first group-000003 export. Supply the v26 model from commit `ff099e1e1629a6652354d637884082baf703d217` as the base. Its SHA-256 is `d406f0b6115f9a031966711b1e984e4315d3b6e4dc29ee67c98dbbfd269307cf`.

```sh
python scripts/train-gp-dark.py \
  --zip "$GP_ZIP_NOV_ORIGINAL" \
  --zip "$GP_ZIP_NOV_ADDITIONAL" \
  --zip "$GP_ZIP_DEC_ORIGINAL" \
  --zip "$GP_ZIP_DEC_1" \
  --zip "$GP_ZIP_DEC_2" \
  --zip "$GP_ZIP_GROUP3" \
  --model-id gp-dark-v27-1 --threshold 0.7 --max-leaf-nodes 0 \
  --base-model "$GP_V26_MODEL" --output "$GP_V27_OUTPUT"
```

The reproduction matched the v27 SHA-256 above. Model parsing passed one valid case and six malformed cases. No uploaded photographs, private tracing coordinates, ZIPs, or evaluation crops are in the public source or release archive.
