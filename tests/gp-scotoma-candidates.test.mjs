import test from 'node:test';
import assert from 'node:assert/strict';
import {
  gpScotomaCandidateStatus, gpSelectedScotomaIntervals,
  gpMergedScotomaDeduction, applyGpScotomaCandidateDepths,
} from '../dist/gp-scotoma-candidates.js';

function fixture() {
  const scotomaComponents = [{id: 'dark-1', label: 1}, {id: 'dark-2', label: 2}];
  const directions = Array.from({length: 8}, (_, index) => {
    const scotomaRegions = [
      {id: 'dark-1', intervals: [{from: index + 2, to: index + 5}]},
      {id: 'dark-2', intervals: [{from: index + 7, to: index + 9}]},
    ];
    return {scotomaRegions, scotomas: scotomaRegions.flatMap(region => region.intervals)};
  });
  const rows = Array.from({length: 8}, () => ({central: {outer: 30, deduct: 0}, peripheral: {outer: 40, deduct: 0}}));
  return {analysis: {scotomaComponents, directions}, rows};
}
const selected = {'dark-1': 'i2-or-more', 'dark-2': 'i4-or-more'};

test('mixed depths apply shallow intervals only to I/2 and deep intervals to both for all eight directions', () => {
  const {analysis, rows} = fixture(), result = applyGpScotomaCandidateDepths(analysis, selected, rows);
  const status = gpScotomaCandidateStatus(analysis, selected);
  assert.equal(status.compatible, true); assert.equal(status.complete, true); assert.equal(status.hasIntervals, true);
  assert.deepEqual(status.unresolved, []); assert.equal(status.excluded, 0);
  for (let i = 0; i < 8; i++) {
    assert.equal(result[i].central.deduct, 5); assert.equal(result[i].peripheral.deduct, 2);
    assert.deepEqual(gpSelectedScotomaIntervals(analysis.directions[i], selected, 'central'), analysis.directions[i].scotomas);
    assert.deepEqual(gpSelectedScotomaIntervals(analysis.directions[i], selected, 'peripheral'), analysis.directions[i].scotomaRegions[1].intervals);
  }
});

test('overlapping shallow and deep intervals are unioned once and clipped independently to each visible outer angle', () => {
  const {analysis, rows} = fixture();
  for (const direction of analysis.directions) {
    direction.scotomaRegions[0].intervals = [{from: 2, to: 10}, {from: 7, to: 9}];
    direction.scotomaRegions[1].intervals = [{from: 6, to: 15}];
    direction.scotomas = direction.scotomaRegions.flatMap(region => region.intervals);
  }
  for (const row of rows) { row.central.outer = 8; row.peripheral.outer = 12; }
  const result = applyGpScotomaCandidateDepths(analysis, selected, rows);
  for (const row of result) {
    assert.equal(row.central.deduct, 6); // I/2 union [2,15], clipped at 8.
    assert.equal(row.peripheral.deduct, 6); // Only I/4 interval [6,15], clipped at 12.
  }
  assert.equal(gpMergedScotomaDeduction([{from: -3, to: 3}, {from: 2, to: 4}, {from: 4, to: 6}, {from: 50, to: 55}, {from: NaN, to: 10}, {from: 10, to: 9}], 20), 6);
  assert.equal(gpMergedScotomaDeduction([{from: 1, to: 4}], null), 0);
});

test('unspecified, partial or invalid depths cannot apply any candidate to both stimuli', () => {
  const {analysis, rows} = fixture(), before = structuredClone(rows);
  for (const decisions of [{}, {'dark-1': 'i2-or-more'}, {'dark-1': 'i4-or-more', 'dark-2': 'unknown'}, {'dark-1': null, 'dark-2': 'excluded'}]) {
    assert.equal(gpScotomaCandidateStatus(analysis, decisions).complete, false);
    assert.throws(() => applyGpScotomaCandidateDepths(analysis, decisions, rows), /深さ/);
  }
  assert.deepEqual(gpSelectedScotomaIntervals(analysis.directions[0], {}, 'central'), []);
  assert.deepEqual(gpSelectedScotomaIntervals(analysis.directions[0], {}, 'peripheral'), []);
  assert.deepEqual(rows, before);
});

test('legacy aggregated dark intervals need new component attribution before automatic application', () => {
  const {analysis, rows} = fixture();
  const legacy = {
    scotomaComponents: [{bbox: {x: 20, y: 20, width: 10, height: 10}}],
    directions: analysis.directions.map(direction => ({scotomas: direction.scotomas})),
  };
  assert.equal(gpScotomaCandidateStatus(legacy, selected).compatible, false);
  assert.throws(() => applyGpScotomaCandidateDepths(legacy, selected, rows), /対応が古い/);
  const unAttributed = structuredClone(analysis); delete unAttributed.directions[3].scotomaRegions;
  assert.equal(gpScotomaCandidateStatus(unAttributed, selected).compatible, false);
  assert.throws(() => applyGpScotomaCandidateDepths(unAttributed, selected, rows), /対応が古い/);
});

test('excluding candidates produces zero deduction and never supplies an implicit depth', () => {
  const {analysis, rows} = fixture(); rows.forEach(row => { row.central.deduct = 4; row.peripheral.deduct = 4; });
  const decisions = {'dark-1': 'excluded', 'dark-2': 'excluded'}, status = gpScotomaCandidateStatus(analysis, decisions);
  assert.equal(status.complete, true); assert.equal(status.excluded, 2);
  const result = applyGpScotomaCandidateDepths(analysis, decisions, rows);
  for (const row of result) { assert.equal(row.central.deduct, 0); assert.equal(row.peripheral.deduct, 0); }
  const partial = applyGpScotomaCandidateDepths(analysis, {'dark-1': 'i2-or-more', 'dark-2': 'excluded'}, rows);
  for (const row of partial) { assert.equal(row.central.deduct, 3); assert.equal(row.peripheral.deduct, 0); }
});

test('candidate application clones numeric rows and keeps independent eye decisions isolated', () => {
  const right = fixture(), left = fixture(), original = structuredClone(right);
  right.rows.forEach(row => { Object.freeze(row.central); Object.freeze(row.peripheral); Object.freeze(row); }); Object.freeze(right.rows);
  const rightDecisions = Object.freeze({...selected}), leftDecisions = {'dark-1': 'i4-or-more', 'dark-2': 'i2-or-more'};
  const rightResult = applyGpScotomaCandidateDepths(right.analysis, rightDecisions, right.rows);
  const leftResult = applyGpScotomaCandidateDepths(left.analysis, leftDecisions, left.rows);
  assert.equal(rightResult[0].peripheral.deduct, 2); assert.equal(leftResult[0].peripheral.deduct, 3);
  assert.notEqual(rightResult, right.rows); assert.notEqual(rightResult[0], right.rows[0]); assert.notEqual(rightResult[0].central, right.rows[0].central);
  assert.deepEqual(right.analysis, original.analysis); assert.deepEqual(right.rows, original.rows); assert.deepEqual(rightDecisions, selected);
  leftDecisions['dark-2'] = 'excluded'; assert.equal(rightResult[0].central.deduct, 5);
});

test('unknown component references, duplicate IDs, invalid IDs and stale decisions are rejected', () => {
  const {analysis, rows} = fixture();
  const cases = [
    value => { value.directions[0].scotomaRegions[0].id = 'dark-99'; },
    value => { value.scotomaComponents[1].id = 'dark-1'; },
    value => { value.scotomaComponents[0].id = 'not-a-candidate'; },
    value => { value.scotomaComponents[0].id = 'dark-0'; },
  ];
  for (const mutate of cases) {
    const invalid = structuredClone(analysis); mutate(invalid);
    assert.equal(gpScotomaCandidateStatus(invalid, selected).compatible, false);
    assert.throws(() => applyGpScotomaCandidateDepths(invalid, selected, rows), /対応が古い/);
  }
  const stale = {...selected, 'dark-99': 'i4-or-more'};
  assert.equal(gpScotomaCandidateStatus(analysis, stale).compatible, false);
  assert.throws(() => applyGpScotomaCandidateDepths(analysis, stale, rows), /対応が古い/);
});

test('invalid row count and target stimulus fail without modifying inputs', () => {
  const {analysis, rows} = fixture();
  assert.throws(() => applyGpScotomaCandidateDepths(analysis, selected, rows.slice(1)), /8方向/);
  assert.throws(() => applyGpScotomaCandidateDepths({...analysis, directions: analysis.directions.slice(1)}, selected, rows), /8方向/);
  assert.throws(() => gpSelectedScotomaIntervals(analysis.directions[0], selected, 'unknown'), /視標/);
});

test('classified candidates outside all eight rays can be applied as zero without discarding their depth labels', () => {
  const {analysis, rows} = fixture();
  for (const direction of analysis.directions) { direction.scotomaRegions = []; direction.scotomas = []; }
  const status = gpScotomaCandidateStatus(analysis, selected);
  assert.equal(status.complete, true); assert.equal(status.hasIntervals, false);
  const result = applyGpScotomaCandidateDepths(analysis, selected, rows);
  for (const row of result) { assert.equal(row.central.deduct, 0); assert.equal(row.peripheral.deduct, 0); }
  assert.deepEqual(selected, {'dark-1': 'i2-or-more', 'dark-2': 'i4-or-more'});
});
