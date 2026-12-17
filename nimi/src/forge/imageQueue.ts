import type { ForgeImageSelection, NimiStudioAdapter } from '../adapterTypes.ts';
import type { LayerTarget } from './directorTools.ts';
import type { Anchors } from './types.ts';
import type { SheetAlignmentReport } from './rigAssembler.ts';
import type { SvgTraits } from './svgPlan.ts';
import type { SvgReview } from './svgReview.ts';
import type { Retouch } from './layerRetouch.ts';
import type { GeometryEdit } from './rigEditor.ts';
import { folder, type Workspace, WorkspaceStore } from './workspaceStore.ts';

type Submission = Parameters<NimiStudioAdapter['submitImage']>[0];
interface Receipt {
  submission?: Submission;
  jobId?: string;
  path?: string;
  error?: string;
  alignment?: SheetAlignmentReport;
  stopOutcome?: string;
}
export interface ImageStep extends LayerTarget, Receipt {}
export type SvgStep = Receipt & {
  targetKind: 'svg';
  targetId: 'svg';
} & (
    | { mode: 'generate' }
    | { mode: 'import'; path: string }
    | {
        mode: 'geometry';
        edit:
          | GeometryEdit
          | Retouch
          | { action: 'anchors'; anchors: Anchors }
          | { action: 'replacePart'; partId: string; reference: string };
        path: string;
      }
  );
export interface PngOperation {
  mode?: 'png'; // Older saved layer projects have no mode.
  kind: 'build' | 'edit';
  images: string[];
  steps: ImageStep[];
  quick: boolean;
  anchors?: Anchors;
  reference?: string;
  stopped?: boolean;
}
export interface SvgOperation {
  mode: 'svg';
  kind: 'build' | 'edit';
  images: [string];
  steps: [SvgStep];
  instruction: string;
  contractVersion: string;
  traits: SvgTraits;
  startedAt: number;
  stopped?: boolean;
  failure?: {
    reasonCode: string;
    actionHint: string;
    message: string;
    retry: 'submit' | 'observe' | 'convert';
  };
  review?: SvgReview;
}
export type Operation = PngOperation | SvgOperation;

export class ImageQueue {
  readonly store: WorkspaceStore;
  readonly adapter: NimiStudioAdapter;
  private readonly changed?: () => void;
  constructor(store: WorkspaceStore, changed?: () => void) {
    this.store = store;
    this.adapter = store.adapter;
    this.changed = changed;
  }

  // No submission is allowed during restoration. An unknown receipt stays pending.
  async observe(w: Workspace, step: ImageStep | SvgStep, signal: AbortSignal) {
    const adapter = this.adapter;
    const id = step.submission!.clientSubmissionId;
    if (!step.jobId) {
      step.jobId = await adapter.lookupSubmission(id);
      signal.throwIfAborted();
      await this.store.save(w);
      this.changed?.();
    }
    const svg = step.targetKind === 'svg';
    const path = `${folder(w.id)}/raw/g${w.nextVersion}_${step.targetId}_a${id}.${svg ? 'svg' : 'png'}`;
    // A reload may interrupt the workspace save after an SVG adoption.
    const adopted = svg && (await adapter.listAssetPaths(path)).includes(path);
    if (!adopted) {
      const artifact = await adapter.waitForImage(step.jobId, signal, svg ? 'image/svg+xml' : 'image/png');
      signal.throwIfAborted();
      if (svg || !(await adapter.listAssetPaths(path)).includes(path))
        await adapter.adoptArtifact(artifact, path);
    }
    signal.throwIfAborted();
    step.path = path;
    delete step.error;
    await this.store.save(w);
  }

  async obtain(
    w: Workspace,
    step: ImageStep | SvgStep,
    image: ForgeImageSelection | undefined,
    references: string[],
    prompt: string,
    signal: AbortSignal,
    uploads: Map<string, string>,
  ) {
    if (step.path) return step.path;
    if (step.mode === 'replace') {
      step.path = references[0];
      await this.store.save(w);
      return step.path;
    }
    if (step.submission && !step.error) {
      try {
        await this.observe(w, step, signal);
        return step.path!;
      } catch (e) {
        const err = e as { reasonCode?: string; code?: string };
        if (
          step.targetKind === 'svg' ||
          step.jobId ||
          !['AI_MEDIA_JOB_NOT_FOUND', 'not-found'].includes(err.reasonCode ?? err.code ?? '')
        )
          throw e;
        // Explicit continuation after refresh before dispatch uses the exact original request.
      }
    } else {
      if (!image) throw new Error('Choose a ready artist in Nimi.');
      const referenceArtifactIds: string[] = [];
      for (const path of references) {
        signal.throwIfAborted();
        if (!uploads.has(path)) uploads.set(path, await this.adapter.uploadReference(path));
        referenceArtifactIds.push(uploads.get(path)!);
      }
      signal.throwIfAborted();
      step.submission = {
        selection: image,
        outputFormat: step.targetKind === 'svg' ? 'svg' : 'png',
        prompt,
        referenceArtifactIds,
        clientSubmissionId: crypto.randomUUID(),
      };
      delete step.jobId;
      delete step.error;
      delete step.stopOutcome;
      await this.store.save(w);
    }
    signal.throwIfAborted();
    step.jobId = await this.adapter.submitImage(step.submission);
    signal.throwIfAborted();
    await this.store.save(w);
    this.changed?.();
    await this.observe(w, step, signal);
    return step.path!;
  }

  async stop(w: Workspace, step?: ImageStep | SvgStep) {
    if (!w.activeOperation || this.adapter.signal.aborted) return;
    w.activeOperation.stopped = true;
    if (step?.submission && !step.path) {
      step.stopOutcome = 'unconfirmed';
      await this.store.save(w);
      try {
        step.jobId ??= await this.adapter.lookupSubmission(step.submission.clientSubmissionId);
        step.stopOutcome = await this.adapter.cancel(step.jobId);
        if (step.stopOutcome !== 'unconfirmed') step.error = 'Canceled';
      } catch {
        /* Preserve uncertainty if the submission cannot be observed. */
      }
    }
    if (!this.adapter.signal.aborted) await this.store.save(w);
  }
}
