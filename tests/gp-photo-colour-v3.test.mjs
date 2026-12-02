import test from 'node:test';
import assert from 'node:assert/strict';
import {analyseGpImage} from '../dist/gp-photo-engine.js';

// All traces here are synthetic. Colours, coordinates and values are generated
// analytically; no photograph, identifying metadata or patient labels are used.
function chart({red = [180, 30, 40], blue = [25, 45, 155], shadow = false, rotation = 0, gap = 0, axis = 1.2, secondBlue = false, noise = false, fringe = false, whiteCut = false} = {}) {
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
  if (fringe) line(point(0, 42.5), point(0, 51), 2.3, [90, 110, 170]);
  // Small neutral glyph-like marks on axes must not become coloured boundaries.
  for (const r of [10, 20, 40, 50, 60]) for (const angle of [0, 90, 180, 270]) {
    const p = point(angle, r); line({x: p.x + 3, y: p.y - 8}, {x: p.x + 3, y: p.y - 2}, 1.5, [30, 30, 30]);
  }
  if (whiteCut) {
    const center = point(0, 43);
    for (let y = Math.floor(center.y - 2); y <= Math.ceil(center.y + 2); y++) for (let x = Math.floor(center.x - 15); x <= Math.ceil(center.x + 15); x++) data.set([255,255,255,255], (y * width + x) * 4);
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


test('bounded observation recovers actual contour when a radial colour fringe merges with it', () => {
 const drawing = chart({fringe:true});
 const current=analyseGpImage(drawing.image,{points:drawing.points}).directions.find(d=>d.angle===0).peripheral;
 assert.equal(current.status,'found');
 assert.equal(current.source,'contour-supported-observation');
 assert.ok(Math.abs(current.value-43)<=.7);
});

test('a small truly white gap is not reconstructed from the neighbouring contour', () => {
 const drawing = chart({whiteCut:true}), current=analyseGpImage(drawing.image,{points:drawing.points});
 assert.equal(current.directions.find(d=>d.angle===0).peripheral.value,null);
});
test('a merged inner contour plus an outer contour stays ambiguous', () => {
 const drawing = chart({fringe:true,secondBlue:true});
 const current=analyseGpImage(drawing.image,{points:drawing.points}).directions.find(d=>d.angle===0).peripheral;
 assert.equal(current.status,'ambiguous');assert.equal(current.value,null);
 assert.ok(current.candidates.some(p=>Math.abs(p.value-43)<=.7));
 assert.ok(current.candidates.some(p=>Math.abs(p.value-57)<=.7));
});
