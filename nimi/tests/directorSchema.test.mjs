import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCharacterPlan } from '../src/forge/directorSchema.ts';

test('parseCharacterPlan accepts valid plan and rejects invalid optional layer IDs, duplicates, or >3 items', () => {
  const valid = parseCharacterPlan({
    framing: 'thighs',
    characterSummary: 'Young woman with long wavy hair and blazer',
    hairColorAndStyle: 'Long wavy chestnut hair',
    eyeColor: 'Amber',
    outfitSummary: 'Sage blazer, ivory blouse, brown trousers',
    hasStarryEyes: false,
    optionalLayers: [{ id: 'opt_jacket_torso', visualDescription: 'Open sage green blazer' }],
  });
  assert.throws(() => parseCharacterPlan({ ...valid, eyeColor: 'a'.repeat(61) }), /exceeds/);
  assert.throws(() => parseCharacterPlan({ ...valid, extra: 'field' }), /unexpected fields/);
  assert.equal(valid.framing, 'thighs');
  assert.equal(valid.optionalLayers.length, 1);

  // Reject out-of-allowlist layer ID
  assert.throws(() => parseCharacterPlan({
    ...valid,
    optionalLayers: [{ id: 'opt_wings', visualDescription: 'angel wings' }],
  }), /Unsupported optional layer id/);

  // Reject more than 3 optional layers
  assert.throws(() => parseCharacterPlan({
    ...valid,
    optionalLayers: [
      { id: 'opt_jacket_torso', visualDescription: 'jacket' },
      { id: 'opt_skirt_pleated', visualDescription: 'skirt' },
      { id: 'opt_cat_ears', visualDescription: 'ears' },
      { id: 'opt_ahoge', visualDescription: 'ahoge' },
    ],
  }), /exceeds maximum of 3/);

  // Reject duplicate optional layer IDs
  assert.throws(() => parseCharacterPlan({
    ...valid,
    optionalLayers: [
      { id: 'opt_cat_ears', visualDescription: 'left' },
      { id: 'opt_cat_ears', visualDescription: 'right' },
    ],
  }), /Duplicate optional layer id/);
});
