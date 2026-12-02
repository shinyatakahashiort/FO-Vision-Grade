import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveOCRCandidates} from '../dist/photo-ocr-consensus.js';

const reading = (method, raw, confidence = 95) => ({method, raw, confidence});

test('independent exact readings agree after full-width normalization, including valid limits', () => {
  for (const [raw, fullWidth, expected] of [['0', '０', 0], ['26', '２６', 26], ['60', '６０', 60], ['<0', '＜０', 0], ['<26', '＜２６', '<26']]) {
    const result = resolveOCRCandidates([reading('gray', raw, 3), reading('binary', fullWidth, 99), reading('extra', '')]);
    assert.equal(result.status, 'agreement');
    assert.equal(result.value, expected);
    assert.deepEqual(result.options, [{value: expected, methods: ['gray', 'binary']}]);
    assert.equal(result.crossesThreshold, false);
  }
});

test('less than zero and zero agree as zero for the counting tool', () => {
  const result = resolveOCRCandidates([reading('gray', '<0'), reading('binary', '0')]);
  assert.equal(result.status, 'agreement');
  assert.equal(result.value, 0);
  assert.deepEqual(result.options, [{value: 0, methods: ['gray', 'binary']}]);
  assert.equal(result.crossesThreshold, false);
});

test('25 versus 26 flags a threshold-crossing conflict regardless of confidence', () => {
  const result = resolveOCRCandidates([reading('gray', '25', 1), reading('binary', '26', 100)]);
  assert.equal(result.status, 'conflict');
  assert.equal(result.value, null);
  assert.equal(result.crossesThreshold, true);
});

test('less than 26 and exactly 26 also cross the threshold', () => {
  const result = resolveOCRCandidates([reading('gray', '<26'), reading('binary', '26')]);
  assert.equal(result.status, 'conflict');
  assert.equal(result.value, null);
  assert.equal(result.crossesThreshold, true);
});

test('out-of-range, split, decimal, and unread text are never repaired into numbers', () => {
  const raw = ['105', '2 6', '61', '-1', '26.0', '<27', '', ' \n ', null];
  const result = resolveOCRCandidates(raw.map((value, index) => reading('method-' + index, value)));
  assert.deepEqual(result, {value: null, status: 'unread', options: [], crossesThreshold: false});
  assert.deepEqual(resolveOCRCandidates([]), result);
});

test('one valid reading prefills its value while unread results cannot establish agreement', () => {
  for (const [raw, value] of [['0', 0], ['26', 26], ['＜０', 0]]) {
    const result = resolveOCRCandidates([reading('gray', ''), reading('binary', raw, 1), reading('extra', ' ')]);
    assert.equal(result.status, 'single');
    assert.equal(result.value, value);
    assert.deepEqual(result.options, [{value, methods: ['binary']}]);
    assert.equal(result.crossesThreshold, false);
  }
});

test('independent below-threshold readings can establish an exclusion range without inventing a value', () => {
  for (const [a, b, value] of [['<0', '6', '<20'], ['8', '19', '<20'], ['9', '20', '<26'], ['21', '25', '<26'], ['<20', '3', '<20'], ['<26', '25', '<26']]) {
    const result = resolveOCRCandidates([reading('gray', a), reading('binary', b)]);
    assert.equal(result.status, 'below');
    assert.equal(result.value, value);
    assert.equal(result.options.length, 2);
    assert.equal(result.crossesThreshold, false);
  }
});

test('exclusion requires independent methods and never resolves a 25/26 or 0/40 conflict', () => {
  const repeated = resolveOCRCandidates([reading('same', '<0'), reading('same', '6')]);
  assert.equal(repeated.status, 'conflict');
  assert.equal(repeated.value, null);
  for (const [a, b] of [['0', '40'], ['25', '26'], ['<26', '26']]) {
    const result = resolveOCRCandidates([reading('gray', a), reading('binary', b)]);
    assert.equal(result.status, 'conflict');
    assert.equal(result.value, null);
    assert.equal(result.crossesThreshold, true);
  }
  assert.equal(resolveOCRCandidates([reading('gray', ''), reading('binary', '<')]).status, 'unread');
});

test('duplicate readings from one method never establish independent agreement', () => {
  const result = resolveOCRCandidates([reading('gray', '26'), reading('gray', '26'), reading(' gray ', '２６')]);
  assert.equal(result.status, 'single');
  assert.equal(result.value, 26);
  assert.deepEqual(result.options, [{value: 26, methods: ['gray']}]);
});

test('two votes never override a third valid conflicting value', () => {
  const result = resolveOCRCandidates([reading('gray', '25', 1), reading('binary', '26', 100), reading('line', '26', 100)]);
  assert.equal(result.status, 'conflict');
  assert.equal(result.value, null);
  assert.equal(result.crossesThreshold, true);
  assert.deepEqual(result.options, [{value: 25, methods: ['gray']}, {value: 26, methods: ['binary', 'line']}]);
});

test('a preprocessing retry preserves an earlier reading across the counting boundary', () => {
  const result = resolveOCRCandidates([reading('lstm', '26'), reading('legacy', '26'), reading('lstm', '6'), reading('legacy', '6')]);
  assert.equal(result.status, 'conflict');
  assert.equal(result.value, null);
  assert.equal(result.crossesThreshold, true);
  assert.deepEqual(result.options.map(option => option.methods), [['lstm','legacy'],['lstm','legacy']]);
});

test('two recognized digits beginning with 1 establish a teens reading, including same-line spacing', () => {
  for(const [raw,value] of [['10',10],['19',19],['1 7',17],['１　２',12],['1\t9',19]]){
    const result=resolveOCRCandidates([reading('lstm',raw),reading('legacy',String(value))]);
    assert.equal(result.value,value);
    assert.equal(result.status,'agreement');
    assert.equal(result.reason,'teens');
    assert.deepEqual(result.options,[{value,methods:['lstm','legacy']}]);
  }
  const unitsConflict=resolveOCRCandidates([reading('lstm','1 2'),reading('legacy','19')]);
  assert.equal(unitsConflict.value,'<20');
  assert.equal(unitsConflict.status,'below');
  assert.equal(unitsConflict.reason,'teens');
  const single=resolveOCRCandidates([reading('lstm','1 7'),reading('legacy','')]);
  assert.equal(single.value,17);
  assert.equal(single.status,'single');
  assert.equal(single.reason,'teens');
});

test('teens handling never invents a second digit or resolves cross-boundary evidence', () => {
  for(const raw of ['1?', '1O','1<','1 2 3','110','1\n7','2 6']){
    const result=resolveOCRCandidates([reading('lstm',raw),reading('legacy','')]);
    assert.equal(result.value,null);
    assert.equal(result.status,'unread');
    assert.equal(result.reason,undefined);
  }
  const lone=resolveOCRCandidates([reading('lstm','1')]);
  assert.equal(lone.value,1);
  assert.equal(lone.status,'single');
  assert.equal(lone.reason,undefined);
  const crossing=resolveOCRCandidates([reading('lstm','1 7'),reading('legacy','27')]);
  assert.equal(crossing.value,null);
  assert.equal(crossing.status,'conflict');
  assert.equal(crossing.crossesThreshold,true);
  assert.equal(crossing.reason,undefined);
});

test('independent above-threshold candidates retain a range without inventing a sensitivity', () => {
  const result=resolveOCRCandidates([reading('lstm','27'),reading('legacy','29')]);
  assert.equal(result.value,'>=26');
  assert.equal(result.status,'above');
  assert.equal(result.crossesThreshold,false);
  assert.deepEqual(result.options.map(option=>option.value),[27,29]);
  const repeated=resolveOCRCandidates([reading('lstm','27'),reading('lstm','29')]);
  assert.equal(repeated.value,null);
  assert.equal(repeated.status,'conflict');
  const crossed=resolveOCRCandidates([reading('lstm','>=26'),reading('legacy','25')]);
  assert.equal(crossed.value,null);
  assert.equal(crossed.crossesThreshold,true);
});
