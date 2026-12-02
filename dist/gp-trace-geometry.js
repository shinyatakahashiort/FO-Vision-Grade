import {createGpCalibration, gpDirectionAngles, GP_DIRECTION_LABELS} from './gp-photo-engine.js?v=27';
import {gpScotomaAppliesTo} from './gp-scotoma-depth.js?v=27';
import {validateGpTraceSmoothing, resolveGpTraceContours, GP_TRACE_CURVE_LIMITS} from './gp-trace-curves.js?v=28';
import {roundGpNetAngle} from './gp-angle-rounding.js?v=31';

// Closed polygons are hand-drawn visible regions. They are never manufactured
// from colour predictions, empty drafts, or an unreviewed scotoma layer.
export const GP_TRACE_LIMITS = Object.freeze({
  maxPolygonPoints: GP_TRACE_CURVE_LIMITS.maxPolygonPoints,
  maxPolygonsPerLayer: 16,
  maxScotomas: 32,
  maxTotalPoints: GP_TRACE_CURVE_LIMITS.maxTotalPoints,
  maxImageDimension: 2500,
});

const EPS = 1e-7;
const KINDS = ['central', 'peripheral'];
const NAMES = {central: '赤いⅠ／2', peripheral: '青いⅠ／4', scotomas: '暗点'};
const finite = value => typeof value === 'number' && Number.isFinite(value);
const round4 = value => Math.abs(value) < .00005 ? 0 : Number(value.toFixed(4));
const cross = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
const distanceSquared = (a, b) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;

export function createEmptyGpTraces() {
  return {schemaVersion: 1, revision: 0,
    central: {polygons: [], reviewed: false, absent: false, central10Absent: false},
    peripheral: {polygons: [], reviewed: false, absent: false, central10Absent: false, calculationRegionIndex: null},
    scotomas: {regions: [], reviewed: false, absent: false}};
}

function dimensions(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 32 || height < 32
      || width > GP_TRACE_LIMITS.maxImageDimension || height > GP_TRACE_LIMITS.maxImageDimension) {
    throw new TypeError('トレースする写真の大きさを確認してください。');
  }
}

function onSegment(point, a, b, epsilon = EPS) {
  if (point.x < Math.min(a.x, b.x) - epsilon || point.x > Math.max(a.x, b.x) + epsilon
      || point.y < Math.min(a.y, b.y) - epsilon || point.y > Math.max(a.y, b.y) + epsilon) return false;
  return Math.abs(cross(a, b, point)) <= epsilon * Math.max(1, Math.abs(b.x - a.x), Math.abs(b.y - a.y));
}

function segmentsMeet(a, b, c, d) {
  if (Math.max(a.x, b.x) < Math.min(c.x, d.x) - EPS || Math.max(c.x, d.x) < Math.min(a.x, b.x) - EPS
      || Math.max(a.y, b.y) < Math.min(c.y, d.y) - EPS || Math.max(c.y, d.y) < Math.min(a.y, b.y) - EPS) return false;
  const abC = cross(a, b, c), abD = cross(a, b, d), cdA = cross(c, d, a), cdB = cross(c, d, b);
  if (((abC > EPS && abD < -EPS) || (abC < -EPS && abD > EPS))
      && ((cdA > EPS && cdB < -EPS) || (cdA < -EPS && cdB > EPS))) return true;
  return onSegment(c, a, b) || onSegment(d, a, b) || onSegment(a, c, d) || onSegment(b, c, d);
}

function polygon(input, {width, height, label, count}) {
  if (!Array.isArray(input) || input.length < 4 || input.length > GP_TRACE_LIMITS.maxPolygonPoints) {
    throw new TypeError(`${label}は3点以上で囲み、線を閉じてください。1つの輪郭は${GP_TRACE_LIMITS.maxPolygonPoints - 1}点までです。`);
  }
  count.value += input.length;
  if (count.value > GP_TRACE_LIMITS.maxTotalPoints) throw new TypeError('トレースの点数が多すぎます。輪郭を簡略化してください。');
  const output = [];
  for (const value of input) {
    if (!finite(value?.x) || !finite(value?.y) || value.x < 0 || value.y < 0 || value.x >= width || value.y >= height) {
      throw new TypeError(`${label}の点が写真の外にあるか、座標が正しくありません。`);
    }
    const point = {x: value.x, y: value.y};
    if (!output.length || distanceSquared(output[output.length - 1], point) > EPS * EPS) output.push(point);
  }
  if (output.length < 4 || distanceSquared(output[0], output[output.length - 1]) > EPS * EPS) {
    throw new TypeError(`${label}の線が閉じていません。「輪郭を閉じる」で囲みを確定してください。`);
  }
  output[output.length - 1] = {...output[0]};
  const size = output.length - 1;
  let twiceArea = 0;
  for (let i = 0; i < size; i++) {
    const a = output[i], b = output[(i + 1) % size], c = output[(i + 2) % size];
    twiceArea += a.x * b.y - b.x * a.y;
    // Adjacent edges may share a vertex, but must not double back over a line.
    if (Math.abs(cross(a, b, c)) <= EPS * Math.max(1, Math.abs(b.x - a.x), Math.abs(b.y - a.y))
        && (a.x - b.x) * (c.x - b.x) + (a.y - b.y) * (c.y - b.y) > EPS) {
      throw new TypeError(`${label}の線が折り返して重なっています。輪郭を描き直してください。`);
    }
    for (let j = i + 1; j < size; j++) {
      if (j === i + 1 || (i === 0 && j === size - 1)) continue;
      if (segmentsMeet(a, b, output[j], output[(j + 1) % size])) {
        throw new TypeError(`${label}の線が交差または接触しています。1つの領域を交差のない線で囲んでください。`);
      }
    }
  }
  if (!Number.isFinite(twiceArea) || Math.abs(twiceArea) < 1e-3) throw new TypeError(`${label}で面積を囲めていません。輪郭を描き直してください。`);
  return output;
}

function reviewLayer(layer, entries, name, requireReviewed) {
  if (!layer || typeof layer.reviewed !== 'boolean' || typeof layer.absent !== 'boolean') {
    throw new TypeError(`${name}の確認状態が正しくありません。`);
  }
  if (layer.absent && entries.length) throw new TypeError(`${name}の「なし」と輪郭が同時に指定されています。`);
  if (requireReviewed && !layer.reviewed) throw new TypeError(`${name}のトレースを確認してください。`);
  if ((requireReviewed || layer.reviewed) && !layer.absent && !entries.length) {
    throw new TypeError(`${name}の輪郭を囲むか、「なし」を明示して確認してください。`);
  }
}

/** Validate and clone closed, in-image contours. Unreviewed drafts never imply absence. */
export function validateGpTraces(traceData, {width, height, requireReviewed = true} = {}) {
  dimensions(width, height);
  if (!traceData || traceData.schemaVersion !== 1 || !Number.isSafeInteger(traceData.revision) || traceData.revision < 0) {
    throw new TypeError('トレースの形式または更新番号が正しくありません。');
  }
  const output = createEmptyGpTraces(), count = {value: 0};
  output.revision = traceData.revision;
  for (const kind of KINDS) {
    const layer = traceData[kind];
    if (!Array.isArray(layer?.polygons) || layer.polygons.length > GP_TRACE_LIMITS.maxPolygonsPerLayer) {
      throw new TypeError(`${NAMES[kind]}の領域は${GP_TRACE_LIMITS.maxPolygonsPerLayer}個までです。`);
    }
    reviewLayer(layer, layer.polygons, NAMES[kind], requireReviewed);
    if (layer.central10Absent !== undefined && typeof layer.central10Absent !== 'boolean') throw new TypeError(`${NAMES[kind]}の中心10°以内の所見を確認してください。`);
    output[kind] = {polygons: Array.from(layer.polygons, points => polygon(points, {width, height, label: NAMES[kind], count})),
      reviewed: layer.reviewed, absent: layer.absent, central10Absent: layer.absent || layer.central10Absent === true};
    if (layer.smoothing !== undefined) {
      if (!Array.isArray(layer.smoothing) || layer.smoothing.length !== layer.polygons.length) throw new TypeError(`${NAMES[kind]}の領域ごとのカーブの丸みが一致していません。`);
      output[kind].smoothing = Array.from(layer.smoothing, value => validateGpTraceSmoothing(value));
    }
    if (kind === 'peripheral') {
      const selected = layer.calculationRegionIndex ?? (layer.polygons.length === 1 ? 0 : null);
      if (selected !== null && (!Number.isInteger(selected) || selected < 0 || selected >= layer.polygons.length)) throw new TypeError('Ⅰ／4の計算に使う中心部の視野領域を選んでください。');
      if ((requireReviewed || layer.reviewed) && !layer.absent && selected === null) throw new TypeError('Ⅰ／4に複数の領域があります。計算に使う中心部の1領域を選んでください。周辺の島状視野は合算しません。');
      output[kind].calculationRegionIndex = layer.absent ? null : selected;
    }
  }
  const layer = traceData.scotomas;
  if (!Array.isArray(layer?.regions) || layer.regions.length > GP_TRACE_LIMITS.maxScotomas) {
    throw new TypeError(`暗点の領域は${GP_TRACE_LIMITS.maxScotomas}個までです。`);
  }
  reviewLayer(layer, layer.regions, NAMES.scotomas, requireReviewed);
  output.scotomas = {regions: Array.from(layer.regions, region => {
    const appliesTo = gpScotomaAppliesTo(region);
    return {points: polygon(region.points, {width, height, label: NAMES.scotomas, count}), appliesTo,
      ...(region.depth !== undefined ? {depth: region.depth} : {}),
      ...(region.smoothing !== undefined ? {smoothing: validateGpTraceSmoothing(region.smoothing)} : {})};
  }), reviewed: layer.reviewed, absent: layer.absent};
  const curved = KINDS.some(kind => output[kind].smoothing?.some(value => value > 0))
    || output.scotomas.regions.some(region => region.smoothing > 0);
  if (curved) {
    // Keep the original anchors editable, but reject an invalid displayed curve
    // before it can become a confirmed numerical result or an exported mask.
    const rendered = resolveGpTraceContours(output), sampledCount = {value: 0};
    for (const kind of KINDS) for (const points of rendered[kind].polygons) {
      polygon(points, {width, height, label: `${NAMES[kind]}のカーブ`, count: sampledCount});
    }
    for (const region of rendered.scotomas.regions) polygon(region.points, {width, height, label: '暗点のカーブ', count: sampledCount});
  }
  return output;
}

/** Map source-image pixels to angular chart coordinates: right-positive x, up-positive y. */
export function gpTraceImageToField(calibration, point) {
  const m = calibration?.matrix;
  if (!Array.isArray(m) || m.length !== 8 || m.some(value => !finite(value)) || !finite(point?.x) || !finite(point?.y)) {
    throw new TypeError('30°の位置またはトレース座標が正しくありません。');
  }
  const [a, b, c, d, e, f, g, h] = m;
  // Adjugate inversion avoids assumptions about rotation, scale or perspective.
  const denominator = (d * h - e * g) * point.x + (b * g - a * h) * point.y + a * e - b * d;
  const determinant = a * (e - f * h) - b * (d - f * g) + c * (d * h - e * g);
  if (Math.abs(determinant) < 1e-12 || Math.abs(denominator) < 1e-12) throw new TypeError('写真のゆがみからトレースの角度を計算できません。');
  const x = ((e - f * h) * point.x + (c * h - b) * point.y + b * f - c * e) / denominator;
  const y = ((f * g - d) * point.x + (a - c * g) * point.y + c * d - a * f) / denominator;
  if (!finite(x) || !finite(y) || g * x + h * y + 1 <= .08) throw new TypeError('写真のゆがみからトレースの角度を計算できません。');
  return {x, y};
}

function inPolygon(point, vertices) {
  let inside = false;
  for (let i = 0; i < vertices.length - 1; i++) {
    const a = vertices[i], b = vertices[i + 1];
    if (onSegment(point, a, b)) return true;
    if ((a.y > point.y) !== (b.y > point.y) && point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function mergeIntervals(intervals) {
  const output = [];
  for (const [start, end] of intervals.filter(([a, b]) => b - a > EPS).sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    const previous = output[output.length - 1];
    if (previous && start <= previous[1] + EPS) previous[1] = Math.max(previous[1], end);
    else output.push([start, end]);
  }
  return output;
}

function rayIntervals(vertices, direction, maximum) {
  const u = {x: Math.cos(direction * Math.PI / 180), y: Math.sin(direction * Math.PI / 180)};
  const values = [0, maximum];
  const add = value => {if (value >= -EPS && value <= maximum + EPS) values.push(Math.max(0, Math.min(maximum, value)));};
  for (let i = 0; i < vertices.length - 1; i++) {
    const a = vertices[i], b = vertices[i + 1];
    const alongA = a.x * u.x + a.y * u.y, alongB = b.x * u.x + b.y * u.y;
    const sideA = u.x * a.y - u.y * a.x, sideB = u.x * b.y - u.y * b.x;
    if (Math.abs(sideA) <= EPS) add(alongA);
    if (Math.abs(sideB) <= EPS) add(alongB);
    if ((sideA < -EPS && sideB > EPS) || (sideA > EPS && sideB < -EPS)) {
      add(alongA + (alongB - alongA) * -sideA / (sideB - sideA));
    }
  }
  values.sort((a, b) => a - b);
  const events = values.filter((value, index) => !index || value - values[index - 1] > EPS), output = [];
  for (let i = 0; i < events.length - 1; i++) {
    const start = events[i], end = events[i + 1], middle = (start + end) / 2;
    if (end - start > EPS && inPolygon({x: u.x * middle, y: u.y * middle}, vertices)) output.push([start, end]);
  }
  return mergeIntervals(output);
}

function subtractIntervals(visible, scotomas) {
  const remaining = [], removed = [];
  for (const [start, end] of visible) {
    let cursor = start;
    for (const [darkStart, darkEnd] of scotomas) {
      if (darkEnd <= cursor + EPS) continue;
      if (darkStart >= end - EPS) break;
      const left = Math.max(cursor, darkStart), right = Math.min(end, darkEnd);
      if (right <= left + EPS) continue;
      if (left > cursor + EPS) remaining.push([cursor, left]);
      removed.push([left, right]);cursor = right;
      if (cursor >= end - EPS) break;
    }
    if (cursor < end - EPS) remaining.push([cursor, end]);
  }
  return {remaining: mergeIntervals(remaining), removed: mergeIntervals(removed)};
}

const intervalLength = intervals => intervals.reduce((sum, [start, end]) => sum + end - start, 0);
const formattedIntervals = intervals => intervals.map(([from, to]) => ({from: round4(from), to: round4(to)}));

/** Measure union-of-visible intervals minus the union of explicitly assigned scotomas. */
export function measureGpTraces(traceData, {points, eye = 'right', width, height, maxDegrees = 100} = {}) {
  const traces = resolveGpTraceContours(validateGpTraces(traceData, {width, height, requireReviewed: true}));
  if (!finite(maxDegrees) || maxDegrees <= 0 || maxDegrees > 100) throw new TypeError('計算する角度の上限が正しくありません。');
  const angles = gpDirectionAngles(eye), calibration = createGpCalibration(points);
  for (const point of Object.values(calibration.points)) if (point.x < 0 || point.y < 0 || point.x >= width || point.y >= height) throw new TypeError('30°の位置が写真の外にあります。');
  const toField = input => input.map(point => {
    const result = gpTraceImageToField(calibration, point);
    if (Math.hypot(result.x, result.y) > maxDegrees + 1e-5) throw new TypeError(`トレースが中心から${maxDegrees}°を超えています。30°の目盛りと輪郭の位置を確認してください。`);
    return result;
  });
  // Retain every hand-drawn I/4 region for annotation, but calculate only the
  // explicitly selected central region. A disconnected peripheral island must
  // not silently inflate the GP grading inputs.
  const visiblePolygons = Object.fromEntries(KINDS.map(kind => [kind,
    (kind === 'peripheral' && !traces[kind].absent ? [traces[kind].polygons[traces[kind].calculationRegionIndex]] : traces[kind].polygons).map(toField)]));
  const darkPolygons = traces.scotomas.regions.map(region => ({points: toField(region.points), appliesTo: region.appliesTo}));
  const directions = angles.map((angle, index) => {
    const measurement = {index, label: GP_DIRECTION_LABELS[index], angle};
    for (const kind of KINDS) {
      const visible = mergeIntervals(visiblePolygons[kind].flatMap(vertices => rayIntervals(vertices, angle, maxDegrees)));
      const scotomas = mergeIntervals(darkPolygons.filter(region => region.appliesTo === kind || region.appliesTo === 'both')
        .flatMap(region => rayIntervals(region.points, angle, maxDegrees)));
      const {remaining, removed} = subtractIntervals(visible, scotomas);
      if (traces[kind].central10Absent && remaining.some(([start, end]) => Math.min(end, 10) - Math.max(start, 0) > EPS)) {
        throw new TypeError(`${NAMES[kind]}のトレースに中心10°以内の視野があります。「中心10°以内に視野なし」の所見か輪郭を確認してください。`);
      }
      const outer = round4(visible.length ? visible[visible.length - 1][1] : 0);
      const beforeScotoma = round4(intervalLength(visible)), net = round4(intervalLength(remaining));
      const deduct = round4(Math.max(0, outer - net));
      measurement[kind] = {outer, deduct, net: round4(outer - deduct), roundedNet: roundGpNetAngle(outer, deduct),
        gapDeduction: round4(Math.max(0, outer - beforeScotoma)),
        scotomaDeduction: round4(Math.max(0, beforeScotoma - net)),
        visibleIntervals: formattedIntervals(visible), scotomaIntervals: formattedIntervals(removed), netIntervals: formattedIntervals(remaining),
        source: 'manual-trace'};
    }
    return measurement;
  });
  const totals = Object.fromEntries(KINDS.map(kind => [kind, round4(directions.reduce((sum, direction) => sum + direction[kind].net, 0))]));
  const roundedTotals = Object.fromEntries(KINDS.map(kind => [kind, directions.reduce((sum, direction) => sum + direction[kind].roundedNet, 0)]));
  if (KINDS.some(kind => totals[kind] > 720 + EPS || roundedTotals[kind] > 720)) throw new TypeError('トレースから得た8方向の総和が720°を超えています。目盛りと輪郭を確認してください。');
  const rows = directions.map(direction => Object.fromEntries(KINDS.map(kind => [kind, {outer: direction[kind].outer, deduct: direction[kind].deduct}])));
  return {rows, directions, totals, roundedTotals, traceRevision: traces.revision,
    center10Absent: Object.fromEntries(KINDS.map(kind => [kind, traces[kind].central10Absent])),
    calculationRegionIndex: traces.peripheral.calculationRegionIndex, source: 'manual-trace'};
}
