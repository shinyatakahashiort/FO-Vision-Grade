import test from 'node:test';
import assert from 'node:assert/strict';
import {detectPhotoAnchors} from '../dist/photo-auto-align.js';

// Synthetic marks only. No clinical photograph, measured patient value, or
// reference coordinate from a real examination is included in these tests.
function blank(width = 800, height = 900) {
  return {width, height, data: new Uint8ClampedArray(width * height * 4).fill(255)};
}

function stroke(image, a, b, thickness) {
  const radius = thickness / 2, dx = b.x - a.x, dy = b.y - a.y, squareLength = dx * dx + dy * dy;
  const left = Math.max(0, Math.floor(Math.min(a.x, b.x) - radius));
  const right = Math.min(image.width - 1, Math.ceil(Math.max(a.x, b.x) + radius));
  const top = Math.max(0, Math.floor(Math.min(a.y, b.y) - radius));
  const bottom = Math.min(image.height - 1, Math.ceil(Math.max(a.y, b.y) + radius));
  for (let y = top; y <= bottom; y++) for (let x = left; x <= right; x++) {
    const t = squareLength ? Math.max(0, Math.min(1, ((x + .5 - a.x) * dx + (y + .5 - a.y) * dy) / squareLength)) : 0;
    if (Math.hypot(x + .5 - a.x - t * dx, y + .5 - a.y - t * dy) <= radius) {
      const i = (y * image.width + x) * 4;
      image.data[i] = image.data[i + 1] = image.data[i + 2] = 0;
    }
  }
}

function drawing({scale = 1, degrees = 0, axes = true, ticks = true, distractors = true, letters = true, tickRadius = 9} = {}) {
  const angle = degrees * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle);
  const image = blank(Math.ceil(800 * scale), Math.ceil(900 * scale));
  const map = (x, y) => ({x: (400 + (x - 400) * cos - (y - 450) * sin) * scale, y: (450 + (x - 400) * sin + (y - 450) * cos) * scale});
  const line = (x1, y1, x2, y2, width = 2) => stroke(image, map(x1, y1), map(x2, y2), Math.max(1.4, width * scale));
  const cross = (cx, cy, span, withTicks) => {
    line(cx - span - 5, cy, cx + span + 5, cy);
    line(cx, cy - span - 5, cx, cy + span + 5);
    if (withTicks) for (const fraction of [-1, -2 / 3, -1 / 3, 1 / 3, 2 / 3, 1]) {
      line(cx + span * fraction, cy - tickRadius, cx + span * fraction, cy + tickRadius);
      line(cx - tickRadius, cy + span * fraction, cx + tickRadius, cy + span * fraction);
    }
  };
  if (axes) cross(430, 430, 270, ticks);
  if (distractors) {
    line(30, 80, 770, 80, 3); // A longer UI divider, without a centered cross.
    cross(200, 800, 65, true); // A much smaller lower plot.
    cross(650, 800, 65, true);
  }
  if (letters) {
    const rows = [[4, 5], [2, 3, 4, 5, 6, 7], [1, 2, 3, 4, 5, 6, 7, 8], [1, 2, 3, 4, 5, 6, 7, 8], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2, 3, 4, 5, 6, 7, 8], [1, 2, 3, 4, 5, 6, 7, 8], [2, 3, 4, 5, 6, 7], [4, 5]];
    rows.forEach((columns, row) => columns.forEach(column => {
      const x = 430 + (column / 5 - .9) * 270, y = 430 + (row / 5 - .9) * 270;
      // Small disconnected character-like strokes, without an OCR label.
      line(x - 5, y - 5, x - 5, y + 5, 2);
      line(x + 1, y - 5, x + 7, y - 5, 2);
      line(x + 7, y - 5, x + 3, y + 5, 2);
    }));
  }
  return {image, anchors: {top: map(430, 160), right: map(700, 430), bottom: map(430, 700), left: map(160, 430)}};
}

function assertNear(actual, expected, tolerance = 3.5) {
  for (const key of ['top', 'right', 'bottom', 'left']) {
    const distance = Math.hypot(actual[key].x - expected[key].x, actual[key].y - expected[key].y);
    assert.ok(distance <= tolerance, `${key}: ${distance.toFixed(3)} px from its synthetic mark`);
  }
}

test('finds the large ticked cross among character strokes, smaller plots, and a longer UI line', () => {
  const {image, anchors} = drawing();
  const original = new Uint8ClampedArray(image.data);
  const result = detectPhotoAnchors(image);
  assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
  assertNear(result.anchors, anchors);
  assert.ok(result.score >= 0 && result.score <= 1);
  assert.deepEqual(image.data, original, 'detection must not modify the source pixels');
});

test('locates the same marks after moderate rotation and scaling', () => {
  for (const options of [{degrees: 12, scale: .75}, {degrees: -10, scale: 1}]) {
    const {image, anchors} = drawing(options);
    const result = detectPhotoAnchors(image);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assertNear(result.anchors, anchors);
  }
});

test('small photos retain short terminal ticks and return original-image coordinates', () => {
  for (const degrees of [0, 8, -8]) {
    const {image, anchors} = drawing({scale: .5, degrees, tickRadius: 6});
    const original = image.data.slice();
    const result = detectPhotoAnchors(image);
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assertNear(result.anchors, anchors, 1);
    assert.deepEqual(image.data, original, 'geometry enlargement must not alter source pixels');
    assert.ok(result.diagnostics.scale >= .5 && result.diagnostics.scale < 1);
  }
});

test('small images without four terminal ticks still fall back to manual calibration', () => {
  const negatives = [blank(360, 480),
    drawing({scale: .5, ticks: false, distractors: false, letters: false}).image,
    drawing({scale: .5, axes: false, distractors: false}).image];
  const linePlot = blank(400, 450);
  for (let position = 50; position <= 350; position += 50) {
    stroke(linePlot, {x: 50, y: position}, {x: 350, y: position}, 1.5);
    stroke(linePlot, {x: position, y: 50}, {x: position, y: 350}, 1.5);
  }
  for (const image of [...negatives, linePlot]) {
    const result = detectPhotoAnchors(image);
    assert.equal(result.ok, false, 'small-image interpolation must not invent terminal ticks');
    assert.equal(result.anchors, null);
  }
});

test('a blank image returns no proposed anchors', () => {
  const result = detectPhotoAnchors(blank());
  assert.equal(result.ok, false);
  assert.equal(result.anchors, null);
  assert.equal(result.score, 0);
});

test('a plain cross without terminal ticks is not treated as a calibrated plot', () => {
  const {image} = drawing({ticks: false, distractors: false, letters: false});
  const result = detectPhotoAnchors(image);
  assert.equal(result.ok, false);
  assert.equal(result.anchors, null);
});

test('character-like strokes without plot axes do not create a calibration', () => {
  const {image} = drawing({axes: false, distractors: false});
  const result = detectPhotoAnchors(image);
  assert.equal(result.ok, false);
  assert.equal(result.anchors, null);
});

test('invalid input falls back to manual positioning without throwing', () => {
  for (const image of [null, undefined, {}, {width: 0, height: 100, data: []}, {width: 100, height: 100, data: new Uint8ClampedArray(4)}, {width: 100.5, height: 100, data: []}]) {
    const result = detectPhotoAnchors(image);
    assert.equal(result.ok, false);
    assert.equal(result.anchors, null);
    assert.equal(result.diagnostics.reason, 'invalid_image');
  }
});
