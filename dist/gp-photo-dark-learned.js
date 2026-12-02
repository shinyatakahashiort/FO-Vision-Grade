/** Local supervised appearance model. Outputs are review candidates, never deductions.
 * No source images, case coordinates, or tracing polygons are stored by this module.
 */
import {GP_DARK_LEARNED_MODEL as MODEL} from './gp-dark-learned-model.js?v=27';
export const GP_DARK_MODEL_INFO = Object.freeze({id: MODEL.id, kind: MODEL.kind, trainingGroups: MODEL.trainingGroups,
  // trainingEyes is the historical export field: it counts chart images, not independent eyes.
  trainingEyes: MODEL.trainingEyes, trainingCharts: MODEL.trainingEyes,
  syntheticTrainingCharts: MODEL.syntheticTrainingCharts, independentValidation: false});
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
function boxMean(input, width, height, radius) {
  const r = Math.max(1, Math.round(radius)), side = 2 * r + 1;
  const horizontal = new Float64Array(input.length), result = new Float32Array(input.length);
  for (let y = 0; y < height; y++) {
    const base = y * width; let sum = 0;
    for (let k = -r; k <= r; k++) sum += input[base + clamp(k, 0, width - 1)];
    for (let x = 0; x < width; x++) {
      horizontal[base + x] = sum / side;
      sum += input[base + clamp(x + r + 1, 0, width - 1)] - input[base + clamp(x - r, 0, width - 1)];
    }
  }
  for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let k = -r; k <= r; k++) sum += horizontal[clamp(k, 0, height - 1) * width + x];
    for (let y = 0; y < height; y++) {
      result[y * width + x] = sum / side;
      sum += horizontal[clamp(y + r + 1, 0, height - 1) * width + x] - horizontal[clamp(y - r, 0, height - 1) * width + x];
    }
  }
  return result;
}
function features(prepared, ppd) {
  const {width, height, channels} = prepared, count = width * height;
  const background = channels.map(channel => boxMean(channel, width, height, Math.max(10, Math.round(ppd * 6))));
  const dark = new Float32Array(count), chroma = new Float32Array(count), ratio = new Float32Array(count), neutral = new Float32Array(count);
  const square = new Float32Array(count), present = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const nr = channels[0][i] / Math.max(35, background[0][i]), ng = channels[1][i] / Math.max(35, background[1][i]), nb = channels[2][i] / Math.max(35, background[2][i]);
    const d = clamp(1 - (.299 * nr + .587 * ng + .114 * nb), 0, 1), c = Math.hypot(nr - ng, nb - ng), r = c / Math.max(.06, d);
    dark[i] = d; chroma[i] = c; ratio[i] = clamp(r, 0, 2); neutral[i] = clamp((.6 - r) / .45, 0, 1) * d;
    square[i] = neutral[i] * neutral[i]; present[i] = neutral[i] > .15 ? 1 : 0;
  }
  const output = [dark, chroma, ratio, neutral];
  for (const degrees of [.3, .7, 1.3, 2.3]) {
    const radius = Math.max(1, Math.round(ppd * degrees)), mean = boxMean(neutral, width, height, radius);
    const density = boxMean(present, width, height, radius), variance = boxMean(square, width, height, radius);
    for (let i = 0; i < count; i++) variance[i] = Math.sqrt(Math.max(0, variance[i] - mean[i] * mean[i]));
    output.push(mean, density, variance);
  }
  return output;
}
function morphology(input, width, height, rounds, erode) {
  let current = input;
  for (let round = 0; round < rounds; round++) {
    const next = new Uint8Array(current.length);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const a = x > 0 ? current[i - 1] : 0, b = x + 1 < width ? current[i + 1] : 0;
      const c = y > 0 ? current[i - width] : 0, d = y + 1 < height ? current[i + width] : 0;
      next[i] = erode ? current[i] && a && b && c && d ? 1 : 0 : current[i] || a || b || c || d ? 1 : 0;
    }
    current = next;
  }
  return current;
}
function fillRegion(queue, width, bounds) {
  const {x, y, w, h} = bounds, pw = w + 2, ph = h + 2, image = new Uint8Array(pw * ph), visited = new Uint8Array(image.length), flood = new Int32Array(image.length);
  for (const i of queue) image[(Math.floor(i / width) - y + 1) * pw + i % width - x + 1] = 1;
  let tail = 1; flood[0] = 0; visited[0] = 1;
  for (let head = 0; head < tail; head++) {
    const i = flood[head], xx = i % pw, yy = Math.floor(i / pw);
    for (const n of [xx > 0 ? i - 1 : -1, xx + 1 < pw ? i + 1 : -1, yy > 0 ? i - pw : -1, yy + 1 < ph ? i + pw : -1]) {
      if (n < 0 || visited[n] || image[n]) continue;
      visited[n] = 1; flood[tail++] = n;
    }
  }
  const filled = [];
  for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) if (!visited[(yy + 1) * pw + xx + 1]) filled.push((yy + y) * width + xx + x);
  return filled;
}
function regionMask(binary, width, height, ppd, scale, calibration) {
  const close = Math.max(1, Math.round(ppd * .15)), open = Math.max(1, Math.round(ppd * .5));
  let core = morphology(morphology(binary, width, height, close, false), width, height, close, true);
  core = morphology(morphology(core, width, height, open, true), width, height, open, false);
  const visited = new Uint8Array(core.length), mask = new Uint8Array(core.length), labels = new Uint32Array(core.length), queue = new Int32Array(core.length), components = [];
  for (let start = 0; start < core.length; start++) {
    if (!core[start] || visited[start]) continue;
    queue[0] = start; visited[start] = 1; let tail = 1, minX = width, maxX = 0, minY = height, maxY = 0;
    for (let head = 0; head < tail; head++) {
      const i = queue[head], x = i % width, y = Math.floor(i / width);
      minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      for (const n of [x > 0 ? i - 1 : -1, x + 1 < width ? i + 1 : -1, y > 0 ? i - width : -1, y + 1 < height ? i + width : -1]) {
        if (n < 0 || visited[n] || !core[n]) continue;
        visited[n] = 1; queue[tail++] = n;
      }
    }
    const w = maxX - minX + 1, h = maxY - minY + 1;
    if (tail < ppd * ppd * 3 || Math.min(w, h) < ppd * .8 || Math.max(w, h) > ppd * 50 || tail / (w * h) < .22) continue;
    if (Math.hypot((minX + maxX) / 2 * scale - calibration.center.x, (minY + maxY) / 2 * scale - calibration.center.y) > calibration.pixelsPerDegree * 85) continue;
    const filled = fillRegion(queue.subarray(0, tail), width, {x: minX, y: minY, w, h});
    // Closed printed rings cannot turn into a filled candidate.
    if (filled.length > tail * 1.4) continue;
    const label = components.length + 1;
    for (const i of filled) { mask[i] = 1; labels[i] = label; }
    components.push({id: `dark-${label}`, label, bbox: {x: minX * scale, y: minY * scale, width: w * scale, height: h * scale},
      area: filled.length * scale * scale, confidence: .65, source: MODEL.id});
  }
  return {mask, labels, components};
}
/** prepared channels are straight-alpha RGB, in 0..255. The returned mask shares its grid.
 * The score is a classifier vote, not a calibrated probability or diagnostic confidence.
 */
export function detectGpLearnedScotomas(prepared, calibration) {
  const unavailable = (size = 0) => ({mask: new Uint8Array(size), labels: new Uint32Array(size), components: [], unavailable: true});
  if (!prepared || !calibration) return unavailable();
  const {width, height, channels, scale = 1} = prepared;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 1600 || height > 1600 || width * height < 6400
    || !Number.isFinite(scale) || scale <= 0 || !Array.isArray(channels) || channels.length !== 3
    || channels.some(c => !ArrayBuffer.isView(c) || c.length !== width * height)
    || !Number.isFinite(calibration.pixelsPerDegree) || !Number.isFinite(calibration.center?.x) || !Number.isFinite(calibration.center?.y)) return unavailable();
  const count = width * height, ppd = calibration.pixelsPerDegree / scale;
  if (ppd < 1.5 || ppd > 50) return unavailable(count);
  // Bound sixteen feature planes on mobile devices. Region coordinates remain in
  // the original photo, and the returned mask remains on prepared's pixel grid.
  if (Math.max(width, height) > 1000 && channels?.length === 3 && channels.every(c => c?.length === count)) {
    const factor = Math.max(width, height) / 1000, w = Math.floor(width / factor), h = Math.floor(height / factor);
    const smaller = [0, 1, 2].map(() => new Float32Array(w * h));
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const source = Math.min(height - 1, Math.floor((y + .5) * factor)) * width + Math.min(width - 1, Math.floor((x + .5) * factor));
      for (let c = 0; c < 3; c++) smaller[c][y * w + x] = channels[c][source];
    }
    const result = detectGpLearnedScotomas({width: w, height: h, scale: scale * factor, channels: smaller}, calibration);
    const mask = new Uint8Array(count), labels = new Uint32Array(count);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const source = Math.min(h - 1, Math.floor((y + .5) / factor)) * w + Math.min(w - 1, Math.floor((x + .5) / factor));
      mask[y * width + x] = result.mask[source]; labels[y * width + x] = result.labels[source];
    }
    return {...result, mask, labels, analysisSize: {width: w, height: h}};
  }
  const values = features(prepared, ppd), binary = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    let vote = 0;
    for (const tree of MODEL.trees) {
      let node = tree[0];
      while (node[0] >= 0) node = tree[values[node[0]][i] <= node[1] ? node[2] : node[3]];
      vote += node[4];
    }
    binary[i] = vote / MODEL.trees.length > MODEL.threshold ? 1 : 0;
  }
  return {...regionMask(binary, width, height, ppd, scale, calibration), modelInfo: GP_DARK_MODEL_INFO};
}
