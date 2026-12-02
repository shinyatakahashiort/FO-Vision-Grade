import test from 'node:test';
import assert from 'node:assert/strict';
import {analyseGpImage} from '../dist/gp-photo-engine.js';

// All traces here are synthetic. Colours, coordinates and values are generated
// analytically; no photograph, identifying metadata or patient labels are used.
function chart({red = [180, 30, 40], blue = [25, 45, 155], shadow = false, rotation = 0, gap = 0, axis = 1.2, secondBlue = false, noise = false} = {}) {
  const width = 760, height = 720, data = new Uint8ClampedArray(width * height * 4).fill(255), image = {width, height, data};
  const t = rotation * Math.PI / 180;
  const project = (x, y) => ({x: 380 + 4.5 * x * Math.cos(t) + 4.5 * y * Math.sin(t), y: 360 + 4.5 * x * Math.sin(t) - 4.5 * y * Math.cos(t)});
  const point = (angle, radius) => project(radius * Math.cos(angle * Math.PI / 180), radius * Math.sin(angle * Math.PI / 180));
  function line(a, b, thickness, colour) {
    const dx = b.x - a.x, dy = b.y - a.y, length = dx * dx + dy * dy, radius = thickness / 2;
    for (let y = Math.max(0, Math.floor(Math.min(a.y, b.y) - radius)); y <= Math.min(height - 1, Math.ceil(Math.max(a.y, b.y) + radius)); y++) {
      for (let x = Math.max(0, Math.floor(Math.min(a.x, b.x) - radius)); x <= Math.min(width - 1, Math.ceil(Math.max(a.x, b.x) + radius)); x++) {
        const fraction = length ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / length)) : 0;
        if (Math.hypot(x - a.x - fraction * dx, y - a.y - fraction * dy) <= radius) data.set([...colour, 255], (y * width + x) * 4);
      }
    }
  }
  const redRadius = angle => 14 + Math.cos(angle * Math.PI / 180), blueRadius = angle => 43 + 2 * Math.sin(angle * Math.PI / 180);
  function ring(radius, thickness, colour, omit = 0) {
    let last = null;
    for (let angle = 0; angle <= 360; angle += .5) {
      const r = typeof radius === 'function' ? radius(angle) : radius;
      if (omit && (angle <= omit || angle >= 360 - omit)) { last = null; continue; }
      const p = point(angle, r); if (last) line(last, p, thickness, colour); last = p;
    }
  }
  for (const r of [5, 10, 20, 30, 40, 50, 60, 70]) ring(r, r === 30 ? 3.2 : 1, [35, 35, 35]);
  for (let angle = 0; angle < 360; angle += 15) line(point(angle, 5), point(angle, 75), 1, [35, 35, 35]);
  if (red) ring(redRadius, 2.7, red);
  if (blue) ring(blueRadius, 2.7, blue, gap);
  if (secondBlue && blue) ring(57, 2.7, blue);
  for (const angle of [0, 90, 180, 270]) line(point(angle, 0), point(angle, 75), axis, [25, 25, 25]);
  // Small neutral glyph-like marks on axes must not become coloured boundaries.
  for (const r of [10, 20, 40, 50, 60]) for (const angle of [0, 90, 180, 270]) {
    const p = point(angle, r); line({x: p.x + 3, y: p.y - 8}, {x: p.x + 3, y: p.y - 2}, 1.5, [30, 30, 30]);
  }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4, factor = shadow ? .48 + .44 * x / width : 1;
    for (let c = 0; c < 3; c++) data[i + c] = data[i + c] * factor * (shadow ? [1, .95, .82][c] : 1) + (noise ? ((x * 13 + y * 7 + c * 5) % 7) - 3 : 0);
  }
  return {image, points: {up: point(90, 30), right: point(0, 30), down: point(270, 30), left: point(180, 30)}, point, redRadius, blueRadius};
}

function verifyValues(result, drawing, kind) {
  const expected = kind === 'central' ? drawing.redRadius : drawing.blueRadius;
  for (const direction of result.directions) {
    assert.equal(direction[kind].status, 'found', `${kind} ${direction.label}: ${JSON.stringify(direction[kind])}`);
    assert.ok(Math.abs(direction[kind].value - expected(direction.angle)) <= .75, `${kind} ${direction.label}: ${direction[kind].value}`);
  }
}

test('faint red and blue ink remain measurable under a warm shadow and rotation', () => {
  const drawing = chart({red: [220, 201, 205], blue: [204, 211, 224], shadow: true, rotation: 8});
  const result = analyseGpImage(drawing.image, {points: drawing.points});
  verifyValues(result, drawing, 'central'); verifyValues(result, drawing, 'peripheral');
  assert.equal(result.colourProfiles.central.source, 'image'); assert.equal(result.colourProfiles.peripheral.source, 'image');
});

test('a violet-blue pen is estimated from the photograph instead of requiring a fixed RGB difference', () => {
  const drawing = chart({red: [185, 38, 35], blue: [153, 104, 163], shadow: true});
  const result = analyseGpImage(drawing.image, {points: drawing.points});
  verifyValues(result, drawing, 'central'); verifyValues(result, drawing, 'peripheral');
});

test('an explicit pen-colour tap can identify an atypical hue without retaining source pixels', () => {
  const drawing = chart({blue: [35, 145, 158], shadow: true});
  const sample = drawing.point(25, drawing.blueRadius(25));
  const result = analyseGpImage(drawing.image, {points: drawing.points, colourSamples: {peripheral: [sample]}});
  assert.equal(result.colourProfiles.peripheral.source, 'sample'); assert.equal(result.colourProfiles.peripheral.samplesUsed, 1);
  verifyValues(result, drawing, 'peripheral');
  assert.ok(!JSON.stringify(result.colourProfiles).includes('pixels'));
});

test('neutral grid, glyphs, illumination and small colour noise do not produce coloured boundaries', () => {
  const drawing = chart({red: null, blue: null, shadow: true, noise: true}), result = analyseGpImage(drawing.image, {points: drawing.points});
  for (const direction of result.directions) for (const kind of ['central', 'peripheral']) assert.equal(direction[kind].value, null);
});

test('long missing arcs stay unmeasured and are not filled into the observed contour overlay', () => {
  const drawing = chart({gap: 12}), result = analyseGpImage(drawing.image, {points: drawing.points});
  assert.equal(result.directions.find(d => d.angle === 0).peripheral.value, null);
  const signed = angle => ((angle + 540) % 360) - 180;
  assert.ok(result.traces.peripheral.every(p => Math.abs(signed(p.angle)) >= 10));
  assert.ok(result.traces.peripheral.length > 200);
  assert.ok(result.traces.peripheral.every(p => p.supported && Number.isFinite(p.x) && Number.isFinite(p.y)));
});

test('a short printed-axis occlusion can use observed ink immediately on both sides', () => {
  const drawing = chart({axis: 7}), result = analyseGpImage(drawing.image, {points: drawing.points});
  const outside = result.directions.find(d => d.angle === 0).peripheral;
  assert.equal(outside.status, 'found'); assert.ok(Math.abs(outside.value - drawing.blueRadius(0)) <= .6);
});

test('two blue contours remain ambiguous even when one is more peripheral', () => {
  const drawing = chart({secondBlue: true}), result = analyseGpImage(drawing.image, {points: drawing.points});
  for (const direction of result.directions) {
    assert.equal(direction.peripheral.status, 'ambiguous'); assert.equal(direction.peripheral.value, null);
    assert.ok(direction.peripheral.candidates.length >= 2);
  }
});

test('black, invalid and off-image colour taps are ignored instead of changing the colour mapping', () => {
  const drawing = chart();
  const result = analyseGpImage(drawing.image, {points: drawing.points, colourSamples: {
    central: [{x: -10, y: -10}, {rgb: [NaN, 20, 30]}, {rgb: [20, 20, 20]}], peripheral: [{x: 380, y: 360}]
  }});
  assert.notEqual(result.colourProfiles.central.source, 'sample'); assert.notEqual(result.colourProfiles.peripheral.source, 'sample');
  verifyValues(result, drawing, 'central'); verifyValues(result, drawing, 'peripheral');
  assert.ok(result.warnings.some(warning => warning.includes('指定位置')));
});
