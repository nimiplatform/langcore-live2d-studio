import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryAdapter } from './storage.mjs';
import { newWorkspace, WorkspaceStore, storedCharacter, boundedChat } from '../src/forge/workspaceStore.ts';

test('rollback never reuses numbers, pruning retains shared textures, failed publish leaves the old head', async () => {
  const a = memoryAdapter(),
    store = new WorkspaceStore(a),
    w = newWorkspace('test');
  const data = {
    pack: { id: w.id, props: [] },
    rig: { parts: ['body_inner', 'star'].map((id) => ({ id, src: './parts/' + id + '.png' })) },
    assets: {},
    raw: {},
    partSources: {},
  };
  const publish = (base, id, avatar = null) =>
    store.publish(w, base, new Map(id.map((k) => [k, new Uint8Array([1])])), avatar, 'change', a.signal);
  let v = await publish(data, ['body_inner', 'star'], new Uint8Array([0]));
  const first = v.assets;
  for (let i = 2; i <= 5; i++) v = await publish(v, ['star']);
  const old = await store.version(w.id, 4);
  v = await publish(await store.rollback(w, 3), []);
  assert.equal(v.version, 6);
  assert.equal(v.assets.star, (await store.version(w.id, 3)).assets.star);
  assert.deepEqual(w.keptVersions, [2, 3, 4, 5, 6]);
  assert.ok(a.files.has(first.body_inner));
  assert.ok(!a.files.has(first.star));
  assert.deepEqual(await store.version(w.id, 4), old);
  const write = a.writeJson;
  a.writeJson = async (p, x) => {
    if (p.endsWith('v7.json')) throw Error('interrupted');
    await write(p, x);
  };
  await assert.rejects(publish(v, ['star']), /interrupted/);
  assert.equal((await storedCharacter(a, w.id)).version, 6);
  assert.equal((await publish(v, ['star'])).version, 8);
});
test('playable packs stay visible as read-only sources, independent of project metadata', async () => {
  const a = memoryAdapter(),
    store = new WorkspaceStore(a);
  a.files.set('forge/index.json', [{ packId: 'old', packReady: true, name: 'M1' }]);
  a.files.set('characters/old/pack.json', { id: 'old' });
  a.files.set('characters/old/rig.json', { schema: 2 });
  assert.deepEqual((await store.list())[0], { id: 'old', name: 'M1', ready: true, archive: true });
  assert.equal((await storedCharacter(a, 'old')).pack.id, 'old');
  assert.equal(a.files.size, 3);
});
test('disk history limits turns and UTF-8 bytes and preserves latest text', () => {
  const messages = Array.from({ length: 90 }, (_, i) => ({ role: 'user', text: '绘'.repeat(3500) + i }));
  const kept = boundedChat(messages);
  assert.ok(Buffer.byteLength(JSON.stringify(kept)) < 128 * 1024);
  assert.equal(kept.at(-1).text, messages.at(-1).text);
  assert.equal(boundedChat(messages.map(() => ({ role: 'user', text: 'OK' }))).length, 61);
});

test('first publication can finish after a rejected manifest, using plain JSON objects', async () => {
  const a = memoryAdapter(),
    store = new WorkspaceStore(a),
    w = newWorkspace('start');
  const data = {
    pack: { id: w.id, props: [] },
    rig: { parts: [{ id: 'x', src: './parts/x.png' }] },
    assets: {},
    raw: {},
    partSources: {},
  };
  const write = a.writeJson;
  let rejectOnce = true;
  a.writeJson = async (path, value) => {
    if (path.includes('/versions/')) {
      assert.equal(Object.getPrototypeOf(value.assets), Object.prototype);
      if (rejectOnce) {
        rejectOnce = false;
        throw new Error('manifest rejected');
      }
    }
    await write(path, value);
  };
  const save = (ws) =>
    store.publish(ws, data, new Map([['x', new Uint8Array([1])]]), new Uint8Array([2]), 'first', a.signal);
  await assert.rejects(save(w), /manifest rejected/);
  const restored = await store.read(w.id);
  assert.equal(restored.activeVersion, 0);
  assert.equal((await save(restored)).version, 1);
  assert.equal(restored.nextVersion, 2);
});
