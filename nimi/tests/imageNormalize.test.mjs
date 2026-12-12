import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeScaledSize,
  denoiseAndTrim,
  detectImageFormat,
  splitSymmetricByComponents,
} from '../src/forge/imageNormalize.ts';

function raster(width, height, fill = [0, 0, 0, 0]) {
  const data = new Uint8ClampedArray(width * height * 4);
  if (fill.some(Boolean)) {
    for (let i = 0; i < data.length; i += 4) data.set(fill, i);
  }
  return { width, height, data };
}

function paintRect(img, x, y, w, h, rgba) {
  for (let py = y; py < y + h; py++) {
    for (let px = x; px < x + w; px++) {
      img.data.set(rgba, (py * img.width + px) * 4);
    }
  }
  return img;
}

test('detectImageFormat identifies PNG, JPEG, WebP magic bytes and rejects unknown bytes', () => {
  assert.equal(detectImageFormat(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0])), 'image/png');
  assert.equal(detectImageFormat(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.equal(
    detectImageFormat(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])),
    'image/webp',
  );
  assert.equal(detectImageFormat(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])), null);
  assert.equal(detectImageFormat(new Uint8Array([1, 2, 3])), null);
});

test('computeScaledSize clamps long edge to 2048px and leaves smaller images untouched', () => {
  assert.deepEqual(computeScaledSize(1086, 1448, 2048), { width: 1086, height: 1448, scaled: false });
  assert.deepEqual(computeScaledSize(3000, 4000, 2048), { width: 1536, height: 2048, scaled: true });
  assert.deepEqual(computeScaledSize(4096, 2048, 2048), { width: 2048, height: 1024, scaled: true });
});

test('denoiseAndTrim strips distant corner noise pixels so face_base stays tightly bounded', () => {
  const face = raster(864, 1152);
  // Real face region: 220x250 centered at x=322..541, y=140..389
  paintRect(face, 322, 140, 220, 250, [245, 220, 200, 255]);
  // Distant stray semi-transparent ghost pixel and isolated opaque speck at canvas corners
  face.data[(5 * 864 + 4) * 4 + 3] = 220;
  face.data[(900 * 864 + 859) * 4 + 3] = 5;
  paintRect(face, 850, 50, 2, 2, [100, 100, 100, 180]);

  const result = denoiseAndTrim({ x: 0, y: 0, image: face }, 'face_base', 6);
  assert.equal(result.tightBox.x, 322);
  assert.equal(result.tightBox.y, 140);
  assert.equal(result.tightBox.w, 220);
  assert.equal(result.tightBox.h, 250);
  assert.equal(result.patch.image.width, 232); // 220 + 2*6 pad
  assert.equal(result.patch.image.height, 262);
  assert.ok(result.removedComponents >= 2);
  assert.ok(result.removedPixels >= 5);
});

test('denoiseAndTrim preserves nearby fine strands within 20px of main mass', () => {
  const hair = raster(400, 400);
  paintRect(hair, 100, 100, 120, 160, [90, 50, 35, 255]);
  // Fine detached hair tip 8px below main mass (3 pixels)
  paintRect(hair, 150, 268, 3, 1, [90, 50, 35, 220]);
  // Distant speck 90px away (3 pixels)
  paintRect(hair, 10, 10, 3, 1, [90, 50, 35, 220]);

  const result = denoiseAndTrim({ x: 0, y: 0, image: hair }, 'hair_bangs', 0);
  assert.equal(result.tightBox.x, 100);
  assert.equal(result.tightBox.y, 100);
  assert.equal(result.tightBox.h, 169); // 100..268 inclusive -> keeps nearby tip, drops (10,10)
});

test('splitSymmetricByComponents keeps curling side lock crossing midX whole on its centroid side', () => {
  const img = raster(864, 1152);
  const midX = 432;
  // Viewer-left side lock (_R): x = 220..300
  paintRect(img, 220, 200, 80, 360, [110, 60, 40, 255]);
  // Viewer-right side lock (_L): main mass x = 520..610, curling tip extending across midX to x = 415
  paintRect(img, 520, 200, 90, 420, [110, 60, 40, 255]);
  paintRect(img, 415, 580, 110, 40, [110, 60, 40, 255]); // connected curl crossing midX=432

  const split = splitSymmetricByComponents(img, midX);
  assert.equal(split.warning, undefined);
  // Pixel at (420, 595) is left of midX, yet belongs to _L's curling lock and must NOT be sliced onto _R!
  assert.equal(split.right.data[(595 * 864 + 420) * 4 + 3], 0);
  assert.equal(split.left.data[(595 * 864 + 420) * 4 + 3], 255);
  // _R lock stays intact on right
  assert.equal(split.right.data[(300 * 864 + 260) * 4 + 3], 255);
  assert.equal(split.left.data[(300 * 864 + 260) * 4 + 3], 0);
});

test('splitSymmetricByComponents falls back cleanly with warning when both sides bridge across midX', () => {
  const img = raster(200, 200);
  paintRect(img, 40, 60, 120, 40, [80, 120, 90, 255]); // single bar crossing midX=100
  const split = splitSymmetricByComponents(img, 100);
  assert.equal(split.warning, 'single-connected-component-fallback');
  assert.equal(split.right.data[(80 * 200 + 60) * 4 + 3], 255);
  assert.equal(split.left.data[(80 * 200 + 140) * 4 + 3], 255);
});
