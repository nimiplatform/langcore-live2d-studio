import type { CharacterPack, ParsedRigManifest } from '../../../src/characters/types.ts';
import type { Live2DPartMeta } from '../../../src/types/live2d.ts';
import type { CharacterData, Rig, Pack, Bytes } from './workspaceStore.ts';
import { ALL_SHEET_IDS, CORE_SHEETS, LAYER_SPECS, type SheetId } from './layerCatalog.ts';
import type { AssembledRig } from './rigAssembler.ts';

export interface Candidate {
  data: CharacterData;
  textures: Map<string, Bytes>;
  avatar: Bytes | null;
}

// The registry normalizes legacy units. Never persist resolved blob/remote URLs or host identity.
export function portableCharacter(
  pack: CharacterPack,
  manifest: ParsedRigManifest,
  id: string,
  name?: string,
): CharacterData {
  const { packId, capabilities, contentHash, ...rig } = manifest;
  const i18n = structuredClone(pack.i18n);
  if (name)
    for (const copy of Object.values(i18n)) {
      copy.name = name;
      copy.studioTitle = name;
    }
  const portable: Pack = {
    id,
    schema: 1,
    order: pack.order,
    accent: pack.accent,
    assetBase: '.',
    rig: 'rig.json',
    render: { bangsShadow: pack.render.bangsShadow, ...(pack.render.eyeGaze && { eyeGaze: pack.render.eyeGaze }) },
    avatar: { badgeStyle: pack.avatar.badgeStyle, candidates: ['./avatar.png'] },
    props: pack.props,
    license: pack.license,
    i18n,
  };
  rig.parts = rig.parts.map((part) => ({ ...part, src: `./parts/${part.id}.png` }));
  return { pack: portable, rig, assets: {}, avatar: '', partSources: {}, raw: {} };
}

export function validateRig(rig: Pick<Rig, 'parts'>, props: CharacterPack['props']) {
  const parts = new Map<string, Live2DPartMeta>();
  if (!rig.parts.length || rig.parts.length > 128) throw new Error('Invalid part count.');
  for (const part of rig.parts) {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(part.id) || parts.has(part.id) || part.src !== `./parts/${part.id}.png`) {
      throw new Error('Invalid or duplicate part path: ' + part.id);
    }
    parts.set(part.id, part);
  }
  for (const part of parts.values()) {
    const seen = new Set<string>([part.id]);
    let mask = part.clipBy;
    while (mask) {
      if (seen.has(mask) || !parts.has(mask)) throw new Error('Missing or circular clipBy: ' + mask);
      seen.add(mask);
      mask = parts.get(mask)!.clipBy;
    }
  }
  for (const prop of props) if (!parts.has(prop.id)) throw new Error('Missing prop: ' + prop.id);
}

export function sheetFor(id: string): SheetId | undefined {
  if (id.endsWith('_starry')) return 'expr_alt';
  return ALL_SHEET_IDS.find((sheet) => LAYER_SPECS[sheet].outputParts.includes(id));
}

export function hasSources(data: CharacterData) {
  return CORE_SHEETS.every((sheet) => data.raw[sheet]);
}

export type PartCut = AssembledRig['rig']['parts'][number];

// Only the replaced part gets new geometry. Keep its authored visibility, masks, mesh and z-order.
export function mergeParts(base: CharacterData, cuts: PartCut[], sheet?: SheetId): CharacterData {
  const parts = new Map(base.rig.parts.map((p) => [p.id, p]));
  const partSources = { ...base.partSources };
  for (const cut of cuts) {
    const old = parts.get(cut.id);
    if (old) {
      parts.set(cut.id, { ...old, bounds: cut.bounds, pivot: cut.pivot });
    } else {
      parts.set(cut.id, { name: cut.id, nameZh: cut.id, visible: true, opacity: 1, ...cut });
    }
    if (sheet) partSources[cut.id] = sheet;
    else delete partSources[cut.id];
  }
  return {
    ...base,
    partSources,
    rig: { ...base.rig, parts: [...parts.values()].sort((a, b) => a.zIndex - b.zIndex) },
  };
}

export async function copyTextures(
  pack: CharacterPack,
  manifest: ParsedRigManifest,
  data: CharacterData,
  signal: AbortSignal,
  read = fetchPng,
): Promise<Candidate> {
  validateRig(data.rig, data.pack.props);
  const textures = new Map<string, Bytes>();
  for (const part of manifest.parts) {
    signal.throwIfAborted();
    textures.set(part.id, await read(part.src, signal));
  }
  const avatarSrc = pack.avatar.candidates[0];
  const existing = manifest.parts.find((p) => p.src === avatarSrc);
  const avatar = existing ? textures.get(existing.id)! : await read(avatarSrc, signal);
  return { data, textures, avatar };
}

async function fetchPng(src: string, signal: AbortSignal) {
  const response = await fetch(src, { signal });
  if (!response.ok) throw new Error('Could not load character texture: ' + response.status);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71) return bytes;
  // Remote packs may use WebP. The portable format requires PNG.
  const { decodeInputImageToPng } = await import('./imageNormalize.ts');
  return (await decodeInputImageToPng(new Blob([bytes]), 4096)).bytes;
}
