# GP v30 — close-to-review navigation and explicit review-all button

## Requested workflow

After a red outline is closed successfully, the editor stops adding points and scrolls/focuses the red confirmation button. Blue outlines follow the same pattern. A user still explicitly confirms the contour before advancing; closure does not mark a layer reviewed. For multiple I/4 regions, the calculation-region selection receives focus instead of a disabled confirmation button. Invalid outlines remain editable, and undo/redo preserves whether drawing is active.

After red, blue and scotoma drawing is confirmed and the eight directions are calculated, the review screen now includes a large **すべて確認した** button. Its caption identifies the active photograph's eight directions, scotoma deductions and islands as the scope of review. Clicking it marks the active eye's eight directions and final confirmation, then scrolls/focuses the existing apply/next-eye button. It does not apply values or switch eyes automatically. The existing final checkbox shares the same handler and can clear final confirmation while preserving individual direction reviews.

## Validation rules

The review-all action and existing apply handler share eligibility checks: exactly eight complete rows, finite valid outer/deduction angles, existing total limits and decimal handling, confirmed calibration, no busy operation, matching anonymous group, no pending outline or stale scotoma deductions, and current fully reviewed manual contours. Missing values never become zero and unknown dark-region depth is not inferred. Editing contours, geometry or deductions continues to invalidate prior review.

Geometry, curve interpolation, grade criteria, rounding, model weights and browser-local image processing are unchanged.

## Verification

All 222 GP, handbook calculation and pension calculation regression tests pass. Focused cases cover closure navigation, explicit review, invalid contours, multi-region I/4 selection, undo/redo, per-eye bulk review, incomplete/sparse/invalid rows, total limits, stale contours/depth, calibration, busy and anonymous-case guards.

Desktop browser verification used synthetic photographs for both eyes. Closing red with the button and blue with Enter focused the correct visible confirmation control without advancing or confirming the layer. After explicitly confirming a drawn scotoma and calculating its deductions, the bulk button changed the review from 0/8 to 8/8, checked the final attestation and focused the apply control; the main form stayed empty until the separate apply action. Unchecking the final attestation preserved all eight individual reviews, and reconfirmation worked. Applying the right eye opened an unconfirmed left-eye workflow and retained the right-eye numbers.

A 390 × 844 iframe layout check confirmed that red closure moves its confirmation button into view, the bulk-review panel fits within the viewport without horizontal overflow, and bulk confirmation focuses the fully visible final apply button. This is responsive-layout verification in desktop Chromium, not physical-device or iOS Safari testing. No patient data was used.
