import test from 'node:test';
import assert from 'node:assert/strict';
import {roundGpAngle, roundGpNetAngle, GP_ANGLE_ROUNDING_RULE} from '../dist/gp-angle-rounding.js';

test('GP input angles round to the nearest whole degree with .5 rounded upward', () => {
  for (const [value, expected] of [[0, 0], [.49, 0], [.5, 1], [9.49, 9], [9.5, 10], [33.49, 33], [33.5, 34], [99.5, 100], [100, 100]]) {
    assert.equal(roundGpAngle(value), expected);
  }
  assert.equal(roundGpAngle(33.499999), 33);
  assert.equal(roundGpAngle(33.500001), 34);
  assert.match(GP_ANGLE_ROUNDING_RULE, /差し引いた後.*四捨五入/);
});

test('missing, non-numeric and out-of-range values cannot become zero', () => {
  for (const value of [null, undefined, '', '0', true, NaN, Infinity, -Infinity, -.01, 100.01]) {
    assert.equal(roundGpAngle(value), null);
    assert.equal(roundGpNetAngle(value, 0), null);
    assert.equal(roundGpNetAngle(30, value), null);
  }
  assert.equal(roundGpNetAngle(5, 5.01), null);
  assert.equal(roundGpNetAngle(5), null);
});

test('net angles subtract raw deductions before rounding, without independently rounding operands', () => {
  assert.equal(roundGpNetAngle(20.49, 4.51), 16);
  assert.notEqual(roundGpNetAngle(20.49, 4.51), Math.round(20.49) - Math.round(4.51));
  assert.equal(roundGpNetAngle(20.51, 4.49), 16);
  assert.notEqual(roundGpNetAngle(20.51, 4.49), Math.round(20.51) - Math.round(4.49));
  assert.equal(roundGpNetAngle(30.49, 4.99), 26);
  assert.equal(roundGpNetAngle(30.49, 5), 25);
  assert.equal(roundGpNetAngle(20.1, 4.6), 16);
  assert.equal(roundGpNetAngle(20, 4.500001), 15);
  assert.equal(roundGpNetAngle(20, 4.499999), 16);
  assert.equal(roundGpNetAngle(4.51, 4.51), 0);
  assert.equal(roundGpNetAngle(0, 0), 0);
});
