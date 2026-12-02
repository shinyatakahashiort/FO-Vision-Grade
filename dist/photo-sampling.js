import {mapPhotoPoint} from './photo-alignment.js';

/**
 * Rectify one threshold's photo region through the same homography as the
 * displayed overlay. Coordinates u/v and all option distances use 10° units.
 * ImageData is read-only; the result is opaque RGBA with a white background.
 *
 * Default window: width .18, height .144. Explicit left/right/top/bottom
 * distances override the respective half-width/half-height, allowing a window
 * to stop short of the central axis without changing its threshold position.
 */
export function samplePhotoCell(image, matrix, u, v, outWidth = 240, outHeight = 144, options = {}) {
  if (!Number.isInteger(outWidth) || !Number.isInteger(outHeight) || outWidth <= 0 || outHeight <= 0) {
    throw new RangeError('出力画像の幅と高さは正の整数で指定してください。');
  }
  const output = {data: new Uint8ClampedArray(outWidth * outHeight * 4).fill(255), width: outWidth, height: outHeight};
  const width = image?.width, height = image?.height, pixels = image?.data;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 || !pixels || pixels.length < width * height * 4) return output;
  if (!matrix || matrix.length !== 9 || !matrix.every(Number.isFinite) || !Number.isFinite(u) || !Number.isFinite(v)) return output;
  if (outWidth <= 24 || outHeight <= 20) return output;

  const settings = options ?? {};
  const halfWidth = (settings.width ?? .18) / 2, halfHeight = (settings.height ?? .144) / 2;
  const leftDistance = settings.left ?? halfWidth, rightDistance = settings.right ?? halfWidth;
  const topDistance = settings.top ?? halfHeight, bottomDistance = settings.bottom ?? halfHeight;
  const distances = [leftDistance, rightDistance, topDistance, bottomDistance];
  if (distances.some(distance => !Number.isFinite(distance) || distance < 0)) return output;
  const canonicalWidth = leftDistance + rightDistance, canonicalHeight = topDistance + bottomDistance;
  if (canonicalWidth <= 0 || canonicalHeight <= 0) return output;

  // Use lengths in the actual photograph to preserve the local aspect ratio.
  // Rectification removes rotation / shear but does not stretch a narrow glyph
  // to fill both dimensions of the destination canvas.
  const left = mapPhotoPoint(matrix, u - leftDistance, v), right = mapPhotoPoint(matrix, u + rightDistance, v);
  const top = mapPhotoPoint(matrix, u, v - topDistance), bottom = mapPhotoPoint(matrix, u, v + bottomDistance);
  const photoWidth = Math.hypot(right.x - left.x, right.y - left.y);
  const photoHeight = Math.hypot(bottom.x - top.x, bottom.y - top.y);
  if (!Number.isFinite(photoWidth) || !Number.isFinite(photoHeight) || photoWidth <= 1e-8 || photoHeight <= 1e-8) return output;
  const scale = Math.min((outWidth - 24) / photoWidth, (outHeight - 20) / photoHeight);
  const contentWidth = photoWidth * scale, contentHeight = photoHeight * scale;
  const offsetX = (outWidth - contentWidth) / 2, offsetY = (outHeight - contentHeight) / 2;
  const minX = Math.max(0, Math.ceil(offsetX - .5)), minY = Math.max(0, Math.ceil(offsetY - .5));
  const maxX = Math.min(outWidth, Math.ceil(offsetX + contentWidth - .5));
  const maxY = Math.min(outHeight, Math.ceil(offsetY + contentHeight - .5));
  const startU = u - leftDistance, startV = v - topDistance;
  const du = canonicalWidth / contentWidth, dv = canonicalHeight / contentHeight;
  const [a, b, c, d, e, f, g, h, k] = matrix;

  for (let y = minY; y < maxY; y++) {
    const sampleV = startV + (y + .5 - offsetY) * dv;
    for (let x = minX; x < maxX; x++) {
      const sampleU = startU + (x + .5 - offsetX) * du;
      const denominator = g * sampleU + h * sampleV + k;
      if (!Number.isFinite(denominator) || Math.abs(denominator) < 1e-10) continue;
      const photoX = (a * sampleU + b * sampleV + c) / denominator;
      const photoY = (d * sampleU + e * sampleV + f) / denominator;
      if (!Number.isFinite(photoX) || !Number.isFinite(photoY) || photoX < 0 || photoY < 0 || photoX >= width || photoY >= height) continue;

      // ImageData element (0,0) has canvas-coordinate center (.5,.5). Sampling
      // destination pixel centers with this convention avoids a half-pixel shift.
      const sourceX = photoX - .5, sourceY = photoY - .5;
      const x0 = Math.floor(sourceX), y0 = Math.floor(sourceY);
      const fx = sourceX - x0, fy = sourceY - y0;
      let red = 0, green = 0, blue = 0;
      for (let oy = 0; oy < 2; oy++) {
        for (let ox = 0; ox < 2; ox++) {
          const weight = (ox ? fx : 1 - fx) * (oy ? fy : 1 - fy);
          const sx = x0 + ox, sy = y0 + oy;
          if (sx < 0 || sy < 0 || sx >= width || sy >= height) {
            red += 255 * weight; green += 255 * weight; blue += 255 * weight;
          } else {
            const index = (sy * width + sx) * 4, alpha = pixels[index + 3] / 255;
            red += (255 + (pixels[index] - 255) * alpha) * weight;
            green += (255 + (pixels[index + 1] - 255) * alpha) * weight;
            blue += (255 + (pixels[index + 2] - 255) * alpha) * weight;
          }
        }
      }
      const index = (y * outWidth + x) * 4;
      output.data[index] = red; output.data[index + 1] = green; output.data[index + 2] = blue;
    }
  }
  return output;
}
