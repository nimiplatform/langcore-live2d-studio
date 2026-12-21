import assert from 'node:assert/strict';
import test from 'node:test';
import { createStudioAdapter } from '../src/nimiAdapter.ts';

function scope(
  image,
  roles = ['source'],
  resource = { oneofKind: 'local', local: { label: 'portrait editor' } },
) {
  const submitted = [];
  const client = {
    aiConfig: {
      get: async (query) => {
        assert.deepEqual(query, { slotId: 'rig_image' });
        return {
          revision: '9',
          effectiveSelections: [
            {
              capabilityContract: 'image.generate',
              state: 'ready',
              resource,
              capabilityProfile: {
                inputRoles: roles.map((role) => ({
                  role,
                  mediaKind: 'image',
                  carrierMode: 'artifact_only',
                  acceptedMimeTypes: ['image/png'],
                })),
                detail: { oneofKind: 'image', image },
              },
            },
          ],
        };
      },
    },
    ai: {
      scenarioJobs: {
        submit: async (...args) => {
          submitted.push(args);
          return { job: { jobId: 'job-1' } };
        },
      },
    },
    storage: {},
  };
  return {
    adapter: createStudioAdapter({ client, signal: new AbortController().signal }),
    submitted,
    jobs: client.ai.scenarioJobs,
  };
}

test('SVG selection uses advertised options and never inherits the PNG aspect or background', async () => {
  const image = {
    supportedSizes: ['1024x1536', '864x1152'],
    supportedBackgrounds: ['transparent'],
    supportedOutputFormats: ['png', 'svg'],
    supportedAspectRatios: ['3:4'],
  };
  for (const options of [undefined, ['high'], ['max', 'low']]) {
    const { adapter, submitted } = scope({ ...image, supportedQualities: options }, ['reference']);
    const selection = await adapter.getImageSelection();
    assert.equal(selection.supportsSvg, true);
    assert.equal(selection.svgSize, '864x1152');
    const request = {
      selection,
      clientSubmissionId: 'svg-request',
      referenceArtifactIds: ['ref'],
      prompt: 'Draw',
      outputFormat: 'svg',
    };
    await adapter.submitImage(request);
    const [[spec, opts]] = submitted;
    assert.deepEqual(
      [spec.outputFormat, spec.n, spec.size, spec.quality, spec.aspectRatio],
      ['svg', 1, '864x1152', options?.includes('max') ? 'max' : '', ''],
    );
    assert.ok(!Object.hasOwn(spec, 'background'));
    assert.deepEqual(opts.selection, { slotId: 'rig_image', expectedRevision: '9' });
    assert.deepEqual(spec.inputs, [{ role: 'reference', mediaKind: 'image', ref: { artifactId: 'ref' } }]);
    await assert.rejects(adapter.submitImage({ ...request, referenceArtifactIds: ['a', 'b'] }));
    assert.equal(submitted.length, 1);
  }
  const { adapter, submitted } = scope({ ...image, supportedOutputFormats: ['png'] });
  const png = await adapter.getImageSelection();
  assert.equal(png.supportsSvg, false);
  await assert.rejects(
    adapter.submitImage({ selection: png, referenceArtifactIds: ['ref'], outputFormat: 'svg' }),
  );
  assert.equal(submitted.length, 0);
  const svg = scope({ ...image, supportedOutputFormats: ['svg'] });
  await assert.rejects(
    svg.adapter.submitImage({
      selection: await svg.adapter.getImageSelection(),
      referenceArtifactIds: ['ref'],
      outputFormat: 'png',
    }),
  );
  assert.equal(svg.submitted.length, 0);
});

test('SVG main artifact excludes PNGs and previews, preserving typed failures from submit or wait', async () => {
  const { adapter, jobs } = scope({
    supportedBackgrounds: [],
    supportedSizes: [],
    supportedOutputFormats: ['svg'],
    supportedAspectRatios: [],
  });
  const artifacts = [
    { mimeType: 'image/svg+xml', artifactRole: 'preview', artifactId: 'preview' },
    { mimeType: 'image/png', artifactId: 'bitmap' },
  ];
  jobs.get = async () => ({ job: { status: 'completed', artifacts } });
  await assert.rejects(adapter.waitForImage('x', undefined, 'image/svg+xml'), /no SVG/);
  artifacts.push({ mimeType: 'image/svg+xml', artifactRole: 'primary', artifactId: 'art' });
  assert.equal(await adapter.waitForImage('x', undefined, 'image/svg+xml'), 'art');
  const selection = await adapter.getImageSelection();
  const missing = { reasonCode: 'AI_MEDIA_OPTION_UNSUPPORTED', actionHint: 'configure_svg_author' };
  jobs.submit = async () => {
    throw Object.assign(new Error('other'), missing);
  };
  await assert.rejects(
    adapter.submitImage({ selection, outputFormat: 'svg', referenceArtifactIds: ['one'] }),
    missing,
  );
  for (const issue of [
    missing,
    { reasonCode: 'AI_PROVIDER_UNAVAILABLE', actionHint: 'check_runtime_scenario_job' },
  ]) {
    jobs.get = async () => ({ job: { status: 'failed', reasonDetail: 'unrelated wording', ...issue } });
    await assert.rejects(adapter.waitForImage('x', undefined, 'image/svg+xml'), issue);
  }
});

test('edits use advertised image options, coordinateLockLikely flag, and selected slot revision', async () => {
  for (const profile of [
    {
      sizes: ['1K', '2K'],
      ratios: ['3:4'],
      backgrounds: ['transparent'],
      size: '2K',
      aspect: '3:4',
      locked: true,
    },
    { sizes: ['1K', '2K'], ratios: ['3:4'], backgrounds: [], size: '2K', aspect: '3:4', locked: false },
    {
      sizes: ['1024x1536', '864x1152'],
      ratios: [],
      backgrounds: ['transparent'],
      size: '864x1152',
      aspect: '',
      locked: false,
    },
    { sizes: ['1024x1536'], ratios: [], backgrounds: [], size: '1024x1536', aspect: '', locked: false },
  ]) {
    const { adapter, submitted } = scope({
      supportedSizes: profile.sizes,
      supportedAspectRatios: profile.ratios,
      supportedOutputFormats: ['png'],
      supportedBackgrounds: profile.backgrounds,
    });
    const selection = await adapter.getImageSelection();
    assert.equal(selection.coordinateLockLikely, profile.locked);
    await adapter.submitImage({
      selection,
      prompt: 'Only the bangs',
      clientSubmissionId: 'edit-1',
      referenceArtifactIds: ['art-original'],
    });
    const [[spec, options]] = submitted;
    assert.equal(spec.size, profile.size);
    assert.equal(spec.aspectRatio, profile.aspect);
    assert.equal(spec.quality, '');
    assert.deepEqual(spec.inputs, [
      { role: 'source', mediaKind: 'image', ref: { artifactId: 'art-original' } },
    ]);
    assert.equal(Object.hasOwn(spec, 'background'), profile.backgrounds.length > 0);
    assert.deepEqual(options, {
      clientSubmissionId: 'edit-1',
      selection: { slotId: 'rig_image', expectedRevision: '9' },
    });
  }
});

test('Sunburst uses the full 3:4 transparent PNG canvas and keeps the master before edit references', async () => {
  const { adapter, submitted } = scope(
    {
      supportedSizes: ['auto', '1024x1024', '1024x1536', '1536x1024', '864x1152'],
      supportedAspectRatios: [],
      supportedOutputFormats: ['svg', 'png', 'jpeg', 'webp', 'gif'],
      supportedBackgrounds: ['auto', 'transparent', 'opaque'],
    },
    ['source', 'reference'],
    {
      oneofKind: 'cloud',
      cloud: { target: { target: { provider: 'openai', modelId: 'gpt-image-2.6-sunburst' } } },
    },
  );
  const selection = await adapter.getImageSelection();
  assert.equal(selection.modelSummary, 'openai/gpt-image-2.6-sunburst');
  await adapter.submitImage({
    selection,
    prompt: 'Isolate the skirt on the original canvas',
    clientSubmissionId: 'sunburst-edit',
    referenceArtifactIds: ['master', 'skirt-detail'],
  });
  const [[spec]] = submitted;
  assert.equal(spec.size, '864x1152');
  assert.equal(spec.aspectRatio, '');
  assert.equal(spec.outputFormat, 'png');
  assert.equal(spec.background, 'transparent');
  assert.equal(spec.n, 1);
  assert.deepEqual(spec.inputs, [
    { role: 'reference', mediaKind: 'image', ref: { artifactId: 'master' } },
    { role: 'reference', mediaKind: 'image', ref: { artifactId: 'skirt-detail' } },
  ]);
});

test('a vector document and its PNG preview cannot silently replace a layer texture', async () => {
  const artifacts = [
    { artifactId: 'svg', mimeType: 'image/svg+xml' },
    { artifactId: 'thumbnail', mimeType: 'image/png', artifactRole: 'preview' },
  ];
  const get = async () => ({ job: { status: 'completed', artifacts } });
  const adapter = createStudioAdapter({
    client: { ai: { scenarioJobs: { get } } },
    signal: new AbortController().signal,
  });
  await assert.rejects(adapter.waitForImage('vector-job'), /no PNG/);
  artifacts.push({ artifactId: 'texture', mimeType: 'image/png' });
  assert.equal(await adapter.waitForImage('texture-job'), 'texture');
});

test('a model without a usable reference input is rejected before submit', async () => {
  const { adapter, submitted } = scope({}, ['mask']);
  await assert.rejects(adapter.getImageSelection(), /reference image/);
  assert.equal(submitted.length, 0);
});

test('Nimi speech uses the configured slot voice, revision and returned audio bytes', async () => {
  const { nimiRuntimeJsonToProtoStruct } = await import('@nimiplatform/sdk/ai');
  let submitted;
  const slot = {
    revision: '12',
    config: {
      capabilities: [
        {
          capabilityContract: 'audio.synthesize',
          defaults: nimiRuntimeJsonToProtoStruct({ voiceId: 'configured-voice' }),
        },
      ],
    },
    effectiveSelections: [
      {
        capabilityContract: 'audio.synthesize',
        state: 'ready',
        capabilityProfile: {
          detail: {
            oneofKind: 'speech',
            speech: { supportedVoiceRefKinds: ['preset'], supportedAudioFormats: ['wav'] },
          },
        },
      },
    ],
  };
  const client = {
    aiConfig: {
      get: async ({ slotId }) => {
        assert.equal(slotId, 'speech');
        return slot;
      },
    },
    ai: {
      scenarioJobs: {
        submit: async (...args) => {
          submitted = args;
          return { job: { jobId: 'speech-job' } };
        },
        get: async () => ({
          job: { status: 'completed', artifacts: [{ artifactId: 'audio-result', mimeType: 'audio/wav' }] },
        }),
      },
      artifacts: {
        read: async (id) => {
          assert.equal(id, 'audio-result');
          return { bytes: new Uint8Array([1, 2, 3]) };
        },
      },
    },
    storage: {},
  };
  const signal = new AbortController().signal;
  const result = await createStudioAdapter({ client, signal }).synthesizeSpeech('Hello', signal);
  assert.deepEqual(submitted[0].voiceRef, { type: 'preset', id: 'configured-voice' });
  assert.deepEqual(submitted[1].selection, { slotId: 'speech', expectedRevision: '12' });
  assert.deepEqual([...new Uint8Array(result)], [1, 2, 3]);
});

test('director capability gate checks the complete streaming vision + function round trip', async () => {
  const toolUse = {
    supportsSingleCall: true,
    supportsStream: true,
    supportsToolResultRoundTrip: true,
    supportedToolSpecKinds: ['function'],
    supportedToolChoiceModes: ['auto'],
  };
  const text = { supportsStreaming: true, acceptedAttachmentMimes: ['image/png'], toolUse };
  const get = async () => ({
    revision: '12',
    effectiveSelections: [
      {
        capabilityContract: 'text.generate',
        state: 'ready',
        resource: { oneofKind: 'local', local: { label: 'vision' } },
        capabilityProfile: { detail: { oneofKind: 'text', text } },
      },
    ],
  });
  const a = createStudioAdapter({ client: { aiConfig: { get } }, signal: new AbortController().signal });
  assert.equal((await a.getDirectorSelection()).available, true);
  for (const key of Object.keys(toolUse)) {
    const before = toolUse[key];
    toolUse[key] = Array.isArray(before) ? [] : false;
    assert.equal((await a.getDirectorSelection()).reason, 'no-tools');
    toolUse[key] = before;
  }
  text.supportsStreaming = false;
  assert.equal((await a.getDirectorSelection()).available, false);
  text.acceptedAttachmentMimes = [];
  assert.equal((await a.getDirectorSelection()).reason, 'no-vision');
});

test('stream preserves item order, whitespace, carriers and rejects interrupted or truncated turns', async () => {
  const carrier = { kind: 'test', version: 1, payload: [1, 2, 3] };
  let events = [
    { type: 'delta', itemIndex: 0, text: ' A' },
    { type: 'delta', itemIndex: 0, text: ' ' },
    { type: 'reasoning-continuity', itemIndex: 1, carrier },
    { type: 'tool-call', itemIndex: 2, toolCall: { id: 'call_0', name: 'update_plan', arguments: {} } },
  ];
  const streamTurn = async ({ selection }) => {
    assert.equal(selection.expectedRevision, '9');
    return {
      async *[Symbol.asyncIterator]() {
        yield* events;
      },
      cancel: async () => {},
    };
  };
  const a = createStudioAdapter({
    client: { ai: { text: { streamTurn } } },
    signal: new AbortController().signal,
  });
  const run = () =>
    a.streamDirectorTurn({
      selection: { revision: '9' },
      messages: [],
      tools: [],
      signal: a.signal,
      onText: () => {},
    });
  await assert.rejects(run(), /without completion/);
  events.push({ type: 'completed', finishReason: 'length' });
  await assert.rejects(run(), /Incomplete/);
  events[4] = { type: 'completed', finishReason: 'tool-calls', traceId: 'turn' };
  const result = await run();
  assert.equal(result.items[0].text, ' A ');
  assert.equal(result.items[1].carrier, carrier);
  assert.equal(result.items[2].toolCall.id, 'call_0');
});

test('readJson uses carrier-neutral storage not-found detection across web and desktop errors', async () => {
  for (const error of [
    { reasonCode: 'APP_STORAGE_ENTRY_NOT_FOUND' },
    { reasonCode: 'ELECTRON_STANDARD_STORAGE_JSON_NOT_FOUND' },
    { code: 'not-found' },
  ]) {
    const adapter = createStudioAdapter({
      client: {
        ai: {},
        aiConfig: {},
        storage: {
          readJson: async () => {
            throw Object.assign(new Error('missing'), error);
          },
        },
      },
      signal: new AbortController().signal,
    });
    assert.equal(await adapter.readJson('studio/preferences/missing.json'), null);
  }
  const failing = createStudioAdapter({
    client: {
      ai: {},
      aiConfig: {},
      storage: {
        readJson: async () => {
          throw Object.assign(new Error('denied'), { reasonCode: 'PERMISSION_DENIED' });
        },
      },
    },
    signal: new AbortController().signal,
  });
  await assert.rejects(failing.readJson('studio/preferences/denied.json'), /denied/);
});
