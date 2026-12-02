// For an already binarized OCR crop. This function never recognizes, predicts,
// or substitutes a threshold value. Source pixels remain unchanged.
// Components on the same printed line are retained regardless of their area,
// including narrow "1" strokes and smaller "<" marks. Only clearly smaller
// groups on separate lines are removed, such as detached axis-tick remnants.
export function isolatePrintedLine(image) {
  const {width, height, data} = image, n = width * height;
  const labels = new Int32Array(n), queue = new Int32Array(n), components = [];
  const black = i => data[i * 4] < 128;
  for (let start = 0; start < n; start++) {
    if (labels[start] || !black(start)) continue;
    const id = components.length + 1;
    let head = 0, tail = 1, top = height, bottom = 0;
    queue[0] = start;
    labels[start] = id;
    while (head < tail) {
      const i = queue[head++], x = i % width, y = Math.floor(i / width);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y + 1);
      for (const next of [x ? i - 1 : -1, x + 1 < width ? i + 1 : -1, y ? i - width : -1, y + 1 < height ? i + width : -1]) {
        if (next >= 0 && !labels[next] && black(next)) {
          labels[next] = id;
          queue[tail++] = next;
        }
      }
    }
    components.push({id, top, bottom, area: tail});
  }
  if (components.length < 2) return image;

  const groups = [];
  for (const component of components.sort((a, b) => a.top - b.top)) {
    const group = groups.find(g => component.top < g.bottom && component.bottom > g.top);
    if (group) {
      group.top = Math.min(group.top, component.top);
      group.bottom = Math.max(group.bottom, component.bottom);
      group.area += component.area;
      group.ids.push(component.id);
    } else {
      groups.push({top: component.top, bottom: component.bottom, area: component.area, ids: [component.id]});
    }
  }
  if (groups.length < 2) return image;
  const main = groups.reduce((a, b) => a.area >= b.area ? a : b);
  // Comparable lines stay ambiguous. A smaller component on the main line is
  // never removed merely because its area is small.
  const removed = new Set(groups.filter(g => g !== main && g.area < main.area * .35).flatMap(g => g.ids));
  if (!removed.size) return image;

  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let i = 0; i < n; i++) {
    if (!labels[i] || removed.has(labels[i])) continue;
    const x = i % width, y = Math.floor(i / width);
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  if (maxX < 0) return image;
  const pad = 12, outWidth = maxX - minX + 1 + pad * 2, outHeight = maxY - minY + 1 + pad * 2;
  const output = {width: outWidth, height: outHeight, data: new Uint8ClampedArray(outWidth * outHeight * 4).fill(255)};
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const i = y * width + x;
      if (!labels[i] || removed.has(labels[i])) continue;
      const j = ((y - minY + pad) * outWidth + x - minX + pad) * 4;
      output.data[j] = output.data[j + 1] = output.data[j + 2] = 0;
    }
  }
  return output;
}
