// Photo coordinates use x to the right and y downwards. Canonical coordinates
// are in units of 10 degrees: top (0,-1), right (1,0), bottom (0,1), left (-1,0).
// The returned 3x3 homography is row-major and maps canonical to photo pixels.
const ANCHOR_KEYS = ['top', 'right', 'bottom', 'left'];
const CANONICAL_POINTS = [[0, -1], [1, 0], [0, 1], [-1, 0]];
const MIN_ANCHOR_DISTANCE = 16;
const EPSILON = 1e-10;

const failure = error => ({valid: false, matrix: null, error});

function solveLinearSystem(rows, values) {
  const n = values.length;
  const augmented = rows.map((row, i) => [...row, values[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(augmented[row][col]) > Math.abs(augmented[pivot][col])) pivot = row;
    }
    if (Math.abs(augmented[pivot][col]) < EPSILON) return null;
    [augmented[col], augmented[pivot]] = [augmented[pivot], augmented[col]];
    const divisor = augmented[col][col];
    for (let j = col; j <= n; j++) augmented[col][j] /= divisor;
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = augmented[row][col];
      for (let j = col; j <= n; j++) augmented[row][j] -= factor * augmented[col][j];
    }
  }
  const solution = augmented.map(row => row[n]);
  return solution.every(Number.isFinite) ? solution : null;
}

/**
 * Fit a projective mapping through the four explicitly identified 10° marks.
 * Does not infer the test program, eye, or whether a clicked mark is really 10°.
 * Rotation and mild perspective are supported; mirrored / crossed / nearly
 * collinear anchors and mappings with a pole in the grid square are rejected.
 */
export function createPhotoAlignment(anchors) {
  const points = ANCHOR_KEYS.map(key => anchors?.[key]);
  if (points.some(p => !p || !Number.isFinite(p.x) || !Number.isFinite(p.y))) {
    return failure('上下左右の10°目盛りを4か所指定してください。');
  }
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      if (Math.hypot(points[i].x - points[j].x, points[i].y - points[j].y) < MIN_ANCHOR_DISTANCE) {
        return failure('指定点が近すぎます。4か所の10°目盛りを確認してください。');
      }
    }
  }
  // Normalize the target coordinates before solving. This avoids a numerical
  // dependence on image resolution or a large translation within a photograph.
  const centerX = points.reduce((sum, p) => sum + p.x / 4, 0);
  const centerY = points.reduce((sum, p) => sum + p.y / 4, 0);
  const scale = Math.max(...points.map(p => Math.hypot(p.x - centerX, p.y - centerY)));
  if (!Number.isFinite(scale) || scale < MIN_ANCHOR_DISTANCE / 2) {
    return failure('目盛りの間隔を確認してください。');
  }
  const normalized = points.map(p => ({x: (p.x - centerX) / scale, y: (p.y - centerY) / scale}));
  for (let i = 0; i < 4; i++) {
    const a = normalized[i], b = normalized[(i + 1) % 4], c = normalized[(i + 2) % 4];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (cross <= 1e-6) {
      return failure('4点の並びを確認してください。上・右・下・左の目盛りを指定します。');
    }
  }

  const rows = [], values = [];
  CANONICAL_POINTS.forEach(([u, v], i) => {
    const {x, y} = normalized[i];
    rows.push([u, v, 1, 0, 0, 0, -x * u, -x * v]);
    values.push(x);
    rows.push([0, 0, 0, u, v, 1, -y * u, -y * v]);
    values.push(y);
  });
  const solution = solveLinearSystem(rows, values);
  if (!solution) return failure('4点から枠を作れません。目盛りの位置を指定し直してください。');
  const [a, b, c, d, e, f, g, h] = solution;
  // A linear denominator has its extrema at the square corners. Its value at
  // the center is 1, so positivity at all corners excludes any pole within it.
  if (1 - Math.abs(g) - Math.abs(h) <= 1e-6) {
    return failure('目盛りの位置による歪みが大きすぎます。4点を調整してください。');
  }
  const determinant = a * (e - f * h) - b * (d - f * g) + c * (d * h - e * g);
  if (!Number.isFinite(determinant) || determinant <= EPSILON) {
    return failure('枠の向きを確認し、4か所を指定し直してください。');
  }
  const matrix = [
    scale * a + centerX * g, scale * b + centerX * h, scale * c + centerX,
    scale * d + centerY * g, scale * e + centerY * h, scale * f + centerY,
    g, h, 1,
  ];
  if (!matrix.every(Number.isFinite)) return failure('目盛りの位置を指定し直してください。');
  return {valid: true, matrix, error: ''};
}

/** Return photo-pixel coordinates, or NaN coordinates for an invalid mapping. */
export function mapPhotoPoint(matrix, u, v) {
  if (!matrix || matrix.length !== 9 || !Number.isFinite(u) || !Number.isFinite(v)) {
    return {x: NaN, y: NaN};
  }
  const denominator = matrix[6] * u + matrix[7] * v + matrix[8];
  if (!Number.isFinite(denominator) || Math.abs(denominator) < EPSILON) return {x: NaN, y: NaN};
  const x = (matrix[0] * u + matrix[1] * v + matrix[2]) / denominator;
  const y = (matrix[3] * u + matrix[4] * v + matrix[5]) / denominator;
  return Number.isFinite(x) && Number.isFinite(y) ? {x, y} : {x: NaN, y: NaN};
}
