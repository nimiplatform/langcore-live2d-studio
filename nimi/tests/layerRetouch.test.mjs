import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultRetouch, retouchLayer, layerPoint } from '../src/forge/layerRetouch.ts';

test('tint preserves shading, zero-alpha pixels, alpha and source bytes', () => {
  const data = Uint8ClampedArray.from([15, 0, 9, 0, 0, 0, 0, 128, 128, 128, 128, 200, 255, 255, 255, 255]);
  const source = { data, width: 4, height: 1 };
  const edit = defaultRetouch('one', 1);
  const before = data.slice();
  assert.deepEqual(retouchLayer(source, edit), source);
  const result = retouchLayer(source, { ...edit, strength: 100, color: '#ec3555' });
  assert.deepEqual(data, before);
  assert.deepEqual(result.data.slice(0, 8), data.slice(0, 8));
  assert.deepEqual(result.data.slice(12), data.slice(12));
  assert.equal(result.data[11], 200);
  assert.ok(result.data[8] > 200 && result.data[9] < 70 && result.data[10] < 100);
  assert.throws(() => retouchLayer(source, { ...edit, center: [0.3, NaN] }));
  assert.throws(() => retouchLayer(source, { ...edit, dy: 11 }));
  assert.throws(() => retouchLayer(source, { ...edit, color: 'blue' }));
});

test('localized displacement has a fixed boundary, premultiplied alpha and no tint from invisible colors', () => {
  const width = 72,
    height = 48,
    data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++)
    data.set(i % width < 36 ? [255, 0, 0, 0] : [0, 0, 220, 255], i * 4);
  const out = retouchLayer({ width, height, data }, { ...defaultRetouch('part', 2), dx: 8, dy: 1 });
  assert.notDeepEqual(out.data, data);
  let antialias = false;
  for (let i = 0; i < width * height; i++) {
    const x = i % width,
      y = Math.floor(i / width),
      offset = i * 4;
    if (Math.hypot(x - 35.5, y - 23.5) > height * 0.42)
      assert.deepEqual(out.data.slice(offset, offset + 4), data.slice(offset, offset + 4));
    const a = out.data[offset + 3];
    if (a && a < 255) {
      antialias = true;
      assert.equal(out.data[offset], 0);
      assert.equal(out.data[offset + 2], 220);
    }
  }
  assert.ok(antialias);
  assert.deepEqual(layerPoint({ x: 10.5, y: 42, w: 24, h: 55 }, [0.5, 0.8]), [22.5, 86]);
});
