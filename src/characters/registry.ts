import type { CharacterId, CharacterPack, CharacterPackCopy, CharacterPropSpec, PackLocale } from './types';
import { parseCharacterPack } from './parsePack';

const rawPackModules = import.meta.glob('./*/pack.json', {
  eager: true,
  import: 'default',
});

const parsedPacks: CharacterPack[] = Object.entries(rawPackModules)
  .map(([path, mod]) => parseCharacterPack(mod, path))
  .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));

if (parsedPacks.length === 0) {
  throw new Error('No character packs found under src/characters/*/pack.json');
}

/** Vite inlines this at build time. Unset / any value other than true|1 hides Dafeiyu. */
function envFlagEnabled(value: string | boolean | undefined): boolean {
  return value === true || value === 'true' || value === '1';
}

function isPackEnabled(pack: CharacterPack): boolean {
  if (pack.disabled) return false;
  if (pack.id === 'dafeiyu') {
    return envFlagEnabled(import.meta.env.VITE_SHOW_DAFEIYU);
  }
  return true;
}

const visiblePacks = parsedPacks.filter(isPackEnabled);
if (visiblePacks.length === 0) {
  throw new Error('All character packs are disabled by environment flags');
}

const packById = new Map<CharacterId, CharacterPack>();
for (const pack of visiblePacks) {
  if (packById.has(pack.id)) {
    throw new Error(`Duplicate character pack id "${pack.id}"`);
  }
  packById.set(pack.id, pack);
}

const remotePackById = new Map<CharacterId, CharacterPack>();
const localPacks = new Map<CharacterId, { pack: CharacterPack; urls: readonly string[] }>();
const registryListeners = new Set<() => void>();
let cachedAllPacks: readonly CharacterPack[] = visiblePacks;

function rebuildAllPacksCache(): void {
  const remotes = Array.from(remotePackById.values()).sort(
    (a, b) => a.order - b.order || a.id.localeCompare(b.id)
  );
  cachedAllPacks = [...visiblePacks, ...remotes, ...Array.from(localPacks.values(), entry => entry.pack)];
  for (const listener of registryListeners) {
    try {
      listener();
    } catch {
      // Ignore subscriber errors so registry stays consistent
    }
  }
}

export const CHARACTER_PACKS: readonly CharacterPack[] = visiblePacks;
export const DEFAULT_CHARACTER_ID: CharacterId = visiblePacks[0].id;

export function getAllCharacterPacks(): readonly CharacterPack[] {
  return cachedAllPacks;
}

export function registerRemoteCharacterPacks(packs: readonly CharacterPack[]): void {
  let changed = false;
  for (const pack of packs) {
    if (packById.has(pack.id) || localPacks.has(pack.id)) continue; // Never shadow built-in character packs
    remotePackById.set(pack.id, pack);
    changed = true;
  }
  if (changed) rebuildAllPacksCache();
}

export function unregisterRemoteCharacterPacks(repoSpec: string): void {
  let changed = false;
  for (const [id, pack] of remotePackById.entries()) {
    if (pack.remoteSource?.repoSpec === repoSpec) {
      remotePackById.delete(id);
      changed = true;
    }
  }
  if (changed) rebuildAllPacksCache();
}

/** Registration takes ownership of these object URLs until the pack or account is removed. */
export function registerLocalCharacterPacks(entries: readonly { pack: CharacterPack; urls: readonly string[] }[]): void {
  for (const { pack } of entries) {
    if (packById.has(pack.id) || remotePackById.has(pack.id)) {
      throw new Error(`A character named ${pack.id} is already registered`);
    }
  }
  for (const entry of entries) {
    for (const url of localPacks.get(entry.pack.id)?.urls ?? []) URL.revokeObjectURL(url);
    localPacks.set(entry.pack.id, entry);
  }
  rebuildAllPacksCache();
}

export function unregisterLocalCharacterPack(id: CharacterId): void {
  const entry = localPacks.get(id);
  if (!entry) return;
  for (const url of entry.urls) URL.revokeObjectURL(url);
  localPacks.delete(id);
  rebuildAllPacksCache();
}

export function clearLocalCharacterPacks(): void {
  if (!localPacks.size) return;
  for (const entry of localPacks.values()) {
    for (const url of entry.urls) URL.revokeObjectURL(url);
  }
  localPacks.clear();
  rebuildAllPacksCache();
}

export function clearRemoteCharacterPacks(): void {
  if (!remotePackById.size) return;
  remotePackById.clear();
  rebuildAllPacksCache();
}

export function subscribeCharacterPacks(listener: () => void): () => void {
  registryListeners.add(listener);
  return () => {
    registryListeners.delete(listener);
  };
}

export function findCharacterPack(rawId: string | undefined): CharacterPack | undefined {
  if (!rawId) return undefined;
  return packById.get(rawId as CharacterId) ?? remotePackById.get(rawId as CharacterId) ?? localPacks.get(rawId as CharacterId)?.pack;
}

export function getCharacterPack(id: CharacterId): CharacterPack {
  const found = findCharacterPack(id);
  if (!found) {
    throw new Error(`Unknown character pack id: ${id}`);
  }
  return found;
}

export function getNextCharacterId(current: CharacterId): CharacterId {
  const all = cachedAllPacks;
  const idx = all.findIndex((p) => p.id === current);
  return all[(idx + 1) % all.length].id;
}

export function resolvePackCopy(pack: CharacterPack, locale: PackLocale): CharacterPackCopy {
  return pack.i18n[locale] ?? pack.i18n.en ?? pack.i18n['zh-CN'];
}

export function resolvePropLabel(prop: CharacterPropSpec, locale: PackLocale): string {
  return prop.label[locale] ?? prop.label.en ?? prop.label['zh-CN'];
}
