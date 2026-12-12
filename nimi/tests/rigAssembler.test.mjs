import test from 'node:test';
import assert from 'node:assert/strict';
import { assembleRig, cutSheets, LayerMisalignedError, prepareDerivedSheet } from '../src/forge/rigAssembler.ts';
import { buildSheetPrompt, TRANSPARENCY_AND_CANVAS } from '../src/forge/directorPrompts.ts';
import { OPTIONAL_LAYER_IDS } from '../src/forge/layerCatalog.ts';
import { parseRigManifest } from '../../src/characters/parseRig.ts';

function raster(w = 864, h = 1152) {
  return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
}

function fillRect(img, x, y, w, h, rgba) {
  for (let py = Math.max(0, Math.round(y)); py < Math.min(img.height, Math.round(y + h)); py++) {
    for (let px = Math.max(0, Math.round(x)); px < Math.min(img.width, Math.round(x + w)); px++) {
      img.data.set(rgba, (py * img.width + px) * 4);
    }
  }
  return img;
}

function drawSyntheticEye(img, cx, cy) {
  // Eyelid crease above eye
  fillRect(img, cx - 22, cy - 22, 44, 3, [60, 40, 35, 255]);
  // Upper lash
  fillRect(img, cx - 28, cy - 14, 56, 6, [30, 22, 20, 255]);
  // Sclera white
  fillRect(img, cx - 26, cy - 8, 52, 20, [248, 248, 248, 255]);
  // Colored iris
  fillRect(img, cx - 14, cy - 6, 28, 18, [185, 120, 40, 255]);
  // Primary and secondary highlights
  fillRect(img, cx - 6, cy - 4, 6, 6, [255, 255, 255, 255]);
  fillRect(img, cx + 4, cy + 5, 4, 4, [252, 248, 240, 255]);
  // Lower lash
  fillRect(img, cx - 24, cy + 12, 48, 3, [40, 30, 28, 255]);
}

function drawSyntheticOpenMouth(img, cx, cy) {
  // Outer lip
  fillRect(img, cx - 22, cy - 12, 44, 24, [150, 70, 75, 255]);
  // Dark cavity
  fillRect(img, cx - 18, cy - 8, 36, 16, [75, 25, 35, 255]);
  // Upper teeth
  fillRect(img, cx - 14, cy - 7, 28, 5, [245, 245, 245, 255]);
  // Pink tongue
  fillRect(img, cx - 12, cy + 2, 24, 6, [220, 120, 130, 255]);
}

function buildSyntheticSheets(anchors) {
  const mx = (anchors.eyeRCenter[0] + anchors.eyeLCenter[0]) / 2;
  const master = raster();
  // Master face skin + closed lip + body + long hair
  fillRect(master, 230, 60, 404, 560, [110, 65, 45, 255]); // long back hair
  fillRect(master, 310, 120, 244, 250, [248, 224, 206, 255]); // face skin
  fillRect(master, mx - 18, anchors.mouthCenter[1] - 1, 36, 3, [120, 65, 65, 255]); // closed lip
  fillRect(master, 280, 380, 304, 720, [235, 230, 215, 255]); // torso

  const body_inner = raster();
  // Neck + torso (neck stops right at chin to also test automatic behind-jaw reinforcement)
  fillRect(body_inner, mx - 35, anchors.neckPivot[1] - 10, 70, 80, [242, 214, 196, 255]);
  fillRect(body_inner, 290, 410, 284, 700, [235, 230, 215, 255]);

  const face_base = raster();
  fillRect(face_base, 310, 120, 244, 250, [248, 224, 206, 255]);
  // Inject a stray corner pixel that old trim() would blow up to 855px
  face_base.data[(10 * 864 + 6) * 4 + 3] = 9;
  face_base.data[(10 * 864 + 858) * 4 + 3] = 180;

  const back_hair = raster();
  // Full long wavy hair: 420x580
  fillRect(back_hair, 222, 56, 420, 580, [110, 65, 45, 255]);

  const arms = raster();
  fillRect(arms, 160, 415, 110, 540, [155, 175, 140, 255]); // arm_R
  fillRect(arms, 594, 415, 110, 540, [155, 175, 140, 255]); // arm_L

  const hair_bangs = raster();
  fillRect(hair_bangs, 290, 50, 284, 210, [115, 70, 48, 255]);

  const hair_sides = raster();
  fillRect(hair_sides, 255, 180, 75, 340, [115, 70, 48, 255]); // side_R
  fillRect(hair_sides, 534, 180, 75, 440, [115, 70, 48, 255]); // side_L

  const expr_open = raster();
  fillRect(expr_open, 288, 235, 24, 46, [242, 214, 196, 255]); // ear_R
  fillRect(expr_open, 552, 235, 24, 46, [242, 214, 196, 255]); // ear_L
  fillRect(expr_open, anchors.eyeRCenter[0] - 28, anchors.eyeRCenter[1] - 46, 56, 7, [90, 55, 40, 255]); // brow_R
  fillRect(expr_open, anchors.eyeLCenter[0] - 28, anchors.eyeLCenter[1] - 46, 56, 7, [90, 55, 40, 255]); // brow_L
  drawSyntheticEye(expr_open, anchors.eyeRCenter[0], anchors.eyeRCenter[1]);
  drawSyntheticEye(expr_open, anchors.eyeLCenter[0], anchors.eyeLCenter[1]);
  fillRect(expr_open, mx - 3, 282, 6, 10, [180, 145, 130, 255]); // nose
  drawSyntheticOpenMouth(expr_open, anchors.mouthCenter[0], anchors.mouthCenter[1]);

  const expr_alt = raster();
  fillRect(expr_alt, anchors.eyeRCenter[0] - 26, anchors.eyeRCenter[1] - 3, 52, 8, [35, 24, 22, 255]); // eye_R_closed
  fillRect(expr_alt, anchors.eyeLCenter[0] - 26, anchors.eyeLCenter[1] - 3, 52, 8, [35, 24, 22, 255]); // eye_L_closed
  fillRect(expr_alt, anchors.mouthCenter[0] - 10, anchors.mouthCenter[1] - 8, 20, 16, [185, 95, 100, 255]); // mouth_pout
  // Optional starry sparkles above closed eyes
  fillRect(expr_alt, anchors.eyeRCenter[0] - 8, anchors.eyeRCenter[1] - 72, 16, 16, [255, 240, 120, 255]);
  fillRect(expr_alt, anchors.eyeLCenter[0] - 8, anchors.eyeLCenter[1] - 72, 16, 16, [255, 240, 120, 255]);

  // All 7 optional dynamic layers
  const opt_jacket_torso = fillRect(raster(), 275, 405, 314, 420, [155, 175, 140, 255]);
  const opt_skirt_pleated = fillRect(raster(), 250, 740, 364, 290, [90, 110, 165, 255]);
  const opt_cat_ears = raster();
  fillRect(opt_cat_ears, 285, 20, 75, 80, [110, 65, 45, 255]);
  fillRect(opt_cat_ears, 504, 20, 75, 80, [110, 65, 45, 255]);
  const opt_twintails = raster();
  fillRect(opt_twintails, 120, 150, 110, 560, [110, 65, 45, 255]);
  fillRect(opt_twintails, 634, 150, 110, 560, [110, 65, 45, 255]);
  const opt_ahoge = fillRect(raster(), 420, 12, 34, 58, [110, 65, 45, 255]);
  const opt_headdress = fillRect(raster(), 310, 36, 244, 52, [245, 245, 250, 255]);
  const opt_ribbons = raster();
  fillRect(opt_ribbons, 385, 730, 94, 110, [215, 70, 95, 255]); // front waist ribbon overlapping body_inner
  fillRect(opt_ribbons, 180, 640, 48, 220, [215, 70, 95, 255]); // rear ribbon outside torso

  return {
    master,
    sheets: {
      body_inner,
      face_base,
      back_hair,
      arms,
      hair_bangs,
      hair_sides,
      expr_open,
      expr_alt,
      opt_jacket_torso,
      opt_skirt_pleated,
      opt_cat_ears,
      opt_twintails,
      opt_ahoge,
      opt_headdress,
      opt_ribbons,
    },
  };
}

const ANCHORS = {
  eyeRCenter: [368, 248],
  eyeLCenter: [496, 248],
  mouthCenter: [432, 326],
  headPivot: [432, 290],
  neckPivot: [432, 392],
};

test('in-progress alignment reports are JSON values, preserving measured zeros and omitting absent readings', () => {
  const { sheets, master } = buildSyntheticSheets(ANCHORS);
  const report = (id, portrait) => prepareDerivedSheet(id, sheets[id], ANCHORS, portrait).alignmentReport;
  const body = report('body_inner', master);
  const face = report('face_base', raster());
  const hair = report('hair_sides', sheets.hair_sides);
  const steps = [body, face, hair].map(alignment => ({ alignment }));
  assert.deepEqual(steps, JSON.parse(JSON.stringify(steps)));
  assert.equal(body.status, 'uncertain');
  assert.equal(Object.hasOwn(body, 'outsideRatio'), false);
  assert.equal(face.status, 'uncertain');
  assert.equal(Object.hasOwn(face, 'measuredDyPx'), false);
  assert.equal(hair.outsideRatio, 0);
});

test('prepareDerivedSheet keeps structural layers strictly 1:1 and rejects large expression drift', () => {
  const { sheets } = buildSyntheticSheets(ANCHORS);

  // Structural layers must stay 1:1 without any global rescaling
  for (const id of ['body_inner', 'face_base', 'back_hair', 'arms', 'hair_bangs', 'hair_sides', 'opt_jacket_torso']) {
    const res = prepareDerivedSheet(id, sheets[id], ANCHORS);
    assert.equal(res.alignmentReport.method, 'canvas-lock-1to1');
    assert.equal(res.alignmentReport.scaleRatio, 1);
    assert.equal(res.alignmentReport.dxPx, 0);
    assert.equal(res.alignmentReport.dyPx, 0);
  }

  const wrongScale = raster();
  fillRect(wrongScale, 20, 268, 110, 795, [150,120,110,255]);
  fillRect(wrongScale, 730, 268, 110, 795, [150,120,110,255]);
  const { master } = buildSyntheticSheets(ANCHORS);
  for (const sheet of ['arms','hair_sides']) {
    assert.throws(() => prepareDerivedSheet(sheet, wrongScale, ANCHORS, master), /outside the master silhouette/);
  }
  assert.equal(prepareDerivedSheet('hair_sides', sheets.hair_sides, ANCHORS, master).image, sheets.hair_sides);
  const oversized = fillRect(raster(), 210, 84, 448, 598, [238,204,178,255]);
  assert.throws(() => prepareDerivedSheet('face_base', oversized, ANCHORS), /outside the head/);
  // Slight drift on expr_open (within +/-24px and 0.90..1.10 scale) is accepted and micro-aligned
  const shifted = raster();
  const src = sheets.expr_open;
  for (let y = 0; y < 1152 - 8; y++) {
    for (let x = 0; x < 864 - 6; x++) {
      const si = (y * 864 + x) * 4;
      const di = ((y + 8) * 864 + (x + 6)) * 4;
      shifted.data.set(src.data.subarray(si, si + 4), di);
    }
  }
  const okExpr = prepareDerivedSheet('expr_open', shifted, ANCHORS);
  assert.equal(okExpr.alignmentReport.method, 'paired-eyes-bounded');
  assert.equal(okExpr.alignmentReport.status, 'normalized');
  assert.ok((okExpr.alignmentReport.maxEyeResidualPx ?? 99) < 2);

  // Extreme scale drift (0.23x tiny eyes like Flare regression) MUST fail closed
  const tinyExpr = raster();
  fillRect(tinyExpr, 410, 240, 14, 10, [30, 20, 20, 255]);
  fillRect(tinyExpr, 440, 240, 14, 10, [30, 20, 20, 255]); // eye span ~30px vs 128px -> scale ~4.2x
  fillRect(tinyExpr, 422, 262, 12, 8, [120, 40, 40, 255]);
  assert.throws(() => prepareDerivedSheet('expr_open', tinyExpr, ANCHORS), (error) =>
    error instanceof LayerMisalignedError && error.alignmentReport.status === 'rejected'
      && error.alignmentReport.scaleRatio > 1.1);

  // Large translation drift (>24px) MUST fail closed
  const farExpr = raster();
  for (let y = 0; y < 1152 - 50; y++) {
    for (let x = 0; x < 864; x++) {
      const si = (y * 864 + x) * 4;
      const di = ((y + 50) * 864 + x) * 4;
      farExpr.data.set(src.data.subarray(si, si + 4), di);
    }
  }
  assert.throws(() => prepareDerivedSheet('expr_open', farExpr, ANCHORS), LayerMisalignedError);
});

test('the jaw follows the portrait at 1:1 without shifting the eyes or resampling the face', () => {
  const anchors = {
    eyeRCenter: [393, 196], eyeLCenter: [470, 196], mouthCenter: [432, 248],
    neckPivot: [432, 297], headPivot: [432, 241],
  };
  const skin = [253, 213, 187, 255], ink = [72, 42, 34, 255];
  const portrait = fillRect(raster(), 350, 140, 164, 168, skin);
  const face = raster();
  for (let x = 352; x <= 512; x++) {
    const y = 280 - Math.round(Math.abs(x - 432) / 2);
    fillRect(portrait, x, y, 1, 1, ink);
    fillRect(face, x, 111, 1, y + 17 - 111, skin);
    fillRect(face, x, y + 17, 1, 1, ink);
  }
  // A strand crosses one side of the jaw. It must not dictate the alignment.
  fillRect(portrait, 411, 150, 6, 156, [24, 20, 60, 255]);
  const result = prepareDerivedSheet('face_base', face, anchors, portrait);
  assert.equal(result.alignmentReport.status, 'normalized');
  assert.ok(result.alignmentReport.consensus >= 9);
  assert.equal(result.alignmentReport.dyPx, -17);
  assert.equal(result.alignmentReport.scaleRatio, 1);
  assert.deepEqual(result.image.data.slice(4 * 864 * 94, 4 * 864 * 281), face.data.slice(4 * 864 * 111, 4 * 864 * 298));
  assert.equal(prepareDerivedSheet('face_base', result.image, anchors, portrait).image, result.image);
  assert.equal(prepareDerivedSheet('face_base', result.image, anchors, portrait).alignmentReport.status, 'verified');
  assert.equal(prepareDerivedSheet('face_base', face, anchors, raster()).image, face);
  assert.equal(prepareDerivedSheet('face_base', face, anchors, fillRect(raster(), 360, 274, 136, 2, ink)).image, face);
});

for (const [span, shift, ink, status] of [
  [74, 12, [238, 205, 180, 255], 'uncertain'],
  [40, 16, [74, 48, 37, 255], 'uncertain'],
  [74, 23, [74, 48, 37, 255], 'uncertain'],
  [74, 12, [74, 48, 37, 255], 'normalized'],
  [74, 0, [74, 48, 37, 255], 'verified'],
]) {
  test(`jaw span ${span}, shift ${shift}, ink ${ink[0]} → ${status}`, (t) => {
    const anchors = {
      eyeLCenter: [432 + span / 2, 200], eyeRCenter: [432 - span / 2, 200],
      mouthCenter: [432, 200 + 0.65 * span], neckPivot: [432, 200 + 1.4 * span], headPivot: [432, 220],
    };
    const skin = [253, 213, 187, 255];
    const portrait = fillRect(raster(), 320, 150, 224, 180, skin);
    const face = raster();
    for (let x = 432 - span; x <= 432 + span; x++) {
      const y = 200 + span - Math.round(Math.abs(x - 432) * 0.4);
      fillRect(portrait, x, y, 1, 1, ink);
      fillRect(face, x, 150, 1, y + shift - 149, skin);
    }
    const { image, alignmentReport: report } = prepareDerivedSheet('face_base', face, anchors, portrait);
    t.diagnostic(JSON.stringify(report));
    assert.equal(report.status, status);
    assert.equal(report.limitPx, Math.min(24, Math.floor(span * 0.32)));
    assert.equal(report.dyPx, status === 'normalized' ? -shift : 0);
    if (status !== 'normalized') assert.equal(image, face);
    assert.ok(report.reason && report.hits >= 0 && report.samples === 13);
    if (ink[0] === 238) assert.equal(report.hits, 0);
    if (shift >= report.limitPx) assert.match(report.reason, /limit/);
  });
}

test('duplicate sleeves and shirt tabs are recessed behind their moving layers without cropping the torso', () => {
  const { master, sheets } = buildSyntheticSheets(ANCHORS);
  const cloth = [242, 222, 200, 255];
  const arms = raster(), skirt = raster();
  fillRect(arms, 229, 420, 91, 200, cloth);
  fillRect(arms, 544, 420, 91, 200, cloth);
  fillRect(arms, 216, 620, 62, 250, cloth);
  fillRect(arms, 586, 620, 62, 250, cloth);
  fillRect(sheets.body_inner, 233, 422, 398, 195, cloth);
  fillRect(skirt, 302, 748, 260, 42, [135, 30, 45, 255]);
  fillRect(skirt, 245, 790, 374, 234, [135, 30, 45, 255]);
  const before = sheets.body_inner.data.slice();
  const built = assembleRig('tailor', 'test', master, { ...sheets, arms, opt_skirt_pleated: skirt }, ANCHORS, ['opt_skirt_pleated']);
  function alpha(id, x, y) {
    const { bounds: b } = built.rig.parts.find(p => p.id === id);
    const { image } = built.parts.find(p => p.id === id);
    if (x < b.x || y < b.y || x >= b.x + b.w || y >= b.y + b.h) return 0;
    return image.data[4 * ((y - b.y) * image.width + x - b.x) + 3];
  }
  for (const x of [245, 618]) assert.equal(alpha('body_inner', x, 505), 0);
  for (const x of [293, 570]) assert.equal(alpha('body_inner', x, 760), 0);
  for (const y of [490, 760]) for (const x of [315, 432, 548]) assert.equal(alpha('body_inner', x, y), 255);
  assert.equal(alpha('body_inner', 290, 845), 255);
  assert.equal(alpha('arm_R', 245, 505), 255);
  assert.equal(alpha('skirt_pleated', 302, 760), 255);
  assert.deepEqual(sheets.body_inner.data, before);
});

test('a curved neck cut below the jaw has continuous skin across its width and overlap for head turns', () => {
  const anchors = {
    eyeRCenter: [393, 196], eyeLCenter: [470, 196], mouthCenter: [432, 248],
    neckPivot: [432, 297], headPivot: [432, 241],
  };
  const face = raster(), body = raster();
  const shade = [234, 161, 134, 253];
  for (let x = 352; x <= 512; x++) {
    const jaw = 280 - Math.round(Math.abs(x - 432) / 2);
    fillRect(face, x, 112, 1, jaw - 111, [252, 201, 177, 255]);
    if (x < 403 || x > 461) continue;
    // The soft top cut can contain dark, nearly opaque line pixels.
    fillRect(body, x, jaw + 9, 1, 1, [121, 63, 46, x % 2 ? 156 : 241]);
    fillRect(body, x, jaw + 10, 1, 43, shade);
    if (x === 406) fillRect(body, x, 289, 1, 3, [250, 200, 175, 255]);
  }
  const cut = cutSheets({ face_base: face, body_inner: body }, anchors, []);
  const { bounds: b } = cut.metas.find(p => p.id === 'body_inner');
  const { image } = cut.parts.find(p => p.id === 'body_inner');
  const rgba = (x, y) => {
    const i = 4 * ((y - b.y) * b.w + x - b.x);
    return Array.from(image.data.slice(i, i + 4));
  };
  for (let x = 403; x <= 461; x++) {
    const jaw = 280 - Math.round(Math.abs(x - 432) / 2);
    for (let y = jaw - 12; y <= jaw + 10; y++) assert.deepEqual(rgba(x, y), shade, `neck at ${x},${y}`);
  }
  assert.deepEqual(rgba(406, 290), [250, 200, 175, 255]);
  assert.equal(rgba(402, 275)[3], 0);
  assert.equal(rgba(462, 275)[3], 0);
  assert.equal(body.data[4 * (284 * body.width + 432) + 3], 0);
});

test('assembleRig outputs tight face_base, full 1:1 back_hair, all 7 dynamic layers, and valid schema 2 manifest', () => {
  const { master, sheets } = buildSyntheticSheets(ANCHORS);
  const assembled = assembleRig('test-char', 'Test Character', master, sheets, ANCHORS, OPTIONAL_LAYER_IDS);

  assert.equal(assembled.pack.schema, 1);
  assert.equal(assembled.rig.schema, 2);

  const byId = new Map(assembled.rig.parts.map((p) => [p.id, p]));

  // Verify v2.1 regressions are eradicated:
  // 1) back_hair stays full length (420x580 + 12px pad) — never shrunk to 223x365
  assert.ok(byId.get('back_hair').bounds.w >= 420);
  assert.ok(byId.get('back_hair').bounds.h >= 580);
  // 2) face_base denoised tightly (< 420px wide, not 855px)
  assert.ok(byId.get('face_base').bounds.w < 300);
  // 3) arms intact and separated cleanly
  assert.ok(byId.get('arm_R').bounds.h >= 540);
  assert.ok(byId.get('arm_L').bounds.h >= 540);
  assert.ok(byId.get('arm_R').bounds.x < byId.get('arm_L').bounds.x);

  // Verify ALL 7 optional dynamic layer parts landed with exact native PartRole IDs
  for (const expectedPart of [
    'jacket_torso',
    'skirt_pleated',
    'cat_ear_R',
    'cat_ear_L',
    'twintail_R',
    'twintail_L',
    'ahoge',
    'maid_headdress',
    'waist_ribbon',
    'ribbon_R',
    'eye_R_starry',
    'eye_L_starry',
  ]) {
    assert.ok(byId.has(expectedPart), `missing dynamic part ${expectedPart}`);
  }

  // Verify strictly ascending unique non-negative integer zIndex and relative paths
  const zSet = new Set();
  let prevZ = -1;
  for (const part of assembled.rig.parts) {
    assert.ok(Number.isInteger(part.zIndex) && part.zIndex >= 0);
    assert.ok(part.zIndex > prevZ);
    assert.equal(zSet.has(part.zIndex), false);
    zSet.add(part.zIndex);
    prevZ = part.zIndex;
    assert.equal(part.src, `./parts/${part.id}.png`);
  }

  // Upstream parser must accept the assembled manifest cleanly
  const parsed = parseRigManifest(assembled.rig, 'test-char');
  assert.equal(parsed.parts.length, assembled.rig.parts.length);
  assert.equal(parsed.capabilities.catEars, true);
  assert.equal(parsed.capabilities.starryEyes, true);
});

test('buildSheetPrompt enforces §3.1 transparency lock and co-exclusion prompts for optional layers', () => {
  const plan = {
    framing: 'thighs',
    characterSummary: 'Anime girl with brown hair and sage jacket',
    hairColorAndStyle: 'Long wavy chestnut brown hair with ahoge',
    eyeColor: 'Amber gold',
    outfitSummary: 'Sage green blazer over ivory blouse and pleated skirt',
    hasStarryEyes: false,
    optionalLayers: [
      { id: 'opt_jacket_torso', visualDescription: 'sage green blazer' },
      { id: 'opt_skirt_pleated', visualDescription: 'navy pleated skirt' },
      { id: 'opt_ahoge', visualDescription: 'small top chestnut ahoge' },
    ],
  };
  const bodyPrompt = buildSheetPrompt('body_inner', { plan, anchors: ANCHORS, fixInstruction: 'Extend neck higher' });
  assert.ok(bodyPrompt.includes('User edit for this layer: Extend neck higher'));
  assert.ok(bodyPrompt.includes('sage green blazer'));
  assert.ok(bodyPrompt.includes('navy pleated skirt'));
  assert.ok(bodyPrompt.includes(TRANSPARENCY_AND_CANVAS));

  const bangsPrompt = buildSheetPrompt('hair_bangs', { plan, anchors: ANCHORS });
  assert.ok(bangsPrompt.includes('small top chestnut ahoge'));
  assert.ok(bangsPrompt.includes(TRANSPARENCY_AND_CANVAS));

  const lids = buildSheetPrompt('expr_alt', {
    anchors: { ...ANCHORS, eyeRCenter: [394.1, 195.9], eyeLCenter: [470.4, 197.2] },
  });
  assert.match(lids, /\(394, 196\).*\(470, 197\).*76 px apart/);
  assert.ok(lids.includes(TRANSPARENCY_AND_CANVAS));
  assert.ok(buildSheetPrompt('expr_alt', { anchors: ANCHORS }).includes('128 px apart'));
});

test('illustrated landmarks use paired eye whites below the ears, not the ear tips', async () => {
  const { silhouetteAnchors } = await import('../src/forge/landmarkLocator.ts');
  const portrait = fillRect(raster(), 310, 52, 240, 1100, [46, 50, 82, 255]);
  fillRect(portrait, 310, 0, 44, 60, [46, 50, 82, 255]);
  fillRect(portrait, 506, 0, 44, 60, [46, 50, 82, 255]);
  for (const x of [378, 405, 454, 481]) fillRect(portrait, x, 193, 6, 16, [250, 247, 245, 255]);
  const points = silhouetteAnchors(portrait);
  assert.ok(Math.abs(points.eyeRCenter[0] - 394) < 2);
  assert.ok(Math.abs(points.eyeLCenter[0] - 470) < 2);
  assert.ok(Math.abs(points.eyeLCenter[1] - 196) < 2);
  assert.ok(Math.abs(points.mouthCenter[1] - 251) < 4);
});

test('closed eye measurements include detached creases but reject true overscale lashes', () => {
  const portrait = raster();
  const ink = [42, 26, 28, 255];
  fillRect(portrait, 338, 220, 63, 9, ink);
  fillRect(portrait, 459, 220, 63, 9, ink);
  fillRect(portrait, 422, 290, 16, 8, ink);
  const anchors = { ...ANCHORS, eyeRCenter: [375, 221], eyeLCenter: [483, 221], mouthCenter: [429, 295] };
  assert.throws(() => prepareDerivedSheet('expr_alt', portrait, anchors), LayerMisalignedError);
  fillRect(portrait, 370, 212, 30, 3, ink);
  fillRect(portrait, 459, 212, 30, 3, ink);
  const { alignmentReport } = prepareDerivedSheet('expr_alt', portrait, anchors);
  assert.ok(alignmentReport.scaleRatio >= 0.90);
  assert.ok(alignmentReport.maxEyeResidualPx < 1);
});

test('faint lash tips touching the ears do not merge or displace the eyes', () => {
  const { master, sheets } = buildSyntheticSheets(ANCHORS);
  const ink = [40, 22, 19, 52];
  fillRect(sheets.expr_open, 311, 237, 31, 1, ink);
  fillRect(sheets.expr_open, 521, 237, 32, 1, ink);
  const prepared = prepareDerivedSheet('expr_open', sheets.expr_open, ANCHORS, master);
  assert.ok(prepared.alignmentReport.maxEyeResidualPx < 1);
  const assembled = assembleRig('test-char', 'Mixed edges', master, { ...sheets, expr_open: prepared.image }, ANCHORS);
  for (const side of ['R', 'L']) {
    assert.ok(assembled.partDiagnostics['ear_' + side].tightBox.w < 30);
    assert.ok(assembled.partDiagnostics['eye_' + side + '_sclera'].tightBox.w < 60);
  }
});

test('closed-lid centers follow the two line spans regardless of lash thickness', () => {
  const ink = [40, 22, 24, 255];
  const anchors = { ...ANCHORS, eyeRCenter: [394,196], eyeLCenter: [470,196], mouthCenter: [432,250] };
  const results = [3, 9].map(thickness => {
    const sheet = raster();
    fillRect(sheet, 363, 198 - (thickness-1)/2, 49, thickness, ink);
    fillRect(sheet, 453, 198 - (thickness-1)/2, 49, thickness, ink);
    fillRect(sheet, 390, 189, 23, 2, ink);
    fillRect(sheet, 452, 189, 23, 2, ink);
    fillRect(sheet, 426, 246, 12, 8, ink);
    return prepareDerivedSheet('expr_alt', sheet, anchors).alignmentReport;
  });
  assert.equal(results[0].scaleRatio, results[1].scaleRatio);
  assert.ok(results.every(r => r.maxEyeResidualPx < 1));
});
