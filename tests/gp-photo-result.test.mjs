import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareGpPhotoResult,gpPhotoGroupAfterApply} from '../dist/gp-photo-result.js';

const reading = () => ({
  eye: 'right', peripheral: [38, 40, 46, 48, 53, 52, 51, 48],
  central: [6, 7, 16, 20, 17, 18, 14.2, 13],
  metadata: {eye: 'right', reviewed: true, calibrationConfirmed: true, scotomasConfirmed: true},
});

test('only reviewed net angles are copied and each direction is rounded before summing', () => {
  const input = reading(), result = prepareGpPhotoResult(input);
  assert.equal(result.totals.central, 111);
  assert.equal(result.totals.peripheral, 376);
  assert.equal(input.central[6], 14.2, 'source measurements are not overwritten');
  assert.equal(result.central[6], 14);
  input.central[0] = 99;
  assert.equal(result.central[0], 6);
});

test('photo-result boundaries use rounded directional inputs instead of rounding their aggregate', () => {
  const input = reading();
  input.central = Array(8).fill(33.49);
  input.peripheral = Array(8).fill(33.5);
  const result = prepareGpPhotoResult(input);
  assert.deepEqual(result.central, Array(8).fill(33));
  assert.deepEqual(result.peripheral, Array(8).fill(34));
  assert.equal(result.totals.central, 264);
  assert.equal(result.totals.peripheral, 272);
  assert.notEqual(result.totals.central, Math.round(input.central.reduce((sum, value) => sum + value, 0)));
  assert.equal(input.central[0], 33.49);
  assert.equal(input.peripheral[0], 33.5);
});

test('both raw and rounded totals must remain within the existing 720-degree input limit', () => {
  const input = reading();
  input.peripheral = Array(8).fill(90.01);
  assert.throws(() => prepareGpPhotoResult(input), /720/, 'rounding down must not conceal invalid raw measurements');
  input.peripheral = [...Array(4).fill(90.5), ...Array(4).fill(89.5)];
  assert.throws(() => prepareGpPhotoResult(input), /720/, 'a valid raw total must not produce an out-of-range rounded input');
  input.peripheral = Array(8).fill(90);
  assert.equal(prepareGpPhotoResult(input).totals.peripheral, 720);
});
test('missing, non-numeric and invalid angles cannot become zero', () => {
  for (const value of [null, undefined, '', '0', NaN, Infinity, -1, 101]) {
    const input = reading(); input.central[2] = value;
    assert.throws(() => prepareGpPhotoResult(input));
  }
  const input = reading(); input.peripheral.pop();
  assert.throws(() => prepareGpPhotoResult(input));
  input.peripheral = Array(8);
  assert.throws(() => prepareGpPhotoResult(input));
  input.peripheral = reading().peripheral; delete input.peripheral[3];
  assert.throws(() => prepareGpPhotoResult(input));
});
test('calibration, scotoma and eye reviews are all required', () => {
  for (const flag of ['reviewed', 'calibrationConfirmed', 'scotomasConfirmed']) {
    const input = reading(); input.metadata[flag] = false;
    assert.throws(() => prepareGpPhotoResult(input));
  }
  const input = reading(); input.metadata.eye = 'left';
  assert.throws(() => prepareGpPhotoResult(input));
});
test('an impossible total is rejected while explicit zero measurements remain valid', () => {
  const input = reading(); input.peripheral = Array(8).fill(100);
  assert.throws(() => prepareGpPhotoResult(input));
  input.peripheral = Array(8).fill(0);
  assert.equal(prepareGpPhotoResult(input).totals.peripheral, 0);
});

test('another person or collection cannot combine with the active calculation case', () => {
  const first=reading();Object.assign(first.metadata,{groupId:'gp-000001',collectionId:'gpcol-0123456789abcdef'});
  const result=prepareGpPhotoResult(first),group=gpPhotoGroupAfterApply(result);
  const same=reading();same.eye='left';Object.assign(same.metadata,{...first.metadata,eye:'left'});
  assert.deepEqual(gpPhotoGroupAfterApply(prepareGpPhotoResult(same),group),group);
  same.metadata.groupId='gp-000002';
  assert.throws(()=>gpPhotoGroupAfterApply(prepareGpPhotoResult(same),group),/全入力をクリア/);
  same.metadata.groupId='gp-000001';same.metadata.collectionId='gpcol-fedcba9876543210';
  assert.throws(()=>gpPhotoGroupAfterApply(prepareGpPhotoResult(same),group),/全入力をクリア/);
  assert.throws(()=>gpPhotoGroupAfterApply(prepareGpPhotoResult(reading()),group),/全入力をクリア/);
  assert.equal(gpPhotoGroupAfterApply(prepareGpPhotoResult(same),null).collectionId,'gpcol-fedcba9876543210');
});

test('anonymous group metadata is validated and copied without source identifiers', () => {
  const input=reading();input.metadata.groupId='gp-000001';
  assert.throws(()=>prepareGpPhotoResult(input),/匿名番号/);
  input.metadata.collectionId='gpcol-0123456789abcdef';input.metadata.filename='should-not-cross.jpg';
  const result=prepareGpPhotoResult(input);input.metadata.groupId='gp-999999';
  assert.equal(result.metadata.groupId,'gp-000001');assert.equal(result.metadata.filename,undefined);
});

test('confirmed manual contours preserve explicit central-10 findings separately from measured angles', () => {
  const input=reading();Object.assign(input.metadata,{source:'gp-manual-trace',traceConfirmed:true,traceRevision:8,center10Absent:{central:true,peripheral:false,filename:'excluded.jpg'}});
  const result=prepareGpPhotoResult(input);
  assert.equal(result.totals.central,111,'measured angles are rounded, not fabricated as zero for the grading exception');
  assert.deepEqual(result.metadata.center10Absent,{central:true,peripheral:false});
  assert.equal(result.metadata.source,'gp-manual-trace');assert.equal(result.metadata.traceRevision,8);
  input.metadata.center10Absent.central=false;assert.equal(result.metadata.center10Absent.central,true);
});

test('incomplete trace reviews and automatic special-finding claims cannot cross into the grading form', () => {
  const base={source:'gp-manual-trace',traceConfirmed:true,traceRevision:2,center10Absent:{central:false,peripheral:false}};
  for(const patch of [{traceConfirmed:false},{traceRevision:-1},{traceRevision:NaN},{traceRevision:2.5},{center10Absent:null},{center10Absent:{central:true}},{center10Absent:{central:'yes',peripheral:false}}]){
    const input=reading();Object.assign(input.metadata,base,patch);assert.throws(()=>prepareGpPhotoResult(input),/トレース/);
  }
  const input=reading();input.metadata.center10Absent={central:false,peripheral:true};
  assert.throws(()=>prepareGpPhotoResult(input),/確認済みトレース/);
});
