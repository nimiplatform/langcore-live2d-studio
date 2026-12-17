import { validateRig } from './forge/nonDestructiveMerge.ts';
import { storedCharacter } from './forge/workspaceStore.ts';
import { unzipSync } from 'fflate';
import { parseCharacterPack } from '../../src/characters/parsePack.ts';
import { parseRigManifest } from '../../src/characters/parseRig.ts';
import { pngDimensions } from './forge/browserRigKit.ts';
import { writeZip, type ZipEntry } from '../../src/export/zipWriter.ts';
import type { NimiStudioAdapter } from './adapterTypes.ts';

const safeId = /^[A-Za-z0-9_-]{1,128}$/;
const archivePath = /^(?:pack\.json|rig\.json|avatar\.png|parts\/[A-Za-z0-9_-]{1,128}\.png)$/;
const maxBytes = 128 * 1024 * 1024;

function inspectManifests(packValue: unknown, rigValue: unknown) {
  const pack = parseCharacterPack(packValue, 'pack.json');
  if (!safeId.test(pack.id) || !rigValue || typeof rigValue !== 'object' || !('schema' in rigValue) || rigValue.schema !== 2) {
    throw new Error('Expected a portable character pack and a schema 2 rig.');
  }
  const rig = parseRigManifest(rigValue, pack.id, { maxParts: 128, maxCanvasDim: 4096 });
  validateRig(rig, pack.props);
  return { pack, rig };
}

export async function exportCharacterZip(adapter: NimiStudioAdapter, packId: string) {
  if (!safeId.test(packId)) throw new Error('Invalid character ID.');
  const base = 'characters/' + packId + '/';
  const { pack, rig, assets, avatar } = await storedCharacter(adapter, packId);
  const checked = inspectManifests(pack, rig);
  if (checked.pack.id !== packId) throw new Error('Character identity differs from its folder.');
  const encoder = new TextEncoder();
  const entries: ZipEntry[] = [
    { path: 'pack.json', data: encoder.encode(JSON.stringify(pack, null, 2)) },
    { path: 'rig.json', data: encoder.encode(JSON.stringify(rig, null, 2)) },
  ];
  entries.push({ path: 'avatar.png', data: await adapter.readAsset(avatar) });
  for (const part of checked.rig.parts) {
    const path = part.src.slice(2);
    entries.push({ path, data: await adapter.readAsset(assets?.[part.id] ?? base + path) });
  }
  adapter.signal.throwIfAborted();
  return writeZip(entries);
}

export async function readCharacterZip(file: Blob, signal: AbortSignal) {
  if (file.size > maxBytes) throw new Error('Character ZIP exceeds 128 MiB.');
  const names = new Set<string>();
  let total = 0;
  const contents = unzipSync(new Uint8Array(await file.arrayBuffer()), { filter(entry) {
    if (!archivePath.test(entry.name)) return false;
    if (names.has(entry.name)) throw new Error('Duplicate archive entry: ' + entry.name);
    total += entry.originalSize;
    names.add(entry.name);
    if (total > maxBytes || names.size > 131) throw new Error('Character ZIP exceeds the supported size.');
    if (entry.name.endsWith('.json') && entry.originalSize > 256 * 1024) throw new Error('Character manifest exceeds 256 KiB.');
    return true;
  } });
  const json = (name: string) => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(contents[name]));
  const pack = json('pack.json'), rig = json('rig.json');
  const checked = inspectManifests(pack, rig);
  const paths = ['avatar.png', ...checked.rig.parts.map(part => part.src.slice(2))];
  let pixels = 0;
  for (const path of paths) {
    signal.throwIfAborted();
    const data = contents[path];
    if (!data) throw new Error('Missing character image: ' + path);
    const { width, height } = pngDimensions(data);
    if (!width || !height || width > 4096 || height > 4096) throw new Error('Unsupported image dimensions: ' + path);
    pixels += width * height;
    if (pixels > maxBytes / 2) throw new Error('Decoded character exceeds 256 MiB.');
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(data)], { type: 'image/png' }));
    bitmap.close();
  }
  return { contents, paths, checked, rig, pack };
}

export async function importCharacterZip(adapter: NimiStudioAdapter, file: File) {
  const { contents, paths, checked, rig, pack } = await readCharacterZip(file, adapter.signal);
  // Import into a new account-owned folder, even when this ZIP was exported in the same session.
  const id = crypto.randomUUID();
  const base = 'characters/' + id + '/';
  for (const path of paths) await adapter.writeAsset(base + path, contents[path], false);
  await adapter.writeJson(base + 'rig.json', rig);
  await adapter.writeJson(base + 'pack.json', { ...pack, id, assetBase: '.', rig: 'rig.json', avatar: { ...pack.avatar, candidates: ['./avatar.png'] } });
  const indexPath = 'forge/index.json';
  await navigator.locks.request(indexPath, { signal: adapter.signal }, async () => {
    const entries = await adapter.readJson(indexPath) ?? [];
    if (!Array.isArray(entries)) throw new Error('Invalid character index.');
    const now = new Date().toISOString();
    await adapter.writeJson(indexPath, [...entries, { projectId: id, packId: id, name: checked.pack.i18n.en.name,
      recipe: 'imported', packReady: true, status: 'ready', createdAt: now, updatedAt: now }]);
  });
  return id;
}
