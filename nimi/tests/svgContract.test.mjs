import test from 'node:test';
import assert from 'node:assert/strict';
import {
  requiredPaint,
  checkOptionalParts,
  semanticId,
  clipFor,
  checkSides,
  deriveAnchors,
  pivotForPart,
  paintOrderIssues,
  alignment,
  union,
} from '../src/svgPoc/svgContract.ts';
import { SVG_PROMPTS } from '../src/svgPoc/contractPrompt.ts';
import { switchPlan } from '../src/svgPoc/expressionPages.ts';
import { hiddenValue } from '../src/svgPoc/svgLayers.ts';

test('only complete group transparency is a hidden state, never soft shading or missing attributes', () => {
  for (const v of ['0', '.0', '0.0000', '0%']) assert.equal(hiddenValue('opacity', v), true);
  for (const v of ['.05', '0.001%', '1', 'unset', '']) assert.equal(hiddenValue('opacity', v), false);
  assert.equal(hiddenValue('visibility', 'hidden'), true);
  assert.equal(hiddenValue('display', ' none '), true);
});

test('split expressions use only unique named replacement groups and never infer missing paint', () => {
  const names = ['mouth_open', 'eye_R_closed', 'eye_L_closed', 'body_inner'];
  assert.deepEqual(
    switchPlan(names).map((p) => p.raw),
    ['eye_R_closed', 'eye_L_closed', 'mouth_open'],
  );
  assert.throws(() => switchPlan(names.slice(1)), /mouth_open/);
  assert.throws(() => switchPlan([...names, 'eye-r-closed']), /eye_R_closed/);
});

test('each frozen prompt fits Nimi Lab and lists the layer IDs and mirror convention', () => {
  for (const prompt of Object.values(SVG_PROMPTS)) {
    assert.ok(prompt.length <= 2000);
    for (const id of requiredPaint) assert.ok(prompt.includes(id), id);
    assert.match(prompt, /viewer's left = _R/i);
    assert.match(prompt, /viewer's right = _L/i);
    assert.match(prompt, /display="none"|opacity="0"/);
  }
});

test('canonical spelling is distinguishable from a thin alias set, unrelated names remain unknown', () => {
  for (const id of requiredPaint) assert.equal(semanticId(id), id);
  assert.equal(semanticId('back-hair'), 'back_hair');
  assert.equal(semanticId('Left-Arm'), 'arm_L');
  assert.equal(semanticId('RIGHT-EYE-IRIS'), 'eye_R_iris');
  assert.equal(semanticId('iris'), undefined);
  assert.equal(semanticId('back_hair_extra'), undefined);
  assert.equal(semanticId('constructor'), undefined);
});

const box = (x, y, w, h) => ({ x, y, w, h });
const rig = () =>
  new Map([
    ['face_base', box(200, 112, 180, 180)],
    ['body_inner', box(192, 230, 195, 350)],
    ['eye_R_iris', box(235, 210, 18, 24)],
    ['eye_L_sclera', box(310, 208, 34, 27)],
    ['mouth_closed', box(275, 255, 31, 4)],
    ['arm_R', box(117, 429, 67, 186)],
    ['sleeve_R', box(136, 315, 89, 144)],
    ['hair_side_R', box(170, 165, 42, 220)],
    ['cat_ear_L', box(320, 62, 67, 74)],
    ['skirt_pleated', box(131, 545, 326, 289)],
  ]);

test('side corrections require actual reversed geometry on the two sides of the face, not the page', () => {
  const b = rig();
  b.set('arm_L', box(355, 404, 45, 210));
  b.set('eye_L_iris', b.get('eye_R_iris'));
  b.set('eye_R_iris', box(322, 212, 17, 23));
  const { swaps, warnings } = checkSides(b);
  assert.deepEqual(
    [...swaps],
    [
      ['eye_R_iris', 'eye_L_iris'],
      ['eye_L_iris', 'eye_R_iris'],
    ],
  );
  assert.ok(!warnings.some((w) => w.includes('sleeve_L')));
  assert.ok(warnings.some((w) => w.includes('eye_L_sclera')));
  assert.equal(b.get('eye_R_iris').x, 322);
});

test('anchors and every root follow arbitrary translations and scaling, including the shared sleeve pivot', () => {
  const b = rig();
  const moved = new Map(
    [...b].map(([k, v]) => [k, box(v.x * 1.3 + 15, v.y * 1.3 - 3, v.w * 1.3, v.h * 1.3)]),
  );
  const p = deriveAnchors(b),
    q = deriveAnchors(moved);
  const check = ([x, y], [u, v]) => assert.ok(Math.hypot(1.3 * x + 15 - u, 1.3 * y - 3 - v) < 1e-7);
  assert.deepEqual(p.eyeRCenter, [244, 222]);
  assert.deepEqual(p.eyeLCenter, [327, 221.5]);
  for (const id of Object.keys(p)) check(p[id], q[id]);
  for (const [id, r] of b) check(pivotForPart(id, r, b, p), pivotForPart(id, moved.get(id), moved, q));
  assert.deepEqual(
    pivotForPart('arm_R', b.get('arm_R'), b, p),
    pivotForPart('sleeve_R', b.get('sleeve_R'), b, p),
  );
  b.delete('mouth_closed');
  assert.equal(deriveAnchors(b), undefined);
});

test('open mouth children and both eyes clip to the proper mask, hidden offsets remain measurable', () => {
  assert.equal(clipFor('eye_R_iris'), 'eye_R_sclera');
  assert.equal(clipFor('eye_L_highlight_sub'), 'eye_L_sclera');
  assert.equal(clipFor('eye_R_lashes_upper'), undefined);
  for (const id of ['mouth_teeth', 'mouth_tongue']) assert.equal(clipFor(id), 'mouth_cavity');
  const b = rig();
  b.set('eye_L_closed', box(310, 222, 36, 6));
  b.set('mouth_cavity', box(273, 288, 35, 24));
  assert.deepEqual(
    alignment(b).map((r) => r.aligned),
    [false, true, false],
  );
  assert.deepEqual(union(box(23, 4, 6, 8), box(2, 9, 18, 4)), box(2, 4, 27, 9));
});

test('replacement visibility and painter order are independent, the torso must still cover the waistband', () => {
  const sequence = (ids) => paintOrderIssues(ids.map((id) => ({ id, hidden: false })));
  assert.deepEqual(sequence(['eye_R_iris', 'mouth_closed', 'eye_R_closed', 'mouth_teeth', 'hair_bangs']), []);
  assert.deepEqual(sequence(['body_inner', 'skirt_pleated']), ['body_inner before skirt_pleated']);
  assert.deepEqual(sequence(['skirt_pleated', 'body_inner']), []);
  assert.equal(clipFor('eye_R_highlight_main_2'), 'eye_R_sclera');
});

test('v3 requires animated facial geometry, not a skirt, long hair or symmetric ornaments', () => {
  const { v3 } = SVG_PROMPTS;
  assert.equal((v3.match(/<g id="(?:eye_[RL]_closed|mouth_open)" opacity="0">/g) ?? []).length, 3);
  for (const name of [
    'back_hair',
    'hair_side_L',
    'hair_side_R',
    'blush',
    'skirt_pleated',
    'twintail_R',
    'twintail_L',
    'strap_L',
    'strap_R',
    'ribbon_R',
    'ribbon_L',
    'bodice_main',
    'ahoge',
    'waist_ribbon',
    'collar_high',
    'collar_scarf',
  ]) {
    assert.ok(!requiredPaint.includes(name));
    assert.equal(semanticId(name), name);
    assert.ok(v3.includes(name));
  }
  const items = new Map([
    ['face_base', box(210, 0, 100, 110)],
    ['ribbon_L', box(282, 44, 33, 63)],
    ['twintail_R', box(131, 25, 88, 113)],
    ['strap_L', box(280, 138, 14, 68)],
  ]);
  assert.deepEqual(checkSides(items).warnings, []);
  items.set('arm_R', box(140, 140, 50, 130));
  assert.deepEqual(checkSides(items).warnings, ['missing side arm_L']);
});

test('empty and invented clothing are separate diagnostics, absence is legal', () => {
  const marks = checkOptionalParts(
    ['skirt_pleated', 'ribbon_L', 'back_hair'],
    new Set(['skirt_pleated', 'ribbon_L']),
    { bottom: 'pants', cover: 'scarf' },
  );
  assert.deepEqual(marks.empty, ['back_hair']);
  assert.deepEqual(marks.unexpected, ['skirt_pleated']);
  assert.deepEqual(marks.missingExpected, ['collar_scarf']);
  assert.deepEqual(checkOptionalParts([], new Set(), { bottom: 'pants' }).unexpected, []);
});

test('v3.1 changes the proportional measurement paragraph only, keeping every layer rule', () => {
  const before = SVG_PROMPTS.v3.split('\n\n');
  const after = SVG_PROMPTS['v3.1'].split('\n\n');
  assert.equal(after[0], before[0].replace('contract v3.', 'contract v3.1.'));
  assert.ok(after[1].startsWith(before[1]));
  assert.match(after[1], /袖根顶部.*腰带中线.*侧发/);
  assert.deepEqual(after.slice(2), before.slice(2));
});
