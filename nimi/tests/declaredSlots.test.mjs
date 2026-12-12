import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { buildDeclaredAiSlots } from '../src/declaredSlots.ts';
import { rejectedBeforeJob } from '../src/forge/svgPlan.ts';

test('declared runtime slots match nimi.app.yaml contracts and localize across all five locales', () => {
  const manifest = readFileSync(new URL('../../nimi.app.yaml', import.meta.url), 'utf8');
  const en = buildDeclaredAiSlots('en');
  assert.deepEqual(
    en.map((s) => [s.slotId, s.capabilityContract, s.required]),
    [
      ['rig_image', 'image.generate', false],
      ['rig_director', 'text.generate', false],
      ['speech', 'audio.synthesize', false],
    ],
  );
  for (const slot of en) {
    assert.ok(manifest.includes(`slot_id: ${slot.slotId}`), `manifest declares ${slot.slotId}`);
    assert.ok(
      manifest.includes(`capability_contract: ${slot.capabilityContract}`),
      `manifest declares ${slot.capabilityContract}`,
    );
    assert.ok(manifest.includes(`label: ${slot.label}`), `manifest English label matches ${slot.slotId}`);
    assert.ok(
      manifest.includes(`description: ${slot.description}`),
      `manifest English description matches ${slot.slotId}`,
    );
  }

  for (const locale of ['zh-CN', 'zh-TW', 'ja', 'ko']) {
    const localized = buildDeclaredAiSlots(locale);
    assert.deepEqual(
      localized.map((s) => [s.slotId, s.capabilityContract, s.required]),
      en.map((s) => [s.slotId, s.capabilityContract, s.required]),
    );
    for (let i = 0; i < localized.length; i += 1) {
      assert.ok(localized[i].label && localized[i].label !== en[i].label, `${locale} localizes ${localized[i].slotId} label`);
      assert.ok(
        localized[i].description && localized[i].description !== en[i].description,
        `${locale} localizes ${localized[i].slotId} description`,
      );
    }
  }
});

test('SVG pre-dispatch rejection classifies endpoint-forbidden but never swallows stream-broken charge hints', () => {
  assert.equal(rejectedBeforeJob({ reasonCode: 'AI_PROVIDER_ENDPOINT_FORBIDDEN', actionHint: '' }), true);
  assert.equal(rejectedBeforeJob({ reasonCode: 'ai-provider-endpoint-forbidden', actionHint: '' }), true);
  assert.equal(
    rejectedBeforeJob({
      reasonCode: 'ai-stream-broken',
      actionHint: 'confirm_outcome_and_charges_before_new_request',
    }),
    false,
  );
  assert.equal(
    rejectedBeforeJob({
      reasonCode: 'ai-provider-unavailable',
      actionHint: 'confirm_outcome_and_charges_before_new_request',
    }),
    false,
  );
});
