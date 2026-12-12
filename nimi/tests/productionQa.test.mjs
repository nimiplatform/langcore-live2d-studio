import test from 'node:test';
import assert from 'node:assert/strict';
import { PNG } from 'pngjs';
import { Production } from '../src/forge/production.ts';
import { blank, pixel } from '../src/forge/rigParts.ts';
import { repairNeck, textureMask } from '../src/forge/neckRepair.ts';
import { measurePair, measureNeck, neckCover, seamPairs } from '../src/forge/seamQa.ts';
import { memoryAdapter } from './storage.mjs';
import { ANCHORS, makeRasterForTag } from './sheets.mjs';

const encodePng = (image) => PNG.sync.write({ ...image, data: Buffer.from(image.data) });
const decodePng = (bytes) => {
  const { width, height, data } = PNG.sync.read(Buffer.from(bytes));
  return { width, height, data: new Uint8ClampedArray(data) };
};
const meta = (id, bounds, zIndex) => ({
  id,
  src: './parts/' + id + '.png',
  group: 'body',
  bounds,
  pivot: [418, 397],
  zIndex,
  visible: true,
  opacity: 0.94,
  meshCols: 9,
  meshRows: 18,
});
const edit = [190, 30, 91, 155];
function setup(gap, source = true) {
  const adapter = memoryAdapter();
  const production = new Production(adapter, { decodePng, encodePng, normalizeCanvas: (i) => i });
  const body = blank(568, 1480);
  for (let y = 0; y < body.height; y++) {
    for (let x = 0; x < body.width; x++) {
      if (y >= 100 || (x >= 214 && x < 354)) body.data.set([242, 214, 196, 255], pixel(body, x, y));
    }
  }
  body.data.set(edit, pixel(body, 115, 403));
  const face = makeRasterForTag('face_base');
  if (gap) face.data.fill(0, 352 * 864 * 4);
  const bounds = { x: 290, y: 360, w: 284, h: 740 };
  const parts = [
    meta('body_inner', bounds, 6),
    meta('neck_shadow', bounds, 7),
    meta('face_base', { x: 0, y: 0, w: 864, h: 1152 }, 15),
  ];
  const data = {
    partSources: {
      face_base: 'face_base',
      ...(source && { body_inner: 'body_inner' }),
      neck_shadow: 'body_inner',
    },
    assets: { body_inner: 'saved', face_base: 'old-face' },
    raw: { body_inner: 'stale', face_base: 'stale-face' },
    rig: { ...ANCHORS, canvasWidth: 864, canvasHeight: 1152, parts },
  };
  adapter.files.set('input', encodePng(face));
  adapter.files.set('old-face', encodePng(face));
  adapter.files.set('saved', encodePng(body));
  return { adapter, production, body, data, candidate: { data, textures: new Map(), avatar: null } };
}

for (const source of [true, false]) {
  test(
    'replaceSheet repairs only missing neck pixels at native 2x, body source ' + (source ? 'kept' : 'absent'),
    async (t) => {
      const { adapter, production, body, data, candidate } = setup(true, source);
      const saved = structuredClone(data);
      await production.replaceSheet(candidate, 'face_base', 'input');
      const { before, addedPixels } = candidate.data.diagnostics.neckRepair;
      t.diagnostic(JSON.stringify({ before, addedPixels, sources: candidate.data.partSources }));
      assert.equal(before.status, 'gap');
      assert.equal(before.gapPixels, 70 * 8);
      assert.equal(candidate.data.diagnostics.alignment.face_base.status, 'uncertain');
      assert.deepEqual(candidate.data.partSources, saved.partSources);
      assert.deepEqual(data, saved);
      assert.deepEqual([...candidate.textures.keys()].sort(), ['body_inner', 'face_base']);
      const after = decodePng(candidate.textures.get('body_inner'));
      const pad = after.height - body.height;
      assert.ok(pad > 16);
      assert.deepEqual(after.data.subarray(pad * body.width * 4), body.data);
      assert.deepEqual(adapter.files.get('saved'), encodePng(body));
      const [torso, shadow, face] = candidate.data.rig.parts;
      assert.deepEqual(shadow, saved.rig.parts[1]);
      assert.deepEqual(torso, {
        ...saved.rig.parts[0],
        bounds: { x: 290, y: 360 - pad / 2, w: 284, h: after.height / 2 },
      });
      const masks = [face, torso].map((p) =>
        textureMask({ image: decodePng(candidate.textures.get(p.id)), bounds: p.bounds }, 864, 1152),
      );
      const result = measurePair(['face_base', 'body_inner'], ...masks, ANCHORS);
      assert.equal(result.status, 'connected');
      assert.equal(result.gapPixels, 0);
      assert.ok(result.minOverlapPx >= 30);
    },
  );
}

test('replaceSheet keeps an edited adjacent PNG and metadata byte-for-byte when connected', async () => {
  const { adapter, production, data, candidate } = setup(false, false);
  const saved = JSON.stringify(data.rig.parts.slice(0, 2));
  const bytes = adapter.files.get('saved');
  candidate.textures.set('body_inner', bytes);
  adapter.files.delete('saved'); // an unpublished hand edit must win over the previous version and raw sheet
  await production.replaceSheet(candidate, 'face_base', 'input');
  assert.equal(candidate.data.diagnostics.neckRepair.before.status, 'connected');
  assert.equal(candidate.data.diagnostics.neckRepair.addedPixels, 0);
  assert.equal(candidate.textures.get('body_inner'), bytes);
  assert.equal(JSON.stringify(candidate.data.rig.parts.slice(0, 2)), saved);
  assert.deepEqual(candidate.data.partSources, data.partSources);
  assert.ok(!candidate.textures.has('neck_shadow'));
});

test('a hand-painted cut edge remains intact even when the torso needs an extension', async () => {
  const { body, production, candidate } = setup(true, false);
  body.data.set(edit, pixel(body, 280, 0));
  candidate.textures.set('body_inner', encodePng(body));
  await production.replaceSheet(candidate, 'face_base', 'input');
  const repaired = decodePng(candidate.textures.get('body_inner'));
  assert.equal(candidate.data.diagnostics.neckRepair.softenedCutPixels, 0);
  assert.deepEqual(repaired.data.slice((repaired.height - body.height) * body.width * 4), body.data);
});

test('a detached run of repeated cut ink is corrected only on the sheet, preserving distinct strokes', () => {
  const bounds = { x: 0, y: 0, w: 864, h: 1152 };
  const face = makeRasterForTag('face_base');
  face.data.fill(0, 352 * 864 * 4);
  const body = makeRasterForTag('body_inner');
  for (let y = 345; y <= 351; y++) {
    body.data.set(edit, pixel(body, 432, y));
    body.data.set(edit, pixel(body, 433, y));
    if (y < 351) body.data.set(edit, pixel(body, 434, y));
  }
  body.data.set(edit, pixel(body, 432, 360));
  body.data.set(edit, pixel(body, 434, 360));
  const rig = { ...ANCHORS, canvasWidth: 864, canvasHeight: 1152 };
  for (const sheet of [true, false]) {
    const { patch, report } = repairNeck({ image: face, bounds }, { image: body, bounds }, rig, sheet);
    const color = (x, y) => Array.from(patch.image.data.slice(pixel(body, x, y), pixel(body, x, y) + 4));
    assert.equal(report.repeatedCutPixels, sheet ? 13 : 0);
    assert.deepEqual(color(432, 350), sheet ? color(432, 362) : edit);
    assert.deepEqual(color(433, 350), edit);
    assert.deepEqual(color(434, 350), sheet ? color(434, 362) : edit);
  }
});

test('body replacement measures the current face, preserves its edits and does not claim a hand-edited shadow', async () => {
  const { adapter, production, data, candidate } = setup(true);
  delete data.partSources.face_base;
  delete data.partSources.neck_shadow;
  adapter.files.set('body', encodePng(makeRasterForTag('body_inner')));
  await production.replaceSheet(candidate, 'body_inner', 'body');
  assert.equal(candidate.data.diagnostics.neckRepair.before.status, 'gap');
  assert.ok(candidate.data.diagnostics.neckRepair.addedPixels > 0);
  assert.deepEqual([...candidate.textures.keys()], ['body_inner']);
  assert.deepEqual(candidate.data.partSources, { body_inner: 'body_inner' });
  assert.deepEqual(
    candidate.data.rig.parts.find((p) => p.id === 'face_base'),
    data.rig.parts[2],
  );
});

test('only explicit collar/scarf semantics suppress neck repair; other joints remain checked', async () => {
  for (const cover of ['scarf', 'high-collar']) {
    const { production, data, candidate } = setup(true);
    data.plan = { outfitSummary: 'knit [neck:' + cover + ']' };
    await production.replaceSheet(candidate, 'face_base', 'input');
    assert.equal(candidate.data.diagnostics.neckRepair.before.status, 'exempt');
    assert.ok(!candidate.textures.has('body_inner'));
  }
  assert.equal(neckCover({ outfitSummary: 'no scarf' }), undefined);
  assert.equal(neckCover(undefined, [{ id: 'collar_high', visible: true, opacity: 1 }]), 'high-collar');
  const mask = (x, y, w, h) => {
    const image = blank(w, h);
    image.data.fill(255);
    return textureMask({ image, bounds: { x, y, w, h } }, 864, 1152);
  };
  const torso = mask(290, 380, 284, 325),
    sleeve = mask(245, 405, 65, 120);
  const pairs = seamPairs(new Set(['body_inner', 'sleeve_R', 'arm_R', 'skirt_pleated']));
  assert.deepEqual(pairs, [
    ['sleeve_R', 'arm_R'],
    ['body_inner', 'sleeve_R'],
    ['body_inner', 'skirt_pleated'],
  ]);
  for (const [i, a, b] of [
    [0, sleeve, mask(260, 541, 40, 260)],
    [1, torso, mask(170, 410, 84, 170)],
    [2, torso, mask(310, 725, 244, 240)],
  ]) {
    assert.equal(measurePair(pairs[i], a, b, ANCHORS, 'scarf').status, 'gap');
  }
  assert.equal(measurePair(pairs[1], torso, sleeve, ANCHORS).status, 'connected');
  const raised = mask(243, 135, 64, 391);
  const rig = { ...ANCHORS, parts: [{ id: 'arm_R', pivot: [297, 418] }] };
  assert.equal(measurePair(['body_inner', 'arm_R'], torso, raised, rig).status, 'connected');
  const legs = mask(310, 740, 244, 200);
  for (let i = 0; i < torso.alpha.length; i++) if (legs.alpha[i]) torso.alpha[i] = 255;
  const waist = measurePair(pairs[2], torso, mask(310, 725, 244, 240), ANCHORS);
  assert.equal(waist.status, 'gap', 'paint below a disconnected waistband must not mask the opening');
  assert.equal(waist.minGapPx, 20);
  const skirt = mask(310, 695, 244, 240);
  for (let y = 694; y <= 705; y++) torso.alpha.fill(0, y * 864 + 426, y * 864 + 438);
  const split = measurePair(pairs[2], torso, skirt, ANCHORS);
  assert.equal(split.interiorBreak, 12);
  assert.equal(split.status, 'gap', 'a partial interior tear must not pass because both sides still touch');
});

test('motion allows a narrow exterior wedge, never the same hole inside a neck or a continuous hairline crack', () => {
  function check(from, to, gap) {
    return measureNeck(
      Array.from({ length: 60 }, (_, x) =>
        x >= from && x < to ? { x, jaw: 115, edge: 116 + gap, gap } : { x, jaw: 115, edge: 100, gap: 0 },
      ),
    );
  }
  const wedge = [0, 0, 0, 0, 1, 4].map((gap, x) => ({ x, gap, jaw: 115, edge: 116 + gap }));
  const tapered = measureNeck([
    ...Array.from({ length: 54 }, (_, x) => ({ x, gap: 0, jaw: 115, edge: 105 })),
    ...wedge,
  ]);
  assert.equal(tapered.status, 'connected');
  assert.equal(tapered.edgeGapPixels, 5);
  assert.equal(check(0, 2, 12).status, 'gap');
  assert.equal(check(3, 5, 12).status, 'gap');
  assert.equal(check(0, 4, 3).status, 'gap');
  assert.equal(check(0, 60, 1).status, 'gap');
  assert.equal(measureNeck([]).status, 'unmeasurable');
});
