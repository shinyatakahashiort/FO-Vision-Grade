import test from 'node:test';
import assert from 'node:assert/strict';
import {analyseGpImage, createGpCalibration, detectGpCalibration, gpPoint, gpDirectionAngles} from '../dist/gp-photo-engine.js';

// Synthetic charts only: no clinical photograph, patient values, or image-derived
// calibration coordinates are stored in this repository.
function blank(width = 900, height = 900) {
  return {width, height, data: new Uint8ClampedArray(width * height * 4).fill(255)};
}
function stroke(image, a, b, thickness, colour) {
  const radius = thickness / 2, dx = b.x - a.x, dy = b.y - a.y, length = dx * dx + dy * dy;
  for (let y = Math.max(0, Math.floor(Math.min(a.y, b.y) - radius)); y <= Math.min(image.height - 1, Math.ceil(Math.max(a.y, b.y) + radius)); y++) {
    for (let x = Math.max(0, Math.floor(Math.min(a.x, b.x) - radius)); x <= Math.min(image.width - 1, Math.ceil(Math.max(a.x, b.x) + radius)); x++) {
      const t = length ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / length)) : 0;
      if (Math.hypot(x - a.x - dx * t, y - a.y - dy * t) <= radius) {
        const i = (y * image.width + x) * 4;
        image.data.set([...colour, 255], i);
      }
    }
  }
}
function drawing({rotation = 0, perspective = 0, shadow = false, red = true, blue = true, secondRed = false, scotoma = false, bold = true} = {}) {
  const image = blank(), theta = rotation * Math.PI / 180;
  const project = (x, y) => {
    const denominator = 1 + perspective * x - perspective * .5 * y;
    const px = 5 * x / denominator, py = -5 * y / denominator;
    return {x: 450 + px * Math.cos(theta) - py * Math.sin(theta), y: 450 + px * Math.sin(theta) + py * Math.cos(theta)};
  };
  const polar = (angle, radius) => project(radius * Math.cos(angle * Math.PI / 180), radius * Math.sin(angle * Math.PI / 180));
  const ring = (radius, thickness, colour) => {
    let previous;
    for (let angle = 0; angle <= 360; angle += .5) {
      const current = polar(angle, typeof radius === 'function' ? radius(angle) : radius);
      if (previous) stroke(image, previous, current, thickness, colour);
      previous = current;
    }
  };
  for (const radius of [5, 10, 20, 30, 40, 50, 60, 70]) ring(radius, radius === 30 && bold ? 3.8 : 1, [30, 30, 30]);
  for (let angle = 0; angle < 360; angle += 15) stroke(image, polar(angle, 5), polar(angle, 75), 1, [30, 30, 30]);
  const redRadius = angle => 14 + 2 * Math.cos(angle * Math.PI / 180) + Math.sin(angle * Math.PI / 180);
  const blueRadius = angle => 43 + 3 * Math.sin(angle * Math.PI / 180);
  if (red) ring(redRadius, 2.5, [180, 28, 42]);
  if (secondRed) ring(24, 2.5, [180, 28, 42]);
  if (blue) ring(blueRadius, 2.5, [25, 50, 160]);
  // Printed axes can cover a coloured crossing; both sides must be sampled.
  for (const angle of [0, 90, 180, 270]) stroke(image, polar(angle, 0), polar(angle, 75), 1.2, [30, 30, 30]);
  if (scotoma) {
    for (let y = -4; y <= 4; y += .1) {
      const extent = 2.5 * Math.sqrt(Math.max(0, 1 - y * y / 16));
      stroke(image, project(18 - extent, y), project(18 + extent, y), 1, [10, 10, 10]);
    }
  }
  if (shadow) for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
    const i = (y * image.width + x) * 4, factor = .55 + .4 * (x / image.width);
    image.data[i] *= factor; image.data[i + 1] *= factor * .97; image.data[i + 2] *= factor * .86;
  }
  return {image, project, points: {up: project(0, 30), right: project(30, 0), down: project(0, -30), left: project(-30, 0)}, redRadius, blueRadius};
}
function near(actual, expected, tolerance = .8) {
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance, `${actual} must be within ${tolerance} of ${expected}`);
}

test('four calibrated 30° points reproduce a rotated projective chart in degrees', () => {
  const {points, project} = drawing({rotation: 11, perspective: .0018}), calibration = createGpCalibration(points);
  for (const angle of gpDirectionAngles()) for (const radius of [0, 5, 10, 30, 70]) {
    const actual = gpPoint(calibration, angle, radius), expected = project(radius * Math.cos(angle * Math.PI / 180), radius * Math.sin(angle * Math.PI / 180));
    near(actual.x, expected.x, 1e-7); near(actual.y, expected.y, 1e-7);
  }
});

test('extracts red and blue intersections with perspective, axes, and uneven warm illumination', () => {
  const {image, points, redRadius, blueRadius} = drawing({rotation: -8, perspective: .0014, shadow: true});
  const original = image.data.slice(), result = analyseGpImage(image, {points, eye: 'right'});
  assert.equal(result.directions.length, 8);
  for (const direction of result.directions) {
    assert.equal(direction.central.status, 'found'); assert.equal(direction.peripheral.status, 'found');
    near(direction.central.value, redRadius(direction.angle)); near(direction.peripheral.value, blueRadius(direction.angle));
  }
  assert.deepEqual(image.data, original, 'analysis must not alter the source');
});

test('right and left eye directions are mapped anatomically without mirroring measured image angles', () => {
  const {image, points} = drawing();
  const right = analyseGpImage(image, {points, eye: 'right'}), left = analyseGpImage(image, {points, eye: 'left'});
  assert.deepEqual(right.directions.map(d => d.angle), [90, 135, 180, 225, 270, 315, 0, 45]);
  assert.deepEqual(left.directions.map(d => d.angle), [90, 45, 0, 315, 270, 225, 180, 135]);
  for (const direction of right.directions) {
    const sameAngle = left.directions.find(other => other.angle === direction.angle);
    assert.equal(direction.central.value, sameAngle.central.value);
    assert.equal(direction.peripheral.value, sameAngle.peripheral.value);
  }
});

test('missing coloured traces remain null rather than becoming zero', () => {
  const {image, points} = drawing({red: false, blue: false}), result = analyseGpImage(image, {points});
  for (const direction of result.directions) for (const kind of ['central', 'peripheral']) {
    assert.equal(direction[kind].value, null); assert.equal(direction[kind].status, 'missing');
  }
  assert.equal(result.scotomaComponents.length, 0, 'thin printed circles and axes are not filled scotomas');
});

test('multiple red contours require choosing a candidate and never silently select the outer island', () => {
  const {image, points} = drawing({secondRed: true}), result = analyseGpImage(image, {points});
  for (const direction of result.directions) {
    assert.equal(direction.central.value, null); assert.equal(direction.central.status, 'ambiguous');
    assert.ok(direction.central.candidates.length >= 2);
  }
});

test('filled black area is a separate suggestion and is never subtracted from coloured values', () => {
  const normal = drawing(), marked = drawing({scotoma: true});
  const before = analyseGpImage(normal.image, {points: normal.points}), after = analyseGpImage(marked.image, {points: marked.points});
  assert.equal(after.scotomaComponents.length, 1);
  const outside = after.directions.find(d => d.angle === 0), previous = before.directions.find(d => d.angle === 0);
  assert.equal(outside.peripheral.value, previous.peripheral.value);
  assert.equal(outside.scotomas.length, 1); near(outside.scotomas[0].from, 15.5, 1); near(outside.scotomas[0].to, 20.5, 1);
  assert.equal(after.directions.filter(d => d.scotomas.length).length, 1);
});

test('automatic alignment distinguishes the central axes from nearby 15° spokes', () => {
  const {image, points} = drawing({rotation: 7});
  const result = detectGpCalibration(image);
  assert.equal(result.status, 'suggested', result.reason);
  for (const name of ['up', 'right', 'down', 'left']) near(Math.hypot(result.points[name].x - points[name].x, result.points[name].y - points[name].y), 0, 5);
});

test('blank images and equally thin rings do not invent an automatic 30° calibration', () => {
  assert.equal(detectGpCalibration(blank()).status, 'manual');
  assert.equal(detectGpCalibration(drawing({bold: false, red: false, blue: false}).image).status, 'manual');
});

test('crossed, degenerate, mirrored, nonfinite, and off-image calibration points are rejected', () => {
  const {image, points} = drawing();
  assert.throws(() => createGpCalibration({...points, up: points.down}));
  assert.throws(() => createGpCalibration({...points, up: points.down, down: points.up}));
  assert.throws(() => createGpCalibration({...points, up: {x: NaN, y: 1}}));
  assert.throws(() => analyseGpImage(image, {points: {...points, right: {x: 2000, y: 450}}}));
  assert.throws(() => analyseGpImage(image, {points, eye: 'unknown'}));
});
