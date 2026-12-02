# GP v28 — curves and explicit scotoma confirmation

## User-facing changes

The requested change is smooth connections between the manually placed points. While this work was in progress, the user also reported that deciding and confirming scotomas was difficult to understand. This release addresses both parts of drawing.

- New contours use a curve through the placed points. Each region can switch between curved and straight lines and adjust its roundness.
- The editable points remain the user's original anchors. Moving a point changes the adjacent curve; undo and redo preserve the points and the curve setting.
- Scotomas follow a separate sequence: enclose the region, choose which stimulus is not seen, then explicitly confirm that scotoma. Additional scotomas are entered separately.
- The two depth categories retain the existing calculation meanings. The interface explains I/2-unseen but I/4-seen, and I/4-unseen, instead of relying on the category names alone.
- A closed but unconfirmed scotoma remains a draft. It does not become a default-depth region or a valid calculation/export input.

## Geometry and compatibility

`gp-trace-curves.js` provides one deterministic sampled boundary for the drawing overlay, angular measurement, exported polygons and masks. It interpolates the anchors with bounded cubic handles and flattens the path to a tolerance of 0.125 source-image pixels. That is a numerical approximation tolerance, not a claim about photographic measurement accuracy.

The editable arrays keep the original points. Optional per-region `smoothing` values describe the curve. Existing contours without this metadata continue to use straight segments. The resolved primary annotations contain the sampled boundary; optional `editing_controls` retain the original anchors and roundness separately. Cropping and privacy visibility flags apply to those controls too.

Closed shapes must still pass the existing checks for in-image coordinates, non-intersection, sufficient area and bounded point counts. The application rejects a curve that cannot meet the sampling budget instead of silently changing it into a straight polygon. Altering a curve or a scotoma decision invalidates the affected eye's previous measurement and confirmation.

Disconnected I/4 regions, the explicitly selected calculation region, overlapping scotomas, per-region depth, explicit absence and separate right/left state keep their existing meanings. Disability-grade criteria and rounding formulas are unchanged. This release does not retrain or replace the automatic detection model.

## Processing and offline status

Photographs and drawing are processed within the browser. This release adds no image upload or persistence service. Reloading the page clears the photographs and working contours. The separate offline-PC distribution discussed previously is not included in this UI release.

## Validation

- `node --test tests/gp-*.test.mjs tests/calc.test.mjs tests/pension-calc.test.mjs`: 205 tests passed, zero failures. This includes curved geometry, legacy straight contours, angular measurements, per-region scotoma depth, exported masks/annotations, editor transitions, and existing grade-calculation regression checks.
- Desktop Chromium with a synthetic chart: confirmed 30° calibration; drew eight-anchor red and blue contours; switched curve/straight and all roundness settings; checked undo/redo; closed a scotoma without a selected depth; verified confirmation and calculation stayed disabled; reopened the draft, dragged an original anchor and confirmed it; added a second scotoma with a different depth; verified depth was not inherited; calculated and reviewed all eight directions; generated and downloaded the reviewed ZIP.
- At a 390 px iframe viewport in Chromium, the curve toolbar and dark-region confirmation card fit the viewport without horizontal overflow. Closing the outline moved to the depth selection; explicit confirmation showed the completed message and the add/finish actions. This was a responsive-layout check, not a physical iPhone/Safari test.
- `git diff --check` passed. The temporary mobile-layout harness was removed before packaging. Browser QA used synthetic data only.
