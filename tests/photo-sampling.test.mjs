import test from 'node:test';
import assert from 'node:assert/strict';
import {samplePhotoCell} from '../dist/photo-sampling.js';

function image(width, height, pixel) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) data.set(pixel(x, y), (y * width + x) * 4);
  return {data, width, height};
}
const at = (image, x, y) => Array.from(image.data.slice((y * image.width + x) * 4, (y * image.width + x) * 4 + 4));
const frame = [100, 0, 0, 0, 100, 0, 0, 0, 1];
const white = [255, 255, 255, 255];

test('aligned sampling preserves source pixel values without a half-pixel shift', () => {
  const source = image(100, 100, (x, y) => [x, y, 88, 255]);
  const original = new Uint8ClampedArray(source.data);
  const crop = samplePhotoCell(source, frame, .5, .5, 42, 40);
  assert.equal(crop.width, 42); assert.equal(crop.height, 40);
  assert.deepEqual(at(crop, 12, 13), [41, 43, 88, 255]);
  assert.deepEqual(at(crop, 29, 26), [58, 56, 88, 255]);
  assert.deepEqual(at(crop, 20, 19), [49, 49, 88, 255]);
  assert.deepEqual(at(crop, 11, 19), white);
  assert.deepEqual(at(crop, 30, 19), white);
  assert.deepEqual(source.data, original, 'source pixels must not be modified');
});

test('ninety-degree rotation is rectified using the same source positions as the grid', () => {
  const source = image(100, 100, (x, y) => [x, y, 88, 255]);
  const rotatedFrame = [0, -100, 100, 100, 0, 0, 0, 0, 1];
  const crop = samplePhotoCell(source, rotatedFrame, .5, .5, 42, 40);
  assert.deepEqual(at(crop, 12, 13), [56, 41, 88, 255]);
  assert.deepEqual(at(crop, 29, 26), [43, 58, 88, 255]);
});

test('fractional image coordinates are bilinearly interpolated', () => {
  const source = image(64, 64, (x, y) => [x * 4, y * 4, 90, 255]);
  const shifted = [100, 0, -17.75, 0, 100, -17.5, 0, 0, 1];
  const crop = samplePhotoCell(source, shifted, .5, .5, 42, 40);
  assert.deepEqual(at(crop, 12, 13), [93, 102, 90, 255]);
});

test('samples outside the photograph and destination padding remain opaque white', () => {
  const source = image(16, 16, () => [0, 0, 0, 255]);
  const crop = samplePhotoCell(source, frame, 0, 0, 42, 40);
  assert.deepEqual(at(crop, 12, 13), white);
  assert.deepEqual(at(crop, 20, 20), white);
  assert.deepEqual(at(crop, 21, 20), [0, 0, 0, 255]);
  for (let y = 0; y < 40; y++) for (let x = 0; x < 42; x++) {
    if (x < 12 || x >= 30 || y < 10 || y >= 30) assert.deepEqual(at(crop, x, y), white);
    assert.equal(at(crop, x, y)[3], 255);
  }
});

test('local photo aspect ratio is preserved rather than filling the output rectangle', () => {
  const source = image(1000, 100, () => [0, 0, 0, 255]);
  const wideFrame = [1000, 0, 0, 0, 100, 0, 0, 0, 1];
  const crop = samplePhotoCell(source, wideFrame, .5, .5, 100, 60);
  const painted = [];
  for (let y = 0; y < 60; y++) for (let x = 0; x < 100; x++) if (at(crop, x, y)[0] === 0) painted.push({x, y});
  assert.equal(Math.min(...painted.map(p => p.x)), 12);
  assert.equal(Math.max(...painted.map(p => p.x)), 87);
  assert.equal(Math.min(...painted.map(p => p.y)), 27);
  assert.equal(Math.max(...painted.map(p => p.y)), 32);
});

test('transparent source pixels are composited on white before interpolation', () => {
  const transparent = image(100, 100, () => [0, 0, 0, 0]);
  assert.ok(samplePhotoCell(transparent, frame, .5, .5, 42, 40).data.every(value => value === 255));
  const partial = image(100, 100, () => [120, 10, 20, 128]);
  assert.deepEqual(at(samplePhotoCell(partial, frame, .5, .5, 42, 40), 20, 19), [187, 132, 137, 255]);
});

test('asymmetric bounds sample the specified side of a threshold', () => {
  const source = image(100, 100, (x, y) => [x, y, 88, 255]);
  const crop = samplePhotoCell(source, frame, .5, .5, 42, 40, {left: .03, right: .15, top: .04, bottom: .104});
  assert.deepEqual(at(crop, 12, 13), [47, 46, 88, 255]);
  assert.deepEqual(at(crop, 29, 26), [64, 59, 88, 255]);
});

test('a wider custom window includes more source area while retaining padding', () => {
  const source = image(100, 100, (x, y) => [x, y, 88, 255]);
  const crop = samplePhotoCell(source, frame, .5, .5, 44, 40, {width: .195, height: .19});
  // Available 20x20 pixels fit the 19.5:19 source window, centered inside white.
  assert.deepEqual(at(crop, 11, 20), white);
  assert.deepEqual(at(crop, 32, 20), white);
  assert.equal(at(crop, 12, 20)[0], 40);
  assert.equal(at(crop, 31, 20)[0], 59);
});

test('invalid geometry or impossible padding leaves a white sample', () => {
  const source = image(100, 100, () => [0, 0, 0, 255]);
  const results = [
    samplePhotoCell(source, null, .5, .5),
    samplePhotoCell(source, frame, NaN, .5),
    samplePhotoCell(source, frame, .5, .5, 24, 20),
    samplePhotoCell(source, frame, .5, .5, 42, 40, {left: -.1}),
    samplePhotoCell({data: [], width: 100, height: 100}, frame, .5, .5),
  ];
  for (const result of results) assert.ok(result.data.every(value => value === 255));
  assert.throws(() => samplePhotoCell(source, frame, .5, .5, 0, 10), RangeError);
});
