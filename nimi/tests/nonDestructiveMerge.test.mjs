import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { unzipSync } from 'fflate';
import { parseCharacterPack } from '../../src/characters/parsePack.ts';
import { parseRigManifest } from '../../src/characters/parseRig.ts';
import { portableCharacter, copyTextures, mergeParts, validateRig } from '../src/forge/nonDestructiveMerge.ts';
import { editGeometry, checkRecut } from '../src/forge/rigEditor.ts';
import { newWorkspace, WorkspaceStore } from '../src/forge/workspaceStore.ts';
import { exportCharacterZip } from '../src/characterArchive.ts';
import { memoryAdapter } from './storage.mjs';

const read = (path) => new Uint8Array(readFileSync(new URL('../../public/' + path, import.meta.url)));
for (const [name, count, props, masks] of [
  ['langcore', 47, 0, 11],
  ['dafeiyu', 55, 6, 13],
]) {
  test(name + ' private copy, edit, restore and portable export preserve original art and settings', async () => {
    const pack = parseCharacterPack(
      JSON.parse(readFileSync(new URL('../../src/characters/' + name + '/pack.json', import.meta.url))),
      'pack',
    );
    const rig = parseRigManifest(JSON.parse(new TextDecoder().decode(read(pack.rigUrl))), pack.id);
    const a = memoryAdapter(),
      store = new WorkspaceStore(a),
      w = newWorkspace(name, 'copy');
    const copy = await copyTextures(pack, rig, portableCharacter(pack, rig, w.id), a.signal, read);
    const first = await store.publish(w, copy.data, copy.textures, copy.avatar, 'base', a.signal);
    assert.notEqual(first.pack.id, pack.id);
    assert.equal(first.rig.schema, 2);
    assert.equal(first.rig.headPivot[0], 432);
    assert.deepEqual(first.rig.bust, rig.bust);
    assert.deepEqual(first.pack.render, JSON.parse(JSON.stringify(pack.render)));
    assert.equal(first.pack.props.length, props);
    assert.equal(first.rig.parts.filter((p) => p.clipBy).length, masks);
    assert.equal(first.pack.license, pack.license);
    assert.throws(() => editGeometry(first, { action: 'remove', partId: 'eye_R_sclera' }), /clipBy/);
    assert.throws(() => checkRecut(first, {}), /master/);
    assert.throws(() => validateRig({ parts: [...first.rig.parts, first.rig.parts[0]] }, []), /duplicate/);
    const loop = structuredClone(first.rig);
    loop.parts[0].clipBy = loop.parts[1].id;
    loop.parts[1].clipBy = loop.parts[0].id;
    assert.throws(() => validateRig(loop, []), /circular/);
    const part = first.rig.parts.find((p) => p.id === 'ahoge');
    const merged = mergeParts(first, [{ ...part, bounds: { ...part.bounds, x: part.bounds.x + 2 } }], 'opt_ahoge');
    assert.equal(merged.rig.parts.length, count);
    assert.equal(merged.rig.parts.find((p) => p.id === 'ahoge').bounds.x, part.bounds.x + 2);
    const moved = editGeometry(first, { action: 'move', partId: 'ahoge', dx: 4, dy: -3 });
    const changed = moved.rig.parts.find((p) => p.id === 'ahoge');
    assert.deepEqual(changed.pivot, [part.pivot[0] + 4, part.pivot[1] - 3]);
    assert.deepEqual(changed.bounds, { ...part.bounds, x: part.bounds.x + 4, y: part.bounds.y - 3 });
    const second = await store.publish(w, moved, new Map(), null, 'move', a.signal);
    assert.deepEqual(second.assets, first.assets);
    const zip = unzipSync(new Uint8Array(await (await exportCharacterZip(a, w.id)).arrayBuffer()));
    assert.equal(Object.keys(zip).length, count + 3);
    for (const original of rig.parts) assert.deepEqual(zip['parts/' + original.id + '.png'], read(original.src));
    assert.equal(JSON.parse(new TextDecoder().decode(zip['pack.json'])).license, pack.license);
    assert.deepEqual(
      (await store.rollback(w, 1)).rig.parts.find((p) => p.id === 'ahoge'),
      part,
    );
  });
}
