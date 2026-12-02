// One deterministic path is shared by the photo overlay, angular measurement,
// and exported masks. Editable anchors are never replaced by sampled points.
export const GP_TRACE_CURVE_ALGORITHM = 'bounded-bisector-cubic-v1';
export const GP_TRACE_CURVE_TOLERANCE = .125; // source-image pixels
export const GP_TRACE_CURVE_LIMITS = Object.freeze({maxPolygonPoints: 1025, maxTotalPoints: 8192});

const EPS = 1e-9;
const finite = value => typeof value === 'number' && Number.isFinite(value);
const copy = point => ({x: point.x, y: point.y});
const distance = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
const midpoint = (a, b) => ({x: a.x / 2 + b.x / 2, y: a.y / 2 + b.y / 2});
const tooDetailed = () => new TypeError('カーブが細かすぎます。丸みを弱めるか、点を整理してから輪郭を確認してください。');

export function validateGpTraceSmoothing(value) {
  if (!finite(value) || value < 0 || value > 1) throw new TypeError('カーブの丸みは0〜100%で指定してください。');
  return value;
}

function checkPoints(points) {
  if (!Array.isArray(points) || points.length > GP_TRACE_CURVE_LIMITS.maxPolygonPoints) throw tooDetailed();
  const output = [];
  for (const point of points) {
    if (!finite(point?.x) || !finite(point?.y)) throw new TypeError('カーブをつなぐ点の座標が正しくありません。');
    output.push(copy(point));
  }
  return output;
}

function squaredDistanceToSegment(point, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy);
  if (!finite(length)) throw new TypeError('カーブをつなぐ点の座標が正しくありません。');
  if (length <= EPS) return (point.x - a.x) ** 2 + (point.y - a.y) ** 2;
  const ux = dx / length, uy = dy / length;
  const projection = Math.max(0, Math.min(length, (point.x - a.x) * ux + (point.y - a.y) * uy));
  return (point.x - a.x - projection * ux) ** 2 + (point.y - a.y - projection * uy) ** 2;
}

function tangentAt(points, index, closed, smoothing) {
  const size = points.length, current = points[index];
  if (!closed && (index === 0 || index === size - 1)) {
    const a = index === 0 ? current : points[index - 1], b = index === 0 ? points[1] : current;
    return {x: (b.x - a.x) * smoothing / 3, y: (b.y - a.y) * smoothing / 3};
  }
  const previous = points[(index + size - 1) % size], next = points[(index + 1) % size];
  const before = distance(previous, current), after = distance(current, next);
  if (!finite(before) || !finite(after)) throw new TypeError('カーブをつなぐ点の座標が正しくありません。');
  if (before <= EPS || after <= EPS) return {x: 0, y: 0};
  // Equal handles at a join give a continuous tangent. Their length is bounded
  // by one third of BOTH neighbouring chords, so an uneven point spacing cannot
  // create the long handles of an unconstrained cubic interpolation.
  const x = (current.x - previous.x) / before + (next.x - current.x) / after;
  const y = (current.y - previous.y) / before + (next.y - current.y) / after;
  const length = Math.hypot(x, y);
  if (length <= EPS) return {x: 0, y: 0};
  const factor = Math.min(before, after) * smoothing / (3 * length);
  return {x: x * factor, y: y * factor};
}

function flattenCubic(a, b, c, d, output, depth = 0) {
  const toleranceSquared = GP_TRACE_CURVE_TOLERANCE ** 2;
  if (Math.max(squaredDistanceToSegment(b, a, d), squaredDistanceToSegment(c, a, d)) <= toleranceSquared) {
    if (output.length >= GP_TRACE_CURVE_LIMITS.maxPolygonPoints) throw tooDetailed();
    output.push(copy(d)); return;
  }
  if (depth >= 20) throw tooDetailed();
  const ab = midpoint(a, b), bc = midpoint(b, c), cd = midpoint(c, d);
  const abc = midpoint(ab, bc), bcd = midpoint(bc, cd), middle = midpoint(abc, bcd);
  flattenCubic(a, ab, abc, middle, output, depth + 1);
  flattenCubic(middle, bcd, cd, d, output, depth + 1);
}

/**
 * Interpolate every retained anchor. Open drafts retain open endpoints; closed
 * contours include the first point once at the end. Zero smoothing leaves an
 * already-closed legacy polygon numerically unchanged. No output is clipped or
 * silently simplified to fit a point budget: validation must reject an invalid
 * curve and let the user adjust its anchors or roundness.
 */
export function sampleGpTraceContour(points, smoothing = 0, {closed = true} = {}) {
  validateGpTraceSmoothing(smoothing);
  if (typeof closed !== 'boolean') throw new TypeError('カーブの開閉状態が正しくありません。');
  const original = checkPoints(points);
  if (!original.length) return [];
  if (smoothing === 0) {
    if (closed && original.length > 1 && distance(original[0], original.at(-1)) > EPS) {
      if (original.length >= GP_TRACE_CURVE_LIMITS.maxPolygonPoints) throw tooDetailed();
      original.push(copy(original[0]));
    }
    return original;
  }
  const anchors = original.filter((point, index) => !index || distance(point, original[index - 1]) > EPS);
  if (closed && anchors.length > 1 && distance(anchors[0], anchors.at(-1)) <= EPS) anchors.pop();
  if (closed && anchors.length < 3) throw new TypeError('カーブを閉じるには離れた3点以上で囲んでください。');
  if (anchors.length < 2) return anchors;
  if (!closed && anchors.length === 2) return anchors;
  const tangents = anchors.map((_, index) => tangentAt(anchors, index, closed, smoothing));
  const output = [copy(anchors[0])], segments = closed ? anchors.length : anchors.length - 1;
  for (let index = 0; index < segments; index++) {
    const next = (index + 1) % anchors.length, a = anchors[index], d = anchors[next];
    const b = {x: a.x + tangents[index].x, y: a.y + tangents[index].y};
    const c = {x: d.x - tangents[next].x, y: d.y - tangents[next].y};
    if (![b.x, b.y, c.x, c.y].every(finite)) throw new TypeError('カーブをつなぐ点の座標が正しくありません。');
    flattenCubic(a, b, c, d, output);
  }
  if (closed) output[output.length - 1] = copy(output[0]);
  return output;
}

/** Flatten a validated editable document once; the returned document is idempotent. */
export function resolveGpTraceContours(traces) {
  if (!traces || !Array.isArray(traces.central?.polygons) || !Array.isArray(traces.peripheral?.polygons)
      || !Array.isArray(traces.scotomas?.regions)) throw new TypeError('作画の輪郭データが正しくありません。');
  let total = 0;
  const sample = (points, smoothing) => {
    const result = sampleGpTraceContour(points, smoothing);
    total += result.length;
    if (total > GP_TRACE_CURVE_LIMITS.maxTotalPoints) throw tooDetailed();
    return result;
  };
  const layer = value => {
    const {smoothing, ...rest} = value;
    if (smoothing !== undefined && (!Array.isArray(smoothing) || smoothing.length !== value.polygons.length)) {
      throw new TypeError('領域ごとのカーブの丸みが一致していません。');
    }
    return {...rest, polygons: value.polygons.map((points, index) => sample(points, smoothing === undefined ? 0 : validateGpTraceSmoothing(smoothing[index])))};
  };
  return {...traces, central: layer(traces.central), peripheral: layer(traces.peripheral),
    scotomas: {...traces.scotomas, regions: traces.scotomas.regions.map(region => {
      if (!region || typeof region !== 'object') throw new TypeError('暗点の輪郭データが正しくありません。');
      const {smoothing, ...rest} = region;
      return {...rest, points: sample(region.points, smoothing === undefined ? 0 : validateGpTraceSmoothing(smoothing))};
    })}};
}
