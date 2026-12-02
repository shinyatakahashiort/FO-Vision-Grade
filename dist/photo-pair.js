import {countThreshold} from './calc.js';

const copyResult = result => result ? {...result, values: [...result.values]} : null;

function checkedResult(result, eye) {
  if (!result || result.type !== '10-2' || result.confirmed !== true || result.eye !== eye) {
    throw new TypeError('現在の眼の10-2結果を、元画像と照合してから確定してください。');
  }
  const count = countThreshold(result.values);
  if (!Number.isInteger(result.count) || result.count !== count) {
    throw new RangeError('68点の感度と視認点数が一致していません。');
  }
  return {type: '10-2', eye, values: [...result.values], count, confirmed: true};
}

/**
 * Memory-only controller for right-photo -> left-photo -> per-eye review.
 * Once both photos exist, either eye may be selected and confirmed first.
 * Photo validation/decoding and camera lifecycle belong to the UI.
 * Every method returns a snapshot. Photos keep their original object identity;
 * results and their value arrays are copied at both input and output boundaries.
 * A paired payload exists only after both eyes have been explicitly confirmed.
 */
export function createPhotoPair() {
  let phase = 'idle';
  let photos = {right: null, left: null};
  let results = {right: null, left: null};
  let completedEye = 'left', resumeReviewEye = null;
  const currentEye = () => phase === 'idle' ? null : phase === 'complete' ? completedEye : phase.endsWith('right') ? 'right' : 'left';
  const bothPhotosReady = () => !!photos.right && !!photos.left;
  function requireReview() {
    if ((!phase.startsWith('review-') && phase !== 'complete') || !bothPhotosReady()) {
      throw new Error('左右の写真を用意してから、確認する眼を選択してください。');
    }
  }
  function requireEye(eye) {
    if (eye !== 'right' && eye !== 'left') throw new TypeError('右眼または左眼を選択してください。');
  }

  function getState() {
    return {
      phase,
      eye: currentEye(),
      photos: {...photos},
      results: {right: copyResult(results.right), left: copyResult(results.left)},
      payload: phase === 'complete' ? {
        type: '10-2-pair', confirmed: true,
        eyes: {right: copyResult(results.right), left: copyResult(results.left)},
      } : null,
    };
  }

  function reset() {
    phase = 'idle';
    photos = {right: null, left: null};
    results = {right: null, left: null};
    completedEye = 'left';
    resumeReviewEye = null;
    return getState();
  }

  function start() {
    reset();
    phase = 'capture-right';
    return getState();
  }

  function acceptPhoto(photo) {
    if (!phase.startsWith('capture-') && !phase.startsWith('review-')) {
      throw new Error('左右の写真入力を開始してください。');
    }
    if (!photo || typeof photo !== 'object') throw new TypeError('写真データを指定してください。');
    const eye = currentEye(), replacingReview = phase.startsWith('review-');
    photos[eye] = photo;
    results[eye] = null;
    if (!photos.right) phase = 'capture-right';
    else if (!photos.left) phase = 'capture-left';
    else {
      phase = `review-${replacingReview ? eye : resumeReviewEye || (results.right ? 'left' : 'right')}`;
      resumeReviewEye = null;
    }
    return getState();
  }

  function selectEye(eye) {
    requireEye(eye); requireReview();
    phase = `review-${eye}`;
    return getState();
  }

  function invalidate(eye = currentEye()) {
    requireEye(eye); requireReview();
    results[eye] = null;
    // A background result invalidation must not unexpectedly change which
    // eye's source image the UI is displaying. A completed pair has no active
    // review phase, so reopen the eye whose result was invalidated.
    if (phase === 'complete') phase = `review-${eye}`;
    return getState();
  }

  function confirm(result) {
    if (!phase.startsWith('review-')) throw new Error('左右の写真を用意してから、各眼の結果を確認してください。');
    const eye = currentEye();
    // Validate completely before mutating either eye or moving to the next step.
    const accepted = checkedResult(result, eye);
    results[eye] = accepted;
    if (results.right && results.left) {
      phase = 'complete'; completedEye = eye;
    } else phase = `review-${eye === 'right' ? 'left' : 'right'}`;
    return getState();
  }

  function removeCurrent() {
    const eye = currentEye();
    if (!eye) throw new Error('左右の写真入力を開始してください。');
    photos[eye] = null;
    results[eye] = null;
    resumeReviewEye = eye;
    phase = `capture-${eye}`;
    return getState();
  }

  return {reset, start, acceptPhoto, confirm, getState, removeCurrent, selectEye, invalidate};
}
