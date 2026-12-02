// Deterministic, browser-local measurement suggestions for colour Goldmann charts.
// Colour/geometry scores and supervised dark-region votes are not diagnostic
// confidence estimates. All measurements still require human confirmation.
// No source photograph or measured patient value is bundled with this module.
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const radians = angle => angle * Math.PI / 180;
const roundAngle = value => Math.round(value * 10) / 10;
import {detectGpCalibrationRobust} from './gp-photo-calibration.js?v=22';
import {detectGpLearnedScotomas, GP_DARK_MODEL_INFO} from './gp-photo-dark-learned.js?v=27';

export const GP_PHOTO_DETECTOR_VERSION = 'gp-photo-v27';
export const GP_PHOTO_MODEL_INFO = GP_DARK_MODEL_INFO;

export const GP_DIRECTION_LABELS = ['上', '内上', '内', '内下', '下', '外下', '外', '外上'];

export function gpDirectionAngles(eye = 'right') {
  if (eye !== 'right' && eye !== 'left') throw new Error('右眼または左眼を選択してください。');
  return eye === 'right' ? [90, 135, 180, 225, 270, 315, 0, 45] : [90, 45, 0, 315, 270, 225, 180, 135];
}

function solve(matrix, values) {
  const rows = matrix.map((row, i) => [...row, values[i]]), n = values.length;
  for (let c = 0; c < n; c++) {
    let pivot = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(rows[r][c]) > Math.abs(rows[pivot][c])) pivot = r;
    if (Math.abs(rows[pivot][c]) < 1e-10) throw new Error('校正点の配置から角度を計算できません。');
    [rows[c], rows[pivot]] = [rows[pivot], rows[c]];
    const divisor = rows[c][c];
    for (let k = c; k <= n; k++) rows[c][k] /= divisor;
    for (let r = 0; r < n; r++) if (r !== c) {
      const factor = rows[r][c];
      for (let k = c; k <= n; k++) rows[r][k] -= factor * rows[c][k];
    }
  }
  return rows.map(row => row[n]);
}

function mapPoint(matrix, x, y) {
  const denominator = matrix[6] * x + matrix[7] * y + 1;
  if (!Number.isFinite(denominator) || denominator <= .08) return null;
  return {x: (matrix[0] * x + matrix[1] * y + matrix[2]) / denominator,
    y: (matrix[3] * x + matrix[4] * y + matrix[5]) / denominator};
}

/** Four image points at the cardinal intersections of the printed 30° ring. */
export function createGpCalibration(points) {
  const names = ['right', 'up', 'left', 'down'];
  if (!points || names.some(name => !Number.isFinite(points[name]?.x) || !Number.isFinite(points[name]?.y))) {
    throw new Error('30°の上・右・下・左の4点を指定してください。');
  }
  const polygon = ['up', 'right', 'down', 'left'].map(name => points[name]);
  const turns = polygon.map((p, i) => {
    const q = polygon[(i + 1) % 4], r = polygon[(i + 2) % 4];
    if (Math.hypot(p.x - q.x, p.y - q.y) < 12) throw new Error('校正点が近すぎます。30°の円に合わせてください。');
    return (q.x - p.x) * (r.y - q.y) - (q.y - p.y) * (r.x - q.x);
  });
  if (turns.some(turn => turn <= 30)) throw new Error('校正点が交差しています。上・右・下・左の順に合わせてください。');
  const source = [[30, 0], [0, 30], [-30, 0], [0, -30]], matrix = [], values = [];
  names.forEach((name, i) => {
    const [x, y] = source[i], p = points[name];
    matrix.push([x, y, 1, 0, 0, 0, -p.x * x, -p.x * y]); values.push(p.x);
    matrix.push([0, 0, 0, x, y, 1, -p.y * x, -p.y * y]); values.push(p.y);
  });
  const coefficients = solve(matrix, values), center = mapPoint(coefficients, 0, 0);
  const radii = names.map(name => Math.hypot(points[name].x - center.x, points[name].y - center.y));
  if (Math.min(...radii) < 8 || Math.max(...radii) / Math.min(...radii) > 3) {
    throw new Error('写真の傾き、または30°の位置を確認してください。');
  }
  for (const angle of gpDirectionAngles()) {
    if (!mapPoint(coefficients, 100 * Math.cos(radians(angle)), 100 * Math.sin(radians(angle)))) {
      throw new Error('透視のゆがみが大きすぎます。正面に近い写真でやり直してください。');
    }
  }
  return {points: Object.fromEntries(names.map(name => [name, {...points[name]}])), matrix: coefficients,
    center, pixelsPerDegree: radii.reduce((sum, r) => sum + r, 0) / 120};
}

export function gpPoint(calibration, angle, radius) {
  if (!calibration?.matrix || !Number.isFinite(angle) || !Number.isFinite(radius)) return null;
  return mapPoint(calibration.matrix, radius * Math.cos(radians(angle)), radius * Math.sin(radians(angle)));
}

function validImage(image) {
  return image && Number.isInteger(image.width) && Number.isInteger(image.height) && image.width >= 80 && image.height >= 80
    && image.data?.length >= image.width * image.height * 4;
}

function meanBox(input, width, height, radius) {
  const stride = width + 1, integral = new Float64Array(stride * (height + 1));
  for (let y = 0; y < height; y++) {
    let sum = 0;
    for (let x = 0; x < width; x++) { sum += input[y * width + x]; integral[(y + 1) * stride + x + 1] = integral[y * stride + x + 1] + sum; }
  }
  const output = new Float32Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const x0 = Math.max(0, x - radius), x1 = Math.min(width, x + radius + 1), y0 = Math.max(0, y - radius), y1 = Math.min(height, y + radius + 1);
    output[y * width + x] = (integral[y1 * stride + x1] - integral[y0 * stride + x1] - integral[y1 * stride + x0] + integral[y0 * stride + x0]) / ((x1 - x0) * (y1 - y0));
  }
  return output;
}

function prepare(image, longest = 1600, colourSamples = {}) {
  const scale = Math.max(1, Math.max(image.width, image.height) / longest);
  const width = Math.floor(image.width / scale), height = Math.floor(image.height / scale), channels = [0, 1, 2].map(() => new Float32Array(width * height));
  const gray = new Float32Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const sx = Math.min(image.width - 1, Math.floor((x + .5) * scale)), sy = Math.min(image.height - 1, Math.floor((y + .5) * scale));
    const i = (sy * image.width + sx) * 4, j = y * width + x, alpha = image.data[i + 3] / 255;
    for (let c = 0; c < 3; c++) channels[c][j] = 255 + (image.data[i + c] - 255) * alpha;
    gray[j] = .299 * channels[0][j] + .587 * channels[1][j] + .114 * channels[2][j];
  }
  const radius = Math.max(10, Math.round(Math.min(width, height) * .018));
  const background = channels.map(channel => meanBox(channel, width, height, radius));
  const ink = new Float32Array(width * height), black = new Uint8Array(width * height);
  for (let i = 0; i < gray.length; i++) {
    const paper = .299 * Math.max(35, background[0][i]) + .587 * Math.max(35, background[1][i]) + .114 * Math.max(35, background[2][i]);
    ink[i] = clamp((paper - gray[i] - 16) / 60, 0, 1);
    black[i] = gray[i] < 82 && (gray[i] < paper * .62 || gray[i] < 38) ? 1 : 0;
  }
  const colour = adaptiveColours({width, height, scale, gray, channels, background}, colourSamples);
  return {width, height, scale, gray, channels, ...colour, ink, black};
}

const hueDistance = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

function pixelColour(prepared, index, rgb) {
  const {channels, background} = prepared;
  const br = Math.max(35, background[0][index]), bg = Math.max(35, background[1][index]), bb = Math.max(35, background[2][index]);
  const r = rgb?.[0] ?? channels[0][index], g = rgb?.[1] ?? channels[1][index], b = rgb?.[2] ?? channels[2][index];
  const nr = r / br, ng = g / bg, nb = b / bb, u = nr - ng, v = nb - ng;
  const chroma = Math.hypot(u, v), darkness = Math.max(0, 1 - (.299 * nr + .587 * ng + .114 * nb));
  const ratio = chroma / Math.max(.06, darkness), contrast = .299 * (br - r) + .587 * (bg - g) + .114 * (bb - b);
  return {hue: Math.atan2(v, u) * 180 / Math.PI, chroma, darkness, ratio, contrast};
}

function sampleHue(prepared, samples) {
  const accepted = [];
  for (const sample of Array.isArray(samples) ? samples.slice(0, 8) : []) {
    const x = Number.isFinite(sample?.x) ? Math.round(sample.x / prepared.scale) : Math.floor(prepared.width / 2);
    const y = Number.isFinite(sample?.y) ? Math.round(sample.y / prepared.scale) : Math.floor(prepared.height / 2);
    if (x < 0 || y < 0 || x >= prepared.width || y >= prepared.height) continue;
    const rgb = Array.isArray(sample?.rgb) && sample.rgb.length >= 3 ? sample.rgb.slice(0, 3)
      : ['r', 'g', 'b'].every(key => Number.isFinite(sample?.[key])) ? [sample.r, sample.g, sample.b] : null;
    if (rgb && rgb.some(value => !Number.isFinite(value) || value < 0 || value > 255)) continue;
    let best = null;
    for (let dy = rgb ? 0 : -3; dy <= (rgb ? 0 : 3); dy++) for (let dx = rgb ? 0 : -3; dx <= (rgb ? 0 : 3); dx++) {
      if (x + dx < 0 || y + dy < 0 || x + dx >= prepared.width || y + dy >= prepared.height) continue;
      const feature = pixelColour(prepared, (y + dy) * prepared.width + x + dx, rgb);
      if (feature.chroma < .02 || feature.contrast < 3 || feature.ratio < .075) continue;
      const score = feature.chroma * Math.min(1, feature.ratio / .2) / (1 + .07 * (dx * dx + dy * dy));
      if (!best || score > best.score) best = {...feature, score};
    }
    if (best) accepted.push(best);
  }
  if (!accepted.length) return null;
  const x = accepted.reduce((sum, f) => sum + Math.cos(radians(f.hue)), 0), y = accepted.reduce((sum, f) => sum + Math.sin(radians(f.hue)), 0);
  if (Math.hypot(x, y) / accepted.length < .8) return null;
  return {hue: Math.atan2(y, x) * 180 / Math.PI, width: 34, source: 'sample', samplesUsed: accepted.length};
}

function automaticHue(histogram, kind) {
  const valid = hue => kind === 'red' ? hue >= -70 && hue <= 43 : hue >= 43 && hue <= 165;
  let best = -1, score = 0;
  for (let i = 0; i < histogram.length; i++) {
    const hue = i * 5 - 180;
    if (!valid(hue)) continue;
    let sum = 0; for (let k = -3; k <= 3; k++) sum += histogram[(i + k + histogram.length) % histogram.length] * (4 - Math.abs(k));
    if (sum > score) { score = sum; best = i; }
  }
  if (best < 0 || score < 5) return {hue: kind === 'red' ? -10 : 112, width: 48, source: 'default', samplesUsed: 0};
  let sx = 0, sy = 0, mass = 0;
  for (let i = 0; i < histogram.length; i++) {
    const hue = i * 5 - 180;
    if (!valid(hue) || hueDistance(hue, best * 5 - 180) > 28) continue;
    sx += Math.cos(radians(hue)) * histogram[i]; sy += Math.sin(radians(hue)) * histogram[i]; mass += histogram[i];
  }
  return {hue: Math.atan2(sy, sx) * 180 / Math.PI, width: 38, source: 'image', samplesUsed: 0, support: Math.round(mass)};
}

function adaptiveColours(prepared, colourSamples) {
  const count = prepared.width * prepared.height, histogram = new Float64Array(72);
  // Paper colour is removed locally before estimating the pen hues. This is
  // per-photo adaptation, not training, and does not retain or transmit pixels.
  for (let i = 0; i < count; i += 2) {
    const f = pixelColour(prepared, i);
    if (f.chroma < .022 || f.contrast < 4 || f.ratio < .09 || f.darkness < .025) continue;
    const bin = clamp(Math.round((f.hue + 180) / 5), 0, 71);
    histogram[bin] += Math.min(.3, f.chroma) * Math.min(1, f.ratio / .2);
  }
  const central = sampleHue(prepared, colourSamples?.central) || automaticHue(histogram, 'red');
  const peripheral = sampleHue(prepared, colourSamples?.peripheral) || automaticHue(histogram, 'blue');
  const masks = {red: new Float32Array(count), blue: new Float32Array(count)};
  const overlapping = hueDistance(central.hue, peripheral.hue) < 32;
  for (let i = 0; i < count; i++) {
    const f = pixelColour(prepared, i);
    // Nearly neutral black grid lines stay excluded even when they are dark.
    if (f.contrast < 3 || f.chroma < .016 || f.ratio < .045 || f.darkness < .018) continue;
    const strength = clamp((f.chroma - .012) / .06, 0, 1) * (.35 + .65 * clamp(f.darkness / .18, 0, 1));
    const distances = [hueDistance(f.hue, central.hue), hueDistance(f.hue, peripheral.hue)];
    [central, peripheral].forEach((profile, k) => {
      const distance = distances[k], other = distances[1 - k];
      if (distance > profile.width || (!overlapping && distance > other + 5)) return;
      const colourRatio = profile.source !== 'default' && distance < 18 ? clamp((f.ratio - .025) / .08, 0, 1) : clamp((f.ratio - .055) / .18, 0, 1);
      masks[k ? 'blue' : 'red'][i] = strength * colourRatio * Math.max(.2, 1 - (distance / profile.width) ** 2);
    });
  }
  return {...masks, colourProfiles: {central, peripheral}, colourOverlap: overlapping};
}

function at(array, width, height, x, y) {
  if (x < 0 || y < 0 || x > width - 1 || y > height - 1) return 0;
  const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(width - 1, x0 + 1), y1 = Math.min(height - 1, y0 + 1), fx = x - x0, fy = y - y0;
  return array[y0 * width + x0] * (1 - fx) * (1 - fy) + array[y0 * width + x1] * fx * (1 - fy)
    + array[y1 * width + x0] * (1 - fx) * fy + array[y1 * width + x1] * fx * fy;
}

function axisCandidates(prepared, family) {
  const {width, height, ink} = prepared, pixels = [], diagonal = Math.ceil(Math.hypot(width, height)), length = 2 * diagonal + 3, peaks = [];
  for (let y = 2; y < height - 2; y++) for (let x = 2; x < width - 2; x++) if (ink[y * width + x] > .6) pixels.push([x - width / 2, y - height / 2]);
  for (let offset = -18; offset <= 18; offset += .75) {
    const angle = (family === 'horizontal' ? 0 : 90) + offset, d = {x: Math.cos(radians(angle)), y: Math.sin(radians(angle))};
    const n = {x: -d.y, y: d.x}, votes = new Uint32Array(length);
    for (const [x, y] of pixels) votes[Math.round(x * n.x + y * n.y) + diagonal]++;
    const sum = new Float32Array(length);
    for (let i = 1; i < length - 1; i++) sum[i] = (votes[i - 1] + votes[i] + votes[i + 1]) / (1 + Math.abs(offset) * .018);
    for (let k = 0; k < 3; k++) {
      let best = 0; for (let i = 1; i < length; i++) if (sum[i] > sum[best]) best = i;
      if (sum[best] < Math.min(width, height) * .25) break;
      peaks.push({d, n, rho: best - diagonal, score: sum[best], angle});
      sum.fill(0, Math.max(0, best - 6), Math.min(length, best + 7));
    }
  }
  peaks.sort((a, b) => b.score - a.score);
  const selected = [];
  for (const peak of peaks) {
    if (selected.some(other => Math.abs(peak.angle - other.angle) < 3 && Math.abs(peak.rho - other.rho) < 8)) continue;
    selected.push(peak); if (selected.length >= 7) break;
  }
  return selected.map(line => {
    let refined = line, bestSupport = -1;
    // Long, continuous axis ink outranks a row of closely spaced number glyphs.
    for (let angle = line.angle - .6; angle <= line.angle + .61; angle += .2) for (let rho = line.rho - 10; rho <= line.rho + 10; rho += .5) {
      const d = {x: Math.cos(radians(angle)), y: Math.sin(radians(angle))}, n = {x: -d.y, y: d.x};
      let support = 0, count = 0;
      for (let t = -diagonal / 2; t <= diagonal / 2; t += 2) {
        const x = width / 2 + rho * n.x + t * d.x, y = height / 2 + rho * n.y + t * d.y;
        if (x < 2 || y < 2 || x >= width - 2 || y >= height - 2) continue;
        support += Math.max(at(ink, width, height, x, y), at(ink, width, height, x + n.x * .6, y + n.y * .6), at(ink, width, height, x - n.x * .6, y - n.y * .6)); count++;
      }
      support /= Math.max(1, count);
      if (support > bestSupport) { bestSupport = support; refined = {...line, angle, d, n, rho, continuity: support}; }
    }
    return refined;
  });
}

function circleScore(prepared, center, h, v, rx, ry) {
  const {ink, width, height} = prepared;
  let sum = 0, coverage = 0;
  for (let angle = 7.5; angle < 360; angle += 15) {
    const cos = Math.cos(radians(angle)), sin = Math.sin(radians(angle));
    let value = 0;
    for (let delta = -1; delta <= 1; delta++) {
      const x = center.x + (rx + delta) * cos * h.x - (ry + delta) * sin * v.x;
      const y = center.y + (rx + delta) * cos * h.y - (ry + delta) * sin * v.y;
      value += at(ink, width, height, x, y) / 3;
    }
    sum += value; if (value > .23) coverage++;
  }
  return {score: sum / 24, coverage: coverage / 24};
}

function crossScore(prepared, center, h, v, radius) {
  // The 0°/90° axes continue through the central 5° circle; the other
  // 15° spokes usually stop at it. This prevents a 15° rotation ambiguity.
  const {ink, width, height} = prepared;
  let sum = 0, count = 0;
  for (const direction of [h, v]) for (const side of [-1, 1]) for (const fraction of [.25, .45, .65, .8]) {
    let peak = 0;
    for (const offset of [-1.2, -.6, 0, .6, 1.2]) peak = Math.max(peak, at(ink, width, height,
      center.x + direction.x * radius * fraction * side - direction.y * offset,
      center.y + direction.y * radius * fraction * side + direction.x * offset));
    sum += peak; count++;
  }
  return sum / count;
}

/** Proposes the bold 30° ring. Always keep the four suggested marks editable. */
function detectGpCalibrationLegacy(image) {
  const fail = reason => ({points: null, center: null, confidence: 0, status: 'manual', reason});
  if (!validImage(image)) return fail('画像が小さいか、読み込めませんでした。');
  const p = prepare(image, 1000), horizontal = axisCandidates(p, 'horizontal'), vertical = axisCandidates(p, 'vertical');
  let best = null;
  for (const h of horizontal.slice(0, 5)) for (const v of vertical.slice(0, 5)) {
    const determinant = h.n.x * v.n.y - h.n.y * v.n.x;
    if (Math.abs(determinant) < .8 || Math.abs(v.angle - h.angle - 90) > 18) continue;
    const center = {x: (h.rho * v.n.y - h.n.y * v.rho) / determinant + p.width / 2,
      y: (h.n.x * v.rho - h.rho * v.n.x) / determinant + p.height / 2};
    if (center.x < p.width * .18 || center.x > p.width * .82 || center.y < p.height * .18 || center.y > p.height * .82) continue;
    const base = Math.min(p.width, p.height);
    for (let ratio = .8; ratio <= 1.21; ratio += .05) for (let rx = base * .09; rx <= base * .38; rx += 2) {
      const ry = rx * ratio, score = circleScore(p, center, h.d, v.d, rx, ry);
      const cross = crossScore(p, center, h.d, v.d, Math.min(rx, ry) / 6), rank = score.score * (.35 + .65 * cross);
      if (!best || rank > best.rank) best = {...score, center, h, v, rx, ry, rank, cross};
    }
  }
  if (!best || best.score < .17 || best.coverage < .5 || best.cross < .4) return fail('30°の太い円を十分に検出できません。4点を手動で合わせてください。');
  let refined = best;
  for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) for (let rx = best.rx - 3; rx <= best.rx + 3; rx += 1) for (let ry = best.ry - 3; ry <= best.ry + 3; ry += 1) {
    const center = {x: best.center.x + dx, y: best.center.y + dy}, score = circleScore(p, center, best.h.d, best.v.d, rx, ry);
    if (score.score > refined.score) refined = {...best, ...score, center, rx, ry};
  }
  const {center, h, v, rx, ry} = refined;
  const map = (x, y) => ({x: (center.x + x * h.d.x - y * v.d.x) * p.scale, y: (center.y + x * h.d.y - y * v.d.y) * p.scale});
  const points = {right: map(rx, 0), up: map(0, ry), left: map(-rx, 0), down: map(0, -ry)};
  const inner = circleScore(p, center, h.d, v.d, rx * 2 / 3, ry * 2 / 3), outer = circleScore(p, center, h.d, v.d, rx * 4 / 3, ry * 4 / 3);
  if (refined.coverage < .65 || inner.coverage < .25 || outer.coverage < .25
    || refined.score < Math.max(inner.score, outer.score) * 1.15) return fail('30°の太線と内外の目盛り間隔を確認できません。30°の4点を手動で合わせてください。');
  try { createGpCalibration(points); } catch { return fail('校正位置が不安定です。30°の4点を手動で合わせてください。'); }
  return {points, center: {x: center.x * p.scale, y: center.y * p.scale}, confidence: Math.min(.95, refined.coverage * .7 + refined.score * .3),
    status: 'suggested', reason: '太い30°円と目盛りから推定しました。4点が30°に合っているか確認してください。'};
}

export function detectGpCalibration(image) {
  return detectGpCalibrationRobust(image, {
    legacy: detectGpCalibrationLegacy,
    createCalibration: createGpCalibration,
    gpPoint
  });
}

function radialCandidates(prepared, calibration, angle, colour, maxDegrees, wide = false) {
  const mask = prepared[colour], {width, height, scale} = prepared, step = .15, rows = [];
  const lateral = wide ? clamp(calibration.pixelsPerDegree * .45 / scale, 1.6, 6) : .75;
  for (let radius = 0; radius <= maxDegrees; radius += step) {
    const point = gpPoint(calibration, angle, radius), next = gpPoint(calibration, angle, radius + .2);
    if (!point || !next) { rows.push(0); continue; }
    const dx = next.x - point.x, dy = next.y - point.y, norm = Math.hypot(dx, dy) || 1;
    let peak = 0;
    for (let offset = -lateral; offset <= lateral + .1; offset += wide ? .75 : .75) peak = Math.max(peak,
      at(mask, width, height, point.x / scale - dy / norm * offset, point.y / scale + dx / norm * offset));
    rows.push(peak);
  }
  const clusters = [];
  for (let i = 0; i < rows.length;) {
    if (rows[i] < .07) { i++; continue; }
    const start = i; let end = i, weight = 0, sum = 0, peak = 0, supported = 0;
    while (i < rows.length) {
      if (rows[i] >= .07) { end = i; weight += rows[i]; sum += i * step * rows[i]; peak = Math.max(peak, rows[i]); supported++; }
      else if (i - end > Math.ceil(.4 / step)) break;
      i++;
    }
    const span = (end - start + 1) * step, value = weight ? sum / weight : 0;
    if (supported >= 2 && peak >= .11 && span <= 5 && value >= .2 && value <= maxDegrees) clusters.push({value, peak, span});
  }
  return clusters.sort((a, b) => b.peak - a.peak).slice(0, 12).sort((a, b) => a.value - b.value);
}

function traceColour(prepared, calibration, colour, maxDegrees) {
  // A one-degree polar sweep uses the observed contour around the whole chart.
  // Disconnected colour fringes on a digit or spoke do not become a boundary.
  const bins = Array.from({length: 360}, (_, angle) => radialCandidates(prepared, calibration, angle, colour, maxDegrees)
    .map(candidate => ({...candidate, angle, visited: false, track: null, supported: false})));
  let track = 0;
  for (const bin of bins) for (const seed of bin) {
    if (seed.visited) continue;
    seed.visited = true; const queue = [seed], angles = new Set(); let index = 0;
    while (index < queue.length) {
      const node = queue[index++]; angles.add(node.angle);
      for (const delta of [-6, -4, -2, -1, 1, 2, 4, 6]) for (const neighbour of bins[(node.angle + delta + 360) % 360]) {
        if (neighbour.visited || Math.abs(neighbour.value - node.value) > 1.1 + Math.abs(delta) * .35) continue;
        neighbour.visited = true; queue.push(neighbour);
      }
    }
    // Angular samples near the origin may revisit the same few image pixels.
    // Require distinct projected sample positions on the working-image grid
    // as well as angular continuity, so a tiny colour fringe is not a contour.
    const spatial = new Set();
    for (const node of queue) {
      const point = gpPoint(calibration, node.angle, node.value);
      if (point) spatial.add(`${Math.round(point.x / prepared.scale)},${Math.round(point.y / prepared.scale)}`);
      if (spatial.size >= 12) break;
    }
    const supported = angles.size >= 45 && spatial.size >= 12;
    for (const node of queue) { node.supported = supported; node.track = track; node.trackLength = angles.size; }
    track++;
  }
  const points = bins.flat().filter(node => node.supported).map(node => {
    const p = gpPoint(calibration, node.angle, node.value);
    return {angle: node.angle, radius: roundAngle(node.value), x: p.x, y: p.y, supported: true, track: node.track};
  });
  return {bins, points};
}

function signedAngleDifference(a, b) { return ((a - b + 540) % 360) - 180; }

function bracketedContour(trace, angle, value) {
  const before = [-6, -5, -4, -3, -2].flatMap(delta => trace.bins[(Math.round(angle) + delta + 360) % 360]).filter(node => node.supported);
  const after = [2, 3, 4, 5, 6].flatMap(delta => trace.bins[(Math.round(angle) + delta + 360) % 360]).filter(node => node.supported);
  return before.some(a => after.some(b => {
    if (a.track !== b.track) return false;
    const da = signedAngleDifference(a.angle, angle), db = signedAngleDifference(b.angle, angle);
    if (Math.abs(a.value - b.value) > Math.max(3, (db - da) * .7)) return false;
    const predicted = a.value + (b.value - a.value) * -da / (db - da);
    return Math.abs(predicted - value) <= .7;
  }));
}

function anchoredColourObservation(prepared, calibration, angle, colour, radius, maxDegrees) {
  // A coloured stroke can merge with a weak chromatic fringe along a printed
  // spoke, making a broad radial cluster. Measure only the small neighbourhood
  // supported by observed contour immediately on BOTH sides; never fill a
  // white gap or extrapolate a missing arc from a contour elsewhere.
  const {width, height, scale} = prepared, mask = prepared[colour];
  const step = .15, lateral = .75;
  let sum = 0, weight = 0, peak = 0, supported = 0;
  for (let sample = -4; sample <= 4; sample++) {
    const r = radius + sample * step, p = gpPoint(calibration, angle, r), q = gpPoint(calibration, angle, r + .2);
    if (r < .2 || r > maxDegrees || !p || !q) continue;
    const dx = q.x - p.x, dy = q.y - p.y, norm = Math.hypot(dx, dy) || 1;
    let strength = 0;
    for (const side of [-lateral, 0, lateral]) strength = Math.max(strength,
      at(mask, width, height, p.x / scale - dy / norm * side, p.y / scale + dx / norm * side));
    if (strength < .11) continue;
    sum += r * strength; weight += strength; peak = Math.max(peak, strength); supported++;
  }
  // Require a strong directly observed colour core. A neutral axis alone can
  // only use the separate, low-confidence short-axis-gap path below.
  if (supported < 3 || peak < .35 || !weight) return null;
  return {value: roundAngle(sum / weight), confidence: .58, source: 'contour-supported-observation'};
}

function colourIntersections(prepared, calibration, angle, colour, maxDegrees, trace) {
  const observations = radialCandidates(prepared, calibration, angle, colour, maxDegrees, true);
  const neighbours = [-2, -1, 0, 1, 2].flatMap(delta => trace.bins[(Math.round(angle) + delta + 360) % 360]).filter(node => node.supported);
  const candidates = observations.filter(candidate => bracketedContour(trace, angle, candidate.value)
    && neighbours.some(node => Math.abs(signedAngleDifference(node.angle, angle)) >= .5 && Math.abs(node.value - candidate.value) <= 1.1))
    .map(candidate => {
      const support = neighbours.filter(node => Math.abs(node.value - candidate.value) <= 1.35);
      const continuity = Math.min(1, new Set(support.map(node => node.angle)).size / 4);
      return {value: roundAngle(candidate.value), confidence: Math.min(.94, .25 + .4 * candidate.peak + .25 * continuity), source: 'observed'};
    });
  // Revisit only a directly observed stroke core near a contour that is
  // supported immediately on both sides. Also recover a second contour when
  // one was found normally, so ambiguity is preserved rather than hidden.
  const beforeNear = neighbours.filter(node => signedAngleDifference(node.angle, angle) >= -1.1 && signedAngleDifference(node.angle, angle) < -.1);
  const afterNear = neighbours.filter(node => signedAngleDifference(node.angle, angle) <= 1.1 && signedAngleDifference(node.angle, angle) > .1);
  for (const a of beforeNear) for (const b of afterNear) {
    if (a.track !== b.track || Math.abs(a.value - b.value) > .8) continue;
    const radius = (a.value + b.value) / 2;
    if (candidates.some(candidate => Math.abs(candidate.value - radius) <= 1.1)) continue;
    const anchored = anchoredColourObservation(prepared, calibration, angle, colour, radius, maxDegrees);
    if (anchored && bracketedContour(trace, angle, anchored.value)
        && !candidates.some(candidate => Math.abs(candidate.value - anchored.value) < .5)) candidates.push(anchored);
  }
  if (!candidates.length) {
    // Bridge only a very short, visibly black printed-axis occlusion, with
    // observed colour on BOTH sides. White gaps and longer missing arcs stay null.
    const before = neighbours.filter(node => signedAngleDifference(node.angle, angle) >= -1.1 && signedAngleDifference(node.angle, angle) < -.1);
    const after = neighbours.filter(node => signedAngleDifference(node.angle, angle) <= 1.1 && signedAngleDifference(node.angle, angle) > .1);
    for (const a of before) for (const b of after) {
      if (a.track !== b.track || Math.abs(a.value - b.value) > .8) continue;
      const radius = (a.value + b.value) / 2;
      const axisInk = [-1, 0, 1].every(delta => {
        const p = gpPoint(calibration, angle, radius + delta);
        return p && at(prepared.black, prepared.width, prepared.height, p.x / prepared.scale, p.y / prepared.scale) > .6;
      });
      if (axisInk && !candidates.some(candidate => Math.abs(candidate.value - radius) < .5)) candidates.push({value: roundAngle(radius), confidence: .52, source: 'short-axis-gap'});
    }
  }
  if (!candidates.length) return {value: null, candidates: [], confidence: 0, status: 'missing'};
  if (candidates.length > 1 || prepared.colourOverlap) return {value: null, candidates, confidence: 0, status: 'ambiguous'};
  return {...candidates[0], candidates, status: 'found'};
}

function scotomaCandidates(prepared, calibration) {
  const {width, height, black, scale} = prepared, radius = Math.max(2, Math.round(calibration.pixelsPerDegree * .55 / scale));
  const density = meanBox(black, width, height, radius), eroded = new Uint8Array(black.length), visited = new Uint8Array(black.length), components = [];
  for (let i = 0; i < black.length; i++) eroded[i] = density[i] >= .88 ? 1 : 0;
  const center = {x: calibration.center.x / scale, y: calibration.center.y / scale}, maxDistance = calibration.pixelsPerDegree * 85 / scale;
  for (let i = 0; i < eroded.length; i++) {
    if (!eroded[i] || visited[i]) continue;
    const queue = [i]; visited[i] = 1; let index = 0, minX = width, minY = height, maxX = 0, maxY = 0;
    while (index < queue.length) {
      const current = queue[index++], x = current % width, y = Math.floor(current / width);
      minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy, next = ny * width + nx;
        if (nx >= 0 && nx < width && ny >= 0 && ny < height && eroded[next] && !visited[next]) { visited[next] = 1; queue.push(next); }
      }
    }
    if (queue.length < Math.max(8, radius * radius * .6) || Math.hypot((minX + maxX) / 2 - center.x, (minY + maxY) / 2 - center.y) > maxDistance) continue;
    const bbox = {x: Math.max(0, minX - radius) * scale, y: Math.max(0, minY - radius) * scale,
      width: (maxX - minX + radius * 2 + 1) * scale, height: (maxY - minY + radius * 2 + 1) * scale};
    if (bbox.width > calibration.pixelsPerDegree * 70 || bbox.height > calibration.pixelsPerDegree * 70) continue;
    components.push({bbox, area: queue.length * scale * scale, confidence: .65});
  }
  return components;
}

// Sample a component's own pixels, never its bounding rectangle. This keeps
// adjacent candidates independent when the user gives them different depths.
function componentAt(labels, width, height, x, y, label) {
  if (x < 0 || y < 0 || x > width - 1 || y > height - 1) return 0;
  const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(width - 1, x0 + 1), y1 = Math.min(height - 1, y0 + 1), fx = x - x0, fy = y - y0;
  return (labels[y0 * width + x0] === label ? (1 - fx) * (1 - fy) : 0)
    + (labels[y0 * width + x1] === label ? fx * (1 - fy) : 0)
    + (labels[y1 * width + x0] === label ? (1 - fx) * fy : 0)
    + (labels[y1 * width + x1] === label ? fx * fy : 0);
}

export function gpScotomaIntervals(prepared, calibration, angle, mask, maxDegrees = 100, componentLabel = null) {
  if (!Number.isFinite(maxDegrees) || maxDegrees <= 0) return [];
  const samples = [], step = .15, {width, height, scale} = prepared;
  for (let radius = 0; radius <= maxDegrees; radius += step) {
    const p = gpPoint(calibration, angle, radius);
    const value = p ? componentLabel === null ? at(mask, width, height, p.x / scale, p.y / scale)
      : componentAt(mask, width, height, p.x / scale, p.y / scale, componentLabel) : 0;
    samples.push(value > .55 ? 1 : 0);
  }
  const intervals = [];
  for (let i = 0; i < samples.length;) {
    if (!samples[i]) { i++; continue; }
    const start = i; let end = i;
    while (i < samples.length) { if (samples[i]) end = i; else if (i - end > 2) break; i++; }
    const from = Math.max(0, roundAngle(start * step));
    // Clamp after rounding as well: the last sampled pixel can otherwise
    // produce 100.1°, and a fractional maximum can round upward past its edge.
    const to = Math.min(maxDegrees, roundAngle((end + 1) * step));
    if (to > from && to - from >= .6 - 1e-9) intervals.push({from, to, confidence: .65});
  }
  return intervals;
}

/** All results are suggestions. Black regions are NEVER subtracted automatically. */
export function analyseGpImage(image, {points, eye = 'right', maxDegrees = 100, colourSamples = {}} = {}) {
  if (!validImage(image)) throw new Error('画像が小さいか、読み込めませんでした。');
  const calibration = createGpCalibration(points), prepared = prepare(image, 1600, colourSamples), angles = gpDirectionAngles(eye);
  for (const point of Object.values(points)) if (point.x < 0 || point.y < 0 || point.x >= image.width || point.y >= image.height) throw new Error('30°の校正点を写真の範囲内に置いてください。');
  const maximum = clamp(Number.isFinite(maxDegrees) ? maxDegrees : 100, 30, 100);
  const learned = detectGpLearnedScotomas(prepared, calibration);
  // A scale outside the model's supported range retains the dense-black
  // fallback and explicitly records that the learned model was unavailable.
  // Do not union the old detector into successful learned detections: its
  // tiny grid/blue-ink fragments would reintroduce known false candidates.
  const scotomaComponents = learned.unavailable ? scotomaCandidates(prepared, calibration).map((region, i) => ({...region, id: `dark-${i + 1}`, label: i + 1})) : learned.components;
  const scotomaMask = learned.mask, scotomaLabels = learned.labels;
  if (learned.unavailable) for (const {bbox, label} of scotomaComponents) {
    const x0 = Math.max(0, Math.floor(bbox.x / prepared.scale)), x1 = Math.min(prepared.width, Math.ceil((bbox.x + bbox.width) / prepared.scale));
    const y0 = Math.max(0, Math.floor(bbox.y / prepared.scale)), y1 = Math.min(prepared.height, Math.ceil((bbox.y + bbox.height) / prepared.scale));
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const i = y * prepared.width + x; scotomaMask[i] = prepared.black[i];
      if (prepared.black[i] && !scotomaLabels[i]) scotomaLabels[i] = label;
      prepared.red[i] = 0; prepared.blue[i] = 0;
    }
  }
  // Suppress only the detected filled pixels, so nearby colour boundaries
  // are not erased by a rectangular bounding box around a faint dark region.
  for (let i = 0; i < scotomaMask.length; i++) if (scotomaMask[i]) { prepared.red[i] = 0; prepared.blue[i] = 0; }
  const redTrace = traceColour(prepared, calibration, 'red', maximum), blueTrace = traceColour(prepared, calibration, 'blue', maximum);
  const directions = angles.map((angle, i) => ({label: GP_DIRECTION_LABELS[i], angle,
    central: colourIntersections(prepared, calibration, angle, 'red', maximum, redTrace),
    peripheral: colourIntersections(prepared, calibration, angle, 'blue', maximum, blueTrace),
    scotomas: gpScotomaIntervals(prepared, calibration, angle, scotomaMask, maximum),
    scotomaRegions: scotomaComponents.map(component => ({id: component.id,
      intervals: gpScotomaIntervals(prepared, calibration, angle, scotomaLabels, maximum, component.label)})).filter(region => region.intervals.length)}));
  const warnings = ['写真からの角度は推定値です。色・30°の位置・8方向の境界・暗点を原図と照合してください。'];
  if (directions.some(direction => [direction.central, direction.peripheral].some(result => result.status !== 'found'))) warnings.push('未検出または複数の候補があります。該当する方向を手動で確認してください。');
  if (scotomaComponents.length) warnings.push('黒い塗りの候補を検出しました。印刷文字との区別、適用する視標、差し引く範囲を確認してください。');
  if (learned.unavailable) warnings.push('この縮尺では学習モデルによる暗点の読取りを利用できません。濃い黒だけを候補にしているため、薄い暗点は原図から確認してください。');
  if (prepared.colourOverlap) warnings.push('赤線と青線の色を区別できません。線の色をそれぞれ指定するか、角度を手動で確認してください。');
  for (const kind of ['central', 'peripheral']) if (colourSamples?.[kind]?.length && prepared.colourProfiles[kind].source !== 'sample') warnings.push(`${kind === 'central' ? '赤線' : '青線'}の指定位置から十分な色を読み取れませんでした。黒線との交点を避け、色の見える部分を指定してください。`);
  return {detectorVersion: GP_PHOTO_DETECTOR_VERSION, modelInfo: learned.unavailable ? null : GP_PHOTO_MODEL_INFO,
    calibration, directions, scotomaComponents, warnings, traces: {central: redTrace.points, peripheral: blueTrace.points}, colourProfiles: prepared.colourProfiles};
}
