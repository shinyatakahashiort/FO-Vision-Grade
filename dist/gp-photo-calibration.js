// Browser-local, multi-landmark verification of the printed Goldmann grid.
// The four 30° marks remain suggestions requiring confirmation against the image.
// No photograph, image-derived coordinate, or clinical value is stored here.
const RAD = Math.PI / 180;
const NAMES = ['right', 'up', 'left', 'down'];
const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, value));
const manual = reason => ({points: null, center: null, confidence: 0, status: 'manual', reason});

function boxMean(input, width, height, radius) {
  const stride = width + 1, integral = new Float64Array(stride * (height + 1));
  for (let y = 0; y < height; y++) {
    let sum = 0;
    for (let x = 0; x < width; x++) {
      sum += input[y * width + x];
      integral[(y + 1) * stride + x + 1] = integral[y * stride + x + 1] + sum;
    }
  }
  const output = new Float32Array(input.length);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const x0 = Math.max(0, x - radius), x1 = Math.min(width, x + radius + 1);
    const y0 = Math.max(0, y - radius), y1 = Math.min(height, y + radius + 1);
    output[y * width + x] = (integral[y1 * stride + x1] - integral[y1 * stride + x0]
      - integral[y0 * stride + x1] + integral[y0 * stride + x0]) / ((x1 - x0) * (y1 - y0));
  }
  return output;
}

function prepare(image) {
  const scale = Math.max(1, Math.max(image.width, image.height) / 840);
  const width = Math.floor(image.width / scale), height = Math.floor(image.height / scale);
  const gray = new Float32Array(width * height), neutral = new Float32Array(gray.length);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let r = 0, g = 0, b = 0;
    for (const [dx, dy] of [[.25, .25], [.75, .25], [.25, .75], [.75, .75]]) {
      const sx = Math.min(image.width - 1, Math.floor((x + dx) * scale));
      const sy = Math.min(image.height - 1, Math.floor((y + dy) * scale));
      const i = (sy * image.width + sx) * 4, alpha = image.data[i + 3] / 255;
      r += (255 + (image.data[i] - 255) * alpha) / 4;
      g += (255 + (image.data[i + 1] - 255) * alpha) / 4;
      b += (255 + (image.data[i + 2] - 255) * alpha) / 4;
    }
    const i = y * width + x, saturation = (Math.max(r, g, b) - Math.min(r, g, b)) / Math.max(25, 255 - Math.min(r, g, b));
    gray[i] = .299 * r + .587 * g + .114 * b;
    neutral[i] = 1 - clamp((saturation - .13) / .25, 0, 1);
  }
  const background = boxMean(gray, width, height, Math.max(10, Math.round(Math.min(width, height) * .02)));
  const ink = new Float32Array(gray.length), distance = new Float32Array(gray.length);
  let dark = 0;
  for (let i = 0; i < gray.length; i++) {
    ink[i] = clamp((background[i] - gray[i] - 5) / 35, 0, 1) * neutral[i];
    distance[i] = ink[i] >= .32 ? 0 : 10000;
    if (ink[i] >= .32) dark++;
  }
  // Two chamfer passes give a bounded-memory soft distance to neutral printed ink.
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x;
    if (x) distance[i] = Math.min(distance[i], distance[i - 1] + 1);
    if (y) {
      distance[i] = Math.min(distance[i], distance[i - width] + 1);
      if (x) distance[i] = Math.min(distance[i], distance[i - width - 1] + Math.SQRT2);
      if (x + 1 < width) distance[i] = Math.min(distance[i], distance[i - width + 1] + Math.SQRT2);
    }
  }
  for (let y = height - 1; y >= 0; y--) for (let x = width - 1; x >= 0; x--) {
    const i = y * width + x;
    if (x + 1 < width) distance[i] = Math.min(distance[i], distance[i + 1] + 1);
    if (y + 1 < height) {
      distance[i] = Math.min(distance[i], distance[i + width] + 1);
      if (x) distance[i] = Math.min(distance[i], distance[i + width - 1] + Math.SQRT2);
      if (x + 1 < width) distance[i] = Math.min(distance[i], distance[i + width + 1] + Math.SQRT2);
    }
  }
  const fields = [3, 1.5, .75].map(sigma => Float32Array.from(distance, d => Math.exp(-d * d / (2 * sigma * sigma))));
  return {width, height, scale, ink, fields, dark};
}

function sample(p, array, x, y) {
  if (x < 0 || y < 0 || x >= p.width - 1 || y >= p.height - 1) return 0;
  const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy, at = iy * p.width + ix;
  return array[at] * (1 - fx) * (1 - fy) + array[at + 1] * fx * (1 - fy)
    + array[at + p.width] * (1 - fx) * fy + array[at + p.width + 1] * fx * fy;
}

// center + (u*x + v*y)/(1 + px*x + py*y); u and v need not be orthogonal.
function project(model, x, y) {
  const denominator = 1 + model[6] * x + model[7] * y;
  if (denominator < .15) return null;
  return {x: model[0] + (model[2] * x + model[4] * y) / denominator,
    y: model[1] + (model[3] * x + model[5] * y) / denominator};
}

function safeModel(p, model) {
  if (!model.every(Number.isFinite) || Math.hypot(model[6], model[7]) > .008) return false;
  const sx = Math.hypot(model[2], model[3]), sy = Math.hypot(model[4], model[5]);
  if (sx < .5 || sy < .5 || sx / sy < .4 || sx / sy > 2.5 || model[2] <= 0 || model[5] >= 0) return false;
  if ((model[2] * model[5] - model[3] * model[4]) / (sx * sy) > -.65) return false;
  return [[30, 0], [0, 30], [-30, 0], [0, -30]].every(([x, y]) => {
    const point = project(model, x, y);
    return point && point.x >= 2 && point.x < p.width - 2 && point.y >= 2 && point.y < p.height - 2;
  });
}

const rings = [5, 10, 20, 30, 40, 50, 60];
const ringWeights = [1.8, 1.1, 1, 1.3, .7, .4, .3];
const template = [];
for (let i = 0; i < rings.length; i++) for (let angle = 7.5; angle < 360; angle += 15) {
  template.push({x: rings[i] * Math.cos(angle * RAD), y: rings[i] * Math.sin(angle * RAD), weight: ringWeights[i], ring: i, type: 0});
}
for (const radius of [2.5, 7.5, 15, 25, 35]) for (let angle = 7.5; angle < 360; angle += 15) {
  template.push({x: radius * Math.cos(angle * RAD), y: radius * Math.sin(angle * RAD), weight: 1, type: 1});
}
for (const radius of [1.5, 2.5, 3.5, 4.2]) for (let angle = 0; angle < 360; angle += 90) {
  template.push({x: radius * Math.cos(angle * RAD), y: radius * Math.sin(angle * RAD), weight: 1, type: 2});
}
for (const radius of [8, 13, 23, 33, 43]) for (let angle = 0; angle < 360; angle += 30) {
  template.push({x: radius * Math.cos(angle * RAD), y: radius * Math.sin(angle * RAD), weight: 1, type: 3});
}

function score(p, model, field, detailed = false) {
  if (!safeModel(p, model)) return detailed ? null : -100;
  const sums = [0, 0, 0, 0], weights = [0, 0, 0, 0];
  const ringSums = Array(7).fill(0), ringCounts = Array(7).fill(0);
  for (const point of template) {
    const found = project(model, point.x, point.y);
    if (!found || found.x < 1 || found.y < 1 || found.x >= p.width - 2 || found.y >= p.height - 2) continue;
    const value = sample(p, field, found.x, found.y);
    sums[point.type] += value * point.weight; weights[point.type] += point.weight;
    if (detailed && point.type === 0) {ringSums[point.ring] += value; ringCounts[point.ring]++;}
  }
  const means = sums.map((sum, i) => sum / Math.max(1, weights[i]));
  const value = means[0] - .75 * means[1] + .18 * means[2] + .12 * means[3];
  return detailed ? {value, positive: means[0], negative: means[1], axes: means[2], spokes: means[3],
    rings: ringSums.map((sum, i) => sum / Math.max(1, ringCounts[i])), visible: ringCounts} : value;
}

function lines(p, vertical) {
  const pixels = [], stride = Math.max(1, Math.floor(p.dark / 45000));
  let count = 0;
  for (let y = 1; y < p.height - 1; y++) for (let x = 1; x < p.width - 1; x++) {
    if (p.ink[y * p.width + x] > .45 && count++ % stride === 0) pixels.push([x - p.width / 2, y - p.height / 2]);
  }
  const diagonal = Math.ceil(Math.hypot(p.width, p.height)), peaks = [];
  for (let deg = (vertical ? 90 : 0) - 35; deg <= (vertical ? 90 : 0) + 35; deg += 1) {
    const dx = Math.cos(deg * RAD), dy = Math.sin(deg * RAD), nx = -dy, ny = dx;
    const votes = new Float32Array(diagonal * 2 + 3);
    for (const [x, y] of pixels) votes[Math.round(x * nx + y * ny) + diagonal]++;
    const smooth = new Float32Array(votes.length);
    for (let i = 1; i < votes.length - 1; i++) smooth[i] = votes[i - 1] + votes[i] + votes[i + 1];
    for (let pass = 0; pass < 2; pass++) {
      let index = 1;
      for (let i = 2; i < smooth.length - 1; i++) if (smooth[i] > smooth[index]) index = i;
      if (smooth[index] * stride < Math.min(p.width, p.height) * .19) break;
      peaks.push({deg, dx, dy, nx, ny, rho: index - diagonal, votes: smooth[index] * stride});
      smooth.fill(0, Math.max(0, index - 8), Math.min(smooth.length, index + 9));
    }
  }
  peaks.sort((a, b) => b.votes - a.votes);
  const selected = [];
  for (const peak of peaks) {
    if (selected.some(other => Math.abs(peak.deg - other.deg) < 4 && Math.abs(peak.rho - other.rho) < 8)) continue;
    selected.push(peak); if (selected.length === 9) break;
  }
  return selected;
}

function initialModels(p) {
  const horizontal = lines(p, false), vertical = lines(p, true), pairs = [];
  for (const h of horizontal) for (const v of vertical) {
    const determinant = h.nx * v.ny - h.ny * v.nx;
    if (Math.abs(determinant) < .8) continue;
    const cx = (h.rho * v.ny - h.ny * v.rho) / determinant + p.width / 2;
    const cy = (h.nx * v.rho - h.rho * v.nx) / determinant + p.height / 2;
    if (cx < p.width * .06 || cx > p.width * .94 || cy < p.height * .06 || cy > p.height * .94) continue;
    pairs.push({h, v, cx, cy});
  }
  for (const pair of pairs) pair.support = pairs.filter(other => Math.hypot(pair.cx - other.cx, pair.cy - other.cy) < 7).length;
  pairs.sort((a, b) => b.support - a.support || b.h.votes + b.v.votes - a.h.votes - a.v.votes);
  const seeds = [], minimum = Math.min(p.width, p.height);
  const keep = model => {
    const value = score(p, model, p.fields[0]);
    if (value < .22 || seeds.length >= 14 && value <= seeds.at(-1).score) return;
    if (seeds.some(seed => Math.hypot(seed.model[0] - model[0], seed.model[1] - model[1]) < 6
      && Math.hypot(seed.model[2] - model[2], seed.model[3] - model[3]) < .12
      && Math.hypot(seed.model[4] - model[4], seed.model[5] - model[5]) < .12)) return;
    seeds.push({model, score: value}); seeds.sort((a, b) => b.score - a.score); if (seeds.length > 14) seeds.pop();
  };
  for (const pair of pairs.slice(0, 18)) {
    for (let radius = minimum * .075; radius <= minimum * .46; radius += 3) {
      for (const ratio of [.65, .8, .95, 1.1, 1.25, 1.4]) {
        keep([pair.cx, pair.cy, pair.h.dx * radius / 30, pair.h.dy * radius / 30,
          -pair.v.dx * radius * ratio / 30, -pair.v.dy * radius * ratio / 30, 0, 0]);
      }
    }
  }
  return seeds;
}

function refine(p, source) {
  let model = [...source], value = score(p, model, p.fields[0]);
  const stages = [
    {field: p.fields[0], steps: [2, 2, .07, .07, .07, .07, .0007, .0007], rounds: 12},
    {field: p.fields[1], steps: [.8, .8, .025, .025, .025, .025, .00025, .00025], rounds: 10},
    {field: p.fields[2], steps: [.25, .25, .008, .008, .008, .008, .00006, .00006], rounds: 10},
  ];
  for (const stage of stages) {
    value = score(p, model, stage.field);
    for (let round = 0; round < stage.rounds; round++) {
      let changed = false;
      for (const index of [6, 7, 2, 5, 3, 4, 0, 1]) {
        let best = value, next = model;
        for (const direction of [-1, 1]) {
          const candidate = [...model]; candidate[index] += direction * stage.steps[index];
          const result = score(p, candidate, stage.field);
          if (result > best + .00005) {best = result; next = candidate;}
        }
        if (next !== model) {model = next; value = best; changed = true;}
      }
      if (!changed) break;
    }
  }
  return {model, score: score(p, model, p.fields[2])};
}

function lineWidth(p, model, radius) {
  let total = 0, count = 0;
  for (let angle = 7.5; angle < 360; angle += 15) {
    const x = Math.cos(angle * RAD), y = Math.sin(angle * RAD), point = project(model, radius * x, radius * y);
    const next = project(model, (radius + .2) * x, (radius + .2) * y);
    if (!point || !next || point.x < 4 || point.y < 4 || point.x >= p.width - 5 || point.y >= p.height - 5) continue;
    const length = Math.hypot(next.x - point.x, next.y - point.y), dx = (next.x - point.x) / length, dy = (next.y - point.y) / length;
    let energy = 0;
    for (let offset = -3; offset <= 3; offset += .5) energy += sample(p, p.ink, point.x + dx * offset, point.y + dy * offset) * .5;
    total += energy; count++;
  }
  return total / Math.max(1, count);
}

/** Dependencies are injected to avoid an engine/module import cycle. */
export function detectGpCalibrationRobust(image, {legacy, createCalibration, gpPoint} = {}) {
  if (!image || !Number.isInteger(image.width) || !Number.isInteger(image.height) || image.width < 80 || image.height < 80
      || image.data?.length < image.width * image.height * 4 || !image.data) return manual('画像が小さいか、読み込めませんでした。');
  if (typeof createCalibration !== 'function' || typeof gpPoint !== 'function') return manual('校正処理を読み込めませんでした。30°の4点を手動で合わせてください。');
  const p = prepare(image);
  if (p.dark < Math.min(p.width, p.height) * 4) return manual('円と主軸の情報が足りません。30°の4点を手動で合わせてください。');
  const seeds = initialModels(p);
  if (typeof legacy === 'function') {
    try {
      const old = legacy(image);
      if (old?.points) {
        const c = createCalibration(old.points), m = c.matrix;
        const model = [m[2] / p.scale, m[5] / p.scale, (m[0] - m[2] * m[6]) / p.scale,
          (m[3] - m[5] * m[6]) / p.scale, (m[1] - m[2] * m[7]) / p.scale,
          (m[4] - m[5] * m[7]) / p.scale, m[6], m[7]];
        if (safeModel(p, model)) seeds.push({model, score: score(p, model, p.fields[0])});
      }
    } catch { /* A failed old detector supplies no evidence. */ }
  }
  if (!seeds.length) return manual('同心円と中心の主軸を確認できません。30°の4点を手動で合わせてください。');
  seeds.sort((a, b) => b.score - a.score);
  const solutions = seeds.slice(0, 8).map(seed => refine(p, seed.model)).sort((a, b) => b.score - a.score);
  const best = solutions[0], evidence = score(p, best.model, p.fields[1], true);
  const thickness = lineWidth(p, best.model, 30), nearby = [10, 20, 40].map(radius => lineWidth(p, best.model, radius));
  const contrast = thickness / Math.max(.2, (nearby[0] + nearby[1] + nearby[2]) / 3);
  if (!evidence || evidence.positive < .55 || evidence.positive - evidence.negative < .22
      || evidence.axes < .55 || evidence.spokes < .45 || evidence.rings.slice(0, 4).some(value => value < .5)
      || evidence.visible.slice(0, 4).some(count => count < 20) || contrast < 1.12) {
    return manual('5°の中心円・同心円・主軸から30°を十分に確認できません。4点を原図に合わせてください。');
  }
  const competing = solutions.find(solution => solution !== best && best.score - solution.score < .025
    && [[30, 0], [0, 30], [-30, 0], [0, -30]].some(([x, y]) => {
      const a = project(best.model, x, y), b = project(solution.model, x, y);
      return Math.hypot(a.x - b.x, a.y - b.y) > 6;
    }));
  if (competing) return manual('異なる目盛り位置の候補が残っています。30°の4点を手動で確認してください。');
  const points = Object.fromEntries([[30, 0], [0, 30], [-30, 0], [0, -30]].map(([x, y], i) => {
    const point = project(best.model, x, y);
    return [NAMES[i], {x: point.x * p.scale, y: point.y * p.scale}];
  }));
  try {
    const calibration = createCalibration(points), center = gpPoint(calibration, 0, 0);
    if (!center || !Number.isFinite(center.x) || !Number.isFinite(center.y)) throw new Error('center');
    return {points, center, confidence: Math.min(.8, .45 + .3 * (evidence.positive - evidence.negative)), status: 'suggested',
      reason: '5°の中心円・複数の同心円・主軸を照合し、写真の傾きを補正して30°を推定しました。4点を原図と確認してください。'};
  } catch { return manual('写真のゆがみが大きく、30°の位置を確定できません。4点を手動で合わせてください。'); }
}
