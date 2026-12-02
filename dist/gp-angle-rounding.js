// Whole-degree inputs are rounded once per direction, after all unseen
// intervals have been deducted. Geometric coordinates and source labels stay
// at their original precision; this helper is only the input-value policy.
export const GP_ANGLE_ROUNDING_RULE = '各方向は、暗点などを差し引いた後の角度を1°単位で四捨五入して合計します。';

const validAngle = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;

/** Missing or invalid measurements stay missing, rather than becoming zero. */
export function roundGpAngle(value) {
  return validAngle(value) ? Math.round(value) : null;
}

/** Subtract before rounding; never round the two operands independently. */
export function roundGpNetAngle(outer, deduct) {
  if (!validAngle(outer) || !validAngle(deduct) || deduct > outer) return null;
  const net = outer - deduct;
  // Decimal input subtraction can put an exact .5 a few binary ULPs below
  // the boundary (for example 20.1 - 4.6). Correct only that arithmetic noise,
  // without reducing the source measurements to a fixed decimal precision.
  const arithmeticNoise = Number.EPSILON * Math.max(1, outer, deduct) * 2;
  return Math.floor(net + .5 + arithmeticNoise);
}
