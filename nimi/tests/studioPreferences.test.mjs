import test from 'node:test';
import assert from 'node:assert/strict';
import { openStudioPreferences } from '../src/studioPreferences.ts';

const worn = 'live2d-studio-worn-accessories';
const cast = 'live2d-studio-stage-cast';
const plugin = 'langcore:plugin:community/demo:clock:draft';
const nextTurn = () => new Promise(resolve => setImmediate(resolve));

function account() {
  const files = new Map();
  return {
    readJson: async path => files.get(path) ?? null,
    writeJson: async (path, value) => { files.set(path, value); },
    files,
  };
}

test('scope change isolates preferences, cast IDs and plugin settings from the next view', async () => {
  const a = account(), b = account();
  const fail = cause => assert.fail(String(cause));
  const active = new AbortController();
  const first = await openStudioPreferences(a, active.signal, fail);
  first.setItem(worn, JSON.stringify([{name:'scarf', src:'https://example.org/my-item.png'}]));
  first.setItem(cast, 'account-a-generated-character');
  first.setItem(plugin, 'account-a-draft');
  await nextTurn();
  assert.equal(a.files.size, 3);

  active.abort();
  assert.equal(first.getItem(cast), null);
  assert.throws(() => first.setItem(worn, 'late callback'), {name:'AbortError'});

  const guest = await openStudioPreferences(null, new AbortController().signal, fail);
  assert.equal(guest.getItem(worn), null);
  guest.setItem(plugin, 'guest-draft');
  const second = await openStudioPreferences(b, new AbortController().signal, fail);
  for (const key of [worn, cast, plugin]) assert.equal(second.getItem(key), null);
  const restored = await openStudioPreferences(a, new AbortController().signal, fail);
  assert.equal(JSON.parse(restored.getItem(worn))[0].name, 'scarf');
  assert.equal(restored.getItem(cast), 'account-a-generated-character');
  assert.equal(restored.getItem(plugin), 'account-a-draft');
  restored.removeItem(plugin);
  restored.removeItem(cast);
  await nextTurn();
  const reopened = await openStudioPreferences(a, new AbortController().signal, fail);
  assert.equal(reopened.getItem(plugin), null);
  assert.equal(reopened.getItem(cast), null);
});

test('late preference restoration is rejected after the owning view ends', async () => {
  const lifetime = new AbortController();
  let finishRead;
  const data = new Promise(resolve => { finishRead = resolve; });
  const loading = openStudioPreferences({readJson: () => data, writeJson: assert.fail}, lifetime.signal, assert.fail);
  lifetime.abort();
  finishRead('previous-account');
  await assert.rejects(loading, {name:'AbortError'});
});
