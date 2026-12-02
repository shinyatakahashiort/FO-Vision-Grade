import test from 'node:test';
import assert from 'node:assert/strict';
import {createGpCalibration, gpPoint} from '../dist/gp-photo-engine.js';
import {detectGpCalibrationRobust} from '../dist/gp-photo-calibration.js';

// Synthetic grids only. Never store a clinical photograph or its coordinates here.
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
function drawing({rotation = 0, perspective = 0, shadow = false, red = true, blue = true, secondRed = false, scotoma = false, bold = true, boldWidth = 3.8, width = 900, height = 900, cx = 450, cy = 450, sx = 5, sy = 5, axis = true, centerSpokes = false, radii = [5, 10, 20, 30, 40, 50, 60, 70], spokeLines = true} = {}) {
  const image = blank(width,height), theta = rotation * Math.PI / 180;
  const project = (x, y) => {
    const denominator = 1 + perspective * x - perspective * .5 * y;
    const px = sx * x / denominator, py = -sy * y / denominator;
    return {x: cx + px * Math.cos(theta) - py * Math.sin(theta), y: cy + px * Math.sin(theta) + py * Math.cos(theta)};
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
  for (const radius of radii) ring(radius, radius === 30 && bold ? boldWidth : 1, [30, 30, 30]);
  if(spokeLines) for (let angle = 0; angle < 360; angle += 15) stroke(image, polar(angle, centerSpokes ? 0 : 5), polar(angle, 75), 1, [30, 30, 30]);
  const redRadius = angle => 14 + 2 * Math.cos(angle * Math.PI / 180) + Math.sin(angle * Math.PI / 180);
  const blueRadius = angle => 43 + 3 * Math.sin(angle * Math.PI / 180);
  if (red) ring(redRadius, 2.5, [180, 28, 42]);
  if (secondRed) ring(24, 2.5, [180, 28, 42]);
  if (blue) ring(blueRadius, 2.5, [25, 50, 160]);
  // Printed axes can cover a coloured crossing; both sides must be sampled.
  if(axis) for (const angle of [0, 90, 180, 270]) stroke(image, polar(angle, 0), polar(angle, 75), 1.2, [30, 30, 30]);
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


const dependencies = {createCalibration: createGpCalibration, gpPoint};
function detect(image, extra = {}) {return detectGpCalibrationRobust(image, {...dependencies, ...extra});}
function accurate(result, points, tolerance = 2) {
  assert.equal(result.status, 'suggested', result.reason);
  assert.ok(result.confidence > 0 && result.confidence <= .8, 'suggestion confidence is bounded');
  for (const name of ['up', 'right', 'down', 'left']) {
    const error = Math.hypot(result.points[name].x - points[name].x, result.points[name].y - points[name].y);
    assert.ok(error < tolerance, `${name}: ${error} px > ${tolerance} px`);
  }
}
function uncertain(result) {
  assert.equal(result.status, 'manual', result.reason);
  assert.equal(result.points, null);
  assert.equal(result.center, null);
  assert.equal(result.confidence, 0);
}

test('robust calibration preserves the main axes and 30 degree marks on a rotated standard grid', () => {
  const {image, points} = drawing({rotation: 7});
  const before = image.data.slice();
  accurate(detect(image), points);
  assert.deepEqual(image.data, before, 'source pixels must remain untouched');
});

test('independent projective sides reproduce ground truth where a symmetric ellipse cannot', () => {
  for (const config of [{rotation: -8, perspective: .0014, shadow: true}, {rotation: 11, perspective: .0025}]) {
    const {image, points} = drawing(config), result = detect(image);
    accurate(result, points);
    const calibration = createGpCalibration(result.points);
    const expected = createGpCalibration(points);
    for (const angle of [0, 45, 90, 135, 180, 225, 270, 315]) {
      const actualPoint = gpPoint(calibration, angle, 60), expectedPoint = gpPoint(expected, angle, 60);
      assert.ok(Math.hypot(actualPoint.x - expectedPoint.x, actualPoint.y - expectedPoint.y) < 3);
    }
  }
});

test('multiple grid cues recover a faintly thick 30 degree circle at 24 degree rotation', () => {
  const {image, points} = drawing({rotation: 24, perspective: .003, boldWidth: 1.5});
  // Lower print contrast without changing its known geometric locations.
  for (let i = 0; i < image.data.length; i += 4) {
    for (let channel = 0; channel < 3; channel++) image.data[i + channel] = 255 - (255 - image.data[i + channel]) * .4;
  }
  accurate(detect(image), points);
});

test('cropped outer rings and unequal horizontal/vertical image scales retain correct calibration', () => {
  const {image, points} = drawing({rotation: -15, perspective: .003, width: 720, height: 660, cx: 245, cy: 350, sx: 5, sy: 4});
  accurate(detect(image), points);
});

test('uneven illumination, perspective and vertical compression are jointly refined', () => {
  const {image, points} = drawing({rotation: 8, perspective: .0035, shadow: true, sx: 5, sy: 3.5, boldWidth: 2});
  accurate(detect(image), points);
});

test('a legacy high-confidence wrong scale supplies only a seed, never an accepted calibration', () => {
  const {image, points} = drawing({rotation: 7});
  const wrong = Object.fromEntries(Object.entries(points).map(([key, value]) => [key, {x: 450 + (value.x - 450) * 2, y: 450 + (value.y - 450) * 2}]));
  const result = detect(image, {legacy: () => ({points: wrong, confidence: .99, status: 'suggested'})});
  accurate(result, points);
});

test('missing central 5 degree circle and a lone circular outline cannot identify 30 degrees', () => {
  for (const radii of [[10, 20, 30, 40, 50, 60, 70], [30]]) {
    uncertain(detect(drawing({radii, red: false, blue: false}).image));
  }
});

test('equally thin circles and absent spoke evidence remain manual', () => {
  uncertain(detect(drawing({bold: false, red: false, blue: false}).image));
  uncertain(detect(drawing({spokeLines: false, red: false, blue: false}).image));
});

test('a missing central cross or indistinguishable 15 degree spokes cannot imply an orientation', () => {
  uncertain(detect(drawing({rotation: 15, axis: false, red: false, blue: false}).image));
  uncertain(detect(drawing({rotation: 7, centerSpokes: true, red: false, blue: false}).image));
});

test('blank and text-like patterns do not invent 30 degree marks', () => {
  const image = blank(500, 500);
  for (let y = 35; y < 480; y += 23) for (let x = 35; x < 470; x += 19) {
    stroke(image, {x, y}, {x, y: y + 10}, 1.5, [40, 40, 40]);
    stroke(image, {x, y}, {x: x + 7, y}, 1.5, [40, 40, 40]);
    stroke(image, {x, y: y + 5}, {x: x + 5, y: y + 5}, 1.5, [40, 40, 40]);
  }
  uncertain(detect(image));
  uncertain(detect(blank()));
  uncertain(detect({width: 100, height: 100, data: new Uint8Array(10)}));
});
