import type {
  NimiLocalAppTextMessage as Message,
  NimiLocalAppTextPart as Part,
  NimiLocalAppTextTurnItem as Item,
} from '@nimiplatform/sdk/app';
import type { DirectorSelection, ForgeImageSelection, ImageFormat } from '../adapterTypes.ts';
import { buildSheetPrompt, TRANSPARENCY_AND_CANVAS } from './directorPrompts.ts';
import { editingTools, instructions, parseAction, planningTools, type LayerTarget } from './directorTools.ts';
import {
  ImageQueue,
  type ImageStep,
  type PngOperation,
  type SvgOperation,
  type SvgStep,
} from './imageQueue.ts';
import { svgPrompt, svgContractVersion, rejectedBeforeJob, type SvgTraits } from './svgPlan.ts';
import { assessSvg, type ClipReading, type SvgPending } from './svgReview.ts';
import {
  activeSheetsForPlan,
  CORE_SHEETS,
  isOptionalLayerId,
  type DerivedSheetId,
  type SheetId,
} from './layerCatalog.ts';
import { type Candidate } from './nonDestructiveMerge.ts';
import { Production } from './production.ts';
import { forgeCopy } from './forgeI18n.ts';
import { LayerMisalignedError, type AlignmentReports } from './rigAssembler.ts';
import type { SeamReport } from './seamQa.ts';
import { retouchLayer, type Retouch } from './layerRetouch.ts';
import { anchorsOf, editGeometry, adjustSvgLandmarks, type GeometryEdit } from './rigEditor.ts';
import type { Anchors, Raster } from './types.ts';
import {
  boundedChat,
  folder,
  type Bytes,
  type CharacterData,
  type ChatMessage,
  type SourceMap,
  type Version,
  type Workspace,
  WorkspaceConflict,
  WorkspaceStore,
} from './workspaceStore.ts';

export interface DirectorHost {
  stage?(v: Version): Promise<void>;
  preview(v: CharacterData, neutral: boolean, textures?: Map<string, Bytes>): Promise<Bytes>;
  inspect(candidate: Candidate): Promise<{ seams: SeamReport; preview: Bytes; clips?: ClipReading[] }>;
  copy?(signal: AbortSignal): Promise<Candidate>;
  sourceTexture?(partId: string): string | undefined;
}
export type Phase = 'BLANK_NEW' | 'PLANNING' | 'AWAITING_CONFIRM' | 'BUILDING' | 'STAGED' | 'EDITING';

export type CommandResult = {
  status: 'committed' | 'conflict' | 'not-applied' | 'pending' | 'displayed';
  revision: number;
  version: number;
  display: 'shown' | 'failed' | 'unchanged';
  preview?: 'saved' | 'failed';
  comment?: 'complete' | 'failed';
  error?: string;
};

export class DirectorSession {
  readonly store: WorkspaceStore;
  readonly workspace: Workspace;
  readonly host: DirectorHost;
  readonly production: Production;
  readonly queue: ImageQueue;
  data: CharacterData | null;
  chat: ChatMessage[] = [];
  locale: keyof typeof forgeCopy = 'en';
  lastInspection?: CharacterData['diagnostics'];
  streaming = '';
  error = '';
  displayFailed?: number;
  private effects: Pick<CommandResult, 'display' | 'preview' | 'comment'> = { display: 'unchanged' };
  phase: Phase;
  creationMode: ImageFormat;
  private controller?: AbortController;
  private current?: ImageStep | SvgStep;
  svgPending?: SvgPending;
  private listeners = new Set<() => void>();
  private tick = 0;
  snapshot = () => this.tick;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private notify() {
    this.tick++;
    this.listeners.forEach((fn) => fn());
  }
  get busy() {
    return !!this.controller;
  }
  get adapter() {
    return this.store.adapter;
  }
  get id() {
    return this.workspace.id;
  }

  constructor(
    store: WorkspaceStore,
    w: Workspace,
    data: CharacterData | null,
    host: DirectorHost,
    production = new Production(store.adapter),
  ) {
    this.store = store;
    this.workspace = w;
    this.host = host;
    this.production = production;
    this.queue = new ImageQueue(store, () => this.notify());
    this.data = data;
    this.creationMode = w.activeOperation?.mode ?? (data?.svgSource ? 'svg' : 'png');
    this.phase = this.restingPhase();
  }
  private restingPhase(): Phase {
    return this.data ? 'STAGED' : this.workspace.awaiting ? 'AWAITING_CONFIRM' : 'BLANK_NEW';
  }

  private async run(phase: Phase, action: (signal: AbortSignal) => Promise<void>): Promise<CommandResult> {
    const w = this.workspace;
    const previous = w.activeVersion;
    const before = w.revision ?? 0;
    if (this.busy)
      return {
        status: 'not-applied',
        version: previous,
        revision: before,
        display: 'unchanged',
        error: 'Busy',
      };
    this.effects = { display: 'unchanged' };
    let conflict = false;
    const controller = (this.controller = new AbortController());
    const signal = AbortSignal.any([controller.signal, this.adapter.signal]);
    this.phase = phase;
    this.error = '';
    this.notify();
    try {
      await navigator.locks.request('workspace/' + this.id, { ifAvailable: true }, async (lock) => {
        if (!lock) throw new Error('This character is busy in another window.');
        const saved = await this.store.read(this.id);
        if (
          (!saved && before !== 0) ||
          (saved &&
            ((saved.revision ?? 0) !== before ||
              saved.nextVersion !== this.workspace.nextVersion ||
              saved.activeVersion !== this.workspace.activeVersion ||
              saved.planRevision !== this.workspace.planRevision))
        )
          throw new WorkspaceConflict();
        signal.throwIfAborted();
        try {
          await action(signal);
        } catch (err) {
          if (this.adapter.signal.aborted) return;
          if (!signal.aborted) throw err;
          await this.queue.stop(this.workspace, this.current);
          await this.record({ role: 'assistant', notice: 'stopped', text: this.current?.stopOutcome ?? '' });
        }
      });
    } catch (e) {
      conflict = e instanceof WorkspaceConflict;
      if (!this.adapter.signal.aborted) this.error = e instanceof Error ? e.message : String(e);
    } finally {
      this.controller = undefined;
      this.current = undefined;
      this.streaming = '';
      this.phase = this.restingPhase();
      this.notify();
    }
    const saved = w.activeVersion !== previous && (w.revision ?? 0) > before;
    return {
      status: conflict
        ? 'conflict'
        : saved && (this.effects.display !== 'unchanged' || !this.host.stage)
          ? 'committed'
          : w.activeOperation
            ? 'pending'
            : 'not-applied',
      version: w.activeVersion,
      revision: w.revision ?? 0,
      ...this.effects,
      ...(this.error && { error: this.error }),
    };
  }
  private readonly maintenanceWarning = (error: unknown) => {
    const detail = error instanceof Error ? error.message : String(error);
    this.error = (this.locale.startsWith('zh') ? '版本已保存，索引或历史清理失败。' :
      'Version saved. Index or history cleanup failed. ') + detail;
  };

  private async showSaved(v: Version) {
    this.data = v;
    this.displayFailed = undefined;
    this.notify();
    if (!this.host.stage) return;
    try {
      await this.host.stage(v);
      this.effects.display = 'shown';
    } catch (e) {
      this.displayFailed = v.version;
      this.effects.display = 'failed';
      this.error = e instanceof Error ? e.message : String(e);
    }
  }
  async redisplay() {
    const result = await this.run('EDITING', async () => {
      if (this.displayFailed !== this.workspace.activeVersion)
        throw Error('No saved version waiting to be displayed.');
      await this.showSaved(await this.store.version(this.id, this.displayFailed));
    });
    if (result.status === 'not-applied' && result.display === 'shown')
      return { ...result, status: 'displayed' as const, display: 'shown' as const };
    return result;
  }

  stop() {
    this.controller?.abort();
  }
  chooseMode(mode: ImageFormat) {
    if (this.busy || this.workspace.activeOperation) return;
    this.creationMode = mode;
    this.error = '';
    this.notify();
  }
  private async record(message: ChatMessage) {
    this.adapter.signal.throwIfAborted();
    // A progress card describes only the current set of missing layers.
    this.chat = boundedChat([...this.chat.filter((m) => m.notice !== 'partial'), message]);
    this.streaming = '';
    this.notify();
    await this.store.saveChat(this.id, this.chat);
  }

  private async attach(images: Bytes[], signal: AbortSignal) {
    const paths: string[] = [];
    for (const image of images) {
      signal.throwIfAborted();
      const path = `${folder(this.id)}/attachments/${crypto.randomUUID()}.png`;
      await this.adapter.writeAsset(path, image, false);
      paths.push(path);
    }
    return paths;
  }
  private async visual(text: string, paths: string[], signal: AbortSignal): Promise<Message> {
    const parts: Part[] = [{ type: 'text', text }];
    for (const path of paths) {
      signal.throwIfAborted();
      const artifactId = await this.adapter.uploadReference(path);
      parts.push({ type: 'artifact-ref', artifactId, mediaType: 'image/png' });
    }
    return { role: 'user', text: '', parts };
  }
  private async director() {
    const status = await this.adapter.getDirectorSelection();
    return status.available ? status.selection : undefined;
  }
  private text = (delta: string) => {
    this.streaming += delta;
    this.notify();
  };

  send(text: string, images: Bytes[] = [], annotation = '') {
    return this.run(this.data ? 'EDITING' : 'PLANNING', async (signal) => {
      const w = this.workspace;
      if (w.activeOperation) throw new Error('Continue or end the unfinished operation first.');
      const [selection, artist] = await Promise.all([
        this.director(),
        this.adapter.getImageSelection().catch(() => undefined),
      ]);
      if (!selection) throw new Error('Choose a vision director with streaming tools.');
      if (!this.data && !images.length && !w.references.length)
        throw new Error('Add character artwork first.');
      const paths = await this.attach(images, signal);
      if (!this.data) {
        delete w.awaiting;
        w.planRevision++;
        if (paths.length) w.references = [...w.references, ...paths].slice(-6);
        await this.store.save(w);
        await this.store.index(w);
      }
      const history = this.chat
        .slice(-12)
        .filter((m) => m.text && !m.notice)
        .map((m) => ({ role: m.role, text: m.text.slice(0, 1200) }));
      await this.record({ role: 'user', text, images: paths });
      const messages: Message[] = [
        { role: 'system', text: instructions(this.locale, this.data, w.keptVersions, w.plan) },
        ...history,
        await this.visual(
          [text, annotation].filter(Boolean).join('\n'),
          this.data ? paths : w.references,
          signal,
        ),
      ];
      const tools = this.data ? editingTools : planningTools;
      // One optional read round-trip. Mutations are terminal and the app owns the next step.
      for (let round = 0; round < 2; round++) {
        const turn = await this.adapter.streamDirectorTurn({
          selection,
          messages,
          tools,
          signal,
          onText: this.text,
        });
        signal.throwIfAborted();
        const calls = turn.items.flatMap((item) => (item.type === 'tool-call' ? [item.toolCall] : []));
        const trace = [
          selection.modelSummary,
          turn.traceId,
          ...turn.items.map((i) => (i.type === 'tool-call' ? i.toolCall.name : i.type)),
          turn.finishReason,
        ].join(' ');
        const answer = turn.items.flatMap((i) => (i.type === 'text' ? [i.text] : [])).join('');
        if (!calls.length && turn.finishReason === 'stop') {
          await this.record({ role: 'assistant', text: answer, trace });
          return;
        }
        if (turn.finishReason !== 'tool-calls' || !calls.length) throw new Error('Incomplete tool turn.');
        const actions = calls.map((c) => parseAction(c, this.data, paths.length));
        const mutations = actions.filter((a) => a.name !== 'get_character_state');
        if (!mutations.length) {
          if (round) throw new Error('The director requested more information. Try a specific part.');
          const turnItems: Item[] = turn.items.map((output) => ({ type: 'output', output }));
          for (const c of calls) {
            const part = this.data?.rig.parts.find(
              (p) => p.id === (c.arguments as { partId?: string }).partId,
            );
            turnItems.push({
              type: 'tool-result',
              toolResult: {
                toolCallId: c.id,
                toolName: c.name,
                result: { version: w.activeVersion, details: JSON.stringify(part ?? w.plan ?? null) },
              },
            });
          }
          messages.push({ role: 'assistant', text: '', turnItems });
          this.streaming = '';
          continue;
        }
        if (mutations.length !== 1) throw new Error('Only one edit batch is allowed per turn.');
        const action = mutations[0];
        if (action.name === 'update_plan') {
          w.plan = action.plan;
          if (!this.data) w.awaiting = w.planRevision;
          if (this.data && !w.activeVersion) await this.makePrivate(signal);
          await this.store.save(w);
          await this.record({
            role: 'assistant',
            text: answer,
            trace,
            plan: w.plan,
            planRevision: w.planRevision,
          });
          return;
        }
        await this.record({ role: 'assistant', text: answer, trace });
        if (action.name === 'rollback_version') return this.restoreVersion(action.version);
        if (action.name === 'adjust_rig') return this.edit(action.edit, selection, signal);
        await this.editLayers(action.targets, paths, selection, artist, signal);
        return;
      }
    });
  }

  confirm(revision: number) {
    return this.run('BUILDING', async (signal) => {
      const w = this.workspace;
      if (
        this.data ||
        w.activeOperation ||
        !w.plan ||
        w.awaiting !== revision ||
        w.planRevision !== revision
      ) {
        throw new Error('Choose the latest plan.');
      }
      const [director, image] = await Promise.all([this.director(), this.adapter.getImageSelection()]);
      if (!director) throw new Error('Choose a vision director with streaming tools.');
      await this.executeCharacterBuild(false, image, director, signal);
    });
  }
  quick(images: Bytes[]) {
    return this.run('BUILDING', async (signal) => {
      if (this.data || this.workspace.activeOperation) throw new Error('Start a new character first.');
      const image = await this.adapter.getImageSelection();
      const paths = await this.attach(images, signal);
      if (paths.length) this.workspace.references = paths;
      if (!this.workspace.references.length) throw new Error('Add character artwork first.');
      delete this.workspace.plan;
      await this.record({ role: 'user', text: '', images: this.workspace.references });
      await this.executeCharacterBuild(true, image, undefined, signal);
    });
  }

  private async executeCharacterBuild(
    quick: boolean,
    image: ForgeImageSelection,
    director: DirectorSelection | undefined,
    signal: AbortSignal,
  ) {
    const w = this.workspace;
    delete w.awaiting;
    const ids = activeSheetsForPlan(w.plan?.optionalLayers.map((l) => l.id) ?? []);
    w.activeOperation = {
      mode: 'png',
      kind: 'build',
      images: w.references,
      quick,
      steps: ids.map((targetId) => ({
        targetKind: 'sheet',
        targetId,
        instruction: '',
        mode: 'generate',
        references: [],
      })),
    };
    signal.throwIfAborted();
    await this.store.save(w);
    await this.store.index(w);
    await this.execute(w.activeOperation, image, director, signal);
  }

  private async makePrivate(signal: AbortSignal) {
    if (this.workspace.activeVersion) return;
    const base = await this.host.copy!(signal);
    const version = await this.store.publish(
      this.workspace,
      base.data,
      base.textures,
      base.avatar,
      'Original',
      signal,
      undefined,
      this.maintenanceWarning,
    );
    this.data = version;
  }

  adjust(edit: GeometryEdit | Retouch | { action: 'recut' | 'anchors'; anchors: Anchors }) {
    return this.run('EDITING', (signal) => this.edit(edit, undefined, signal));
  }
  private async edit(
    edit:
      | GeometryEdit
      | Retouch
      | { action: 'recut' | 'anchors'; anchors: Anchors }
      | { action: 'replacePart'; partId: string; reference: string },
    director: DirectorSelection | undefined,
    signal: AbortSignal,
  ) {
    if (!this.data || this.workspace.activeOperation) throw new Error('No editable character.');
    if (edit.action === 'retouch' && (this.workspace.activeVersion !== edit.baseVersion ||
        !this.data.svgSource || !this.data.assets[edit.partId])) throw Error('Reopen the selected layer.');
    if (this.data.svgSource && edit.action !== 'recut') {
      const data = this.data;
      this.creationMode = 'svg';
      const op: SvgOperation = {
        mode: 'svg',
        kind: 'edit',
        images: [data.avatar],
        instruction: edit.action,
        traits: {},
        startedAt: Date.now(),
        contractVersion: data.contractVersion!,
        steps: [
          {
            mode: 'geometry',
            targetKind: 'svg',
            targetId: 'svg',
            path: this.data.svgSource,
            ...(data.svgJobId && {jobId:data.svgJobId}),
            edit: 'anchors' in edit ? { action: 'anchors', anchors: edit.anchors } : edit,
          },
        ],
      };
      this.workspace.activeOperation = op;
      this.workspace.planRevision++;
      await this.store.save(this.workspace);
      return this.executeSvg(op, signal, false);
    }
    if (edit.action === 'replacePart' || edit.action === 'retouch' || this.data.svgSource) throw new Error('Unsupported local edit.');
    const geometry = 'anchors' in edit ? null : editGeometry(this.data, edit);
    if (edit.action === 'anchors') throw new Error('Select a vector character.');
    await this.makePrivate(signal);
    const data = this.workspace.plan ? { ...this.data, plan: this.workspace.plan } : this.data;
    const candidate = { data, textures: new Map<string, Bytes>(), avatar: null };
    if (edit.action === 'recut') await this.production.recut(candidate, edit.anchors);
    else candidate.data = { ...data, rig: geometry!.rig, partSources: geometry!.partSources };
    await this.assembleAndStage(candidate, edit.action, director, signal);
  }
  replace(targetKind: LayerTarget['targetKind'], targetId: string, png: Bytes) {
    return this.run('EDITING', async (signal) => {
      if (!this.data || this.workspace.activeOperation) throw new Error('No editable character.');
      if (this.data.svgSource && targetKind !== 'part') throw new Error('Choose a vector part.');
      const paths = await this.attach([png], signal);
      if (this.data.svgSource)
        return this.edit({ action: 'replacePart', partId: targetId, reference: paths[0] }, undefined, signal);
      await this.editLayers(
        [{ targetKind, targetId, mode: 'replace', instruction: '', references: [1] }],
        paths,
        undefined,
        undefined,
        signal,
      );
    });
  }
  private async editLayers(
    steps: LayerTarget[],
    images: string[],
    director: DirectorSelection | undefined,
    image: ForgeImageSelection | undefined,
    signal: AbortSignal,
  ) {
    if (!this.data || this.workspace.activeOperation) throw new Error('No editable character.');
    if (!image && steps.some((step) => step.mode === 'generate'))
      throw new Error('Choose an artist in Nimi.');
    await this.makePrivate(signal);
    const op: PngOperation = { mode: 'png', kind: 'edit', images, steps, quick: !director };
    this.workspace.activeOperation = op;
    await this.store.save(this.workspace);
    await this.execute(op, image, director, signal);
  }

  // Import goes through the same structural checks and manual review as a
  // fresh drawing, but has neither a model submission nor an artist job ID.
  importArtwork(bytes: Bytes) {
    return this.run('BUILDING', async signal => {
      const w = this.workspace;
      if (this.data || w.activeOperation || w.activeVersion) throw Error('Choose a new project.');
      const path = folder(w.id)+'/raw/original.svg';
      await this.adapter.writeAsset(path,bytes,false,'image/svg+xml');
      const op: SvgOperation = {
        mode:'svg',kind:'build',images:[path],instruction:'SVG import',contractVersion:'local-svg',
        traits:{},startedAt:Date.now(),steps:[{mode:'import',targetKind:'svg',targetId:'svg',path}]
      };
      w.activeOperation=op;
      this.creationMode='svg';
      await this.store.save(w);
      await this.store.index(w);
      return this.executeSvg(op,signal,false);
    });
  }

  // One explicit image request. No director turn or automatic review model.
  generateSvg(instruction: string, images: Bytes[], expectedRevision: string, traits: SvgTraits = {}) {
    return this.run(this.data ? 'EDITING' : 'BUILDING', async (signal) => {
      const w = this.workspace;
      if (w.activeOperation) throw new Error('Finish the current operation first.');
      if (this.data && !this.data.svgSource) throw new Error('Start a new vector character.');
      if (images.length > 1 || (!images.length && !this.data)) throw new Error('Select one reference image.');
      const selection = await this.svgSelection(expectedRevision);
      svgPrompt(instruction);
      const reference = images.length ? (await this.attach(images, signal))[0] : this.data!.avatar;
      const op: SvgOperation = {
        mode: 'svg',
        kind: this.data ? 'edit' : 'build',
        startedAt: Date.now(),
        traits,
        instruction,
        contractVersion: svgContractVersion,
        images: [reference],
        steps: [{ targetKind: 'svg', targetId: 'svg', mode: 'generate' }],
      };
      w.activeOperation = op;
      this.creationMode = 'svg';
      w.planRevision++;
      delete w.awaiting;
      await this.store.save(w);
      await this.store.index(w);
      await this.record({ role: 'user', text: instruction, images: images.length ? [reference] : [] });
      await this.executeSvg(op, signal, false, expectedRevision, selection);
    });
  }

  private async svgSelection(revision?: string) {
    const artist = await this.adapter.getImageSelection();
    if (!artist.supportsSvg)
      throw Object.assign(new Error('Select an SVG artist.'), { reasonCode: 'svg-unsupported' });
    if (artist.revision !== revision)
      throw Object.assign(new Error('The artist changed. Check the selection before you submit.'), {
        reasonCode: 'svg-slot-changed',
      });
    return artist;
  }

  private async executeSvg(
    op: SvgOperation,
    signal: AbortSignal,
    restoring: boolean,
    revision?: string,
    selection?: ForgeImageSelection,
  ) {
    const w = this.workspace,
      step = op.steps[0];
    this.current = step;
    const pendingReview = !!op.review;
    try {
      if (!step.path) {
        if (!step.jobId && rejectedBeforeJob(op.failure)) step.error = op.failure!.message;
        const needsSubmit = !step.submission || !!step.error;
        if (restoring && needsSubmit) return;
        const artist = needsSubmit ? (selection ?? (await this.svgSelection(revision))) : undefined;
        if (needsSubmit) op.startedAt = Date.now();
        delete op.failure;
        if (import.meta.env?.DEV && !needsSubmit)
          console.debug('Studio SVG reattach', step.jobId, step.submission?.clientSubmissionId);
        await this.queue.obtain(w, step, artist, op.images, svgPrompt(op.instruction), signal, new Map());
      }
      signal.throwIfAborted();
      delete op.failure;
      this.notify();
      // Local edits retain the source illustration and its contract.
      // They still need the same pose, semantic and clip checks before publication.
      const { candidate, checks } =
        step.mode === 'geometry'
          ? await this.localSvgCandidate(step.edit)
          : await this.production.svg(step.path!, w, op.traits);
      const { data } = candidate;
      data.svgSource = step.path!;
      if (step.jobId) data.svgJobId = step.jobId;
      data.contractVersion = op.contractVersion;
      signal.throwIfAborted();
      const { seams, preview, clips } = await this.host.inspect(candidate);
      signal.throwIfAborted();
      const review = assessSvg(
        checks,
        { seams, preview, clips: clips ?? [] },
        op.review?.elapsedMs ?? Date.now() - op.startedAt,
      );
      this.lastInspection = data.diagnostics = { alignment: {}, parts: {}, seams };
      this.current = undefined;
      const result = { candidate, preview, review };
      if (review.decision === 'pending' || pendingReview) {
        review.decision = 'pending';
        op.review = review;
        this.svgPending = result;
        await this.store.save(w);
        return;
      }
      await this.publishSvg(op, result, signal, false);
    } catch (error) {
      if (signal.aborted || w.activeOperation !== op) throw error;
      const e = error as {
        reasonCode?: string;
        code?: string;
        actionHint?: string;
        status?: string;
        message?: string;
      };
      const reasonCode = e.reasonCode ?? e.code ?? '';
      const actionHint = e.actionHint ?? '';
      const message = e.message ?? String(error);
      // A missing response can mean the provider has accepted a job. Only
      // confirmed rejection or terminal status may offer a new submission.
      const rejected = !step.jobId && rejectedBeforeJob({ reasonCode, actionHint });
      const status =
        e.status ??
        (step.jobId && !step.path ? await this.adapter.getJobStatus(step.jobId).catch(() => '') : '');
      const retry = step.path
        ? 'convert'
        : !step.submission || rejected || ['failed', 'timeout', 'canceled'].includes(status)
          ? 'submit'
          : 'observe';
      if (retry === 'submit') step.error = message;
      op.failure = { reasonCode, actionHint, message, retry };
      await this.store.save(w);
      if (import.meta.env?.DEV)
        console.debug('Studio SVG blocked', step.jobId, reasonCode, actionHint, retry);
    }
  }

  private async localSvgCandidate(edit: Extract<SvgStep, { mode: 'geometry' }>['edit']) {
    if (!this.data?.svgReview) throw new Error('No vector layer review available.');
    const data =
      edit.action === 'replacePart' || edit.action === 'retouch'
        ? { ...this.data }
        : edit.action === 'anchors'
          ? adjustSvgLandmarks(this.data, edit.anchors)
          : editGeometry(this.data, edit);
    const candidate: Candidate = { data, textures: new Map(), avatar: null };
    if (edit.action === 'retouch') {
      const path = data.assets[edit.partId];
      if (edit.baseVersion !== this.workspace.activeVersion || !path || !data.rig.parts.some(p=>p.id===edit.partId))
        throw Error('Reopen the selected layer.');
      const image = await this.production.io.decodePng(await this.adapter.readAsset(path));
      const changed = retouchLayer(image, edit);
      if (!changed.data.some((value, i) => value !== image.data[i])) throw Error('The selected layer did not change.');
      candidate.textures.set(edit.partId, await this.production.io.encodePng(changed));
    }
    if (edit.action === 'replacePart') {
      if (!edit.reference.startsWith(folder(this.id) + '/attachments/')) throw Error('Invalid part source.');
      await this.production.replacePart(
        candidate,
        edit.partId,
        await this.adapter.readAsset(edit.reference),
        false,
      );
    }
    return {
      candidate,
      checks: { ...this.data.svgReview, layers: candidate.data.rig.parts.length },
    };
  }

  applySvg() {
    return this.run('EDITING', async (signal) => {
      const op = this.workspace.activeOperation;
      if (op?.mode !== 'svg' || !op.review || !this.svgPending) throw new Error('No pending SVG candidate.');
      await this.publishSvg(op, this.svgPending, signal, true);
    });
  }

  private async publishSvg(op: SvgOperation, pending: SvgPending, signal: AbortSignal, manual: boolean) {
    const w = this.workspace;
    const {
      candidate: { data, textures, avatar },
      review,
      preview,
    } = pending;
    const previousVersion = w.activeVersion;
    const result = { ...review, decision: manual ? ('manual' as const) : ('automatic' as const) };
    const run =
      op.steps[0].mode !== 'generate'
        ? undefined
        : {
            jobs: [op.steps[0].jobId!],
            artist: op.steps[0].submission!.selection.modelSummary,
            failed: [],
          };
    const currentPortrait =
      op.steps[0].mode === 'geometry' ? await this.host.preview(data, true, textures) : avatar;
    signal.throwIfAborted();
    const v = await this.store.publish(
      w,
      { ...data, svgReview: result },
      textures,
      currentPortrait,
      op.instruction || 'SVG',
      signal,
      run,
      this.maintenanceWarning,
    );
    this.svgPending = undefined;
    await this.showSaved(v);
    const path = folder(w.id) + '/qa/stage_v' + v.version + '.png';
    await this.savePreview(path, preview);
    await this.record({
      role: 'assistant',
      notice: this.host.stage ? 'published' : 'savedCopy',
      text: '',
      images: [path],
      version: v.version,
      previousVersion,
      svgReview: result,
    });
  }

  resume(expectedRevision?: string) {
    return this.run(this.data ? 'EDITING' : 'BUILDING', async (signal) => {
      const op = this.workspace.activeOperation;
      if (!op) return;
      if (op.mode === 'svg') {
        if (op.review) throw new Error('Review the existing candidate first.');
        delete op.stopped;
        return this.executeSvg(op, signal, false, expectedRevision);
      }
      const [artist, director] = await Promise.all([
        op.steps.some((s) => s.mode === 'generate' && !s.path) ? this.adapter.getImageSelection() : undefined,
        op.quick ? undefined : this.director().catch(() => undefined),
      ]);
      delete op.stopped;
      await this.execute(op, artist, director, signal);
    });
  }

  reattach() {
    return this.run(this.data ? 'EDITING' : 'BUILDING', async (signal) => {
      const op = this.workspace.activeOperation;
      if (op?.mode === 'svg') {
        const step = op.steps[0];
        if (op.stopped || (op.failure && op.failure.retry !== 'observe') || (!step.submission && !step.path))
          return;
        return this.executeSvg(op, signal, true);
      }
      const step = op?.steps.find((s) => s.submission && !s.path && !s.error);
      if (!step || op?.stopped) return;
      this.current = step;
      try {
        await this.queue.observe(this.workspace, step, signal);
      } catch (err) {
        if (step.jobId && !signal.aborted) await this.noteFailure(step, err);
        throw err;
      }
    });
  }

  discard() {
    return this.run(this.restingPhase(), async () => {
      const op = this.workspace.activeOperation;
      if (op?.mode === 'svg') {
        this.svgPending = undefined;
        this.workspace.planRevision++;
      } else if (op?.kind === 'build' && this.workspace.plan)
        this.workspace.awaiting = this.workspace.planRevision;
      delete this.workspace.activeOperation;
      await this.store.save(this.workspace);
    });
  }

  private async noteFailure(step: ImageStep, e: unknown) {
    if (step.submission && !step.path) {
      if (!step.jobId) throw e;
      const status = await this.adapter.getJobStatus(step.jobId);
      if (!['failed', 'timeout', 'canceled'].includes(status)) throw e;
    }
    step.error = (e instanceof Error ? e.message : String(e)).slice(0, 400);
    delete step.path;
    await this.store.save(this.workspace);
    this.notify();
  }

  private async execute(
    op: PngOperation,
    artist: ForgeImageSelection | undefined,
    director: DirectorSelection | undefined,
    signal: AbortSignal,
  ) {
    const w = this.workspace;
    const uploads = new Map<string, string>();
    const sheets: Partial<Record<SheetId, Raster>> = {};
    const alignment: AlignmentReports = {};
    const raw: SourceMap = {};
    const rejected: string[] = [];
    const candidate: Candidate | null = this.data
      ? { data: w.plan ? { ...this.data, plan: w.plan } : this.data, textures: new Map(), avatar: null }
      : null;
    if (candidate && op.steps.some((s) => s.mode === 'generate') && !op.reference) {
      op.reference = candidate.data.raw.master_front;
      if (!op.reference) {
        const neutral = await this.host.preview(candidate.data, true);
        op.reference = (await this.attach([neutral], signal))[0];
        await this.record({ role: 'assistant', text: '', notice: 'derived', images: [op.reference] });
      }
    }
    this.notify();
    for (const step of op.steps) {
      signal.throwIfAborted();
      this.current = step;
      const id = step.targetId;
      const refs = step.references.map((i) => op.images[i - 1]);
      const sources =
        step.mode === 'replace' ? refs : id === 'master_front' ? op.images : [op.reference!, ...refs];
      const anchors = candidate ? anchorsOf(candidate.data.rig) : op.anchors;
      const prompt =
        step.targetKind === 'sheet'
          ? buildSheetPrompt(id as SheetId, {
              plan: w.plan,
              anchors,
              fixInstruction: step.instruction,
            })
          : `Draw only the isolated layer ${id} of this character at its exact original location. ${step.instruction}
${TRANSPARENCY_AND_CANVAS}`;
      try {
        delete step.alignment;
        const path = await this.queue.obtain(w, step, artist, sources, prompt, signal, uploads);
        if (candidate) {
          if (step.targetKind === 'part')
            await this.production.replacePart(
              candidate,
              id,
              await this.adapter.readAsset(path),
              step.mode === 'generate',
            );
          else step.alignment = await this.production.replaceSheet(candidate, id as DerivedSheetId, path);
        } else {
          const key = id as SheetId;
          const { image, alignmentReport } = await this.production.sheet(
            key,
            path,
            op.anchors,
            sheets.master_front,
          );
          if (key !== 'master_front' && alignmentReport) step.alignment = alignment[key] = alignmentReport;
          if (key === 'master_front') {
            if (!op.anchors) op.anchors = (await this.production.io.locateLandmarks(image)).anchors;
            if (!op.reference)
              op.reference = (await this.attach([await this.production.io.encodePng(image)], signal))[0];
          }
          sheets[key] = image;
          raw[key] = path;
        }
        delete step.error;
        await this.store.save(w);
      } catch (error) {
        if (signal.aborted) throw error;
        if (error instanceof LayerMisalignedError) step.alignment = error.alignmentReport;
        if (step.path && step.mode === 'generate') rejected.push(step.path);
        await this.noteFailure(step, error);
        if (id === 'master_front') break;
      }
      this.notify();
    }
    this.current = undefined;
    signal.throwIfAborted();
    const failed = op.steps.filter((t) => t.error).map((t) => t.targetId);
    if ((!candidate && CORE_SHEETS.some((k) => !raw[k])) || (candidate && !candidate.textures.size)) {
      await this.record({ role: 'assistant', text: '', notice: 'partial', failed, images: rejected });
      return;
    }
    const built = candidate ?? (await this.production.first(w, raw, sheets, op.anchors!, alignment));
    await this.assembleAndStage(
      built,
      op.steps
        .filter((t) => t.path)
        .map((t) => t.targetId)
        .join(', '),
      director,
      signal,
      {
        jobs: op.steps.flatMap((s) => (s.jobId ? [s.jobId] : [])),
        failed,
        ...(artist && { artist: artist.modelSummary }),
      },
    );
  }

  rollback(n: number) {
    return this.run('EDITING', () => this.restoreVersion(n));
  }
  private async restoreVersion(n: number) {
    if (this.workspace.activeOperation) throw new Error('Finish this edit before restoring a version.');
    const v = await this.store.rollback(this.workspace, n);
    await this.showSaved(v);
    await this.record({ role: 'assistant', text: '', version: v.version, notice: 'restored' });
  }

  private async savePreview(path: string, preview: Bytes) {
    this.effects.preview = 'failed';
    await this.adapter.writeAsset(path, preview, false);
    this.effects.preview = 'saved';
  }

  private async assembleAndStage(
    candidate: Candidate,
    summary: string,
    director: DirectorSelection | undefined,
    signal: AbortSignal,
    run?: Workspace['lastRun'],
  ) {
    const w = this.workspace;
    const { data, textures, avatar } = candidate;
    this.lastInspection = undefined;
    const { seams, preview } = await this.host.inspect(candidate);
    signal.throwIfAborted();
    this.lastInspection = { alignment: {}, parts: {}, ...data.diagnostics, seams };
    for (const { pairs } of seams.poses) {
      const failedPair = pairs.find((p) => p.status === 'gap' || p.status === 'unmeasurable');
      if (failedPair) {
        const copy = forgeCopy[this.locale];
        const area =
          failedPair.pair[0] === 'face_base'
            ? copy.face_base + ' / ' + copy.body_inner
            : failedPair.pair[1] === 'skirt_pleated'
              ? copy.opt_skirt_pleated
              : copy.arms;
        throw new Error(area + ' · ' + copy.checkJoint);
      }
    }
    const v = await this.store.publish(
      w,
      { ...data, diagnostics: this.lastInspection },
      textures,
      avatar,
      summary,
      signal,
      run,
      this.maintenanceWarning,
    );
    await this.showSaved(v);
    signal.throwIfAborted();
    try {
      const path = `${folder(w.id)}/qa/stage_v${v.version}.png`;
      await this.savePreview(path, preview);
      await this.record({
        role: 'assistant',
        text: '',
        notice: this.host.stage ? 'published' : 'savedCopy',
        version: v.version,
        images: [path],
        ...(run && { failed: run.failed }),
      });
      if (director && this.effects.display === 'shown') {
        this.effects.comment = 'failed';
        await this.observePoses(v, path, director, signal);
        this.effects.comment = 'complete';
      }
    } catch (err) {
      if (signal.aborted) throw err;
      await this.record({ role: 'assistant', text: '', notice: this.host.stage?'reviewFailed':'savedCopy', version: v.version });
      this.error = err instanceof Error ? err.message : String(err);
    }
  }

  // A missing review never re-runs assembly or image generation. Only a user can request it again.
  review(version: number) {
    return this.run('EDITING', async (signal) => {
      if (!this.workspace.keptVersions.includes(version)) throw new Error('Version no longer available.');
      const v = await this.store.version(this.id, version);
      const director = await this.director();
      if (!director) throw new Error('Choose a vision director with streaming tools.');
      const path = `${folder(this.id)}/qa/stage_v${version}.png`;
      await this.observePoses(v, path, director, signal);
    });
  }

  private async observePoses(v: Version, path: string, director: DirectorSelection, signal: AbortSignal) {
    const prompt = `Review v${v.version} (${v.rig.parts.length} parts, edits: ${v.summary}). Inspect these four poses for alignment, expressions, gaps and artifacts. Briefly describe what actually appears and any visible issue in 2–4 sentences in ${this.locale}. No tools, no automatic fixes.`;
    const message = await this.visual(prompt, [path], signal);
    const reply = await this.adapter.streamDirectorTurn({
      selection: director,
      messages: [message],
      tools: [],
      signal,
      onText: this.text,
    });
    signal.throwIfAborted();
    if (reply.finishReason !== 'stop') throw new Error('Incomplete observation.');
    await this.record({
      role: 'assistant',
      version: v.version,
      text: reply.items.flatMap((i) => (i.type === 'text' ? [i.text] : [])).join(''),
      trace: [
        director.modelSummary,
        reply.traceId,
        'observation',
        ...reply.items.map((i) => i.type),
        reply.finishReason,
      ].join(' '),
    });
  }
}
