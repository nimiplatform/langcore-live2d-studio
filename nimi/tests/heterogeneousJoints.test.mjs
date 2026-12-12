import test from 'node:test';
import assert from 'node:assert/strict';
import {
  absentSeams,
  measurePair,
  neckColumns,
  measureNeck,
  seamOutcome,
  seamPairs,
  neckCover,
} from '../src/forge/seamQa.ts';

const anchors = { eyeLCenter: [143, 53], eyeRCenter: [81, 53], neckPivot: [112, 110] };
function mask(fn) {
  const width = 224,
    height = 280,
    alpha = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (fn(x, y)) alpha[y * width + x] = 255;
  return { width, height, alpha };
}
for (const direction of [-1, 1])
  test('tilted flat and round chins use the actual neck, direction ' + direction, () => {
    const torso = mask((x, y) => (x >= 91 && x <= 133 && y >= 78) || (x >= 32 && x <= 192 && y >= 124));
    const gap = mask((x, y) => (x >= 91 && x <= 133 && y >= 112) || (x >= 32 && x <= 192 && y >= 130));
    for (const curve of [0, 0.0015]) {
      const face = mask(
        (x, y) =>
          x >= 45 && x <= 179 && y >= 20 && y < 97 + direction * 0.16 * (x - 112) - curve * (x - 112) ** 2,
      );
      const actual = measureNeck(neckColumns(face, torso, anchors));
      assert.equal(actual.status, 'connected');
      assert.deepEqual([actual.startX, actual.endX], [91, 133]);
      assert.equal(measureNeck(neckColumns(face, gap, anchors)).status, 'gap');
    }
  });
test('missing cuffs and waistband are N/A, while bare shoulders and trouser joins are measured', () => {
  const ids = new Set(['body_inner', 'face_base', 'arm_R', 'arm_L', 'leg_R', 'leg_L']);
  const missing = absentSeams(ids);
  assert.equal(missing.length, 3);
  assert.ok(missing.every((m) => seamOutcome(m.status) === 'not_applicable' && m.samples === 0));
  assert.deepEqual(seamPairs(ids), [
    ['face_base', 'body_inner'],
    ['body_inner', 'arm_R'],
    ['body_inner', 'arm_L'],
    ['body_inner', 'leg_R'],
    ['body_inner', 'leg_L'],
  ]);
  const body = mask((x, y) => x > 62 && x < 169 && y > 90 && y < 177);
  const leg = (y0) => mask((x, y) => x > 67 && x < 107 && y >= y0);
  assert.equal(measurePair(['body_inner', 'leg_R'], body, leg(165), anchors).status, 'connected');
  assert.equal(measurePair(['body_inner', 'leg_R'], body, leg(185), anchors).status, 'gap');
});
test('a low neck pivot cannot make the shoulder flare part of a curved chin', () => {
  const rig = { ...anchors, neckPivot: [112, 145] };
  const face = mask((x, y) => y > 18 && y <= 108 - 0.018 * (x - 112) ** 2);
  const neck = (x, y) => Math.abs(x - 112) <= 16 + Math.max(0, y - 108);
  const solid = mask((x, y) => neck(x, y) && y >= 74);
  const broken = mask((x, y) => neck(x, y) && y >= 114);
  const torn = mask((x, y) => neck(x, y) && y >= 74 && !(y >= 102 && y <= 111 && Math.abs(x - 112) > 4));
  assert.equal(measureNeck(neckColumns(face, solid, rig)).status, 'connected');
  assert.equal(measureNeck(neckColumns(face, broken, rig)).status, 'gap');
  assert.equal(measureNeck(neckColumns(face, torn, rig)).status, 'gap');
});
test('low sleeves attach below the bare shoulder and cannot bridge missing arm paint', () => {
  for (const sign of [-1, 1]) {
    const side = sign < 0 ? 'R' : 'L';
    const pair = ['sleeve_' + side, 'arm_' + side];
    const axis = (x, y) => x - (112 + sign * (35 + Math.floor((y - 92) / 8)));
    const arm = (end) => mask((x, y) => Math.abs(axis(x, y)) <= 10 && y >= 79 && y <= end);
    const sleeve = mask((x, y) => y >= 145 && y < 252 && Math.abs(axis(x, y)) <= 18);
    const joined = measurePair(pair, sleeve, arm(222), anchors);
    assert.equal(joined.status, 'connected');
    assert.ok(joined.overlapPixels > 0 && joined.longestContact >= 10);
    assert.equal(measurePair(pair, sleeve, arm(130), anchors).status, 'gap');
    const detached = mask((x, y) => y >= 145 && y < 252 && axis(x, y) > 23);
    assert.equal(measurePair(pair, detached, arm(222), anchors).status, 'gap');
  }
});

test('a visible high collar or scarf exempts only the skin check', () => {
  const body = mask((x, y) => x > 70 && x < 153 && y >= 120);
  const detached = mask((x, y) => x >= 12 && x < 40 && y >= 125);
  for (const id of ['collar_high', 'collar_scarf']) {
    const cover = neckCover(undefined, [{ id, visible: true, opacity: 1 }]);
    assert.ok(cover);
    assert.equal(
      seamOutcome(measurePair(['face_base', 'body_inner'], detached, body, anchors, cover).status),
      'exempted',
    );
    assert.equal(
      seamOutcome(measurePair(['body_inner', 'sleeve_R'], body, detached, anchors, cover).status),
      'failed',
    );
    assert.equal(neckCover(undefined, [{ id, visible: false, opacity: 1 }]), undefined);
  }
  assert.equal(neckCover(undefined, [{ id: 'collar_main', visible: true, opacity: 1 }]), undefined);
});

for (const span of [58, 108]) {
  const rig = {
    ...anchors,
    eyeRCenter: [112 - span / 2, 53],
    eyeLCenter: [112 + span / 2, 53],
    neckPivot: [112, 110 + 0.19 * span],
  };
  test('a short neck that flares at the shoulder preserves real cuts, eye span ' + span, () => {
    const face = mask((x, y) => x >= 26 && x <= 198 && y > 14 && y <= 110 - (x - 112) ** 2 / 210);
    const shape = (x, y) => Math.abs(x - 112) <= 0.2 * span + Math.max(0, y - 111) * 3;
    const connected = mask((x, y) => y >= 62 && shape(x, y));
    const missing = mask((x, y) => y >= 114 && shape(x, y));
    const slit = mask((x, y) => y >= 62 && shape(x, y) && !(x >= 117 && x <= 120 && y >= 105 && y <= 113));
    const island = mask((x, y) => shape(x, y) && (y >= 114 || (y >= 98 && y <= 109)));
    const measure = (body) => measureNeck(neckColumns(face, body, rig));
    assert.equal(measure(connected).status, 'connected');
    assert.equal(measure(missing).status, 'gap');
    assert.equal(measure(island).status, 'gap');
    assert.equal(measure(slit).status, 'gap');
  });

  test('a flared skirt is checked at its waistband, with a torn and a detached control, span ' + span, () => {
    const top = 161,
      half = Math.round(span * 0.33);
    const shirt = (x, y) => y >= 83 && y <= top + 10 && Math.abs(x - 112) <= half;
    const skirt = mask((x, y) => y >= top && Math.abs(x - 112) <= half + 0.9 * (y - top));
    const measure = (upper) => measurePair(['body_inner', 'skirt_pleated'], upper, skirt, rig);
    assert.equal(measure(mask(shirt)).status, 'connected');
    const split = mask((x, y) => shirt(x, y) && !(Math.abs(x - 112) < 5 && y >= top - 6));
    assert.equal(measure(split).status, 'gap');
    const detached = mask((x, y) => shirt(x, y) && y < top - 5);
    assert.equal(measure(detached).status, 'gap');
  });

  test('a narrow bridge across a torn neck cannot redefine the shaft, span ' + span, () => {
    const face = mask((x, y) => x >= 25 && x <= 199 && y >= 20 && y <= 110);
    for (const cut of [1, 3]) {
      const body = mask(
        (x, y) =>
          Math.abs(x - 112) < 0.4 * span &&
          y >= 70 &&
          (y <= 110 || y > 110 + cut || Math.abs(x - 112) <= 0.12 * span),
      );
      const actual = measureNeck(neckColumns(face, body, rig));
      assert.equal(actual.status, 'gap');
      assert.ok(actual.contacts > 0 && actual.gapPixels > 0);
    }
  });
}
