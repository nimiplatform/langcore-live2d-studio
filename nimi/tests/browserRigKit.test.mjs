import test from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import { chromaKeyGreen, floodFillBackdropKey, inspectRawPngAlpha, matteLayer, pngDimensions } from '../src/forge/browserRigKit.ts';

function raster(width, height, color = [0, 0, 0, 0]) {
  const data = new Uint8ClampedArray(4 * width * height);
  if (color.some(Boolean)) for (let i = 0; i < data.length; i += 4) data.set(color, i);
  return { width, height, data };
}
function rect(image, x, y, w, h, rgba) {
  for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) {
    image.data.set(rgba, 4 * (j * image.width + i));
  }
  return image;
}
function inspect(image, options) {
  const png = PNG.sync.write({ ...image, data: Buffer.from(image.data) });
  return inspectRawPngAlpha(png, options, async bytes => {
    const decoded = PNG.sync.read(bytes);
    return { width: decoded.width, height: decoded.height, data: new Uint8ClampedArray(decoded.data) };
  });
}

test('opaque 1024×1536 input cannot gain native alpha from portrait canvas padding', async () => {
  const original = raster(1024, 1536, [255, 255, 255, 255]);
  const { report } = await inspect(original, { regionClass: 'full_body' });
  assert.equal(report.rawWidth, 1024);
  assert.equal(report.rawHeight, 1536);
  assert.equal(report.transparentPixels, 0);
  assert.equal(report.rawHasNativeAlpha, false);
  const padded = rect(raster(864, 1152), 48, 0, 768, 1152, [255, 255, 255, 255]);
  assert.equal((await inspect(padded, { regionClass: 'full_body' })).report.rawHasNativeAlpha, true);
  assert.throws(() => matteLayer({ image: original, report }), /whole layer/);
  assert.throws(() => pngDimensions(new Uint8Array([255, 216, 255])), /original PNG/);
});

test('small eye, mouth, and accessory sheets validate foreground thresholds properly', async () => {
  const targetRoiNorm = { x: 0.2, y: 0.2, w: 0.5, h: 0.4 };
  for (const [regionClass, w, h] of [['eye', 98, 38], ['mouth', 39, 20]]) {
    const image = rect(raster(864, 1152), 320, 380, w, h, [20, 80, 45, 255]);
    const good = await inspect(image, { regionClass, targetRoiNorm });
    assert.equal(good.report.rawHasValidForeground, true);
    assert.equal(good.report.roiForegroundPixels, w * h);
    assert.equal(good.report.rawHasNativeAlpha, true);
    assert.equal((await inspect(image, { regionClass, targetRoiNorm: { x: 0, y: 0, w: 0.1, h: 0.1 } })).report.rawHasValidForeground, false);
  }
  const ahoge = rect(raster(864, 1152), 410, 40, 36, 42, [90, 50, 30, 255]);
  const ahogeReport = (await inspect(ahoge, { regionClass: 'accessory' })).report;
  assert.equal(ahogeReport.rawHasValidForeground, true);
  assert.equal(ahogeReport.rawHasNativeAlpha, true);

  const empty = await inspect(raster(864, 1152), { regionClass: 'mouth', targetRoiNorm });
  assert.equal(empty.report.rawHasValidForeground, false);
  assert.throws(() => matteLayer(empty), /insufficient foreground/);
});

test('painted gray checkerboard fails before matte processing', async () => {
  const img = raster(128, 128);
  for (let y = 0; y < 128; y += 8) for (let x = 0; x < 128; x += 8) {
    const v = (x / 8 + y / 8) % 2 ? 255 : 200;
    rect(img, x, y, 8, 8, [v, v, v, 255]);
  }
  const checked = await inspect(img, { regionClass: 'hair' });
  assert.equal(checked.report.fakeCheckerboard, true);
  assert.throws(() => matteLayer(checked), /checkerboard/);
});

test('edge connected green and white removal preserve enclosed clothing', () => {
  for (const [key, remove] of [[[0, 255, 0, 255], chromaKeyGreen], [[255, 255, 255, 255], floodFillBackdropKey]]) {
    const img = rect(raster(30, 30, key), 5, 5, 20, 20, [20, 40, 25, 255]);
    rect(img, 10, 10, 10, 10, key);
    const out = remove(img);
    assert.equal(out.data[3], 0);
    assert.deepEqual(Array.from(out.data.slice((15 * 30 + 15) * 4, (15 * 30 + 15) * 4 + 4)), key);
    assert.equal(img.data[3], 255);
  }
});
