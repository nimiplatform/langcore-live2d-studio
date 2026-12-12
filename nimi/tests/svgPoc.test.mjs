import assert from 'node:assert/strict';
import test from 'node:test';
import { orderedLayers, splitMoves } from '../src/svgPoc/svgLayers.ts';
import { expressionStubs, sunburstOwner } from '../src/svgPoc/sunburst.ts';

test('absolute-move split assigns each cuff and eye stroke once, in original order', () => {
  const cuffs =
    'M265 496L262 514M277 497L274 515M289 500L286 517M301 503L297 521M597 496L600 514M585 497L588 515M573 500L576 517M561 503L565 521';
  const [r, l] = splitMoves(72, cuffs, sunburstOwner(72, false));
  assert.deepEqual([r.id, l.id], ['sleeve_R', 'sleeve_L']);
  assert.ok(r.d.endsWith('L297 521') && l.d.startsWith('M597'));
  assert.equal(r.d + l.d, cuffs);
  const strokes = 'M370 232Q373 238 381 241M405 238L408 234M365 207Q379 202 394 205';
  const [lashes, crease] = splitMoves(139, strokes, sunburstOwner(139, false));
  assert.deepEqual(
    [lashes.id, crease.id, crease.d],
    ['eye_R_lashes_lower', 'eye_R_crease', 'M365 207Q379 202 394 205'],
  );
  assert.equal(lashes.d + crease.d, strokes);
  assert.throws(() => splitMoves(1, 'M1 2m3 4', ['x', 'y']), /absolute/);
  assert.throws(() => splitMoves(1, 'M1 2M3 4', ['x']), /assignment/);
});

test('interleaved paint keeps its own zIndex and fails on a suffix collision', () => {
  const parts = ['a', 'a', 'b', 'a'].map((id, leaf) => ({ id, leaf }));
  const layers = orderedLayers(parts);
  assert.deepEqual(
    layers.map(({ id, zIndex }) => [id, zIndex]),
    [
      ['a', 0],
      ['b', 2],
      ['a_2', 3],
    ],
  );
  assert.deepEqual(
    layers.flatMap((l) => l.paint),
    parts,
  );
  assert.throws(() => orderedLayers([...parts, { id: 'a_2', leaf: 4 }]), /Duplicate/);
});

test('Sunburst keeps painter order, mirrored primary IDs and only removes the baked forehead in variant ii', () => {
  const ids = Array.from({ length: 186 }, (_, i) => sunburstOwner(i, false));
  assert.deepEqual(
    ids.filter((id, i) => JSON.stringify(id) !== JSON.stringify(sunburstOwner(i, true))),
    ['face_base'],
  );
  assert.equal(sunburstOwner(122, true), null);
  assert.deepEqual(
    [ids[23], ids[24], ids[30], ids[37], ids[95], ids[104], ids[113], ids[117], ids[129], ids[141]],
    [
      'leg_R',
      'leg_L',
      'arm_R',
      'arm_L',
      'cat_ear_R',
      'cat_ear_L',
      'hair_side_R',
      'hair_side_L',
      'eye_R_sclera',
      'eye_L_sclera',
    ],
  );
  assert.ok(
    ids.indexOf('skirt_pleated') < ids.indexOf('body_inner') &&
      ids.indexOf('body_inner') < ids.indexOf('shirt'),
  );
  assert.equal(ids[0], 'back_hair');
  assert.equal(ids.at(-1), 'hair_bangs');
  assert.deepEqual(Object.keys(expressionStubs), [
    'eye_R_closed',
    'eye_L_closed',
    'mouth_cavity',
    'mouth_teeth',
    'mouth_tongue',
    'mouth_lip_open',
  ]);
});
