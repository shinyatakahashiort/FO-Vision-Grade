import test from 'node:test';
import assert from 'node:assert/strict';
import {isolatePrintedLine} from '../dist/photo-ocr-line.js';

const canvas = () => ({width: 100, height: 100, data: new Uint8ClampedArray(100 * 100 * 4).fill(255)});
function box(image, x, y, width, height) {
  for (let row = y; row < y + height; row++) {
    for (let col = x; col < x + width; col++) {
      const i = (row * image.width + col) * 4;
      image.data[i] = image.data[i + 1] = image.data[i + 2] = 0;
    }
  }
}
function glyph(image, rows, x, y, scale) {
  rows.forEach((row, r) => [...row].forEach((value, c) => {
    if (value === '1') box(image, x + c * scale, y + r * scale, scale, scale);
  }));
}
function inkCount(image) {
  let count = 0;
  for (let i = 0; i < image.data.length; i += 4) if (image.data[i] < 128) count++;
  return count;
}
const ZERO = ['01110', '11011', '11011', '11011', '11011', '11011', '01110'];
const LESS_THAN = ['00011', '00110', '01100', '11000', '01100', '00110', '00011'];

test('a single narrow 1 and a blank image remain intact', () => {
  const one = canvas();
  box(one, 40, 30, 2, 30);
  const original = new Uint8ClampedArray(one.data);
  assert.equal(isolatePrintedLine(one), one);
  assert.deepEqual(one.data, original);
  const blank = canvas();
  assert.equal(isolatePrintedLine(blank), blank);
});

test('a smaller less-than sign stays with 0 on the same printed line', () => {
  const image = canvas();
  glyph(image, LESS_THAN, 20, 37, 2);
  glyph(image, ZERO, 40, 30, 4);
  const original = new Uint8ClampedArray(image.data);
  assert.equal(isolatePrintedLine(image), image);
  assert.deepEqual(image.data, original);
});

test('only separate small fragments are removed while a small same-line 1 is retained', () => {
  const image = canvas();
  glyph(image, ZERO, 40, 30, 4);
  box(image, 20, 34, 2, 20); // A much smaller 1, overlapping the text line.
  const retainedInk = inkCount(image);
  box(image, 10, 10, 3, 10); // Detached fragment above the text.
  box(image, 75, 75, 3, 8); // Detached fragment below the text.
  const original = new Uint8ClampedArray(image.data);
  const result = isolatePrintedLine(image);
  assert.notEqual(result, image);
  assert.equal(inkCount(result), retainedInk);
  assert.equal(result.width, 64); // Retained x = 20..59 plus 12px each side.
  assert.equal(result.height, 52); // Retained y = 30..57 plus 12px each side.
  assert.deepEqual(image.data, original, 'the source crop must remain unmodified');
  for (let y = 0; y < result.height; y++) for (let x = 0; x < result.width; x++) {
    const i = (y * result.width + x) * 4;
    assert.equal(result.data[i + 3], 255);
    if (x < 12 || x >= result.width - 12 || y < 12 || y >= result.height - 12) assert.equal(result.data[i], 255);
  }
});

test('two comparable printed lines are preserved for later review', () => {
  const image = canvas();
  box(image, 30, 10, 20, 20);
  box(image, 30, 60, 20, 20);
  const original = new Uint8ClampedArray(image.data);
  assert.equal(isolatePrintedLine(image), image);
  assert.deepEqual(image.data, original);
});

test('a separate group at the conservative area boundary is not discarded', () => {
  const image = canvas();
  box(image, 40, 40, 10, 20); // Main line: 200 pixels.
  box(image, 10, 10, 7, 10); // Exactly 35%, so retain this uncertain group.
  assert.equal(isolatePrintedLine(image), image);
  assert.equal(inkCount(image), 270);
});
