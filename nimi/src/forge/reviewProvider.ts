import type { NimiAppIntegrationProvider, NimiAppRuntimeClient } from '@nimiplatform/sdk/app';
import type { NimiStudioAdapter } from '../adapterTypes.ts';
import type { ReviewInput } from './poseReview.ts';
const review = 'character.inspectMotion';
const ttl = 15 * 60 * 1000;
const prefix = 'review-cache/';
const string = { type: 'string' };
const ref = { ...string, minLength: 1, maxLength: 128 };
const object = (properties: Record<string, unknown>) =>
  JSON.stringify({
    type: 'object',
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  });
export const reviewDescriptor: Parameters<NimiAppIntegrationProvider['registerProvider']>[0] = {
  integrationId: 'character.pose-review.v1',
  displayName: 'LangCore Studio · 动作体检 / Pose review',
  skill:
    'Send one or two ordered Studio ZIPs with {}. The first is the baseline. Finding inputRef is the one-based input position. Local review only. No AI, permanent import or cloud upload.',
  operations: [
    {
      name: review,
      displayName: 'Compare poses',
      description:
        'Inspect one Studio ZIP or compare two in order. Return a PNG with turns, blink, mouth and neck details. Only neck contact is measured.',
      inputSchemaJson: object({}),
      outputSchemaJson: object({
        method: string,
        summary: string,
        findings: {
          type: 'array',
          maxItems: 4,
          items: JSON.parse(
            object({
              inputRef: ref,
              pose: string,
              angleX: { type: 'number' },
              check: string,
              region: string,
              status: string,
              reason: string,
              samples: { type: 'integer' },
              gapPixels: { type: 'integer' },
            })
          ),
        },
      }),
      effect: 'write',
      files: { minInputs: 1, maxInputs: 2, inputMediaType: 'application/zip', outputMediaType: 'image/png' },
      supportsCancel: false,
      retryPolicy: 'none',
    },
  ],
};

type Call = Awaited<ReturnType<NimiAppIntegrationProvider['pollProvider']>>['calls'][number];
type Finish = Parameters<NimiAppIntegrationProvider['completeProvider']>[0];
type Read = Pick<NimiStudioAdapter, 'readAsset' | 'listAssetPaths' | 'removeAsset'>;
type Render = typeof import('./poseReview.ts').reviewPoses;
const cachePath = (expires: number, id: string, ext: string) => prefix + expires + '-' + id + '.' + ext;

export class ReviewProvider {
  private current?: AbortController;
  private task?: Promise<void>;
  private listeners = new Set<() => void>();

  private state = { running: false, connected: false, busy: false, error: '' };
  snapshot = () => this.state;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  private readonly provider: NimiAppIntegrationProvider;
  private readonly storage: NimiAppRuntimeClient['storage'];
  private readonly reader: Read;
  private readonly scope: AbortSignal;
  private readonly render: Render;
  private expiryTimer?: ReturnType<typeof setTimeout>;
  constructor(
    provider: NimiAppIntegrationProvider,
    storage: NimiAppRuntimeClient['storage'],
    reader: Read,
    scope: AbortSignal,
    render: Render
  ) {
    this.provider = provider;
    this.storage = storage;
    this.reader = reader;
    this.scope = scope;
    this.render = render;
    scope.addEventListener('abort', () => clearTimeout(this.expiryTimer), { once: true });
  }

  private update(patch: Partial<typeof this.state>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  start(zh: boolean) {
    if (this.task || this.scope.aborted) return;
    this.current = new AbortController();
    const signal = AbortSignal.any([this.scope, this.current.signal]);
    this.update({ running: true, error: '' });
    this.task = this.listen(zh, signal)
      .catch((e) => {
        if (!signal.aborted) this.update({ error: e instanceof Error ? e.message : String(e) });
      })
      .finally(() => {
        this.task = undefined;
        this.update({ running: false, connected: false, busy: false });
      });
  }

  stop() {
    this.current?.abort();
    return this.task;
  }

  async cleanExpired() {
    if (this.scope.aborted) return;
    let next = Infinity;

    for (const path of await this.reader.listAssetPaths(prefix)) {
      if (!path.startsWith(prefix)) continue;
      const expires = Number(path.slice(prefix.length).split('-')[0]);
      if (expires > 0 && expires <= Date.now()) await this.reader.removeAsset(path);
      else if (expires > 0) next = Math.min(next, expires);
    }
    if (!this.scope.aborted && Number.isFinite(next)) {
      clearTimeout(this.expiryTimer);
      this.expiryTimer = setTimeout(
        () => void this.cleanExpired().catch(() => {}),
        Math.max(1, Math.min(ttl, next - Date.now()))
      );
      this.expiryTimer.unref?.();
    }
  }

  private async listen(zh: boolean, signal: AbortSignal) {
    const descriptor = zh
      ? {
          ...reviewDescriptor,
          operations: reviewDescriptor.operations.map((op) => ({
            ...op,
            displayName: '检查角色动作',
            description:
              '按顺序交一到两份 Studio ZIP，第一份为基准。返回转头、闭眼、张嘴和颈部特写。仅测量颈部衔接，不修改工程。',
          })),
        }
      : reviewDescriptor;
    const { targetRef } = await this.provider.registerProvider(descriptor);
    let withdrawn: Promise<unknown> | undefined;
    const withdraw = () => {
      withdrawn ??= this.provider.unregisterProvider({ targetRef }).catch(() => undefined);
    };
    const hide = () => this.current?.abort();
    globalThis.addEventListener?.('pagehide', hide, { once: true });
    signal.addEventListener('abort', withdraw, { once: true });
    try {
      if (signal.aborted) {
        withdraw();
        return;
      }
      this.update({ connected: true });
      while (!signal.aborted) {
        const page = await this.provider.pollProvider({ waitMs: 3000 });
        for (const call of page.calls) {
          signal.throwIfAborted();
          if (call.targetRef !== targetRef || page.canceledCallIds.includes(call.callId)) continue;
          this.update({ busy: true });
          await this.handle(call, zh, signal);
          this.update({ busy: false });
        }
      }
    } finally {
      globalThis.removeEventListener?.('pagehide', hide);
      signal.removeEventListener('abort', withdraw);
      withdraw();
      await withdrawn;

      await this.cleanExpired().catch(() => {});
    }
  }

  private async handle(call: Call, zh: boolean, signal: AbortSignal) {
    const { callId, inputAssets } = call;
    const expires = Date.now() + ttl;
    const destinations = inputAssets.map(() => cachePath(expires, crypto.randomUUID(), 'zip'));
    const outputPath = cachePath(expires, crypto.randomUUID(), 'png');
    let sending = false;
    const send = async (reply: Finish) => {
      signal.throwIfAborted();
      sending = true;
      const response = await this.provider.completeProvider(reply);
      sending = false;
      return response.accepted;
    };
    try {
      if (
        !call.consumerRef ||
        call.operation !== review ||
        inputAssets.length < 1 ||
        inputAssets.length > 2 ||
        inputAssets.some((asset) => asset.mediaType !== 'application/zip')
      )
        throw Error('Expected Studio ZIP files.');
      if (!(await send({ callId, resultJson: '', errorCode: '', receiveInputs: { destinations } }))) return;
      const materials: ReviewInput[] = [];
      for (const path of destinations) {
        signal.throwIfAborted();
        const file = new Blob([await this.reader.readAsset(path)]);
        materials.push({ inputRef: String(materials.length + 1), file });
      }
      const { result, png } = await this.render(materials, signal, zh);
      signal.throwIfAborted();
      const refs = new Set(result.findings.map((f) => f.inputRef));
      if (refs.size !== materials.length || materials.some((m) => !refs.has(m.inputRef)))
        throw Error('Incomplete review.');
      const mediaType = 'image/png';
      const { sha256, sizeBytes } = await this.storage.assets.write({
        relativePath: outputPath,
        body: png,
        mediaType,
        overwrite: false,
      });
      await send({
        callId,
        errorCode: '',
        resultJson: JSON.stringify(result),
        output: { relativePath: outputPath, source: { sha256, sizeBytes, mediaType } },
      });
    } catch (error) {
      signal.throwIfAborted();
      this.update({ error: error instanceof Error ? error.message : 'Review failed.' });
      // Lost transport acknowledgement cannot establish failure. Never repeat that effect.
      if (!sending) await send({ callId, errorCode: 'REVIEW_UNAVAILABLE', resultJson: '' }).catch(() => {});
    } finally {
      if (!this.scope.aborted) {
        if (!sending)
          for (const path of [...destinations, outputPath]) await this.reader.removeAsset(path).catch(() => {});
        else await this.cleanExpired().catch(() => {});
      }
    }
  }
}
