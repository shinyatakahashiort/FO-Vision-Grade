import test from 'node:test';
import assert from 'node:assert/strict';
import {detectGpLearnedScotomas, GP_DARK_MODEL_INFO} from '../dist/gp-photo-dark-learned.js';
import {createGpCalibration} from '../dist/gp-photo-engine.js';

// Analytic software cases, not exported clinical images or patient labels.
function fixture({fill = false, shadow = false, rotation = 0} = {}) {
  const width = 600, height = 600, ppd = 4, angle = rotation * Math.PI / 180;
  const channels = [0, 1, 2].map(() => new Float32Array(width * height));
  const truth = new Uint8Array(width * height), tints = shadow ? [1, .96, .88] : [1, 1, 1];
  const project = (x, y) => ({x: 300 + ppd * (x * Math.cos(angle) + y * Math.sin(angle)), y: 300 + ppd * (x * Math.sin(angle) - y * Math.cos(angle))});
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const dx = (x - 300) / ppd, dy = (y - 300) / ppd, fx = dx * Math.cos(angle) + dy * Math.sin(angle), fy = dx * Math.sin(angle) - dy * Math.cos(angle);
    const r = Math.hypot(fx, fy), a = Math.atan2(fy, fx), factor = shadow ? .55 + .35 * x / width : 1;
    let colour = [235, 235, 235];
    if ([5, 10, 20, 30, 40, 50, 60, 70].some(v => Math.abs(r - v) < (v === 30 ? .35 : .12)) || r > 5 && Math.abs(Math.sin(a * 12)) * r / 12 < .1) colour = [30, 30, 30];
    if (Math.abs(r - 14) < .3) colour = [180, 30, 40];
    if (Math.abs(r - 43) < .3) colour = [25, 45, 155];
    if (fill && ((fx - 18) / 3) ** 2 + (fy / 6) ** 2 <= 1) {
      const pencil = 105 + 18 * Math.sin(x * 1.7 + y * .53) + 7 * Math.cos(y * 2.1);
      colour = [pencil, pencil, pencil]; truth[y * width + x] = 1;
    }
    for (let c = 0; c < 3; c++) channels[c][y * width + x] = Math.round(colour[c] * factor * tints[c]);
  }
  return {prepared: {width, height, channels, scale: 1}, truth,
    calibration: createGpCalibration({right: project(30, 0), up: project(0, 30), left: project(-30, 0), down: project(0, -30)})};
}

test('learned dark model does not turn neutral grid or coloured outlines into filled regions', () => {
  for (const shadow of [false, true]) {
    const f = fixture({shadow, rotation: 9});
    const result = detectGpLearnedScotomas(f.prepared, f.calibration);
    assert.equal(result.components.length, 0);
    assert.equal(result.mask.some(Boolean), false);
  }
});

test('textured light pencil fill remains a candidate under rotation and a warm shadow', () => {
  const f = fixture({fill: true, shadow: true, rotation: 9}), original = f.prepared.channels.map(a => a.slice());
  const result = detectGpLearnedScotomas(f.prepared, f.calibration);
  assert.equal(result.components.length, 1);
  assert.equal(result.mask.length, f.truth.length);
  let hit = 0, area = 0;
  for (let i = 0; i < f.truth.length; i++) { if (f.truth[i]) area++; if (f.truth[i] && result.mask[i]) hit++; }
  assert.ok(hit / area > .6, `dark fill coverage ${hit / area}`);
  assert.ok(result.components.every(c => c.source === GP_DARK_MODEL_INFO.id));
  assert.ok(!('deduct' in result), 'candidates must never become automatic deductions');
  assert.deepEqual(f.prepared.channels, original, 'source colour planes remain unchanged');
});

test('unsupported image scale returns unavailable rather than plausible looking candidates', () => {
  const f = fixture();
  const result = detectGpLearnedScotomas(f.prepared, {...f.calibration, pixelsPerDegree: .1});
  assert.equal(result.unavailable, true); assert.equal(result.components.length, 0);
  assert.equal(result.mask.some(Boolean), false);
});

test('model provenance separates fitted examples from independent validation', () => {
  assert.equal(GP_DARK_MODEL_INFO.id, 'gp-dark-v27-1');
  assert.equal(GP_DARK_MODEL_INFO.kind, 'supervised-local-appearance');
  assert.equal(GP_DARK_MODEL_INFO.trainingGroups, 3);
  assert.equal(GP_DARK_MODEL_INFO.trainingEyes, 12);
  assert.equal(GP_DARK_MODEL_INFO.trainingCharts, 12);
  assert.equal(GP_DARK_MODEL_INFO.independentValidation, false);
});


test('invalid dimensions and absent calibration fail closed without allocating an invalid mask', () => {
  const f = fixture();
  for (const prepared of [null, {...f.prepared, width: -80, height: -80}, {...f.prepared, width: Infinity}, {...f.prepared, scale: 0}]) {
    const r = detectGpLearnedScotomas(prepared, f.calibration);
    assert.equal(r.unavailable, true); assert.equal(r.mask.length, 0);
  }
  const r = detectGpLearnedScotomas(f.prepared, null);
  assert.equal(r.unavailable, true); assert.equal(r.mask.length, 0);
});

test('large photos cap feature dimensions while keeping the returned mask and boxes on the original grid', () => {
  const f = fixture({fill: true, shadow: true, rotation: 9});
  const width = 1600, height = 1600, ratio = width / f.prepared.width;
  const channels = [0, 1, 2].map(() => new Float32Array(width * height));
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const source = Math.floor(y / ratio) * f.prepared.width + Math.floor(x / ratio);
    for (let c = 0; c < 3; c++) channels[c][y * width + x] = f.prepared.channels[c][source];
  }
  const points = Object.fromEntries(Object.entries(f.calibration.points).map(([name, p]) => [name, {x: p.x * ratio, y: p.y * ratio}]));
  const r = detectGpLearnedScotomas({width, height, channels, scale: 1}, createGpCalibration(points));
  assert.equal(r.analysisSize.width, 1000); assert.equal(r.analysisSize.height, 1000);
  assert.equal(r.mask.length, width * height); assert.equal(r.components.length, 1);
  const b = r.components[0].bbox;
  assert.ok(b.x > width / 2 && b.x + b.width < width, 'bbox uses original pixels');
  assert.ok(r.mask[Math.round(b.y + b.height / 2) * width + Math.round(b.x + b.width / 2)]);
});
