import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateGP} from '../dist/calc.js';
import {gpCalculationLines} from '../dist/gp-calculation.js';

const input = (right, left, extra = {}) => ({
  peripheralRight: 80, peripheralLeft: 80, centralRight: right, centralLeft: left, halfLoss: false, ...extra,
});
const line = (rows, id) => rows.find(item => item.id === id);
const getRows = (data, directions = null) => gpCalculationLines({input: data, result: evaluateGP(data), directions});

test('rounded directional sums retain the raw weighted formula and show the rounded official result', () => {
  const data = input(33, 30);
  const directions = {
    peripheral: {right: Array(8).fill(10), left: Array(8).fill(10)},
    central: {right: [5, ...Array(7).fill(4)], left: [2, ...Array(7).fill(4)]},
  };
  const rows = getRows(data, directions);
  assert.equal(line(rows, 'central-right').value, `${directions.central.right.join(' ＋ ')} ＝ 33°`);
  assert.equal(line(rows, 'central-left').value, `${directions.central.left.join(' ＋ ')} ＝ 30°`);
  assert.equal(line(rows, 'central-raw').value, '32.25°');
  assert.equal(line(rows, 'central-official').value, '32°');
  assert.equal(line(rows, 'weighted-formula').value, '（右眼 33° × 3 ＋ 左眼 30°）÷ 4 ＝ 32.25°');
  assert.match(line(rows, 'rounding-rule').value, /各方向.*差し引いた後.*1°単位で四捨五入して合計/);
  assert.match(line(rows, 'rounding-rule').value, /公式基準に従って四捨五入/);
});

test('displayed official values retain handbook grades at 28 and 56 degree rounding boundaries', () => {
  for (const [raw, official, grade] of [
    [28.2, 28, 2], [28.5, 29, 3], [56.2, 56, 3], [56.5, 57, 4],
  ]) {
    const data = input(raw, raw);
    const result = evaluateGP(data);
    const before = structuredClone(result);
    const rows = gpCalculationLines({input: data, result});
    assert.equal(line(rows, 'central-raw').numericValue, raw);
    assert.equal(line(rows, 'central-official').numericValue, official);
    assert.equal(result.grade, grade);
    assert.deepEqual(result, before);
  }
});

test('calculation output has one rounded result and no competing ceiling display', () => {
  for (const data of [input(33.2, 33.2), input(null, 0), input(NaN, 20)]) {
    const rows = getRows(data);
    assert.equal(line(rows, 'central-ceiling'), undefined);
    assert.equal(rows.filter(item => item.kind === 'reference').length, 0);
    assert.equal(rows.filter(item => item.kind === 'official').length, 1);
    assert.doesNotMatch(rows.map(item => `${item.label}：${item.value}`).join('\n'), /切り上げ/);
  }
});

test('the larger central total gets three times the weight, independent of right/left', () => {
  const first = getRows(input(20, 40));
  const swapped = getRows(input(40, 20));
  assert.equal(line(first, 'central-raw').value, '35°');
  assert.equal(line(first, 'central-raw').value, line(swapped, 'central-raw').value);
  assert.equal(line(first, 'weighted-formula').value, '（左眼 40° × 3 ＋ 右眼 20°）÷ 4 ＝ 35°');
  assert.equal(line(swapped, 'weighted-formula').value, '（右眼 40° × 3 ＋ 左眼 20°）÷ 4 ＝ 35°');
});

test('unentered directions and a missing fellow eye are never counted as zero', () => {
  const data = input(null, 0);
  const directions = {central: {right: [1, 2, 3, null, null, null, null, null], left: Array(8).fill(0)}};
  const rows = getRows(data, directions);
  assert.match(line(rows, 'central-right').value, /未計算（3\/8方向入力済み）/);
  assert.match(line(rows, 'weighted-formula').value, /右眼のⅠ／2が未入力/);
  for (const id of ['central-raw', 'central-official']) {
    assert.equal(line(rows, id).value, '未計算');
    assert.equal(line(rows, id).numericValue, null);
  }
  const empty = gpCalculationLines();
  assert.equal(line(empty, 'central-right').value, '未入力');
  assert.equal(line(empty, 'central-official').value, '未計算');
});

test('absent central vision sets I/2 to zero, while I/4 remains an 80-or-less condition', () => {
  const data = input(null, 44, {peripheralRight: null, peripheralRightAbsent: true, centralRightAbsent: true});
  const rows = getRows(data);
  assert.equal(line(rows, 'peripheral-right').numericValue, null);
  assert.match(line(rows, 'peripheral-right').value, /80°以下の条件として扱う/);
  assert.doesNotMatch(line(rows, 'peripheral-right').value, /→ 0°/);
  assert.equal(line(rows, 'central-right').numericValue, 0);
  assert.match(line(rows, 'central-right').value, /→ 0°として計算/);
  assert.equal(line(rows, 'central-raw').value, '33°');
  assert.equal(line(rows, 'central-official').value, '33°');
});

test('peripheral fractional totals are compared as actual values instead of rounded integers', () => {
  const rows = getRows(input(33.2, 33.2, {peripheralRight: 80.01, peripheralLeft: 79.99}));
  assert.match(line(rows, 'peripheral-right').value, /^80\.01°.*80°を超える/);
  assert.match(line(rows, 'peripheral-left').value, /^79\.99°.*80°以下/);
  assert.equal(line(rows, 'central-official').value, '33°');
  assert.match(line(rows, 'rounding-rule').value, /総和を直接入力.*入力値の小数を保持/);
});

test('invalid totals, invalid directions and contradictory sums suppress usable calculated values', () => {
  const cases = [
    [input(NaN, 20), null],
    [input(20, 20, {peripheralRight: -1}), null],
    [input(20, 20), {central: {right: [NaN, ...Array(7).fill(2.5)]}}],
    [input(20, 20), {central: {right: Array(8).fill(3)}}],
  ];
  for (const [data, directions] of cases) {
    const rows = getRows(data, directions);
    for (const id of ['central-raw', 'central-official']) {
      assert.equal(line(rows, id).value, '入力を確認');
      assert.equal(line(rows, id).numericValue, null);
    }
    assert.doesNotMatch(rows.map(item => item.value).join('\n'), /NaN|Infinity/);
  }
});

test('total-input mode does not invent an eight-direction breakdown or mutate inputs', () => {
  const data = input(33.2, 33.2);
  const original = structuredClone(data);
  const rows = getRows(data);
  assert.equal(line(rows, 'central-right').value, '33.2°（総和入力）');
  assert.equal(line(rows, 'central-raw').value, '33.2°');
  assert.equal(line(rows, 'central-official').value, '33°');
  assert.match(line(rows, 'rounding-rule').value, /総和を直接入力.*各方向の内訳がないため入力値の小数を保持/);
  assert.deepEqual(data, original);
});
