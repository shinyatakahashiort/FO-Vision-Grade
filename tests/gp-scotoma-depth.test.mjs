import test from 'node:test';
import assert from 'node:assert/strict';
import {GP_SCOTOMA_DEPTH_OPTIONS,gpScotomaDepthOption,gpScotomaAppliesTo,gpScotomaDepthLabel,hasCompleteGpScotomaDepths} from '../dist/gp-scotoma-depth.js';

test('depth categories have explicit distinct visibility meanings and immutable assignments', () => {
  assert.deepEqual(GP_SCOTOMA_DEPTH_OPTIONS.map(o => [o.value, o.label, o.appliesTo]), [
    ['i2-or-more', 'Ⅰ／2以上', 'central'], ['i4-or-more', 'Ⅰ／4以上', 'both'],
  ]);
  assert.match(gpScotomaDepthOption('i2-or-more').description, /Ⅰ／4では見える/);
  assert.match(gpScotomaDepthOption('i4-or-more').description, /Ⅰ／4でも見えない/);
  assert.equal(gpScotomaDepthOption('both'), null);
  assert.throws(() => {GP_SCOTOMA_DEPTH_OPTIONS[0].appliesTo = 'both';}, TypeError);
  assert.equal(gpScotomaAppliesTo({depth: 'i2-or-more'}), 'central');
  assert.equal(gpScotomaAppliesTo({depth: 'i4-or-more'}), 'both');
});

test('legacy stimulus assignments remain visibly unspecified depth, not inferred observations', () => {
  for (const appliesTo of ['central', 'peripheral', 'both']) {
    assert.equal(gpScotomaAppliesTo({appliesTo}), appliesTo);
    assert.match(gpScotomaDepthLabel({appliesTo}), /深さ未指定.*従来/);
    assert.equal(hasCompleteGpScotomaDepths({reviewed: true, absent: false, regions: [{appliesTo}]}), false);
  }
  assert.equal(gpScotomaDepthLabel({depth: 'i2-or-more'}), 'Ⅰ／2以上');
  assert.equal(gpScotomaDepthLabel({depth: 'i4-or-more'}), 'Ⅰ／4以上');
});

test('depth labels require reviewed explicit choices or confirmed absence', () => {
  const layer = {reviewed: true, absent: false, regions: [{depth: 'i2-or-more'}, {depth: 'i4-or-more', appliesTo: 'both'}]};
  assert.equal(hasCompleteGpScotomaDepths(layer), true);
  assert.equal(hasCompleteGpScotomaDepths({...layer, reviewed: false}), false);
  assert.equal(hasCompleteGpScotomaDepths({...layer, regions: [...layer.regions, {appliesTo: 'both'}]}), false);
  assert.equal(hasCompleteGpScotomaDepths({...layer, regions: [{depth: 'i2-or-more', appliesTo: 'both'}]}), false);
  assert.equal(hasCompleteGpScotomaDepths({reviewed: true, absent: true, regions: []}), true);
  assert.equal(hasCompleteGpScotomaDepths({reviewed: true, absent: false, regions: []}), false);
  assert.equal(hasCompleteGpScotomaDepths({reviewed: false, absent: true, regions: []}), false);
});
