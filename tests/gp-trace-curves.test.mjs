import test from 'node:test';
import assert from 'node:assert/strict';
import {GP_TRACE_CURVE_ALGORITHM, GP_TRACE_CURVE_TOLERANCE, sampleGpTraceContour, resolveGpTraceContours} from '../dist/gp-trace-curves.js';
import {createEmptyGpTraces, validateGpTraces, measureGpTraces, GP_TRACE_LIMITS} from '../dist/gp-trace-geometry.js';

const close = pairs => [...pairs.map(([x, y]) => ({x, y})), {x: pairs[0][0], y: pairs[0][1]}];
const near = (a, b, epsilon = 1e-7) => assert.ok(Math.abs(a - b) <= epsilon, `${a} != ${b} ± ${epsilon}`);
const diamond = (radius, x = 200, y = 200) => close([[x, y - radius], [x + radius, y], [x, y + radius], [x - radius, y]]);
function fixture(smoothing) {
  const traces = createEmptyGpTraces();
  traces.central = {...traces.central, polygons: [diamond(60)], reviewed: true};
  traces.peripheral = {...traces.peripheral, polygons: [diamond(120)], reviewed: true, calculationRegionIndex: 0};
  traces.scotomas = {...traces.scotomas, reviewed: true, absent: true};
  if (smoothing !== undefined) {traces.central.smoothing = [smoothing]; traces.peripheral.smoothing = [smoothing];}
  const options = {width: 400, height: 400, points: {up: {x: 200, y: 110}, right: {x: 290, y: 200}, down: {x: 200, y: 290}, left: {x: 110, y: 200}}};
  return {traces, options};
}
function distanceToSegment(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

test('zero or omitted smoothing preserves legacy coordinates and every existing numerical result', () => {
  const f = fixture(), original = structuredClone(f.traces), points = f.traces.central.polygons[0];
  assert.deepEqual(sampleGpTraceContour(points), points);
  assert.notEqual(sampleGpTraceContour(points)[0], points[0]);
  const zero = fixture(0);
  assert.deepEqual(measureGpTraces(zero.traces, zero.options), measureGpTraces(f.traces, f.options));
  assert.deepEqual(resolveGpTraceContours(zero.traces), original);
  assert.deepEqual(f.traces, original);
});

test('a closed smooth path interpolates all anchors and retains a continuous seam', () => {
  const anchors = diamond(60), original = structuredClone(anchors), sampled = sampleGpTraceContour(anchors, .65);
  assert.ok(sampled.length > anchors.length);
  for (const anchor of anchors) assert.ok(sampled.some(p => p.x === anchor.x && p.y === anchor.y), 'every exact anchor survives');
  assert.deepEqual(sampled[0], sampled.at(-1));
  assert.deepEqual(anchors, original);
  const a = sampled.at(-2), b = sampled[0], c = sampled[1];
  const incoming = {x: b.x - a.x, y: b.y - a.y}, outgoing = {x: c.x - b.x, y: c.y - b.y};
  const normalizer = Math.hypot(incoming.x, incoming.y) * Math.hypot(outgoing.x, outgoing.y);
  assert.ok((incoming.x * outgoing.x + incoming.y * outgoing.y) / normalizer > .98, 'closing join has matching tangent direction');
});

test('the displayed sampled path stays within the source-pixel approximation tolerance', () => {
  const amount = .65, points = sampleGpTraceContour(diamond(60), amount);
  const h = Math.SQRT2 * 60 * amount / 3;
  // Independent analytic first-quarter cubic, with known bounded tangent length.
  const controls = [{x: 200, y: 140}, {x: 200 + h, y: 140}, {x: 260, y: 200 - h}, {x: 260, y: 200}];
  for (let n = 0; n <= 256; n++) {
    const t = n / 256, u = 1 - t, weights = [u ** 3, 3 * u * u * t, 3 * u * t * t, t ** 3];
    const p = {x: controls.reduce((sum, q, i) => sum + q.x * weights[i], 0), y: controls.reduce((sum, q, i) => sum + q.y * weights[i], 0)};
    let minimum = Infinity;
    for (let i = 1; i < points.length; i++) minimum = Math.min(minimum, distanceToSegment(p, points[i - 1], points[i]));
    assert.ok(minimum <= GP_TRACE_CURVE_TOLERANCE + 1e-8, `curve-to-polyline error ${minimum}`);
  }
  assert.equal(GP_TRACE_CURVE_ALGORITHM, 'bounded-bisector-cubic-v1');
});

test('open drafting never invents a closing edge and handles two points without a bend', () => {
  const anchors = [{x: 20, y: 20}, {x: 90, y: 80}, {x: 160, y: 20}];
  const output = sampleGpTraceContour(anchors, .65, {closed: false});
  assert.deepEqual(output[0], anchors[0]); assert.deepEqual(output.at(-1), anchors.at(-1));
  assert.ok(output.some(p => p.x === 90 && p.y === 80));
  assert.notDeepEqual(output[0], output.at(-1));
  assert.deepEqual(sampleGpTraceContour(anchors.slice(0, 2), 1, {closed: false}), anchors.slice(0, 2));
  assert.deepEqual(sampleGpTraceContour([], .65, {closed: false}), []);
  assert.deepEqual(sampleGpTraceContour([anchors[0]], .65, {closed: false}), [anchors[0]]);
});

test('validation retains editable anchors, while resolution flattens exactly once', () => {
  const f = fixture(.65), original = structuredClone(f.traces);
  const checked = validateGpTraces(f.traces, f.options);
  assert.equal(checked.central.polygons[0].length, 5); assert.deepEqual(checked.central.smoothing, [.65]);
  const resolved = resolveGpTraceContours(checked);
  assert.ok(resolved.central.polygons[0].length > 5);
  assert.equal(Object.hasOwn(resolved.central, 'smoothing'), false);
  assert.deepEqual(resolveGpTraceContours(resolved), resolved);
  assert.deepEqual(validateGpTraces(resolved, f.options), resolved, 'dense output remains compatible with existing export validation');
  assert.deepEqual(f.traces, original);
});

test('eight-ray calculation uses the same curve as the overlay instead of the straight anchor polygon', () => {
  const amount = .65, f = fixture(amount), result = measureGpTraces(f.traces, f.options);
  const straight = fixture(), legacy = measureGpTraces(straight.traces, straight.options);
  const expectedDiagonal = 20 / Math.SQRT2 + 20 * amount / 4;
  for (const d of result.directions) {
    near(d.central.outer, d.angle % 90 === 0 ? 20 : expectedDiagonal, .0001);
    if (d.angle % 90) assert.ok(d.central.outer > legacy.directions[d.index].central.outer + 3);
  }
  assert.deepEqual(result, measureGpTraces(resolveGpTraceContours(f.traces), f.options));
});

test('curve sampling respects rigid rotations, reflection, and equivalent source scale', () => {
  const anchors = diamond(60), angle = 23 * Math.PI / 180;
  const transform = p => ({x: 200 + (p.x - 200) * Math.cos(angle) - (p.y - 200) * Math.sin(angle), y: 200 + (p.x - 200) * Math.sin(angle) + (p.y - 200) * Math.cos(angle)});
  const sampled = sampleGpTraceContour(anchors, .65), rotated = sampleGpTraceContour(anchors.map(transform), .65);
  assert.equal(sampled.length, rotated.length);
  sampled.map(transform).forEach((p, i) => {near(p.x, rotated[i].x); near(p.y, rotated[i].y);});
  const reflected = sampleGpTraceContour(anchors.map(p => ({x: 400 - p.x, y: p.y})), .65);
  sampled.forEach((p, i) => {near(400 - p.x, reflected[i].x); near(p.y, reflected[i].y);});
  const f = fixture(.65), originalResult = measureGpTraces(f.traces, f.options);
  for (const layer of ['central', 'peripheral']) f.traces[layer].polygons = f.traces[layer].polygons.map(shape => shape.map(p => ({x: p.x * 2, y: p.y * 2})));
  f.options.width = f.options.height = 800; f.options.points = Object.fromEntries(Object.entries(f.options.points).map(([k, p]) => [k, {x: p.x * 2, y: p.y * 2}]));
  assert.deepEqual(measureGpTraces(f.traces, f.options).rows, originalResult.rows);
});

test('scotoma curves retain independent depth and anatomical left/right assignment', () => {
  const f = fixture(.65);
  f.traces.scotomas = {regions: [{points: diamond(12, 230, 200), depth: 'i2-or-more', smoothing: .8}], reviewed: true, absent: false};
  const result = measureGpTraces(f.traces, f.options), checked = validateGpTraces(f.traces, f.options);
  assert.equal(checked.scotomas.regions[0].smoothing, .8);
  assert.equal(result.directions[6].central.scotomaDeduction, 8);
  assert.equal(result.directions[6].peripheral.scotomaDeduction, 0);
  f.traces.scotomas.regions[0].depth = 'i4-or-more';
  const deep = measureGpTraces(f.traces, f.options), left = measureGpTraces(f.traces, {...f.options, eye: 'left'});
  assert.equal(deep.directions[6].peripheral.scotomaDeduction, 8);
  assert.deepEqual(left.directions[2].central, deep.directions[6].central);
  assert.deepEqual(left.directions[2].peripheral, deep.directions[6].peripheral);
});

test('malformed roundness and mismatched region metadata cannot silently become straight lines', () => {
  for (const amount of [NaN, Infinity, -.1, 1.01, null, '0.5', true]) assert.throws(() => sampleGpTraceContour(diamond(60), amount), /丸み/);
  for (const smoothing of [null, .5, [], [.5, .5], Array(1), [undefined]]) {
    const f = fixture(); f.traces.central.smoothing = smoothing;
    assert.throws(() => validateGpTraces(f.traces, f.options), /丸み/);
  }
  const f = fixture(); f.traces.scotomas = {regions: [{points: diamond(12), depth: 'i4-or-more', smoothing: null}], reviewed: true, absent: false};
  assert.throws(() => validateGpTraces(f.traces, f.options), /丸み/);
});

test('duplicates and incomplete input stay finite, while invalid or degenerate geometry is rejected', () => {
  const points = diamond(60); points.splice(2, 0, {...points[1]});
  assert.deepEqual(sampleGpTraceContour(points, .65), sampleGpTraceContour(diamond(60), .65));
  assert.throws(() => sampleGpTraceContour([{x: 1, y: 1}, {x: 1, y: 1}], .65), /3点/);
  for (const value of [NaN, Infinity, '20', undefined]) {
    const bad = diamond(60); bad[2].x = value;
    assert.throws(() => sampleGpTraceContour(bad, .65), /座標/);
  }
  const f = fixture(.65); f.traces.central.polygons = [close([[100, 100], [200, 200], [100, 200], [200, 100]])];
  assert.throws(() => validateGpTraces(f.traces, f.options), /交差|重な|囲め/);
});

test('a curve that crosses a narrow notch or exits the image is rejected, never clipped or straightened', () => {
  const f = fixture(); f.traces.central.polygons = [close([[100, 100], [300, 100], [300, 300], [201, 300], [201, 150], [199, 150], [199, 300], [100, 300]])];
  assert.doesNotThrow(() => validateGpTraces(f.traces, f.options));
  f.traces.central.smoothing = [1];
  assert.throws(() => validateGpTraces(f.traces, f.options), /カーブ.*交差/);
  f.traces.central.polygons = [close([[0, 50], [100, 50], [100, 150], [0, 150]])];
  f.traces.central.smoothing = [0]; assert.doesNotThrow(() => validateGpTraces(f.traces, f.options));
  f.traces.central.smoothing = [.65];
  assert.throws(() => validateGpTraces(f.traces, f.options), /カーブ.*写真の外/);
});

test('sample budgets are enforced without dropping anchors or silently degrading curve accuracy', () => {
  const zigzag = Array.from({length: GP_TRACE_LIMITS.maxPolygonPoints - 1}, (_, i) => ({x: i, y: i % 2 * 100}));
  assert.throws(() => sampleGpTraceContour(zigzag, 1, {closed: false}), /細かすぎ|整理/);
  assert.deepEqual(sampleGpTraceContour(zigzag, 0, {closed: false}), zigzag, 'straight mode does not densify or drop source points');
  const f = fixture(), square = close([[300, 300], [2200, 300], [2200, 2200], [300, 2200]]);
  f.traces.central.polygons = Array.from({length: 16}, () => structuredClone(square));
  f.traces.peripheral.polygons = Array.from({length: 16}, () => structuredClone(square));
  f.traces.central.smoothing = f.traces.central.polygons.map(() => 1);
  f.traces.peripheral.smoothing = f.traces.peripheral.polygons.map(() => 1);
  assert.throws(() => resolveGpTraceContours(f.traces), /細かすぎ|整理/);
});
