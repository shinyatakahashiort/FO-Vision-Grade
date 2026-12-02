# GP v31: whole-degree angle calculations

Each GP direction is rounded to the nearest whole degree after subtracting
scotomas and other unseen intervals. Exact half degrees round upward. The
eight rounded directions are then added; rounding the total afterward is not
equivalent. The review screen, main form, calculation record and print/PDF
report use the same rounded values.

Manual direction entries normalize visibly when the field is completed.
Directly entered totals retain their entered precision because their
directional breakdown is unavailable. Missing or invalid measurements remain
missing or invalid. Both raw and rounded photo totals must remain within the
existing 720-degree input limit.

Contour geometry, raw measurements, scotoma intervals, training annotations
and the central-10-degree absence finding retain their original precision.
The weighted central-angle calculation and handbook/pension thresholds are
unchanged. The calculation panel now displays the unrounded weighted value
and its rounded result; the competing reference ceiling has been removed.

## Verification

- 90 focused checks passed for rounding, photo application/review, trace
  geometry, curved contours, scotoma depths and training-data preservation.
- 68 checks passed for calculation details, grade boundaries and report/PDF
  generation.
- All 49 JavaScript modules reachable from the app entry resolve locally.
- Browser checks verified 12.4 to 12 and 12.5 to 13 after finishing manual
  input, direction-wise sums of 79/80 and 24/31 degrees, a weighted result
  of 29.25 to 29 degrees, matching print-preview values and completed PDF
  generation.

This release updates the hosted application. Existing downloaded offline
packages are separate distributions.
