# GP v29 — finish scotoma input without a disabled-button dead end

## Reproduced problem

In v28, the layer tabs allowed moving from a closed red or blue contour to the next layer without recording that layer's explicit review. After the user confirmed a scotoma, the green success message instructed them to finish, but the finish button remained disabled when either earlier layer was unreviewed. No nearby explanation or recovery action was provided. This was reproduced on the published v28 using a synthetic chart; confirming red and blue through their dedicated buttons enabled the finish action.

## Changes

The scotoma footer now provides an explicit status and an enabled next action appropriate to the current state:

- Continue an outline with fewer than three points, or close a complete draft.
- Open the visibility choices, then guide the user to the explicit scotoma confirmation button. Navigation does not choose a depth or confirm a draft.
- Preserve confirmed scotomas and return to an unreviewed red or blue layer. Missing contours remain missing until drawn or explicitly marked absent.
- Focus the central-region choice for multiple I/4 regions when required.
- Calculate only after all three layers satisfy the existing review and geometry requirements.

The success message names remaining red/blue confirmation instead of directing the user to an unavailable calculation. An empty newly added region does not prevent finishing previously confirmed scotomas. Busy processing and invalidated 30° calibration retain their guards.

Curves, angular geometry, grade criteria, rounding, exports, model weights and browser-local photo processing are unchanged.

## Validation

Validation covers skipped layer confirmations, missing contours, multiple I/4 regions, incomplete and closed drafts, explicit depth selection, legacy unknown depth, a zero-point extra region, and busy/calibration guards. Browser checks use synthetic charts only.

- `node --test tests/gp-*.test.mjs tests/calc.test.mjs tests/pension-calc.test.mjs`: 212 tests passed, zero failures.
- Published v28 browser reproduction: closed red and blue contours, switched via the top tabs, confirmed a scotoma, observed a disabled finish button despite its success message; then confirmed red and blue through their dedicated buttons and observed the finish button become enabled.
- Corrected browser flow: repeated skipped confirmations; resumed a two-point draft from the footer; closed the completed draft using the footer; navigated to explicit depth selection and confirmation; confirmed the scotoma; followed the enabled red-review action while preserving the scotoma; confirmed red and blue; finished and reached the eight-direction review screen.
- `git diff --check` passed. No physical iPhone/Safari check was performed for this release.
