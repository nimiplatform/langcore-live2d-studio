import { parseRigManifest } from '../../../src/characters/parseRig';
import { findCharacterPack } from '../../../src/characters/registry';
import type { CharacterId } from '../../../src/characters/types';
import type { NimiStudioAdapter } from '../adapterTypes';
import type { ReviewProvider } from './reviewProvider';
import { loadCharacter } from '../loadCharacter';
import { DirectorSession, type DirectorHost } from './directorSession';
import { copyTextures, portableCharacter } from './nonDestructiveMerge';
import {
  WorkspaceStore,
  newWorkspace,
  type CharacterData,
  type Workspace,
  type WorkspaceRow,
} from './workspaceStore';

export class WorkspaceManager {
  readonly store: WorkspaceStore;
  rows: WorkspaceRow[] = [];
  private sessions = new Map<string, DirectorSession>();
  stage?: (id: CharacterId, version?: string) => Promise<void>;
  blank?: DirectorSession;
  recovered?: DirectorSession;
  constructor(
    adapter: NimiStudioAdapter,
    readonly reviewProvider?: ReviewProvider,
  ) {
    this.store = new WorkspaceStore(adapter);
  }

  async restore(report: (error: unknown) => void, previous?: WorkspaceManager) {
    this.rows = await this.store.list();
    for (const row of this.rows) {
      this.store.adapter.signal.throwIfAborted();
      try {
        if (row.ready && (!previous || !findCharacterPack(row.id)))
          await loadCharacter(this.store.adapter, row.id);
        if (!row.archive) {
          const w = await this.store.read(row.id);
          if (w?.activeOperation) {
            const session = await this.openSaved(w);
            if (w.activeOperation.mode === 'svg' && !w.activeOperation.stopped && !this.recovered) {
              this.recovered = session;
              if (!w.activeVersion) this.blank = session;
            }
            void session.reattach().catch(report);
          }
        }
      } catch (error) {
        report(error);
      }
    }
    if (previous?.blank && !this.recovered) {
      const { id, workspace } = previous.blank;
      this.blank = this.sessions.get(id) ?? (await this.openSaved((await this.store.read(id)) ?? workspace));
    }
  }

  private create(w: Workspace, data: CharacterData | null, copy?: DirectorHost['copy']) {
    const { adapter } = this.store;
    const session = new DirectorSession(this.store, w, data, {
      copy,
      preview: async (v, neutral, textures) =>
        (await import('./stageQaRenderer')).renderVersion(adapter, v, neutral, textures),
      inspect: async (candidate) => (await import('./stageQaRenderer')).inspectCandidate(adapter, candidate),
      stage: async (v) => {
        const id = await loadCharacter(adapter, w.id);
        adapter.signal.throwIfAborted();
        if (this.blank === session) this.blank = undefined;
        if (w.origin === 'copy' && w.sourceId) this.sessions.delete(w.sourceId);
        if (!this.stage) throw new Error('Stage unavailable.');
        await this.stage(id, v.rig.version);
        this.rows = await this.store.list();
      },
    });
    this.sessions.set(w.id, session);
    return session;
  }
  start(name: string) {
    this.blank = this.create(newWorkspace(name), null);
    return this.blank;
  }

  private async openSaved(w: Workspace) {
    const session = this.create(w, w.activeVersion ? await this.store.version(w.id, w.activeVersion) : null);
    session.chat = await this.store.chat(w.id);
    return session;
  }

  async open(id: string) {
    const cached = this.sessions.get(id);
    if (cached) return cached;
    const row = this.rows.find((r) => r.id === id);
    if (row && !row.archive) {
      const w = await this.store.read(id);
      if (w) return this.openSaved(w);
    }
    const pack = findCharacterPack(id);
    if (!pack) throw new Error('Character unavailable.');
    const { adapter } = this.store;
    const res = await fetch(pack.rigUrl, { signal: adapter.signal });
    if (!res.ok) throw new Error('Unable to read character.');
    const rig = parseRigManifest(await res.json(), pack.id, {
      maxParts: 128,
      maxCanvasDim: 4096,
      assetBaseUrl: pack.remoteSource?.assetBaseUrl,
    });
    const name = pack.i18n.en.name + ' · 2';
    const w = newWorkspace(name, 'copy');
    w.sourceId = id;
    const data = portableCharacter(pack, rig, w.id, name);
    const session = this.create(w, data, (signal) => copyTextures(pack, rig, data, signal));
    session.host.sourceTexture = (partId) => rig.parts.find((p) => p.id === partId)?.src;
    this.sessions.set(id, session);
    return session;
  }
}
