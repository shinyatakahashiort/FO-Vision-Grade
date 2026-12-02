import {classifyPhotoThreshold} from './photo-threshold.js';

// This is a model decision score, not an estimate of clinical accuracy.
// A visual model can remove a review only when the independent OCR methods
// already agree on the binary class. It never supplies a made-up exact dB value.
export const LEARNED_REVIEW_SCORE = 0.99;
const AGREED_OCR_STATUSES = new Set(['agreement', 'below', 'above']);

export function isTrustedPhotoPrediction(prediction) {
  if (!prediction || prediction.reliable !== true || prediction.quality !== true) return false;
  const score = prediction.scoreAbove;
  if (!Number.isFinite(score) || score < 0 || score > 1) return false;
  if (typeof prediction.modelVersion !== 'string' || !prediction.modelVersion.trim()) return false;
  if (prediction.label === 'above') return score >= LEARNED_REVIEW_SCORE;
  if (prediction.label === 'below') return score <= 1 - LEARNED_REVIEW_SCORE;
  return false;
}

export function applyLearnedPhotoEvidence(resolved, prediction) {
  const result = {...resolved};
  if (!isTrustedPhotoPrediction(prediction)) return result;
  // Manual decisions, single-method prefills, missing values and threshold-
  // crossing conflicts remain under their existing review rules.
  if (!AGREED_OCR_STATUSES.has(result.status) || result.crossesThreshold) return result;
  const category = classifyPhotoThreshold(result.value);
  if (category === 'unknown') return result;
  if (category !== prediction.label) {
    return {...result, value: null, status: 'conflict', learnedReason: 'disagreement'};
  }
  return {...result, status: 'learned', learnedReason: 'agreement'};
}
