import test from 'node:test';
import assert from 'node:assert/strict';
import {createPhotoAlignment, mapPhotoPoint} from '../dist/photo-alignment.js';
import {PHOTO_POINTS} from '../dist/photo.js';

const marks = {top: [0, -1], right: [1, 0], bottom: [0, 1], left: [-1, 0]};
const project = (h, u, v) => ({
  x: (h[0] * u + h[1] * v + h[2]) / (h[6] * u + h[7] * v + h[8]),
  y: (h[3] * u + h[4] * v + h[5]) / (h[6] * u + h[7] * v + h[8]),
});
const anchorsFor = h => Object.fromEntries(Object.entries(marks).map(([key, [u, v]]) => [key, project(h, u, v)]));
const near = (actual, expected, tolerance = 1e-7) => {
  assert.ok(Math.abs(actual.x - expected.x) <= tolerance, `x: ${actual.x} != ${expected.x}`);
  assert.ok(Math.abs(actual.y - expected.y) <= tolerance, `y: ${actual.y} != ${expected.y}`);
};

test('10-degree marks place all 68 thresholds at the unchanged 2-degree lattice', () => {
  const alignment = createPhotoAlignment({top: {x: 600, y: 100}, right: {x: 1100, y: 500}, bottom: {x: 600, y: 900}, left: {x: 100, y: 500}});
  assert.equal(alignment.valid, true, alignment.error);
  assert.equal(PHOTO_POINTS.length, 68);
  assert.deepEqual(Array.from({length: 10}, (_, row) => PHOTO_POINTS.filter(p => p.row === row).length), [2, 6, 8, 8, 10, 10, 8, 8, 6, 2]);
  for (const p of PHOTO_POINTS) {
    near(mapPhotoPoint(alignment.matrix, p.col / 5 - .9, p.row / 5 - .9), {x: 100 + (p.col + .5) * 100, y: 100 + (p.row + .5) * 80});
  }
  near(mapPhotoPoint(alignment.matrix, 0, 0), {x: 600, y: 500});
});

test('all four anchors and internal points match a known perspective transform', () => {
  const known = [380, 30, 500, -20, 300, 450, .08, -.05, 1];
  const anchors = anchorsFor(known);
  const alignment = createPhotoAlignment(anchors);
  assert.equal(alignment.valid, true, alignment.error);
  for (const [key, [u, v]] of Object.entries(marks)) near(mapPhotoPoint(alignment.matrix, u, v), anchors[key]);
  for (const p of PHOTO_POINTS) {
    const u = p.col / 5 - .9, v = p.row / 5 - .9;
    near(mapPhotoPoint(alignment.matrix, u, v), project(known, u, v));
  }
});

test('rotation, unequal horizontal/vertical scales, and image translation are preserved', () => {
  for (const degrees of [-90, -35, 0, 25, 90, 180]) {
    const angle = degrees * Math.PI / 180;
    const known = [300 * Math.cos(angle), -200 * Math.sin(angle), 1500, 300 * Math.sin(angle), 200 * Math.cos(angle), 1300, 0, 0, 1];
    const alignment = createPhotoAlignment(anchorsFor(known));
    assert.equal(alignment.valid, true, `${degrees} degrees: ${alignment.error}`);
    near(mapPhotoPoint(alignment.matrix, -.9, .1), project(known, -.9, .1));
    near(mapPhotoPoint(alignment.matrix, .1, -.9), project(known, .1, -.9));
  }
});

test('missing, nonfinite, and coincident marks never yield a usable mapping', () => {
  const valid = anchorsFor([300, 0, 500, 0, 300, 500, 0, 0, 1]);
  const cases = [null, {}, {...valid, top: null}, {...valid, right: {x: '800', y: 500}}, {...valid, left: {x: NaN, y: 500}}, {...valid, bottom: {x: 500, y: Infinity}}, {...valid, left: valid.right}];
  for (const anchors of cases) {
    const result = createPhotoAlignment(anchors);
    assert.equal(result.valid, false);
    assert.equal(result.matrix, null);
    assert.ok(result.error.length > 0);
  }
});

test('mirrored, swapped, concave, and collinear marks are rejected', () => {
  const valid = anchorsFor([300, 0, 500, 0, 300, 500, 0, 0, 1]);
  const cases = [
    {...valid, left: valid.right, right: valid.left},
    {...valid, top: valid.right, right: valid.top},
    {...valid, bottom: {x: 500, y: 400}},
    {top: {x: 100, y: 100}, right: {x: 200, y: 200}, bottom: {x: 300, y: 300}, left: {x: 400, y: 400}},
  ];
  for (const anchors of cases) assert.equal(createPhotoAlignment(anchors).valid, false);
});

test('a perspective pole outside the anchor diamond but inside the grid square is rejected', () => {
  const known = [275, 75, 100, 75, 275, 100, .75, .75, 1];
  const result = createPhotoAlignment(anchorsFor(known));
  assert.equal(result.valid, false);
  assert.match(result.error, /歪み/);
});

test('anchor proximity guard uses original image pixels', () => {
  const tooSmall = anchorsFor([10, 0, 100, 0, 10, 100, 0, 0, 1]);
  assert.equal(createPhotoAlignment(tooSmall).valid, false);
  const spaced = anchorsFor([12, 0, 100, 0, 12, 100, 0, 0, 1]);
  assert.equal(createPhotoAlignment(spaced).valid, true);
});

test('invalid map calls return unreadable coordinates rather than invented positions', () => {
  for (const [matrix, u, v] of [[null, 0, 0], [[], 0, 0], [[1, 0, 0, 0, 1, 0, 1, 0, 1], -1, 0], [[1, 0, 0, 0, 1, 0, 0, 0, 1], NaN, 0]]) {
    const point = mapPhotoPoint(matrix, u, v);
    assert.ok(Number.isNaN(point.x));
    assert.ok(Number.isNaN(point.y));
  }
});
