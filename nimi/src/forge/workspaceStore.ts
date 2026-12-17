import type { Operation } from './imageQueue.ts';
import { validateRig } from './nonDestructiveMerge.ts';
import type { CharacterPack, ParsedRigManifest } from '../../../src/characters/types.ts';
import type { NimiStudioAdapter } from '../adapterTypes.ts';
import type { CharacterPlan } from './directorSchema.ts';
import type { SheetId } from './layerCatalog.ts';
import type { AlignmentReports, PartDiagnostic } from './rigAssembler.ts';
import type { NeckRepair } from './neckRepair.ts';
import type { SeamReport } from './seamQa.ts';
import type { SvgReview } from './svgReview.ts';

export type Pack = Omit<CharacterPack, 'rigUrl' | 'remoteSource' | 'id'> & { id: string; rig: string };
export type Rig = Omit<ParsedRigManifest, 'packId' | 'capabilities' | 'contentHash'>;
export type Bytes = Uint8Array<ArrayBuffer>;
export type SourceMap = Partial<Record<SheetId, string>>;
export interface CharacterData {
  pack: Pack;
  rig: Rig;
  assets: Record<string, string>;
  avatar: string;
  raw: SourceMap;
  partSources: Record<string, SheetId>;
  svgSource?: string;
  svgJobId?: string;
  contractVersion?: string;
  svgReview?: SvgReview;
  diagnostics?: {
    alignment: AlignmentReports;
    parts: Record<string, PartDiagnostic>;
    neckRepair?: NeckRepair;
    seams?: SeamReport;
  };
  plan?: CharacterPlan;
}
export interface Version extends CharacterData {
  version: number;
  createdAt: string;
  summary: string;
}
export interface ChatMessage {
  role: 'user' | 'assistant';
  text: string;
  images?: string[];
  version?: number;
  plan?: CharacterPlan;
  planRevision?: number;
  trace?: string;
  notice?: 'published' | 'restored' | 'reviewFailed' | 'partial' | 'stopped' | 'ready' | 'derived';
  failed?: string[];
  svgReview?: SvgReview;
  previousVersion?: number;
}
export interface Workspace {
  id: string;
  // The active content version can go backwards. The editing basis cannot.
  revision?: number;
  name: string;
  origin: 'new' | 'copy';
  sourceId?: string;
  activeVersion: number;
  nextVersion: number;
  keptVersions: number[];
  planRevision: number;
  plan?: CharacterPlan;
  references: string[];
  activeOperation?: Operation;
  lastRun?: { jobs: string[]; failed: string[]; artist?: string };
  awaiting?: number;
}
export interface WorkspaceRow {
  id: string;
  name: string;
  ready: boolean;
  archive?: true;
}
export function newWorkspace(
  name: string,
  origin: Workspace['origin'] = 'new',
  id = crypto.randomUUID() as string,
): Workspace {
  return {
    id,
    name,
    origin,
    revision: 0,
    nextVersion: 1,
    activeVersion: 0,
    keptVersions: [],
    planRevision: 0,
    references: [],
  };
}

export function folder(id: string) {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw new Error('Invalid workspace ID.');
  return `workspaces/${id}`;
}

const encoder = new TextEncoder();
export function boundedChat(messages: ChatMessage[]): ChatMessage[] {
  const kept: ChatMessage[] = [];
  let bytes = 2;
  for (const message of messages.slice(-60).reverse()) {
    const size = encoder.encode(JSON.stringify(message)).length + 1;
    if (bytes + size > 120 * 1024) break;
    kept.unshift(message);
    bytes += size;
  }
  if (kept.length < messages.length) {
    const earlier = messages.slice(0, messages.length - kept.length);
    const summary = earlier
      .filter((m) => m.role === 'user' || m.version)
      .slice(-4)
      .map((m) => m.text.slice(0, 150));
    kept.unshift({ role: 'assistant', text: '… ' + summary.join(' · ') });
  }
  return kept;
}

export class WorkspaceConflict extends Error {
  constructor() {
    super('Character changed. Reopen the project.');
  }
}

export class WorkspaceStore {
  readonly adapter: NimiStudioAdapter;
  constructor(adapter: NimiStudioAdapter) {
    this.adapter = adapter;
  }

  async list(): Promise<WorkspaceRow[]> {
    const rows = ((await this.adapter.readJson('workspaces/index.json')) ?? []) as WorkspaceRow[];
    // The ZIP importer publishes playable packs, not editor projects.
    const packs = (await this.adapter.readJson('forge/index.json')) ?? [];
    if (!Array.isArray(rows) || !Array.isArray(packs)) throw new Error('Invalid character index.');
    const seen = new Set(rows.map((r) => r.id));
    for (const pack of packs) {
      if (pack.packReady && !seen.has(pack.packId)) {
        rows.push({ id: pack.packId, name: pack.name, ready: true, archive: true });
        seen.add(pack.packId);
      }
    }
    return rows;
  }

  async index(w: Workspace) {
    await navigator.locks.request('workspaces/index.json', { signal: this.adapter.signal }, async () => {
      const rows = ((await this.adapter.readJson('workspaces/index.json')) ?? []) as WorkspaceRow[];
      await this.adapter.writeJson('workspaces/index.json', [
        { id: w.id, name: w.name, ready: w.activeVersion > 0 },
        ...rows.filter((r) => r.id !== w.id),
      ]);
    });
  }

  async read(id: string) {
    const w = (await this.adapter.readJson(folder(id) + '/workspace.json')) as Workspace | null;
    if (
      w &&
      (w.id !== id ||
        !Number.isSafeInteger(w.nextVersion) ||
        !Array.isArray(w.keptVersions) ||
        !Number.isSafeInteger(w.revision ?? 0) ||
        (w.revision ?? 0) < 0)
    ) {
      throw new Error('Invalid workspace.');
    }
    return w;
  }
  async save(w: Workspace) {
    const expected = w.revision ?? 0;
    const path = folder(w.id) + '/workspace.json';
    // Serialize the final read and write across same-origin windows, including
    // work queue checkpoints that can be taken outside an edit command.
    await navigator.locks.request(path, { signal: this.adapter.signal }, async () => {
      if (((await this.read(w.id))?.revision ?? 0) !== expected) throw new WorkspaceConflict();
      await this.adapter.writeJson(path, { ...w, revision: expected + 1 });
      w.revision = expected + 1;
    });
  }
  async chat(id: string) {
    return ((await this.adapter.readJson(folder(id) + '/chat.json')) ?? []) as ChatMessage[];
  }
  saveChat(id: string, chat: ChatMessage[]) {
    return this.adapter.writeJson(folder(id) + '/chat.json', boundedChat(chat));
  }
  async version(id: string, n: number) {
    const dir = folder(id);
    const v = (await this.adapter.readJson(`${dir}/versions/v${n}.json`)) as Version | null;
    if (
      !v ||
      v.pack.id !== id ||
      v.version !== n ||
      !v.avatar.startsWith(dir + '/') ||
      v.rig.parts.some((p) => !v.assets[p.id]?.startsWith(dir + '/parts/'))
    ) {
      throw new Error('Invalid or unavailable character version.');
    }
    return v;
  }
  async rollback(w: Workspace, n: number) {
    if (!w.keptVersions.includes(n)) throw new Error('Version no longer available.');
    const v = await this.version(w.id, n);
    const next = { ...w, activeVersion: n, plan: v.plan };
    if (!next.plan) delete next.plan;
    await this.save(next);
    Object.assign(w, next);
    if (!v.plan) delete w.plan;
    return v;
  }

  // Caller holds the workspace lock. Reserve a number before writing any immutable file.
  async publish(
    w: Workspace,
    data: CharacterData,
    changes: Map<string, Bytes>,
    avatar: Bytes | null,
    summary: string,
    signal: AbortSignal,
    run?: Workspace['lastRun'],
    onMaintenanceError?: (error: unknown) => void,
  ) {
    const dir = folder(w.id);
    validateRig(data.rig, data.pack.props);
    // Until the first successful commit there is no published version to overwrite.
    // An interrupted first publication can still finish v1 using its saved sheets.
    const retryFirst = !w.activeVersion && w.nextVersion > 1;
    const n = retryFirst ? 1 : w.nextVersion++;
    await this.save(w);
    const files: [string, string][] = [];
    for (const part of data.rig.parts) {
      signal.throwIfAborted();
      const bytes = changes.get(part.id);
      const path = bytes ? `${dir}/parts/v${n}_${part.id}.png` : data.assets[part.id];
      if (!path) throw new Error('Missing texture: ' + part.id);
      if (bytes) await this.adapter.writeAsset(path, bytes, retryFirst);
      files.push([part.id, path]);
    }
    const avatarPath = avatar ? `${dir}/avatar_v${n}.png` : data.avatar;
    if (avatar) await this.adapter.writeAsset(avatarPath, avatar, retryFirst);
    const v: Version = {
      ...data,
      assets: Object.fromEntries(files),
      avatar: avatarPath,
      version: n,
      summary,
      createdAt: new Date().toISOString(),
      rig: { ...data.rig, version: 'v' + n },
    };
    signal.throwIfAborted();
    await this.adapter.writeJson(`${dir}/versions/v${n}.json`, v);
    const keptVersions = [...w.keptVersions, n];
    const oldest = keptVersions.length > 5 ? keptVersions.shift() : undefined;
    const next = { ...w, keptVersions, activeVersion: n, ...(run && { lastRun: run }) };
    delete next.activeOperation;
    delete next.awaiting;
    signal.throwIfAborted();
    await this.save(next);
    Object.assign(w, next);
    delete w.activeOperation;
    delete w.awaiting;
    // The workspace head is the commit point. Never turn an index or pruning
    // failure into a retry of the edit that produced this immutable version.
    try {
      await this.index(w);
      if (oldest) await this.prune(w, oldest);
    } catch (error) {
      if (!onMaintenanceError) throw error;
      onMaintenanceError(error);
    }
    return v;
  }

  private async prune(w: Workspace, n: number) {
    const dir = folder(w.id);
    const removed = await this.version(w.id, n);
    const retained = new Set<string>();
    for (const k of w.keptVersions) {
      const v = await this.version(w.id, k);
      for (const path of [v.avatar, ...Object.values(v.assets)]) retained.add(path);
      if (v.svgSource) retained.add(v.svgSource);
    }
    // Operations own raw inputs and attachments, never uncommitted references to evicted parts.
    const paths = [removed.avatar, ...Object.values(removed.assets), `${dir}/qa/stage_v${n}.png`];
    if (removed.svgSource) paths.push(removed.svgSource);
    for (const path of paths) {
      if (!retained.has(path)) await this.adapter.removeAsset(path);
    }
    await this.adapter.removeJson(`${dir}/versions/v${n}.json`);
  }
}

export async function storedCharacter(adapter: NimiStudioAdapter, id: string) {
  const store = new WorkspaceStore(adapter);
  const w = await store.read(id);
  if (w?.activeVersion) return store.version(id, w.activeVersion);
  const base = `characters/${id}/`;
  const pack = await adapter.readJson(base + 'pack.json');
  const rig = await adapter.readJson(base + 'rig.json');
  return { pack, rig, avatar: base + 'avatar.png', assets: null };
}
