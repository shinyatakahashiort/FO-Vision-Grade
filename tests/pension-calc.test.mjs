import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateAuto as handbookAuto, evaluateAcuity as handbookAcuity} from '../dist/calc.js';
import {
  evaluatePensionAuto, evaluatePensionGP, evaluatePensionAcuity,
  evaluatePensionCombined, combinePensionReferences,
} from '../dist/pension-calc.js';

const healed = {healingStatus: 'healed'};
const unhealed = {healingStatus: 'unhealed'};
const auto = (e, r, l, options = healed) => evaluatePensionAuto({esterman: e, right: r, left: l}, options);
const acuity = (right, left, options = healed) => evaluatePensionAcuity({right, left}, options);
const gp = (pr, pl, cr, cl, extra = {}, options = healed) => evaluatePensionGP({
  peripheralRight: pr, peripheralLeft: pl, centralRight: cr, centralLeft: cl,
  halfLoss: false, centralFiveDegreeEquivalent: false, ...extra,
}, options);
function expect(result, grade, reference) {
  assert.equal(result.status, 'complete', result.reason);
  assert.equal(result.grade, grade, result.reason);
  assert.equal(result.details.referenceNumber, reference);
  assert.equal(result.details.system, 'pension');
}

test('pension automatic perimetry uses its own 1/2/3/allowance boundaries', () => {
  for (const [e, c, grade, ref] of [
    [70, 20, 1, 1], [70, 21, 2, 2], [70, 40, 2, 2], [70, 41, 3, 6],
    [71, 68, 'allowance', 9], [100, 68, 'allowance', 9], [101, 41, null, null],
    [120, 40, 'allowance', 9], [120, 41, null, null],
  ]) expect(auto(e, c, c), grade, ref);
  assert.equal(handbookAuto({esterman: 70, right: 20, left: 20}).grade, 2);
});

test('pension central counts and angles round the final 3:1 weighted value, including exact halves', () => {
  expect(auto(70, 21, 18), 1, 1);
  expect(auto(70, 21, 19), 2, 2);
  assert.equal(auto(70, 21, 19).details.centralRaw, 20.5);
  expect(auto(70, 54, 0), 3, 6);
  expect(gp(80, 80, 38, 0), 2, 2); // 28.5 -> 29
  expect(gp(80, 80, 75, 0), 2, 2); // 56.25 -> 56
  expect(gp(80, 80, 75, 1), 3, 6); // 56.5 -> 57
  expect(gp(80, 80, 28.1, 29.7), 2, 2); // decimal inputs -> 29
});

test('GP separates bilateral peripheral conditions, central routes and binocular half-area loss', () => {
  expect(gp(80, 80, 28, 28), 1, 1);
  expect(gp(80, 80, 29, 29), 2, 2);
  expect(gp(80, 80, 56, 56), 2, 2);
  expect(gp(80, 80, 57, 57), 3, 6);
  expect(gp(80.01, 80, 28, 28), 'allowance', 9);
  expect(gp(80, 80.01, 56, 56), 'allowance', 9);
  expect(gp(81, 81, 57, 57), null, null);
  expect(gp(81, 81, 57, 57, {halfLoss: true}), 'allowance', 9);
  assert.equal(gp(81, 81, 57, 57, {halfLoss: null}).status, 'partial');
});

test('GP independent central-five-degree area route is reference4, not numerical reference2', () => {
  expect(gp(100, 100, 60, 60, {centralFiveDegreeEquivalent: true}), 2, 4);
  expect(gp(80, 80, 40, 40, {centralFiveDegreeEquivalent: true}), 2, 2);
  expect(gp(80, 80, 20, 20, {centralFiveDegreeEquivalent: true}), 1, 1);
  const unknown = gp(100, 100, 60, 60, {centralFiveDegreeEquivalent: null});
  assert.equal(unknown.status, 'partial');
  assert.deepEqual(unknown.possibleGrades, [2, null]);
  assert.deepEqual(unknown.details.possibleReferenceNumbers, [4, null]);
  // An angle total alone does not establish the concentric/ring-defect area criterion.
  expect(gp(100, 100, 40, 40), 'allowance', 9);
});

test('GP absent-center flags and clinical-review status are preserved separately', () => {
  expect(gp(null, null, null, null, {
    peripheralRightAbsent: true, peripheralLeftAbsent: true,
    centralRightAbsent: true, centralLeftAbsent: true,
  }), 1, 1);
  const review = gp(80, 80, 20, 20, {requiresClinicalReview: true});
  assert.equal(review.status, 'partial');
  assert.equal(review.grade, null);
  assert.equal(review.details.referenceNumber, 1);
  assert.match(review.reason, /医師に確認/);
});

test('allowance-equivalent severity depends on healing, without changing its reference number', () => {
  expect(auto(100, 68, 68, healed), 'allowance', 9);
  expect(auto(100, 68, 68, unhealed), 3, 9);
  const unknown = auto(100, 68, 68, {});
  assert.equal(unknown.status, 'partial');
  assert.deepEqual(unknown.possibleGrades, [3, 'allowance']);
  assert.equal(unknown.details.referenceNumber, 9);
  assert.equal(unknown.details.measurementStatus, 'complete');
  assert.equal(unknown.details.needsHealingStatus, true);
  assert.equal(unknown.details.baseGrade, 'allowance');
  expect(auto(70, 68, 68, {}), 3, 6); // Direct 3rd-grade condition needs no treatment inference.
});

test('pension acuity differentiates HM/LP/NLP from CF at both special boundaries', () => {
  for (const low of ['NLP', 'LP', 'HM', 0, '0']) {
    expect(acuity('0.04', low), 1, 1);
    expect(acuity('0.08', low), 2, 2);
  }
  for (const low of ['CF', '0.01', '0.001', 0.001]) {
    expect(acuity('0.04', low), 2, 2);
    expect(acuity('0.08', low), 3, 5);
  }
  expect(acuity('CF', 'CF'), 1, 1);
});

test('pension acuity retains all relevant reference numbers, including sub-allowance reference13', () => {
  for (const [r, l, grade, ref] of [
    ['0.03', '0.03', 1, 1], ['0.04', '0.04', 2, 2], ['0.07', '0.07', 2, 2],
    ['0.1', '0.02', 3, 5], ['0.1', '0.1', 3, 6],
    ['0.7plus', '0.02', 'allowance', 8], ['0.6', '0.6', 'allowance', 9],
    ['0.7plus', '0.06', 'allowance', 9], ['0.7plus', '0.1', 'allowance', 10],
    ['0.7plus', '0.6', null, 13], ['0.7plus', '0.7plus', null, null],
  ]) { expect(acuity(r, l), grade, ref); expect(acuity(l, r), grade, ref); }
});

test('pension uses literal decimal acuity, not handbook 0.15 normalization', () => {
  const p = acuity('0.15', '0.15');
  expect(p, 'allowance', 9);
  assert.equal(p.details.rightValue, 0.15);
  assert.equal(p.details.better, 0.15);
  assert.match(p.reason, /0\.15の原値/);
  assert.equal(handbookAcuity({right: '0.15', left: '0.15'}).grade, 4);
  expect(acuity('0.015', '0.015'), 1, 1);
  expect(acuity('0.071', '0.071'), 3, 6);
  expect(acuity('0.101', '0.101'), 'allowance', 9);
  assert.equal(acuity('0.1P', '0.1').status, 'invalid');
});

test('same standalone grade can have different pension combination outcomes', () => {
  const fieldSecond = auto(70, 40, 40);
  const strongerThird = acuity('0.1', '0.02');
  const otherThird = acuity('0.1', '0.1');
  assert.equal(strongerThird.grade, otherThird.grade);
  expect(evaluatePensionCombined(strongerThird, fieldSecond, healed), 1, 1); // 5 + 2 -> 1
  expect(evaluatePensionCombined(otherThird, fieldSecond, healed), 2, 2); // 6 + 2 -> 2
  expect(evaluatePensionCombined(otherThird, auto(70, 68, 68), healed), 2, 4); // 6 + 6 -> 4
});

test('two allowance-equivalent components can combine to pension3 before healing is applied', () => {
  const a = acuity('0.2', '0.02', {}); // 8
  const f = auto(100, 68, 68, {}); // 9
  assert.equal(a.status, 'partial');
  assert.equal(f.status, 'partial');
  const combined = evaluatePensionCombined(a, f);
  expect(combined, 3, 7);
  assert.equal(combined.details.needsHealingStatus, false);
  assert.equal(combined.details.acuityReferenceNumber, 8);
  assert.equal(combined.details.fieldReferenceNumber, 9);
  // A promoted standalone3 result remains ref8/ref9; it must not become ref6 + ref6.
  expect(evaluatePensionCombined(acuity('0.2', '0.02', unhealed), auto(100, 68, 68, unhealed)), 3, 7);
});

test('combination can remain treatment-dependent and preserves nonqualifying-but-referenced acuity', () => {
  const combined = evaluatePensionCombined(acuity('0.7plus', '0.1', {}), auto(100, 68, 68, {})); // 10+9 -> 8
  assert.equal(combined.status, 'partial');
  assert.deepEqual(combined.possibleGrades, [3, 'allowance']);
  assert.equal(combined.details.referenceNumber, 8);
  expect(evaluatePensionCombined(acuity('0.7plus', '0.6'), auto(100, 68, 68), healed), 'allowance', 9); //13+9 ->9
});

test('missing inputs remain missing; a selected method and valid components are required', () => {
  assert.equal(evaluatePensionAuto().status, 'empty');
  assert.equal(evaluatePensionGP().status, 'empty');
  assert.equal(evaluatePensionAcuity().status, 'empty');
  assert.equal(evaluatePensionCombined().status, 'empty');
  const pending = auto(70, null, null);
  assert.equal(pending.status, 'partial');
  assert.deepEqual(pending.possibleGrades, [1, 2, 3]);
  assert.equal(pending.details.central, null);
  assert.equal(evaluatePensionCombined(acuity('0.03', '0.03'), evaluatePensionAuto(), healed).status, 'partial');
  assert.equal(evaluatePensionCombined(handbookAcuity({right: '0.03', left: '0.03'}), auto(70, 20, 20), healed).status, 'invalid');
  assert.equal(evaluatePensionCombined(acuity('0.03', '0.03'), handbookAuto({esterman: 70, right: 20, left: 20}), healed).status, 'invalid');
  assert.equal(evaluatePensionCombined(auto(70, 20, 20), gp(80, 80, 20, 20), healed).status, 'invalid');
});

test('inputs reject invalid numbers, flags and treatment status without silently treating them as zero', () => {
  for (const invalid of [-1, 121, 0.5, NaN, Infinity, '70', '', false]) assert.equal(auto(invalid, 20, 20).status, 'invalid');
  for (const invalid of [-1, 69, 20.5, NaN, Infinity, '20', '', false]) assert.equal(auto(70, invalid, 20).status, 'invalid');
  assert.equal(gp(721, 80, 20, 20).status, 'invalid');
  assert.equal(gp(80, 80, 20, 20, {centralFiveDegreeEquivalent: 'yes'}).status, 'invalid');
  assert.equal(gp(80, 80, 20, 20, {requiresClinicalReview: 'true'}).status, 'invalid');
  assert.equal(auto(70, 20, 20, {healingStatus: 'fixed'}).status, 'invalid');
  for (const invalid of [-1, NaN, Infinity, false, '0.1P', 'HM ', '<0.1']) assert.equal(acuity(invalid, '0.1').status, 'invalid');
});

test('official reference-table cells preserve bilateral symmetry and exact code distinctions', () => {
  for (const [a, b, reference] of [[2, 5, 1], [2, 6, 2], [4, 8, 4], [5, 5, 3], [6, 6, 4], [8, 9, 7], [9, 9, 7], [9, 10, 8], [10, 10, 9], [13, 9, 9]]) {
    assert.equal(combinePensionReferences(a, b), reference);
    assert.equal(combinePensionReferences(b, a), reference);
  }
  assert.equal(combinePensionReferences(1, null), 1);
  assert.equal(combinePensionReferences(null, 13), 13);
  assert.equal(combinePensionReferences(null, null), null);
  for (const invalid of [undefined, 0, 14, 1.5, '2', NaN]) assert.throws(() => combinePensionReferences(invalid, 2));
});
