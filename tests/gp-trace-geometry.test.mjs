import test from 'node:test';
import assert from 'node:assert/strict';
import {createGpCalibration} from '../dist/gp-photo-engine.js';
import {createEmptyGpTraces, validateGpTraces, measureGpTraces, gpTraceImageToField, GP_TRACE_LIMITS} from '../dist/gp-trace-geometry.js';

// Entirely synthetic contours with known angular geometry. No photograph or
// measurement coordinate from a real person is included in this repository.
function fixture({rotation = 0, perspective = 0} = {}) {
  const width = 1000, height = 1000, theta = rotation * Math.PI / 180;
  const project = (x, y) => {
    const denominator = 1 + perspective * x - perspective * .6 * y;
    const px = 4 * x / denominator, py = -4 * y / denominator;
    return {x: 500 + px * Math.cos(theta) - py * Math.sin(theta), y: 500 + px * Math.sin(theta) + py * Math.cos(theta)};
  };
  const contour = points => {
    const output = points.map(([x, y]) => project(x, y));output.push({...output[0]});return output;
  };
  const circle = (radius, cx = 0, cy = 0, count = 360) => contour(Array.from({length: count}, (_, i) => {
    const angle = i * 2 * Math.PI / count;return [cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)];
  }));
  const rect = (left, bottom, right, top) => contour([[left, bottom], [right, bottom], [right, top], [left, top]]);
  const points = {up: project(0, 30), right: project(30, 0), down: project(0, -30), left: project(-30, 0)};
  const traces = createEmptyGpTraces();traces.revision = 3;
  traces.central = {...traces.central, polygons: [circle(20)], reviewed: true};
  traces.peripheral = {...traces.peripheral, polygons: [circle(40)], reviewed: true, calculationRegionIndex: 0};
  traces.scotomas = {...traces.scotomas, reviewed: true, absent: true};
  return {width, height, project, points, contour, circle, rect, traces};
}
function measure(f, extra = {}) {return measureGpTraces(f.traces, {points: f.points, width: f.width, height: f.height, ...extra});}
const near = (actual, expected, epsilon = .0001) => assert.ok(Math.abs(actual - expected) <= epsilon, `${actual} != ${expected} ± ${epsilon}`);
const atAngle = (result, angle, kind = 'central') => result.directions.find(d => d.angle === angle)[kind];

test('empty unreviewed traces are incomplete; explicit absence is required to produce zero', () => {
  const f = fixture(), empty = createEmptyGpTraces();
  const draft = validateGpTraces(empty, {width: f.width, height: f.height, requireReviewed: false});
  assert.equal(draft.central.absent, false);assert.equal(draft.scotomas.absent, false);
  assert.throws(() => measureGpTraces(empty, f), /確認/);
  for (const kind of ['central', 'peripheral', 'scotomas']) {empty[kind].reviewed = true;empty[kind].absent = true;}
  const result = measureGpTraces(empty, f);
  assert.deepEqual(result.totals, {central: 0, peripheral: 0});
  assert.deepEqual(result.center10Absent, {central: true, peripheral: true});
  assert.ok(result.rows.every(row => row.central.outer === 0 && row.peripheral.deduct === 0));
});

test('closed circles give known eight-direction angles without changing source traces', () => {
  const f = fixture(), original = structuredClone(f.traces), result = measure(f);
  assert.equal(result.traceRevision, 3);assert.deepEqual(result.totals, {central: 160, peripheral: 320});
  for (const row of result.rows) assert.deepEqual(row, {central: {outer: 20, deduct: 0}, peripheral: {outer: 40, deduct: 0}});
  assert.deepEqual(f.traces, original);
  const clone = validateGpTraces(f.traces, f);clone.central.polygons[0][0].x = 0;
  assert.notEqual(f.traces.central.polygons[0][0].x, 0);
});

test('rounded input angles and totals are separate from raw contours and measurements', () => {
  const f = fixture();
  f.traces.central.polygons = [f.circle(33.49)];
  f.traces.peripheral.polygons = [f.circle(33.5)];
  const original = structuredClone(f.traces), result = measure(f);
  for (const d of result.directions) {
    assert.equal(d.central.net, 33.49);
    assert.equal(d.central.roundedNet, 33);
    assert.equal(d.peripheral.net, 33.5);
    assert.equal(d.peripheral.roundedNet, 34);
  }
  assert.deepEqual(result.totals, {central: 267.92, peripheral: 268});
  assert.deepEqual(result.roundedTotals, {central: 264, peripheral: 272});
  assert.deepEqual(result.rows[0], {central: {outer: 33.49, deduct: 0}, peripheral: {outer: 33.5, deduct: 0}});
  assert.deepEqual(f.traces, original);
});

test('rounding follows the completed scotoma subtraction and preserves raw annotation labels', () => {
  const f = fixture();
  f.traces.central.polygons = [f.circle(20.49)];
  f.traces.scotomas = {regions: [{points: f.circle(4.51), appliesTo: 'central'}], reviewed: true, absent: false};
  const result = measure(f);
  for (const d of result.directions) {
    assert.equal(d.central.outer, 20.49);
    assert.equal(d.central.deduct, 4.51);
    assert.equal(d.central.net, 15.98);
    assert.equal(d.central.roundedNet, 16);
    assert.deepEqual(d.central.netIntervals, [{from: 4.51, to: 20.49}]);
  }
  assert.equal(result.totals.central, 127.84);
  assert.equal(result.roundedTotals.central, 128);
});

test('whole-degree rounding never changes the true central-10-degree absence decision', () => {
  const f = fixture();
  f.traces.peripheral.central10Absent = true;
  f.traces.scotomas = {regions: [{points: f.circle(9.9), appliesTo: 'peripheral'}], reviewed: true, absent: false};
  assert.throws(() => measure(f), /トレースに中心10°以内の視野があります/);
  f.traces.scotomas.regions[0].points = f.circle(10.1);
  const result = measure(f);
  assert.equal(result.center10Absent.peripheral, true);
  assert.equal(result.directions[0].peripheral.net, 29.9);
  assert.equal(result.directions[0].peripheral.roundedNet, 30);
});

test('inverse projection and eight-direction measurements retain exact angular values after perspective and rotation', () => {
  const f = fixture({rotation: 17, perspective: .002}), calibration = createGpCalibration(f.points);
  for (const [x, y] of [[0, 0], [30, 0], [-13, 24], [56, -31]]) {
    const mapped = gpTraceImageToField(calibration, f.project(x, y));near(mapped.x, x, 1e-8);near(mapped.y, y, 1e-8);
  }
  for (const direction of measure(f).directions) {near(direction.central.net, 20);near(direction.peripheral.net, 40);}
});

test('a noncircular ellipse is measured at ray intersections rather than an average radius', () => {
  const f = fixture();
  f.traces.central.polygons = [f.contour(Array.from({length: 360}, (_, i) => {
    const a = i * Math.PI / 180, r = 1 / Math.sqrt(Math.cos(a) ** 2 / 28 ** 2 + Math.sin(a) ** 2 / 16 ** 2);
    return [r * Math.cos(a), r * Math.sin(a)];
  }))];
  for (const direction of measure(f).directions) {
    const a = direction.angle * Math.PI / 180;
    near(direction.central.net, 1 / Math.sqrt(Math.cos(a) ** 2 / 28 ** 2 + Math.sin(a) ** 2 / 16 ** 2));
  }
});

test('a central scotoma is removed along all rays, without pretending the outer contour disappeared', () => {
  const f = fixture();f.traces.scotomas = {regions: [{points: f.circle(5), appliesTo: 'both'}], reviewed: true, absent: false};
  const result = measure(f);
  for (const direction of result.directions) {
    assert.equal(direction.central.outer, 20);assert.equal(direction.central.net, 15);assert.equal(direction.peripheral.net, 35);
    assert.equal(direction.central.gapDeduction, 0);assert.equal(direction.central.scotomaDeduction, 5);
    assert.deepEqual(direction.central.netIntervals, [{from: 5, to: 20}]);
  }
  assert.deepEqual(result.center10Absent, {central: false, peripheral: false}, 'do not infer the clinical central-10° finding');
});

test('overlapping scotomas are unioned, clipped to each field and never subtracted twice', () => {
  const f = fixture();f.traces.scotomas = {regions: [
    {points: f.circle(5, 12), appliesTo: 'both'}, {points: f.circle(5, 16), appliesTo: 'both'},
    {points: f.circle(3, 70), appliesTo: 'both'},
  ], reviewed: true, absent: false};
  const result = measure(f), red = atAngle(result, 0), blue = atAngle(result, 0, 'peripheral');
  assert.equal(red.deduct, 13);assert.equal(red.net, 7);assert.deepEqual(red.scotomaIntervals, [{from: 7, to: 20}]);
  assert.equal(blue.deduct, 14);assert.equal(blue.net, 26);assert.deepEqual(blue.scotomaIntervals, [{from: 7, to: 21}]);
  assert.equal(atAngle(result, 180).deduct, 0);
});

test('scotoma assignments and left/right anatomical labels remain independent', () => {
  const f = fixture();f.traces.scotomas = {regions: [
    {points: f.circle(2, 12), appliesTo: 'central'}, {points: f.circle(2, 18), appliesTo: 'peripheral'},
  ], reviewed: true, absent: false};
  const right = measure(f), left = measure(f, {eye: 'left'});
  assert.deepEqual(atAngle(right, 0).scotomaIntervals, [{from: 10, to: 14}]);
  assert.deepEqual(atAngle(right, 0, 'peripheral').scotomaIntervals, [{from: 16, to: 20}]);
  assert.equal(right.directions[6].angle, 0);assert.equal(left.directions[2].angle, 0);
  assert.equal(right.directions[6].label, '外');assert.equal(left.directions[2].label, '内');
  assert.deepEqual(right.directions[6].central, left.directions[2].central);
  assert.throws(() => measure(f, {eye: 'unknown'}), /右眼/);
});

test('nonconvex connected contours preserve unseen radial gaps separately from dark-region deductions', () => {
  const f = fixture();
  f.traces.central.polygons = [f.contour([[-5, -5], [10, -5], [10, 5], [15, 5], [15, -5], [20, -5], [20, 10], [-5, 10]])];
  f.traces.scotomas = {regions: [{points: f.rect(17, -1, 19, 1), appliesTo: 'central'}], reviewed: true, absent: false};
  const red = atAngle(measure(f), 0);
  assert.equal(red.outer, 20);assert.equal(red.net, 13);assert.equal(red.deduct, 7);
  assert.equal(red.gapDeduction, 5);assert.equal(red.scotomaDeduction, 2);
  assert.deepEqual(red.visibleIntervals, [{from: 0, to: 10}, {from: 15, to: 20}]);
  assert.deepEqual(red.netIntervals, [{from: 0, to: 10}, {from: 15, to: 17}, {from: 19, to: 20}]);
});

test('overlapping visible contours do not double count and disconnected I/2 gaps are not counted as visible', () => {
  const f = fixture();f.traces.central.polygons = [f.rect(-4, -4, 10, 4), f.rect(15, -3, 20, 3), f.rect(18, -3, 23, 3)];
  const red = atAngle(measure(f), 0);
  assert.equal(red.outer, 23);assert.equal(red.net, 18);assert.equal(red.deduct, 5);
  assert.deepEqual(red.visibleIntervals, [{from: 0, to: 10}, {from: 15, to: 23}]);
});

test('I/4 islands require a central-region choice and nonselected contours remain annotation-only', () => {
  const f = fixture();f.traces.peripheral.polygons.push(f.circle(3, 70));f.traces.peripheral.calculationRegionIndex = null;
  assert.throws(() => measure(f), /中心部の1領域/);
  f.traces.peripheral.calculationRegionIndex = 0;
  const normalized = validateGpTraces(f.traces, f), result = measure(f);
  assert.equal(normalized.peripheral.polygons.length, 2);assert.equal(result.calculationRegionIndex, 0);
  assert.equal(atAngle(result, 0, 'peripheral').outer, 40);assert.equal(atAngle(result, 0, 'peripheral').net, 40);
  f.traces.peripheral.calculationRegionIndex = 1;
  const selected = measure(f);
  assert.equal(selected.calculationRegionIndex, 1, 'do not replace the human selection based on origin containment');
  assert.equal(atAngle(selected, 0, 'peripheral').net, 6);
});

test('the central-10-degree finding is explicit metadata and never rewrites traced lengths to zero', () => {
  const f = fixture();f.traces.central.central10Absent = true;f.traces.peripheral.central10Absent = true;
  f.traces.scotomas = {regions: [{points: f.circle(12), appliesTo: 'both'}], reviewed: true, absent: false};
  const result = measure(f);
  assert.deepEqual(result.center10Absent, {central: true, peripheral: true});
  assert.deepEqual(result.totals, {central: 64, peripheral: 224});
  f.traces.central.central10Absent = 'yes';assert.throws(() => measure(f), /中心10/);
});

test('positive visible length inside 10 degrees contradicts the explicit absence finding; contact at 10 does not', () => {
  const f = fixture();f.traces.peripheral.central10Absent = true;
  assert.throws(() => measure(f), /トレースに中心10°以内の視野があります/);
  f.traces.scotomas = {regions: [{points: f.circle(10), appliesTo: 'peripheral'}], reviewed: true, absent: false};
  const result = measure(f);
  assert.equal(result.center10Absent.peripheral, true);assert.equal(result.totals.peripheral, 240);
  assert.equal(result.center10Absent.central, false);
});

test('vertex tangency contributes no length while a finite boundary segment is measured once', () => {
  const f = fixture();f.traces.central.polygons = [f.contour([[10, 0], [20, 5], [5, 5]])];
  assert.equal(atAngle(measure(f), 0).net, 0);
  f.traces.central.polygons = [f.rect(10, 0, 20, 5)];
  const red = atAngle(measure(f), 0);assert.equal(red.net, 10);assert.equal(red.deduct, 10);
});

test('unreviewed, contradictory absence and open drafts cannot become measurement labels', () => {
  const f = fixture();f.traces.scotomas.reviewed = false;assert.throws(() => measure(f), /暗点.*確認/);
  f.traces.scotomas.reviewed = true;f.traces.central.absent = true;assert.throws(() => measure(f), /同時/);
  f.traces.central.absent = false;f.traces.central.polygons[0].pop();assert.throws(() => measure(f), /閉じていません/);
  const empty = createEmptyGpTraces();empty.central.reviewed = true;
  assert.throws(() => validateGpTraces(empty, {...f, requireReviewed: false}), /なし/);
});

test('self-crossing, self-touching, doubled-back and degenerate contours are rejected', () => {
  for (const points of [
    [[-5, -5], [5, 5], [-5, 5], [5, -5]],
    [[0, 0], [5, 0], [5, 5], [0, 0], [-5, 5], [-5, 0]],
    [[0, 0], [10, 0], [5, 0], [5, 5], [0, 5]],
    [[0, 0], [5, 0], [10, 0]],
  ]) {
    const f = fixture();f.traces.central.polygons = [f.contour(points)];
    assert.throws(() => measure(f), /交差|重な|囲め/);
  }
});

test('nonfinite, sparse, off-image, invalid assignments and excessive contour sizes are rejected', () => {
  for (const value of [NaN, Infinity, '20', -1, 1000]) {
    const f = fixture();f.traces.central.polygons[0][1].x = value;assert.throws(() => measure(f), /座標|写真の外/);
  }
  const sparse = fixture();delete sparse.traces.central.polygons[0][3];assert.throws(() => measure(sparse), /座標/);
  sparse.traces.central.polygons = Array(1);assert.throws(() => measure(sparse), /3点以上/);
  const sparseDark = fixture();sparseDark.traces.scotomas = {regions: Array(1), reviewed: true, absent: false};assert.throws(() => measure(sparseDark), /視標/);
  const bad = fixture();bad.traces.scotomas = {regions: [{points: bad.circle(5), appliesTo: 'unknown'}], reviewed: true, absent: false};assert.throws(() => measure(bad), /視標/);
  const many = fixture();many.traces.central.polygons = [many.circle(10, 0, 0, GP_TRACE_LIMITS.maxPolygonPoints)];assert.throws(() => measure(many), /点まで/);
  assert.throws(() => validateGpTraces(fixture().traces, {width: 2501, height: 1000}), /大きさ/);
});

test('measurement cannot silently clip above 100 degrees or pass impossible eight-direction totals', () => {
  const f = fixture();f.traces.central.polygons = [f.circle(101)];assert.throws(() => measure(f), /100°/);
  f.traces.central.polygons = [f.circle(95)];assert.throws(() => measure(f), /720°/);
  assert.throws(() => measure(fixture(), {maxDegrees: 101}), /上限/);
});

test('explicit shallow depth subtracts only I/2 while deeper depth subtracts both, independently clipped', () => {
  const f = fixture();
  f.traces.scotomas = {regions: [{points: f.rect(12, -1, 24, 1), depth: 'i2-or-more'}], reviewed: true, absent: false};
  const shallow = measure(f), normalized = validateGpTraces(f.traces, f);
  assert.equal(atAngle(shallow, 0).scotomaDeduction, 8);
  assert.equal(atAngle(shallow, 0, 'peripheral').scotomaDeduction, 0);
  assert.equal(normalized.scotomas.regions[0].appliesTo, 'central');
  assert.equal(normalized.scotomas.regions[0].depth, 'i2-or-more');
  f.traces.scotomas.regions[0].depth = 'i4-or-more';
  const deep = measure(f);
  assert.equal(atAngle(deep, 0).scotomaDeduction, 8);
  assert.equal(atAngle(deep, 0, 'peripheral').scotomaDeduction, 12);
  const left = measure(f, {eye: 'left'});
  assert.deepEqual(left.directions[2].central, deep.directions[6].central);
  assert.deepEqual(left.directions[2].peripheral, deep.directions[6].peripheral);
});

test('overlapping shallow and deep regions union for I/2, while I/4 uses only the deep region', () => {
  const f = fixture();
  f.traces.scotomas = {regions: [
    {points: f.rect(12, -1, 18, 1), depth: 'i2-or-more', appliesTo: 'central'},
    {points: f.rect(16, -1, 24, 1), depth: 'i4-or-more', appliesTo: 'both'},
  ], reviewed: true, absent: false};
  const result = measure(f);
  assert.deepEqual(atAngle(result, 0).scotomaIntervals, [{from: 12, to: 20}]);
  assert.deepEqual(atAngle(result, 0, 'peripheral').scotomaIntervals, [{from: 16, to: 24}]);
  assert.equal(atAngle(result, 0).scotomaDeduction, 8);
  assert.equal(atAngle(result, 0, 'peripheral').scotomaDeduction, 8);
});

test('legacy assignments keep their old calculation without becoming explicit depth observations', () => {
  const f = fixture();
  for (const assignment of ['central', 'peripheral', 'both']) {
    f.traces.scotomas = {regions: [{points: f.rect(12, -1, 16, 1), appliesTo: assignment}], reviewed: true, absent: false};
    const normalized = validateGpTraces(f.traces, f), result = measure(f);
    assert.equal(Object.hasOwn(normalized.scotomas.regions[0], 'depth'), false);
    assert.equal(atAngle(result, 0).scotomaDeduction, assignment === 'peripheral' ? 0 : 4);
    assert.equal(atAngle(result, 0, 'peripheral').scotomaDeduction, assignment === 'central' ? 0 : 4);
  }
});

test('invalid or contradictory depth observations cannot become confirmed measurements', () => {
  for (const assignment of [
    {depth: 'i2-or-more', appliesTo: 'both'}, {depth: 'i4-or-more', appliesTo: 'peripheral'},
    {depth: 'unknown', appliesTo: 'both'}, {depth: null, appliesTo: 'both'},
  ]) {
    const f = fixture();
    f.traces.scotomas = {regions: [{points: f.circle(3), ...assignment}], reviewed: true, absent: false};
    assert.throws(() => measure(f), /深さ/);
  }
});
