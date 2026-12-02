import test from 'node:test';
import assert from 'node:assert/strict';
import {createPhotoPair} from '../dist/photo-pair.js';

const photo = name => ({name});
const result = (eye, count = 10) => ({
  type: '10-2', eye, confirmed: true, count,
  values: Array.from({length: 68}, (_, i) => i < count ? 26 : 0),
});
function bothPhotos() {
  const pair = createPhotoPair(), right = photo('right'), left = photo('left');
  pair.start(); pair.acceptPhoto(right); pair.acceptPhoto(left);
  return {pair, right, left};
}

test('captures right and left back to back before reviewing either eye', () => {
  const pair = createPhotoPair();
  assert.equal(pair.getState().phase, 'idle');
  assert.equal(pair.getState().payload, null);
  assert.equal(pair.start().phase, 'capture-right');
  const right = photo('right'), left = photo('left');
  const afterRight = pair.acceptPhoto(right);
  assert.equal(afterRight.phase, 'capture-left');
  assert.equal(afterRight.eye, 'left');
  assert.equal(afterRight.photos.right, right);
  assert.equal(afterRight.results.right, null);
  assert.throws(() => pair.confirm(result('right')));
  const afterLeft = pair.acceptPhoto(left);
  assert.equal(afterLeft.phase, 'review-right');
  assert.equal(afterLeft.eye, 'right');
  assert.equal(afterLeft.photos.left, left);
  assert.equal(afterLeft.payload, null);
});

test('publishes a pair only after both matching-eye confirmations', () => {
  const {pair} = bothPhotos();
  const right = pair.confirm(result('right', 12));
  assert.equal(right.phase, 'review-left');
  assert.equal(right.eye, 'left');
  assert.equal(right.results.right.count, 12);
  assert.equal(right.payload, null);
  const complete = pair.confirm(result('left', 7));
  assert.equal(complete.phase, 'complete');
  assert.equal(complete.payload.type, '10-2-pair');
  assert.equal(complete.payload.confirmed, true);
  assert.equal(complete.payload.eyes.right.count, 12);
  assert.equal(complete.payload.eyes.left.count, 7);
  assert.throws(() => pair.confirm(result('left', 7)));
});

test('either eye can be selected and confirmed first after both photos exist', () => {
  const {pair, right, left} = bothPhotos();
  const selected = pair.selectEye('left');
  assert.equal(selected.phase, 'review-left');
  assert.equal(selected.eye, 'left');
  assert.equal(selected.photos.right, right);
  assert.equal(selected.photos.left, left);
  const first = pair.confirm(result('left', 7));
  assert.equal(first.phase, 'review-right');
  assert.equal(first.results.left.count, 7);
  assert.equal(first.results.right, null);
  assert.equal(first.payload, null);
  const completed = pair.confirm(result('right', 12));
  assert.equal(completed.phase, 'complete');
  assert.equal(completed.eye, 'right');
  assert.equal(completed.payload.eyes.right.count, 12);
  assert.equal(completed.payload.eyes.left.count, 7);
  assert.equal(pair.removeCurrent().phase, 'capture-right');
});

test('switching eyes preserves results; changing a confirmed eye invalidates only that result', () => {
  const {pair} = bothPhotos();
  pair.confirm(result('right', 12));
  const selected = pair.selectEye('right');
  assert.equal(selected.results.right.count, 12);
  const invalidated = pair.invalidate();
  assert.equal(invalidated.eye, 'right');
  assert.equal(invalidated.results.right, null);
  assert.equal(invalidated.payload, null);
  pair.confirm(result('right', 13));
  pair.confirm(result('left', 7));
  const reopen = pair.invalidate('right');
  assert.equal(reopen.phase, 'review-right');
  assert.equal(reopen.results.right, null);
  assert.equal(reopen.results.left.count, 7);
  assert.equal(reopen.payload, null);
  assert.equal(pair.confirm(result('right', 14)).payload.eyes.right.count, 14);
});

test('invalidating a background eye keeps the visible review eye selected', () => {
  const {pair} = bothPhotos();
  pair.confirm(result('right', 12));
  const invalidated = pair.invalidate('right');
  assert.equal(invalidated.phase, 'review-left');
  assert.equal(invalidated.eye, 'left');
  assert.equal(invalidated.results.right, null);
  assert.equal(pair.confirm(result('left', 7)).phase, 'review-right');
});

test('returning to a completed eye for review retains both results until explicitly changed', () => {
  const {pair} = bothPhotos();
  pair.confirm(result('right', 12)); pair.confirm(result('left', 7));
  const selected = pair.selectEye('right');
  assert.equal(selected.phase, 'review-right');
  assert.equal(selected.payload, null);
  assert.equal(selected.results.right.count, 12);
  assert.equal(selected.results.left.count, 7);
  const confirmed = pair.confirm(result('right', 12));
  assert.equal(confirmed.phase, 'complete');
  assert.equal(confirmed.payload.eyes.left.count, 7);
});

test('eye selection and invalidation require two photos and a valid eye', () => {
  const pair = createPhotoPair();
  for (const action of [() => pair.selectEye('left'), () => pair.invalidate('right')]) assert.throws(action);
  pair.start(); pair.acceptPhoto(photo('right'));
  for (const action of [() => pair.selectEye('right'), () => pair.invalidate('right')]) assert.throws(action);
  assert.equal(pair.getState().phase, 'capture-left');
  pair.acceptPhoto(photo('left'));
  for (const invalid of [null, undefined, '', 'RIGHT', 'both']) {
    assert.throws(() => pair.selectEye(invalid));
    if (invalid !== undefined) assert.throws(() => pair.invalidate(invalid));
    assert.equal(pair.getState().phase, 'review-right');
  }
});

test('retaking the left photo preserves the confirmed right result', () => {
  const {pair, right} = bothPhotos();
  pair.confirm(result('right', 12));
  const replacement = photo('new left');
  const state = pair.acceptPhoto(replacement);
  assert.equal(state.phase, 'review-left');
  assert.equal(state.photos.left, replacement);
  assert.equal(state.photos.right, right);
  assert.equal(state.results.right.count, 12);
  assert.equal(state.results.left, null);
  assert.equal(state.payload, null);
});

test('retaking or recapturing the selected left photo stays on left before either eye is confirmed', () => {
  const {pair, right} = bothPhotos();
  pair.selectEye('left');
  const retaken = pair.acceptPhoto(photo('left retake'));
  assert.equal(retaken.phase, 'review-left');
  assert.equal(retaken.photos.right, right);
  pair.removeCurrent();
  const recaptured = pair.acceptPhoto(photo('left recapture'));
  assert.equal(recaptured.phase, 'review-left');
  assert.equal(recaptured.results.right, null);
  assert.equal(recaptured.results.left, null);
});

test('removing right during review retains the captured left photo', () => {
  const {pair, left} = bothPhotos();
  const removed = pair.removeCurrent();
  assert.equal(removed.phase, 'capture-right');
  assert.equal(removed.photos.right, null);
  assert.equal(removed.photos.left, left);
  const replacement = photo('new right');
  const accepted = pair.acceptPhoto(replacement);
  assert.equal(accepted.phase, 'review-right');
  assert.equal(accepted.photos.right, replacement);
  assert.equal(accepted.photos.left, left);
  assert.equal(accepted.results.right, null);
});

test('removing left after right confirmation resumes left review after recapture', () => {
  const {pair, right} = bothPhotos();
  pair.confirm(result('right', 12));
  const removed = pair.removeCurrent();
  assert.equal(removed.phase, 'capture-left');
  assert.equal(removed.photos.left, null);
  assert.equal(removed.photos.right, right);
  assert.equal(removed.results.right.count, 12);
  const accepted = pair.acceptPhoto(photo('new left'));
  assert.equal(accepted.phase, 'review-left');
  assert.equal(accepted.payload, null);
});

test('replacing a completed current eye invalidates the pair until reconfirmed', () => {
  const {pair} = bothPhotos();
  pair.confirm(result('right', 12)); pair.confirm(result('left', 7));
  assert.throws(() => pair.acceptPhoto(photo('late photo')));
  const removed = pair.removeCurrent();
  assert.equal(removed.phase, 'capture-left');
  assert.equal(removed.payload, null);
  assert.equal(removed.results.left, null);
  assert.equal(removed.results.right.count, 12);
  pair.acceptPhoto(photo('new left'));
  assert.equal(pair.confirm(result('left', 9)).payload.eyes.left.count, 9);
});

test('wrong eye, incomplete confirmation, invalid values, or mismatched count do not advance', () => {
  const {pair} = bothPhotos();
  const invalid = [result('left'), {...result('right'), type: '24-2'},
    {...result('right'), confirmed: false}, {...result('right'), confirmed: 'yes'},
    {...result('right'), count: 11}, {...result('right'), count: '10'},
    {...result('right'), values: Array(67).fill(0)},
    {...result('right'), values: Array(68).fill('')},
    {...result('right'), values: Array(68).fill(null)}];
  for (const candidate of invalid) {
    assert.throws(() => pair.confirm(candidate));
    assert.equal(pair.getState().phase, 'review-right');
    assert.equal(pair.getState().results.right, null);
    assert.equal(pair.getState().payload, null);
  }
  pair.confirm(result('right'));
  assert.throws(() => pair.confirm(result('right')));
  assert.equal(pair.getState().phase, 'review-left');
});

test('snapshots and caller-owned values cannot mutate stored results', () => {
  const {pair, right} = bothPhotos();
  const input = result('right', 12);
  const state = pair.confirm(input);
  input.values.fill(0); input.count = 0;
  state.results.right.values.fill(1); state.results.right.count = 1;
  state.photos.right = null;
  assert.equal(pair.getState().photos.right, right);
  assert.equal(pair.getState().results.right.count, 12);
  assert.equal(pair.getState().results.right.values[0], 26);
  const complete = pair.confirm(result('left', 7));
  complete.payload.eyes.right.values.fill(0);
  complete.payload.eyes.left.count = 0;
  assert.equal(pair.getState().payload.eyes.right.values[0], 26);
  assert.equal(pair.getState().payload.eyes.left.count, 7);
});

test('start and reset discard both photographs and all prior confirmations', () => {
  const {pair} = bothPhotos();
  pair.confirm(result('right')); pair.confirm(result('left'));
  const restarted = pair.start();
  assert.equal(restarted.phase, 'capture-right');
  assert.deepEqual(restarted.photos, {right: null, left: null});
  assert.deepEqual(restarted.results, {right: null, left: null});
  assert.equal(restarted.payload, null);
  pair.acceptPhoto(photo('right'));
  const reset = pair.reset();
  assert.equal(reset.phase, 'idle');
  assert.equal(reset.eye, null);
  assert.deepEqual(reset.photos, {right: null, left: null});
  assert.deepEqual(reset.results, {right: null, left: null});
  assert.equal(reset.payload, null);
});

test('invalid photos and idle actions are rejected without changing the state', () => {
  const pair = createPhotoPair();
  assert.throws(() => pair.acceptPhoto(photo('right')));
  assert.throws(() => pair.removeCurrent());
  assert.throws(() => pair.confirm(result('right')));
  pair.start();
  for (const invalid of [null, undefined, '', 'photo']) {
    assert.throws(() => pair.acceptPhoto(invalid));
    assert.equal(pair.getState().phase, 'capture-right');
    assert.equal(pair.getState().photos.right, null);
  }
});
