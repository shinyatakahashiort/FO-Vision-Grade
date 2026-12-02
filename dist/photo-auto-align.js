// Browser-local, deterministic geometry detection. This module uses no OCR,
// learned model, patient data, or known image coordinates. It proposes the
// terminal tick intersections of the largest well-supported cross-shaped plot.
// It does not identify the examination program or read the printed "10" label.
// The caller must keep the proposed marks visible and editable for review.

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const clock = () => globalThis.performance?.now?.() ?? Date.now();

function smoothThree(input, width, height) {
  const horizontal = new Float64Array(input.length), output = new Float64Array(input.length);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x;
    horizontal[i] = input[y * width + Math.max(0, x - 1)] * .25 + input[i] * .5 + input[y * width + Math.min(width - 1, x + 1)] * .25;
  }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x;
    output[i] = horizontal[Math.max(0, y - 1) * width + x] * .25 + horizontal[i] * .5 + horizontal[Math.min(height - 1, y + 1) * width + x] * .25;
  }
  return output;
}

function localMean(input, width, height, radius = 12) {
  const horizontal = new Float64Array(input.length), output = new Float64Array(input.length), size = radius * 2 + 1;
  for (let y = 0; y < height; y++) {
    let sum = 0;
    for (let k = -radius; k <= radius; k++) sum += input[y * width + clamp(k, 0, width - 1)];
    for (let x = 0; x < width; x++) {
      horizontal[y * width + x] = sum / size;
      sum += input[y * width + Math.min(width - 1, x + radius + 1)] - input[y * width + Math.max(0, x - radius)];
    }
  }
  for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let k = -radius; k <= radius; k++) sum += horizontal[clamp(k, 0, height - 1) * width + x];
    for (let y = 0; y < height; y++) {
      output[y * width + x] = sum / size;
      sum += horizontal[Math.min(height - 1, y + radius + 1) * width + x] - horizontal[Math.max(0, y - radius) * width + x];
    }
  }
  return output;
}

function continuousSegments(support, diagonal, minLength) {
  const closed = support.slice();
  for (let i = 0; i < support.length;) {
    if (support[i]) { i++; continue; }
    const start = i;
    while (i < support.length && !support[i]) i++;
    if (start > 0 && i < support.length && i - start <= 12) closed.fill(1, start, i);
  }
  const segments = [];
  for (let i = 0; i < closed.length;) {
    if (!closed[i]) { i++; continue; }
    const start = i;
    let present = 0;
    while (i < closed.length && closed[i]) { present += support[i]; i++; }
    if (i - start >= minLength) segments.push({lo: start - diagonal, hi: i - diagonal, length: i - start, density: present / (i - start)});
  }
  return segments;
}

function lineCandidates(xs, ys, width, height, diagonal, family) {
  const peaks = [], length = diagonal * 2 + 1;
  const startAngle = family === 'h' ? -20 : 70;
  for (let angle = startAngle; angle <= startAngle + 40; angle += .5) {
    const radians = angle * Math.PI / 180, dx = Math.cos(radians), dy = Math.sin(radians), nx = -dy, ny = dx;
    const histogram = new Uint32Array(length), votes = new Float64Array(length);
    for (let i = 0; i < xs.length; i++) histogram[Math.round(xs[i] * nx + ys[i] * ny + diagonal)]++;
    for (let i = 1; i < length - 1; i++) votes[i] = histogram[i - 1] + histogram[i] + histogram[i + 1];
    for (let pick = 0; pick < 10; pick++) {
      let index = 0;
      for (let i = 1; i < length; i++) if (votes[i] > votes[index]) index = i;
      if (votes[index] < Math.max(50, Math.min(width, height) * .12)) break;
      peaks.push({angle, rho: index - diagonal, votes: votes[index], dx, dy, nx, ny, family});
      votes.fill(0, Math.max(0, index - 7), Math.min(length, index + 8));
    }
  }
  peaks.sort((a, b) => b.votes - a.votes);
  const chosen = [];
  for (const peak of peaks) {
    if (chosen.some(p => Math.abs(p.angle - peak.angle) < 2.2 && Math.abs(p.rho - peak.rho) < 9)) continue;
    const support = new Uint8Array(length);
    for (let i = 0; i < xs.length; i++) {
      if (Math.abs(xs[i] * peak.nx + ys[i] * peak.ny - peak.rho) < 2.5) support[Math.round(xs[i] * peak.dx + ys[i] * peak.dy + diagonal)] = 1;
    }
    const segments = continuousSegments(support, diagonal, Math.max(80, Math.min(width, height) * .12));
    if (!segments.length) continue;
    chosen.push({...peak, segments});
    if (chosen.length >= 25) break;
  }
  return chosen;
}

function refineLine(line, segment, xs, ys) {
  let count = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i], y = ys[i], along = x * line.dx + y * line.dy;
    if (Math.abs(x * line.nx + y * line.ny - line.rho) >= 2.5 || along <= segment.lo + 3 || along >= segment.hi - 3) continue;
    count++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
  }
  if (count < 20) return line;
  const mx = sx / count, my = sy / count;
  const xx = sxx / count - mx * mx, yy = syy / count - my * my, xy = sxy / count - mx * my;
  const theta = .5 * Math.atan2(2 * xy, xx - yy);
  let dx = Math.cos(theta), dy = Math.sin(theta);
  if (dx * line.dx + dy * line.dy < 0) { dx = -dx; dy = -dy; }
  const nx = -dy, ny = dx;
  return {dx, dy, nx, ny, rho: mx * nx + my * ny, family: line.family, angle: Math.atan2(dy, dx) * 180 / Math.PI};
}

function inkAt(ink, width, height, x, y) {
  // Pixels are centered at (.5,.5) in the image-coordinate convention.
  x -= .5; y -= .5;
  if (x < 0 || y < 0 || x > width - 1 || y > height - 1) return 0;
  const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(width - 1, x0 + 1), y1 = Math.min(height - 1, y0 + 1);
  const fx = x - x0, fy = y - y0;
  return ink[y0 * width + x0] * (1 - fx) * (1 - fy) + ink[y0 * width + x1] * fx * (1 - fy) + ink[y1 * width + x0] * (1 - fx) * fy + ink[y1 * width + x1] * fx * fy;
}

function endTicks(line, segment, ink, width, height, scale) {
  const first = segment.lo - 3, count = Math.ceil((segment.hi + 4 - first) / .25);
  const raw = new Float64Array(count), smoothed = new Float64Array(count);
  const radius = Math.max(6, Math.min(14, segment.length * .025));
  for (let i = 0; i < count; i++) {
    const t = first + i * .25, x = width / 2 + line.rho * line.nx + t * line.dx, y = height / 2 + line.rho * line.ny + t * line.dy;
    const near = [], far = [];
    for (const side of [-1, 1]) {
      let sum = 0;
      for (let r = 2.5; r <= radius + .1; r += .5) sum += inkAt(ink, width, height, x + r * line.nx * side, y + r * line.ny * side) * .5;
      near.push(sum);
      let farSum = 0, farCount = 0;
      for (let r = radius * 1.6; r < radius * 2.8; r += .75) {
        farSum += inkAt(ink, width, height, x + r * line.nx * side, y + r * line.ny * side); farCount++;
      }
      far.push(farCount ? farSum / farCount : 0);
    }
    // A tick is short on both sides. A continuing grid line is not a tick.
    raw[i] = Math.min(...near) * Math.max(0, 1 - Math.min(...far) * 1.8);
  }
  for (let i = 0; i < count; i++) {
    for (let k = -2; k <= 2; k++) smoothed[i] += raw[clamp(i + k, 0, count - 1)] / 5;
  }
  const ticks = [];
  for (const side of ['low', 'high']) {
    let index = -1;
    for (let i = 0; i < count; i++) {
      const t = first + i * .25;
      if (side === 'low' ? t >= segment.lo + segment.length * .12 : t <= segment.hi - segment.length * .12) continue;
      if (index < 0 || smoothed[i] > smoothed[index]) index = i;
    }
    if (index < 0 || smoothed[index] < 1) return null;
    const quality = smoothed[index], peakT = first + index * .25;
    let weighted = 0, weight = 0;
    for (let i = Math.max(0, index - 12); i <= Math.min(count - 1, index + 12); i++) {
      const t = first + i * .25;
      if (Math.abs(t - peakT) < 3 && raw[i] > quality * .3) { weighted += t * raw[i]; weight += raw[i]; }
    }
    const t = weight ? weighted / weight : peakT;
    ticks.push({x: (width / 2 + line.rho * line.nx + t * line.dx) * scale, y: (height / 2 + line.rho * line.ny + t * line.dy) * scale, quality});
  }
  return ticks;
}

/**
 * @param {{data: Uint8ClampedArray, width: number, height: number}} image
 * @returns {{ok:boolean, anchors:object|null, score:number, diagnostics:object}}
 * score is a geometry heuristic, not a probability or medical accuracy measure.
 */
export function detectPhotoAnchors(image) {
  const started = clock(), originalWidth = image?.width, originalHeight = image?.height;
  const fail = (reason, extra = {}) => ({ok: false, anchors: null, score: 0, diagnostics: {reason, ...extra, elapsed_ms: clock() - started}});
  if (!Number.isInteger(originalWidth) || !Number.isInteger(originalHeight) || originalWidth < 80 || originalHeight < 80 || !image.data || image.data.length < originalWidth * originalHeight * 4) return fail('invalid_image');
  // Keep small photographs near the detector's working resolution. Otherwise
  // a short terminal tick can disappear inside the fixed axis-exclusion band.
  // This is geometry-only interpolation (at most 2x), not added image detail;
  // the source pixels and the image used for OCR are never modified.
  const longest = Math.max(originalWidth, originalHeight);
  const scale = longest < 800 ? Math.max(.5, longest / 900) : Math.max(1, Math.ceil(longest / 1200));
  const width = Math.floor(originalWidth / scale), height = Math.floor(originalHeight / scale), reduced = new Float64Array(width * height);
  const grayAt = (x, y) => {
    const i = (y * originalWidth + x) * 4, alpha = image.data[i + 3] / 255;
    return 255 + (.299 * image.data[i] + .587 * image.data[i + 1] + .114 * image.data[i + 2] - 255) * alpha;
  };
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (scale < 1) {
      const sx = clamp((x + .5) * scale - .5, 0, originalWidth - 1), sy = clamp((y + .5) * scale - .5, 0, originalHeight - 1);
      const x0 = Math.floor(sx), y0 = Math.floor(sy), x1 = Math.min(originalWidth - 1, x0 + 1), y1 = Math.min(originalHeight - 1, y0 + 1);
      const fx = sx - x0, fy = sy - y0;
      reduced[y * width + x] = grayAt(x0, y0) * (1 - fx) * (1 - fy) + grayAt(x1, y0) * fx * (1 - fy)
        + grayAt(x0, y1) * (1 - fx) * fy + grayAt(x1, y1) * fx * fy;
      continue;
    }
    let sum = 0;
    for (let oy = 0; oy < scale; oy++) for (let ox = 0; ox < scale; ox++) {
      sum += grayAt(x * scale + ox, y * scale + oy);
    }
    reduced[y * width + x] = sum / (scale * scale);
  }
  const gray = smoothThree(reduced, width, height), background = localMean(gray, width, height), ink = new Uint8Array(width * height);
  const xs = [], ys = [];
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x;
    if (gray[i] < background[i] - 24 && gray[i] < 190) { ink[i] = 1; xs.push(x + .5 - width / 2); ys.push(y + .5 - height / 2); }
  }
  const diagnostics = {scale, ink_pixels: xs.length};
  if (xs.length < 100) return fail('insufficient_lines', diagnostics);
  const diagonal = Math.ceil(Math.hypot(width, height)) + 2;
  const horizontal = lineCandidates(xs, ys, width, height, diagonal, 'h'), vertical = lineCandidates(xs, ys, width, height, diagonal, 'v'), pairs = [];
  for (const a of horizontal) for (const b of vertical) {
    if (Math.abs(b.angle - a.angle - 90) > 18) continue;
    const determinant = a.nx * b.ny - a.ny * b.nx;
    if (Math.abs(determinant) < .5) continue;
    const x = (a.rho * b.ny - a.ny * b.rho) / determinant, y = (a.nx * b.rho - a.rho * b.nx) / determinant;
    if (Math.abs(x) >= width * .45 || Math.abs(y) >= height * .45) continue;
    const alongA = x * a.dx + y * a.dy, alongB = x * b.dx + y * b.dy;
    for (const sa of a.segments) {
      if (alongA <= sa.lo + sa.length * .18 || alongA >= sa.hi - sa.length * .18) continue;
      for (const sb of b.segments) {
        if (alongB <= sb.lo + sb.length * .18 || alongB >= sb.hi - sb.length * .18) continue;
        const balanceA = Math.min(alongA - sa.lo, sa.hi - alongA) / Math.max(alongA - sa.lo, sa.hi - alongA);
        const balanceB = Math.min(alongB - sb.lo, sb.hi - alongB) / Math.max(alongB - sb.lo, sb.hi - alongB);
        const support = Math.min(sa.length, sb.length) * Math.sqrt(balanceA * balanceB) * Math.sqrt(sa.density * sb.density);
        pairs.push({support, a, b, sa, sb});
      }
    }
  }
  pairs.sort((a, b) => b.support - a.support);
  diagnostics.pairs = pairs.length;
  const results = [];
  for (const pair of pairs.slice(0, 15)) {
    const a = refineLine(pair.a, pair.sa, xs, ys), b = refineLine(pair.b, pair.sb, xs, ys);
    const ht = endTicks(a, pair.sa, ink, width, height, scale), vt = endTicks(b, pair.sb, ink, width, height, scale);
    if (!ht || !vt) continue;
    const spans = [Math.hypot(ht[1].x - ht[0].x, ht[1].y - ht[0].y), Math.hypot(vt[1].x - vt[0].x, vt[1].y - vt[0].y)];
    const ratio = Math.min(...spans) / Math.max(...spans);
    if (ratio < .45) continue;
    const marks = {left: ht[0], right: ht[1], top: vt[0], bottom: vt[1]};
    const quality = Math.min(...Object.values(marks).map(p => p.quality));
    const score = Math.min(1, pair.support / Math.min(width, height) * 1.4) * Math.min(1, quality / 3) * Math.min(1, ratio / .7);
    const anchors = Object.fromEntries(Object.entries(marks).map(([key, p]) => [key, {x: p.x, y: p.y}]));
    results.push({anchors, score, support: pair.support, quality, spans, angles: [a.angle, b.angle]});
    if (results.length >= 5) break;
  }
  if (!results.length) return fail('terminal_ticks_not_found', diagnostics);
  results.sort((a, b) => b.score - a.score);
  const best = results[0];
  if (best.score < .3) return fail('weak_geometry', diagnostics);
  const center = r => ({x: (r.anchors.left.x + r.anchors.right.x + r.anchors.top.x + r.anchors.bottom.x) / 4, y: (r.anchors.left.y + r.anchors.right.y + r.anchors.top.y + r.anchors.bottom.y) / 4});
  const bestCenter = center(best);
  if (results.slice(1).some(other => {
    const p = center(other);
    return other.support >= best.support * .85 && Math.hypot(p.x - bestCenter.x, p.y - bestCenter.y) > Math.min(...best.spans) * .25;
  })) return fail('multiple_similar_plots', diagnostics);
  return {ok: true, anchors: best.anchors, score: best.score, diagnostics: {...diagnostics, terminal_support: best.quality, angles: best.angles, elapsed_ms: clock() - started}};
}
