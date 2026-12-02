import test from 'node:test';
import assert from 'node:assert/strict';
import {createGpCalibration, gpScotomaIntervals} from '../dist/gp-photo-engine.js';

// An artificial angular chart only: no photographs or patient coordinates.
const width = 1200, height = 800, center = {x: 400, y: 400}, ppd = 7;
const calibration = createGpCalibration({
  up: {x: center.x, y: center.y - 30 * ppd}, right: {x: center.x + 30 * ppd, y: center.y},
  down: {x: center.x, y: center.y + 30 * ppd}, left: {x: center.x - 30 * ppd, y: center.y},
});
function maskWithIntervals(spans) {
  const mask = new Uint8Array(width * height);
  for (const [from, to] of spans) {
    const left = Math.ceil(center.x + from * ppd), right = Math.ceil(center.x + to * ppd);
    for (let y = center.y - 4; y <= center.y + 4; y++) mask.fill(1, y * width + left, y * width + right);
  }
  return mask;
}
function measure(spans, maximum = 100) {
  return gpScotomaIntervals({width, height, scale: 1}, calibration, 0, maskWithIntervals(spans), maximum);
}

test('a dark interval reaching the 100-degree limit remains exportable instead of rounding to 100.1', () => {
  const intervals = measure([[90, 102]]);
  assert.equal(intervals.length, 1);
  assert.equal(intervals[0].to, 100);
  assert.ok(Math.abs(intervals[0].from - 90) <= .2);
  // This is the downstream exporter range gate that previously dropped it.
  assert.equal(intervals.filter(s => s.from >= 0 && s.to > s.from && s.to <= 100).length, 1);
  assert.deepEqual(gpScotomaIntervals({width, height, scale: 1}, calibration, 0, maskWithIntervals([[90, 102]])), intervals);
});

test('clamping after rounding also preserves a fractional maximum exactly', () => {
  for (const maximum of [99.97, 99.95, 83.34]) {
    const intervals = measure([[70, 102]], maximum);
    assert.equal(intervals.length, 1);
    assert.equal(intervals[0].to, maximum);
    assert.ok(intervals[0].from < intervals[0].to);
  }
});

test('separate supported dark intervals remain separate and all retain the minimum length', () => {
  const intervals = measure([[10, 15], [25, 29], [90, 102]], 99.97);
  assert.equal(intervals.length, 3);
  assert.ok(intervals[0].to < intervals[1].from && intervals[1].to < intervals[2].from);
  for (const span of intervals) {
    assert.ok(span.from >= 0 && span.from < span.to && span.to <= 99.97);
    assert.ok(span.to - span.from >= .6 - 1e-9);
  }
  assert.equal(intervals[2].to, 99.97);
});

test('the clipped edge cannot create an empty or subminimum dark interval', () => {
  assert.deepEqual(measure([[99.6, 102]], 99.95), []);
  assert.deepEqual(measure([[99.6, 102]], 100), []);
  for (const maximum of [0, -.1, NaN, Infinity]) assert.deepEqual(measure([[10, 15]], maximum), []);
});

function labelsWithIntervals(regions) {
  const labels = new Uint16Array(width * height);
  for (const {label, from, to} of regions) {
    const left = Math.ceil(center.x + from * ppd), right = Math.ceil(center.x + to * ppd);
    for (let y = center.y - 4; y <= center.y + 4; y++) labels.fill(label, y * width + left, y * width + right);
  }
  return labels;
}

test('adjacent component labels retain separate angular intervals while the binary union remains unchanged', () => {
  const labels = labelsWithIntervals([{label: 1, from: 10, to: 15}, {label: 2, from: 15, to: 22}]);
  const prepared = {width, height, scale: 1};
  const first = gpScotomaIntervals(prepared, calibration, 0, labels, 100, 1);
  const second = gpScotomaIntervals(prepared, calibration, 0, labels, 100, 2);
  assert.equal(first.length, 1); assert.equal(second.length, 1);
  assert.ok(Math.abs(first[0].from - 10) <= .2); assert.ok(Math.abs(first[0].to - 15) <= .2);
  assert.ok(Math.abs(second[0].from - 15) <= .2); assert.ok(Math.abs(second[0].to - 22) <= .2);
  assert.ok(first[0].to <= second[0].from + .2);
  assert.deepEqual(gpScotomaIntervals(prepared, calibration, 0, labels, 100, 3), []);
  const union = Uint8Array.from(labels, label => label ? 1 : 0);
  assert.deepEqual(gpScotomaIntervals(prepared, calibration, 0, union), measure([[10, 22]]));
});

test('bilinear sampling compares categorical membership without interpolating one component ID into another', () => {
  const labels = new Uint16Array(width * height), cy = center.y + .5;
  const halfPixelCalibration = createGpCalibration({
    up: {x: center.x, y: cy - 30 * ppd}, right: {x: center.x + 30 * ppd, y: cy},
    down: {x: center.x, y: cy + 30 * ppd}, left: {x: center.x - 30 * ppd, y: cy},
  });
  const left = center.x + 10 * ppd, right = center.x + 20 * ppd;
  // Along this ray, numeric interpolation of IDs 1 and 3 would be exactly 2,
  // although component 2 has no pixels anywhere in the image.
  labels.fill(1, center.y * width + left, center.y * width + right);
  labels.fill(3, (center.y + 1) * width + left, (center.y + 1) * width + right);
  const prepared = {width, height, scale: 1};
  assert.deepEqual(gpScotomaIntervals(prepared, halfPixelCalibration, 0, labels, 100, 2), []);
  // Neither individual component contributes the >55% membership required by
  // the sampler at the shared halfway boundary; the union is still present.
  assert.deepEqual(gpScotomaIntervals(prepared, halfPixelCalibration, 0, labels, 100, 1), []);
  assert.deepEqual(gpScotomaIntervals(prepared, halfPixelCalibration, 0, labels, 100, 3), []);
  const union = Uint8Array.from(labels, label => label ? 1 : 0);
  const intervals = gpScotomaIntervals(prepared, halfPixelCalibration, 0, union);
  assert.equal(intervals.length, 1); assert.ok(Math.abs(intervals[0].from - 10) <= .2); assert.ok(Math.abs(intervals[0].to - 20) <= .2);
});

test('component-specific intervals preserve separated islands and the exact measurement maximum', () => {
  const labels = labelsWithIntervals([
    {label: 1, from: 10, to: 15}, {label: 2, from: 25, to: 29}, {label: 1, from: 90, to: 102},
  ]);
  const intervals = gpScotomaIntervals({width, height, scale: 1}, calibration, 0, labels, 99.97, 1);
  assert.equal(intervals.length, 2); assert.ok(Math.abs(intervals[0].from - 10) <= .2); assert.ok(Math.abs(intervals[0].to - 15) <= .2);
  assert.ok(Math.abs(intervals[1].from - 90) <= .2); assert.equal(intervals[1].to, 99.97);
  assert.equal(intervals.some(span => span.from <= 25 && span.to >= 29), false);
});
