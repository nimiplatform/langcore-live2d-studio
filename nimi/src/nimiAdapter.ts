import type { NimiAppScope } from '@nimiplatform/app-shell';
import {
  runtimeAIConfigStructToJson,
  type NimiMediaInputItem,
} from '@nimiplatform/sdk/ai';
import type { DirectorReply, DirectorStatus, NimiStudioAdapter } from './adapterTypes';

function describeResource(resource: {
  oneofKind?: string;
  cloud?: { target: { target: { provider: string; modelId: string } } };
  local?: { label: string };
  external?: { target: { displayName: string } };
}): string {
  if (resource.oneofKind === 'cloud' && resource.cloud) {
    return `${resource.cloud.target.target.provider}/${resource.cloud.target.target.modelId}`;
  }
  if (resource.oneofKind === 'local' && resource.local) return resource.local.label;
  if (resource.oneofKind === 'external' && resource.external) return resource.external.target.displayName;
  return 'unknown';
}

export function createStudioAdapter(scope: NimiAppScope): NimiStudioAdapter {
  const { client, signal } = scope;
  const { ai, storage } = client;

  async function waitForJob(jobId: string, runSignal?: AbortSignal) {
    const lifetime = runSignal ? AbortSignal.any([signal, runSignal]) : signal;
    lifetime.throwIfAborted();
    let { job } = await ai.scenarioJobs.get(jobId);
    const pending = ['submitted', 'queued', 'running'];
    if (pending.includes(job.status)) {
      const stream = await ai.scenarioJobs.subscribe(jobId);
      const stopObserving = () => { void stream.cancel().catch(() => {}); };
      lifetime.addEventListener('abort', stopObserving, { once: true });
      try {
        lifetime.throwIfAborted();
        for await (const event of stream) {
          lifetime.throwIfAborted();
          if (!pending.includes(event.job.status)) break;
        }
      } finally {
        lifetime.removeEventListener('abort', stopObserving);
        await stream.cancel();
      }
      lifetime.throwIfAborted();
      ({ job } = await ai.scenarioJobs.get(jobId));
    }
    if (job.status !== 'completed') {
      const failure = Object.assign(new Error(job.reasonDetail || job.reasonCode || job.status), {
        reasonCode: job.reasonCode,
        actionHint: 'actionHint' in job ? job.actionHint : undefined,
        diagnostic: job.diagnostic,
        traceId: job.traceId,
        status: job.status,
      });
      if (job.reasonCode === 'ai-provider-unavailable' || job.reasonCode === 'AI_PROVIDER_UNAVAILABLE') {
        failure.name = 'ProviderUnavailableError';
      }
      throw failure;
    }
    return job;
  }

  return {
    signal,
    async synthesizeSpeech(text, runSignal) {
      const lifetime = AbortSignal.any([signal, runSignal]);
      lifetime.throwIfAborted();
      const snapshot = await client.aiConfig.get({ slotId: 'speech' });
      const selected = snapshot.effectiveSelections.find(item => item.capabilityContract === 'audio.synthesize');
      const detail = selected?.capabilityProfile?.detail;
      if (selected?.state !== 'ready' || detail?.oneofKind !== 'speech') throw new Error('Choose a ready speech model in Nimi.');
      const supported = detail.speech.supportedAudioFormats;
      const audioFormat = ['wav', 'mp3', 'ogg', 'flac', 'aac'].find(format => supported.includes(format)) ?? '';
      let voiceRef: { type: 'preset'; id: string } | null = null;
      if (detail.speech.supportedVoiceRefKinds.includes('preset')) {
        const intent = snapshot.config?.capabilities.find(item => item.capabilityContract === 'audio.synthesize');
        const defaults = runtimeAIConfigStructToJson(intent?.defaults);
        const chosen = defaults.voiceId ?? defaults.voice ?? defaults.presetVoiceId;
        if (typeof chosen === 'string' && chosen.trim()) {
          voiceRef = { type: 'preset', id: chosen.trim() };
        } else {
          const choices = await client.aiConfig.listOptions({ kind: 'preset-voices', slotId: 'speech' });
          if (choices.kind === 'preset-voices' && choices.options.length) voiceRef = { type: 'preset', id: choices.options[0].voiceId };
        }
      }
      lifetime.throwIfAborted();
      const { job } = await ai.scenarioJobs.submit({
        type: 'speech-synthesize', text, language: '', audioFormat, emotion: '', voiceRef, timingMode: 'none', voiceRenderHints: null,
      }, { clientSubmissionId: crypto.randomUUID(), selection: { slotId: 'speech', expectedRevision: snapshot.revision } });
      const cancel = () => { void ai.scenarioJobs.cancel(job.jobId, 'Speech stopped').catch(() => {}); };
      if (lifetime.aborted) { cancel(); lifetime.throwIfAborted(); }
      lifetime.addEventListener('abort', cancel, { once: true });
      try {
        const result = await waitForJob(job.jobId, lifetime);
        const audio = result.artifacts.find(item => item.mimeType.startsWith('audio/'));
        if (!audio) throw new Error('The speech job returned no audio.');
        const { bytes } = await ai.artifacts.read(audio.artifactId);
        lifetime.throwIfAborted();
        return new Uint8Array(bytes).buffer;
      } finally {
        lifetime.removeEventListener('abort', cancel);
      }
    },
    async getImageSelection() {
      const snapshot = await client.aiConfig.get({ slotId: 'rig_image' });
      const selected = snapshot.effectiveSelections.find(item => item.capabilityContract === 'image.generate');
      const profile = selected?.capabilityProfile;
      if (selected?.state !== 'ready' || !selected.resource || profile?.detail?.oneofKind !== 'image') {
        throw new Error('Choose a ready character layer model in Nimi.');
      }
      const modelSummary = describeResource(selected.resource);
      const usableInputs = profile.inputRoles.filter(input => input.mediaKind === 'image'
        && input.carrierMode !== 'https_url_only' && input.maxItems !== 0
        && (!input.acceptedMimeTypes.length || input.acceptedMimeTypes.includes('image/png')));
      const reference = usableInputs.find(input => input.role === 'reference');
      const role = reference ? 'reference' : usableInputs.find(input => input.role === 'source')?.role;
      if (role !== 'source' && role !== 'reference') throw new Error('This model cannot edit a PNG reference image.');
      const image = profile.detail.image;
      const supportsPng = !image.supportedOutputFormats.length || image.supportedOutputFormats.includes('png');
      const supportsSvg = image.supportedOutputFormats.includes('svg');
      if (!supportsPng && !supportsSvg) throw new Error('Choose an artist with PNG or SVG output.');
      const svgSize = image.supportedSizes.includes('864x1152')
        ? '864x1152' : image.supportedSizes.find(size => size !== 'auto') ?? '';
      // The installed profile may not advertise quality choices. Do not infer them from model names.
      const qualities = 'supportedQualities' in image ? image.supportedQualities : undefined;
      const aspectRatio = image.supportedAspectRatios.includes('3:4') ? '3:4' : '';
      const sizes = aspectRatio ? ['2K', '1K'] : ['864x1152', '1024x1536'];
      const supportsTransparent = image.supportedBackgrounds.includes('transparent');
      return {
        revision: snapshot.revision,
        modelSummary,
        role,
        maxInputs: usableInputs.find(input => input.role === role)?.maxItems ?? 64,
        aspectRatio,
        size: sizes.find(size => image.supportedSizes.includes(size)) ?? '',
        outputFormat: 'png',
        supportsPng,
        supportsSvg,
        svgSize: supportsSvg ? svgSize : '',
        svgQuality: supportsSvg && Array.isArray(qualities) && qualities.includes('max') ? 'max' : '',
        coordinateLockLikely: supportsTransparent && aspectRatio === '3:4',
        ...(supportsTransparent ? { background: 'transparent' } : {}),
      };
    },
    async getDirectorSelection(): Promise<DirectorStatus> {
      const snapshot = await client.aiConfig.get({ slotId: 'rig_director' });
      const selected = snapshot.effectiveSelections.find(item => item.capabilityContract === 'text.generate');
      const profile = selected?.capabilityProfile;
      if (selected?.state !== 'ready' || !selected.resource || profile?.detail?.oneofKind !== 'text') {
        return { available: false, reason: 'not-configured' };
      }
      const modelSummary = describeResource(selected.resource);
      const text = profile.detail.text;
      const mimes = (text.acceptedAttachmentMimes ?? []).map(mime => mime.trim().toLowerCase());
      const supportsVision = mimes.some(mime => mime === 'image/png' || mime === 'image/*');
      if (!supportsVision) {
        return { available: false, reason: 'no-vision', modelSummary };
      }
      const tools = text.toolUse;
      if (!text.supportsStreaming || !tools?.supportsStream || !tools.supportsSingleCall ||
          !tools.supportsToolResultRoundTrip || !tools.supportedToolSpecKinds.includes('function') ||
          !tools.supportedToolChoiceModes.includes('auto')) {
        return { available: false, reason: 'no-tools', modelSummary };
      }
      return { available: true, selection: { revision: snapshot.revision, modelSummary } };
    },
    async streamDirectorTurn({ selection, messages, tools, signal: runSignal, onText }) {
      const lifetime = AbortSignal.any([signal, runSignal]);
      lifetime.throwIfAborted();
      const stream = await ai.text.streamTurn({
        selection: { slotId: 'rig_director', expectedRevision: selection.revision },
        messages, tools, ...(tools.length ? { toolChoice: 'auto' } : {}),
      });
      const stop = () => { void stream.cancel().catch(() => {}); };
      lifetime.addEventListener('abort', stop, { once: true });
      const items: DirectorReply['items'] = [];
      let reply: DirectorReply | undefined;
      try {
        lifetime.throwIfAborted();
        for await (const event of stream) {
          lifetime.throwIfAborted();
          if (import.meta.env?.DEV && event.type !== 'delta') {
            console.debug('Studio director', event.type, event.traceId, 'itemIndex' in event ? event.itemIndex : '',
              event.type === 'tool-call' ? event.toolCall.name : event.type === 'completed' ? event.finishReason : '',
              selection.modelSummary, tools.length);
          }
          switch (event.type) {
            case 'delta':
            case 'reasoning-summary': {
              const type = event.type === 'delta' ? 'text' : 'reasoning-summary';
              const last = items[event.itemIndex];
              const text = (last?.type === type ? last.text : '') + event.text;
              if (text) items[event.itemIndex] = { type, text };
              if (type === 'text') onText(event.text);
              break;
            }
            case 'tool-call': items.push({ type: event.type, toolCall: event.toolCall }); break;
            case 'reasoning-continuity': items.push({ type: event.type, carrier: event.carrier }); break;
            case 'failed': throw new Error([event.reasonCode, event.actionHint].filter(Boolean).join(' · '));
            case 'completed':
              if (event.finishReason !== 'stop' && event.finishReason !== 'tool-calls') {
                throw new Error('Incomplete director response: ' + event.finishReason);
              }
              if (event.configuration && (event.configuration.slotId !== 'rig_director' ||
                  event.configuration.revision !== selection.revision)) throw new Error('Director selection changed.');
              reply = { items, finishReason: event.finishReason, traceId: event.traceId };
          }
        }
        lifetime.throwIfAborted();
        if (!reply) throw new Error('Director stream ended without completion.');
        return reply;
      } finally {
        lifetime.removeEventListener('abort', stop);
        await stream.cancel();
      }
    },
    async uploadReference(relativePath) {
      signal.throwIfAborted();
      return (await ai.artifacts.upload({ mimeType: 'image/png', source: { kind: 'app-asset', relativePath } })).artifactId;
    },
    async submitImage({ selection, referenceArtifactIds, prompt, clientSubmissionId,
      outputFormat = selection.outputFormat ?? 'png' }) {
      signal.throwIfAborted();
      const svg = outputFormat === 'svg';
      if (svg && (!selection.supportsSvg || referenceArtifactIds.length !== 1)) {
        throw new Error('SVG creation needs an SVG artist and one reference.');
      }
      if (!svg && selection.supportsPng === false) throw new Error('Choose an artist with PNG output.');
      if (!referenceArtifactIds.length || referenceArtifactIds.length > (selection.maxInputs ?? 64)) {
        throw new Error('The selected artist cannot use this many reference images.');
      }
      const inputs: NimiMediaInputItem[] = referenceArtifactIds.map(artifactId => ({
        role: selection.role, mediaKind: 'image', ref: { artifactId },
      }));
      const { job } = await ai.scenarioJobs.submit({
        type: 'image-generate',
        prompt,
        n: 1,
        size: svg ? selection.svgSize : selection.size,
        aspectRatio: svg ? '' : selection.aspectRatio,
        negativePrompt: '',
        quality: svg ? selection.svgQuality ?? '' : '',
        style: '',
        outputFormat,
        ...(!svg && selection.background ? { background: selection.background } : {}),
        inputs,
      }, { clientSubmissionId, selection: { slotId: 'rig_image', expectedRevision: selection.revision } });
      if (import.meta.env?.DEV) console.debug('Studio image', job.jobId, selection.modelSummary);
      return job.jobId;
    },
    async waitForImage(jobId, runSignal, expectedMime = 'image/png') {
      const job = await waitForJob(jobId, runSignal);
      const artifact = job.artifacts.find(item => item.mimeType === expectedMime && item.artifactRole !== 'preview');
      if (!artifact) throw Object.assign(new Error(
        expectedMime === 'image/png' ? 'The image job returned no PNG.' : 'The image job returned no SVG.'
      ), { reasonCode: 'missing-image-artifact', status: job.status });
      return artifact.artifactId;
    },
    async getJobStatus(jobId) { return (await ai.scenarioJobs.get(jobId)).job.status; },
    async lookupSubmission(id) { return (await ai.scenarioJobs.lookupSubmission(id)).job.jobId; },
    async cancel(jobId) {
      return (await ai.scenarioJobs.cancel(jobId, 'Character generation stopped')).job.stopOutcome ?? 'unconfirmed';
    },
    async readJson(path) {
      try { return (await storage.readJson(path)).value; }
      catch (err) {
        const error = err as { reasonCode?: string; code?: string };
        const code = error?.reasonCode ?? error?.code;
        if (code === 'APP_STORAGE_ENTRY_NOT_FOUND' || code === 'not-found') return null;
        throw err;
      }
    },
    async writeJson(path, value) {
      signal.throwIfAborted();
      await storage.writeJson(path, value as Parameters<typeof storage.writeJson>[1]);
    },
    async listAssetPaths(prefix) {
      const paths: string[] = [];
      let cursor = '';
      do {
        const page = await storage.assets.list({ prefix, ...(cursor ? { cursor } : {}) });
        paths.push(...page.assets.map(asset => asset.relativePath));
        cursor = page.nextCursor;
      } while (cursor);
      return paths;
    },
    async readAsset(relativePath) {
      const { body, range } = await storage.assets.read({ relativePath });
      const bytes = new Uint8Array(range.length);
      let offset = 0;
      for await (const chunk of body) {
        signal.throwIfAborted();
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
      return bytes;
    },
    async removeAsset(path) {
      signal.throwIfAborted();
      await storage.assets.remove(path);
    },
    async removeJson(path) {
      signal.throwIfAborted();
      await storage.removeJson(path);
    },
    async writeAsset(relativePath, bytes, overwrite, mediaType = 'image/png') {
      signal.throwIfAborted();
      await storage.assets.write({ relativePath, body: bytes, mediaType, overwrite });
    },
    async adoptArtifact(artifactId, relativePath) {
      signal.throwIfAborted();
      await storage.assets.adoptArtifact({ artifactId, relativePath });
    },
  };
}
