import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { buildDeclaredAiSlots, syncDeclaredAiSlots } from '../src/declaredSlots.ts';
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

test('syncDeclaredAiSlots does not throw on un-upgraded <nimi-shell> and publishes slots once upgraded', async () => {
  const sidebarSource = readFileSync(new URL('../src/create/CreateSidebar.tsx', import.meta.url), 'utf8');
  assert.ok(sidebarSource.includes('syncDeclaredAiSlots(locale)'));
  assert.equal(sidebarSource.includes('getNimiShell()?.setDeclaredSlots'), false);

  // 1. Already upgraded shell -> calls setDeclaredSlots synchronously without waiting
  let immediateSlots = null;
  let waitedImmediate = false;
  const cleanupImmediate = syncDeclaredAiSlots('zh-CN', {
    getShell: () => ({
      setDeclaredSlots(slots) {
        immediateSlots = slots;
      },
    }),
    waitForShell: async () => {
      waitedImmediate = true;
      return null;
    },
  });
  cleanupImmediate();
  assert.deepEqual(immediateSlots, buildDeclaredAiSlots('zh-CN'));
  assert.equal(waitedImmediate, false);

  // 2. Un-upgraded <nimi-shell> (HTMLElement without setDeclaredSlots) -> awaits upgrade, never throws
  let resolveUpgrade;
  let waitOpts;
  const waitPromise = new Promise((resolve) => {
    resolveUpgrade = resolve;
  });
  let upgradedSlots = null;
  const cleanupPending = syncDeclaredAiSlots('en', {
    getShell: () => ({}),
    waitForShell: (opts) => {
      waitOpts = opts;
      return waitPromise;
    },
  });
  assert.equal(waitOpts.timeoutMs, 8_000);
  assert.equal(waitOpts.signal?.aborted, false);
  resolveUpgrade({
    setDeclaredSlots(slots) {
      upgradedSlots = slots;
    },
  });
  await waitPromise;
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(upgradedSlots, buildDeclaredAiSlots('en'));
  cleanupPending();

  // 3. Cleanup before shell upgrades aborts wait and ignores late resolution
  let resolveLate;
  let cancelOpts;
  let lateCalled = false;
  const latePromise = new Promise((resolve) => {
    resolveLate = resolve;
  });
  const cleanupCancelled = syncDeclaredAiSlots('ja', {
    getShell: () => ({}),
    waitForShell: (opts) => {
      cancelOpts = opts;
      return latePromise;
    },
  });
  cleanupCancelled();
  assert.equal(cancelOpts.signal?.aborted, true);
  resolveLate({
    setDeclaredSlots() {
      lateCalled = true;
    },
  });
  await latePromise;
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(lateCalled, false);

  // 4. Bare static preview timeout rejects waitForShell -> swallowed cleanly without unhandled rejection
  const cleanupTimeout = syncDeclaredAiSlots('ko', {
    getShell: () => ({}),
    waitForShell: async () => {
      throw new Error('Shell timeout');
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  cleanupTimeout();
});
