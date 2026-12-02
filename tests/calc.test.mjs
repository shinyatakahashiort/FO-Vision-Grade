import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateAuto, evaluateGP, evaluateAcuity, combineResults, weighted, countThreshold} from '../dist/calc.js';

const auto = (e, r, l) => evaluateAuto({esterman: e, right: r, left: l});
const gp = (pr, pl, cr, cl, halfLoss = false, rest = {}) => evaluateGP({
  peripheralRight: pr, peripheralLeft: pl, centralRight: cr, centralLeft: cl, halfLoss, ...rest,
});
const acuity = (right, left) => evaluateAcuity({right, left});
const complete = (actual, grade) => {
  assert.equal(actual.status, 'complete', actual.reason);
  assert.equal(actual.grade, grade, actual.reason);
  assert.deepEqual(actual.possibleGrades, [grade]);
};

test('weighted uses the eye with more vision, rounds halves up, and never treats blanks as zero', () => {
  assert.deepEqual(weighted(27, 0), {raw: 20.25, value: 20});
  assert.deepEqual(weighted(27, 1), {raw: 20.5, value: 21});
  assert.deepEqual(weighted(54, 0), {raw: 40.5, value: 41});
  assert.deepEqual(weighted(10, 30), {raw: 25, value: 25});
  assert.deepEqual(weighted(null, 30), {raw: null, value: null});
  assert.deepEqual(weighted(undefined, undefined), {raw: null, value: null});
  assert.throws(() => weighted(-1, 10));
  assert.throws(() => weighted(NaN, 10));
  assert.throws(() => weighted('30', 10));
});

test('automatic perimetry covers every national grade threshold, including the independent central 5th-grade route', () => {
  for (const [e, c, expected] of [
    [0, 0, 2], [70, 20, 2], [70, 21, 3], [70, 40, 3], [70, 41, 4], [70, 68, 4],
    [71, 0, 5], [71, 68, 5], [100, 68, 5], [101, 0, 5], [101, 40, 5], [101, 41, null], [120, 68, null],
  ]) complete(auto(e, c, c), expected);
});

test('rounding changes the automatic-perimetry grade at 20.5 and 40.5', () => {
  complete(auto(70, 27, 0), 2);
  complete(auto(70, 27, 1), 3);
  complete(auto(70, 53, 2), 3);
  complete(auto(70, 54, 0), 4);
});

test('automatic perimetry preserves uncertainty rather than imputing zero', () => {
  assert.equal(auto(null, null, null).status, 'empty');
  assert.deepEqual(auto(70, null, null).possibleGrades, [2, 3, 4]);
  assert.equal(auto(70, null, null).grade, null);
  assert.equal(auto(70, null, null).status, 'partial');
  complete(auto(71, null, null), 5);
  complete(auto(100, null, null), 5);
  assert.deepEqual(auto(101, null, null).possibleGrades, [5, null]);
  assert.equal(auto(101, null, null).status, 'partial');
  assert.deepEqual(auto(null, 20, 20).possibleGrades, [2, 5]);
  assert.deepEqual(auto(null, 40, 40).possibleGrades, [3, 5]);
  assert.deepEqual(auto(null, 68, 68).possibleGrades, [4, 5, null]);
  complete(auto(70, 68, null), 4); // C is at least 51, whatever the missing eye.
  assert.equal(auto(70, null, 0).details.central, null);
});

test('automatic input validation rejects out-of-range, fractional, nonnumeric and nonfinite counts', () => {
  for (const e of [-1, 121, 70.5, NaN, Infinity, '70', '', true]) {
    assert.equal(auto(e, 20, 20).status, 'invalid');
  }
  for (const c of [-1, 69, 20.5, NaN, Infinity, '20', '', false]) {
    assert.equal(auto(70, c, 20).status, 'invalid');
    assert.equal(auto(70, 20, c).status, 'invalid');
  }
});

test('GP uses both I/4 totals and rounded central thresholds, without rounding peripheral totals', () => {
  complete(gp(80, 80, 28, 28), 2);
  complete(gp(80, 80, 29, 29), 3);
  complete(gp(80, 80, 56, 56), 3);
  complete(gp(80, 80, 57, 57), 4);
  complete(gp(80.01, 80, 28, 28), 5);
  complete(gp(80, 80.01, 57, 57), null);
  complete(gp(81, 81, 56, 56), 5);
  complete(gp(81, 81, 57, 57), null);
  complete(gp(81, 81, 100, 100, true), 5);
  complete(gp(80, 80, 38, 0), 3); // 28.5 -> 29
  complete(gp(80, 80, 75, 0), 3); // 56.25 -> 56
  complete(gp(80, 80, 75, 1), 4); // 56.5 -> 57
});

test('GP absent-center rules keep I/4 as a condition and set I/2 to zero', () => {
  const absent = gp(null, 80, null, 0, false, {peripheralRightAbsent: true, centralRightAbsent: true});
  complete(absent, 2);
  assert.equal(absent.details.peripheralRight, null);
  assert.equal(absent.details.peripheralRightCondition, true);
  assert.equal(absent.details.centralRight, 0);
  assert.equal(absent.details.centralRightInput, null);
  const bothAbsent = evaluateGP({
    peripheralRightAbsent: true, peripheralLeftAbsent: true,
    centralRightAbsent: true, centralLeftAbsent: true,
  });
  complete(bothAbsent, 2);
  complete(gp(null, 81, null, null, true, {peripheralRightAbsent: true}), 5);
});

test('GP distinguishes unknown half-area loss and missing second-eye data', () => {
  assert.equal(evaluateGP().status, 'empty');
  const peripheralOnly = gp(80, 80, null, null, null);
  assert.equal(peripheralOnly.status, 'partial');
  assert.deepEqual(peripheralOnly.possibleGrades, [2, 3, 4]);
  assert.equal(peripheralOnly.grade, null);
  complete(gp(81, null, 28, 28, null), 5);
  assert.deepEqual(gp(80, null, 28, 28, false).possibleGrades, [2, 5]);
  assert.deepEqual(gp(81, null, 57, 57, null).possibleGrades, [5, null]);
  complete(gp(81, null, 57, 57, false), null);
  complete(gp(81, null, null, null, true), 5);
  assert.deepEqual(gp(null, null, null, null, true).possibleGrades, [2, 3, 4, 5]);
  assert.equal(gp(null, null, null, null, true).status, 'partial');
  complete(gp(80, 80, 100, null, false), 4); // C cannot fall below 75.
});

test('GP input validation includes flags and continuous valid angle sums', () => {
  complete(gp(80, 80, 28.5, 28.5), 3);
  for (const angle of [-0.1, 720.01, NaN, Infinity, '80', '']) {
    assert.equal(gp(angle, 80, 28, 28).status, 'invalid');
    assert.equal(gp(80, 80, angle, 28).status, 'invalid');
  }
  assert.equal(gp(80, 80, 28, 28, 'false').status, 'invalid');
  assert.equal(evaluateGP({peripheralRightAbsent: 'true'}).status, 'invalid');
});

test('acuity differentiates hand motion from counting fingers at the special 0.04 and 0.08 thresholds', () => {
  for (const low of ['NLP', 'LP', 'HM']) {
    complete(acuity('0.04', low), 2);
    complete(acuity('0.08', low), 3);
  }
  for (const low of ['CF', '0.01']) {
    complete(acuity('0.04', low), 3);
    complete(acuity('0.08', low), 4);
  }
  complete(acuity('CF', 'CF'), 1);
  complete(acuity('HM', 'NLP'), 1);
});

test('all standard visual acuities cross the correct boundaries for matched eyes and a hand-motion fellow eye', () => {
  // Independent expected table from the official visual-acuity conversion chart.
  const table = [
    ['NLP', 1, 1], ['LP', 1, 1], ['HM', 1, 1], ['CF', 1, 1], ['0.01', 1, 1],
    ['0.02', 2, 2], ['0.03', 2, 2], ['0.04', 3, 2], ['0.05', 3, 3],
    ['0.06', 3, 3], ['0.07', 3, 3], ['0.08', 4, 3], ['0.09', 4, 4], ['0.1', 4, 4], ['0.15', 4, 4],
    ['0.2', null, 5], ['0.3', null, 6], ['0.4', null, 6], ['0.5', null, 6], ['0.6', null, 6], ['0.7plus', null, null],
  ];
  for (const [code, matchedGrade, handMotionGrade] of table) {
    complete(acuity(code, code), matchedGrade);
    complete(acuity(code, 'HM'), handMotionGrade);
  }
  for (const better of ['0.2', '0.3', '0.4', '0.5', '0.6']) {
    complete(acuity(better, '0.02'), better === '0.2' ? 5 : 6);
    complete(acuity(better, '0.03'), null);
  }
});

test('0.15 follows the national Q&A while retaining the original acuity in results', () => {
  for (const other of ['HM', 'CF', '0.02', '0.1', '0.15']) {
    complete(acuity('0.15', other), 4);
    complete(acuity(other, '0.15'), 4);
  }
  const normalized = acuity('0.15', '0.02');
  assert.equal(normalized.details.right, '0.15');
  assert.equal(normalized.details.rightValue, 0.1);
  assert.equal(normalized.details.better, 0.1);
  assert.match(normalized.reason, /0\.15.*0\.1として/);
  complete(acuity('0.2', '0.02'), 5); // 0.2 is not rounded down.
  for (const better of ['0.2', '0.3', '0.6', '0.7plus']) {
    const unaffected = acuity('0.15', better);
    complete(unaffected, null);
    assert.equal(unaffected.details.left, better);
    assert.match(unaffected.reason, /0\.15.*0\.1として/);
  }
  const partial = acuity('', '0.15');
  assert.equal(partial.status, 'partial');
  assert.equal(partial.grade, null);
  assert.deepEqual(partial.possibleGrades, [4, null]);
  assert.match(partial.reason, /0\.15.*0\.1として/);
});

test('acuity does not accept unsupported arbitrary decimals or count an absent entry as zero', () => {
  assert.equal(acuity('', '').status, 'empty');
  assert.equal(acuity('0.04', '').status, 'partial');
  assert.equal(acuity('0.04', '').grade, null);
  assert.deepEqual(acuity('0.04', '').possibleGrades, [2, 3, 4, null]);
  assert.equal(acuity('0.7plus', '').status, 'partial');
  assert.deepEqual(acuity('0.7plus', '').possibleGrades, [null]);
  for (const unsupported of ['0', '0.001', '0.015', '0.12', '0.19', '0.2P', '0.7', 'HM ', 0.04, NaN, false]) {
    assert.equal(acuity(unsupported, '0.04').status, 'invalid');
  }
});

test('left/right swaps preserve every fully entered acuity and automatic-perimetry outcome', () => {
  const codes = ['NLP', 'LP', 'HM', 'CF', '0.01', '0.02', '0.03', '0.04', '0.05', '0.06', '0.07', '0.08', '0.09', '0.1', '0.15', '0.2', '0.3', '0.4', '0.5', '0.6', '0.7plus'];
  for (const r of codes) for (const l of codes) assert.equal(acuity(r, l).grade, acuity(l, r).grade);
  for (let r = 0; r <= 68; r += 1) {
    for (let l = 0; l <= 68; l += 1) {
      for (const e of [70, 71, 100, 101]) assert.equal(auto(e, r, l).grade, auto(e, l, r).grade);
    }
  }
  for (const [pr, pl, cr, cl] of [[80, 81, 20, 30], [80, 79, 75, 1], [200, 50, 100, 10]]) {
    assert.equal(gp(pr, pl, cr, cl).grade, gp(pl, pr, cl, cr).grade);
  }
});

test('all acuity/field combinations use the official index addition table', () => {
  const acuityResults = [
    acuity('0.01', '0.01'), acuity('0.02', '0.02'), acuity('0.04', '0.04'),
    acuity('0.1', '0.1'), acuity('0.2', '0.02'), acuity('0.6', '0.02'), acuity('0.7plus', '0.7plus'),
  ];
  const fieldResults = [auto(70, 20, 20), auto(70, 40, 40), auto(70, 68, 68), auto(100, null, null), auto(120, 68, 68)];
  const expected = [
    [1, 1, 1, 1, 1], [1, 1, 2, 2, 2], [1, 2, 2, 3, 3],
    [2, 2, 3, 4, 4], [2, 3, 4, 4, 5], [2, 3, 4, 5, 6], [2, 3, 4, 5, null],
  ];
  acuityResults.forEach((a, row) => fieldResults.forEach((f, col) => complete(combineResults(a, f), expected[row][col])));
  assert.equal(combineResults(acuityResults[2], fieldResults[2]).details.totalIndex, 11);
});

test('combined output distinguishes missing, invalid and confirmed non-qualifying components', () => {
  assert.equal(combineResults().status, 'empty');
  assert.equal(combineResults(acuity('0.01', '0.01'), evaluateAuto()).status, 'partial');
  assert.equal(combineResults(evaluateAcuity(), auto(71, null, null)).status, 'partial');
  assert.equal(combineResults(acuity('0.1', '0.1'), auto(70, null, null)).grade, null);
  assert.equal(combineResults(acuity('0.12', '0.1'), auto(100, null, null)).status, 'invalid');
  complete(combineResults(acuity('0.15', '0.1'), auto(70, 68, 68)), 3);
  complete(combineResults(acuity('0.1', '0.1'), auto(120, 68, 68)), 4);
});

test('10-2 counting includes 26dB, preserves less-than tokens and validates all 68 points', () => {
  const values = Array(68).fill('25');
  values[0] = '26'; values[1] = 26; values[2] = 27.5; values[3] = '<0';
  values[4] = '<1'; values[5] = '<2'; values[6] = '<3'; values[7] = '<26'; values[8] = '２６';
  const before = [...values];
  assert.equal(countThreshold(values), 4);
  assert.deepEqual(values, before);
  assert.equal(countThreshold(Array(68).fill(0)), 0);
  assert.equal(countThreshold(Array(68).fill(26)), 68);
  assert.throws(() => countThreshold(Array(67).fill(26)));
  assert.throws(() => countThreshold(Array(69).fill(26)));
  assert.throws(() => countThreshold(Array(68)));
  assert.throws(() => countThreshold(null));
  for (const bad of ['', ' ', '2 6', '<27', '<99', '-1', -1, null, undefined, NaN, Infinity, true, '26dB', 'text']) {
    const input = Array(68).fill(26); input[25] = bad;
    assert.throws(() => countThreshold(input), undefined, `must reject ${String(bad)}`);
  }
});
