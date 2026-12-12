import { storedCharacter } from './forge/workspaceStore';
import { parseCharacterPack } from '../../src/characters/parsePack';
import { parseRigManifest } from '../../src/characters/parseRig';
import { registerLocalCharacterPacks } from '../../src/characters/registry';
import type { NimiStudioAdapter } from './adapterTypes';

// Persisted part paths are portable. Object URLs exist only for the active account's renderer.
export async function loadCharacter(adapter: NimiStudioAdapter, packId: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(packId)) throw new Error('Invalid local character ID.');
  const base = 'characters/' + packId + '/';
  const { pack: rawPack, rig, avatar: avatarPath, assets } = await storedCharacter(adapter, packId);
  const pack = parseCharacterPack(rawPack, base + 'pack.json');
  if (pack.id !== packId) throw new Error('Stored character ID differs from its folder.');
  if (!rig || typeof rig !== 'object' || !('schema' in rig) || rig.schema !== 2) {
    throw new Error('The local character requires a schema 2 rig.');
  }
  const manifest = parseRigManifest(rig, pack.id);
  const urls: string[] = [];
  const objectUrl = (blob: Blob) => {
    adapter.signal.throwIfAborted();
    const url = URL.createObjectURL(blob);
    urls.push(url);
    return url;
  };
  try {
    const parts = [];
    for (const part of manifest.parts) {
      if (!/^[A-Za-z0-9_-]+$/.test(part.id) || part.src !== './parts/' + part.id + '.png') {
        throw new Error('Invalid stored part path: ' + part.src);
      }
      const bytes = await adapter.readAsset(assets?.[part.id] ?? base + part.src.slice(2));
      parts.push({ ...part, src: objectUrl(new Blob([bytes], { type: 'image/png' })) });
    }
    const rigUrl = objectUrl(new Blob([JSON.stringify({ ...rig, parts })], { type: 'application/json' }));
    const avatar = objectUrl(new Blob([await adapter.readAsset(avatarPath)], { type: 'image/png' }));
    registerLocalCharacterPacks([{ urls, pack: { ...pack, rigUrl, avatar: { ...pack.avatar, candidates: [avatar] } } }]);
    return pack.id;
  } catch (error) {
    for (const url of urls) URL.revokeObjectURL(url);
    throw error;
  }
}
