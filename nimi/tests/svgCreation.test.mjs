import assert from 'node:assert/strict';
import test from 'node:test';
import { newWorkspace, WorkspaceStore } from '../src/forge/workspaceStore.ts';
import { DirectorSession } from '../src/forge/directorSession.ts';
import { Production } from '../src/forge/production.ts';
import { svgPrompt, svgNoteLimit, safeEyeGaze } from '../src/forge/svgPlan.ts';
import { assessSvg, svgClips } from '../src/forge/svgReview.ts';
import { SVG_PROMPTS } from '../src/svgPoc/contractPrompt.ts';
import { clipFor } from '../src/svgPoc/svgContract.ts';
import { anchorsOf } from '../src/forge/rigEditor.ts';
import { defaultRetouch } from '../src/forge/layerRetouch.ts';
import { memoryAdapter } from './storage.mjs';
import { ANCHORS } from './sheets.mjs';

const source = new Uint8Array([1, 2, 3]);
const issue = (reasonCode, actionHint = '') =>
  Object.assign(new Error('A failure'), { reasonCode, actionHint });

test('v3.1 keeps every layer and proportion rule, and refuses to truncate input', () => {
  assert.equal(svgPrompt(''), SVG_PROMPTS['v3.1']);
  assert.equal(svgPrompt('色'.repeat(svgNoteLimit)).length, 2000);
  assert.throws(() => svgPrompt('色'.repeat(svgNoteLimit + 1)));
  assert.ok(svgPrompt('shirt\nblue').includes('shirt blue'));
  assert.ok(
    svgPrompt('a'.repeat(svgNoteLimit)).endsWith(
      SVG_PROMPTS['v3.1'].slice(SVG_PROMPTS['v3.1'].indexOf('\n\n')),
    ),
  );
});

test('gaze travel fits the smaller A1 eye on both axes, binding main glints and iris together', () => {
  const boxes = new Map();
  for (const [side, offset] of [
    ['R', 0],
    ['L', 52],
  ]) {
    boxes.set('eye_' + side + '_sclera', { x: 392.5 + offset, y: 139, w: 26.5, h: 13.5 });
    boxes.set('eye_' + side + '_iris', { x: 401.5 + offset, y: 139.5, w: 14, h: 12.5 });
    boxes.set('eye_' + side + '_highlight_main', { x: 404.5 + offset, y: 141, w: 8, h: 8 });
  }
  const a = safeEyeGaze(boxes);
  assert.ok(a.irisX > 0 && a.irisX < 5);
  assert.ok(a.irisUpY > 0 && a.irisUpY <= 2);
  assert.equal(a.highlightMainX, a.irisX);
  assert.equal(a.highlightMainY, a.irisUpY);
  boxes.get('eye_L_sclera').w = 23;
  assert.ok(safeEyeGaze(boxes).irisX < a.irisX);
  boxes.delete('eye_R_iris');
  assert.equal(safeEyeGaze(boxes), undefined);
});

function scenario() {
  const adapter = memoryAdapter(),
    w = newWorkspace('Jun'),
    store = new WorkspaceStore(adapter);
  const jobs = [],
    staged = [],
    lookups = [],
    adopted = [];
  const selection = {
    revision: '10',
    supportsSvg: true,
    supportsPng: true,
    modelSummary: 'chosen artist',
    role: 'reference',
    svgSize: '864x1152',
  };
  const write = adapter.writeJson;
  adapter.writeJson = async (p, val) => {
    // The real host rejects undefined properties even when JSON.stringify drops them.
    assert.deepEqual(val, JSON.parse(JSON.stringify(val)), p);
    await write(p, val);
  };
  const checks = {
    layers: 1,
    leaves: 1,
    strictLeaves: 1,
    opacityHits: 3,
    expressions: 'native',
    separated: [],
    missing: [],
    misaligned: [],
    semantics: [],
    structure: [],
  };
  const part = {
    id: 'body_inner',
    src: './parts/body_inner.png',
    pivot: [312, 300],
    bounds: { x: 20, y: 210, w: 500, h: 627 },
  };
  const production = {
    async svg(path, w) {
      const v = await adapter.readAsset(path);
      return {
        checks: { ...checks },
        candidate: {
          avatar: v,
          textures: new Map([['body_inner', v]]),
          data: {
            pack: { id: w.id, props: [] },
            rig: { ...ANCHORS, parts: [part], canvasWidth: 864, canvasHeight: 1152 },
            assets: {},
            avatar: '',
            raw: {},
            partSources: {},
          },
        },
      };
    },
  };
  const inspection = {
    preview: source,
    clips: svgClips.map((id) => ({
      id,
      mask: clipFor(id),
      changedInside: 8,
      visibleWithoutMask: 0,
      changedOutside: 0,
    })),
    seams: {
      poses: Array.from({ length: 7 }, (_, i) => ({
        pose: 'pose' + i,
        pairs: [
          ['face_base', 'body_inner'],
          ['body_inner', 'arm_R'],
          ['body_inner', 'arm_L'],
        ].map((pair) => ({ pair, status: 'connected', samples: 9, contacts: 9 })),
      })),
    },
  };
  const host = {
    stage: async (v) => {
      staged.push(v.version);
    },
    inspect: async () => inspection,
    preview: async (data,neutral,textures) => {
      assert.equal(neutral,true);
      return textures.get('body_inner') ?? Uint8Array.of(data.rig.parts[0].bounds.x);
    },
  };
  const open = (ws = w, data = null) => new DirectorSession(store, ws, data, host, production);
  Object.assign(adapter, {
    getImageSelection: async () => ({ ...selection }),
    getDirectorSelection: async () => {
      throw Error('SVG must not use a director');
    },
    uploadReference: async (path) => {
      assert.ok(adapter.files.has(path));
      return path;
    },
    submitImage: async (args) => {
      const op = (await store.read(w.id)).activeOperation;
      assert.equal(op.mode, 'svg');
      assert.equal(args.outputFormat, 'svg');
      assert.equal(op.steps[0].submission.clientSubmissionId, args.clientSubmissionId);
      assert.equal(args.referenceArtifactIds.length, 1);
      jobs.push(args);
      return 'job-' + jobs.length;
    },
    waitForImage: async (id, signal, mime) => {
      signal.throwIfAborted();
      assert.equal(mime, 'image/svg+xml');
      return id;
    },
    lookupSubmission: async (id) => {
      lookups.push(id);
      return 'job-1';
    },
    adoptArtifact: async (id, path) => {
      adopted.push(path);
      assert.match(path, /\/raw\/g\d+_svg_a[\w-]+\.svg$/);
      return adapter.writeAsset(path, new Uint8Array([Number(id.split('-').at(-1))]), false);
    },
    cancel: async () => 'confirmed',
    getJobStatus: async () => 'running',
  });
  const s = open();
  const generate = (text = 'original') => s.generateSvg(text, [source], '10');
  return {
    s,
    store,
    adapter,
    w,
    selection,
    jobs,
    staged,
    lookups,
    adopted,
    open,
    inspection,
    checks,
    generate,
  };
}

test('local layered SVG import and edits preserve the source without fictional provider jobs',async()=>{
  const {s,adapter,jobs,w}=scenario();
  adapter.getImageSelection=async()=>assert.fail('no artist for local imports');
  adapter.uploadReference=async()=>assert.fail('no uploads for local imports');
  const imported=await s.importArtwork(source);
  assert.equal(imported.status,'committed',s.error);
  const path=s.data.svgSource;
  assert.deepEqual(await adapter.readAsset(path),source);
  assert.equal(w.lastRun,undefined);
  assert.equal(s.data.svgJobId,undefined);
  assert.equal((await s.adjust({action:'move',partId:'body_inner',dx:1,dy:0})).status,'committed');
  assert.equal(s.data.svgSource,path);
  assert.equal(jobs.length,0);
});

test('clean SVG stages once, saves its source, and revisions roll back without sharing textures', async () => {
  const { s, store, adapter, w, generate, staged, jobs } = scenario();
  await Promise.all([generate(), generate()]);
  assert.equal(s.error, '');
  assert.deepEqual(staged, [1]);
  const first = await store.version(w.id, 1);
  assert.equal(first.svgReview.decision, 'automatic');
  assert.equal(first.svgJobId, 'job-1');
  assert.equal(first.contractVersion, 'v3.1');
  assert.deepEqual(await adapter.readAsset(first.svgSource), new Uint8Array([1]));
  await s.generateSvg('change color', [], '10');
  assert.equal(s.error, '');
  assert.deepEqual(jobs[1].referenceArtifactIds, [first.avatar]);
  assert.ok(jobs[1].prompt.includes('change color'));
  const second = await store.version(w.id, 2);
  assert.notEqual(second.svgSource, first.svgSource);
  assert.notEqual(second.assets.body_inner, first.assets.body_inner);
  await s.rollback(1);
  assert.deepEqual(s.data, first);
  await s.rollback(2);
  assert.deepEqual(s.data, second);
  assert.deepEqual(staged, [1, 2, 1, 2]);
  assert.equal(jobs.length, 2);
});

for (const reason of [
  'gap',
  'missing',
  'mask',
  'empty mask',
  'unmeasured',
  'semantic',
  'misaligned',
  'duplicate',
]) {
  test('1A blocks ' + reason + ' before writes, permits explicit review and discarding', async () => {
    const { s, w, store, generate, checks, inspection, adapter, open, staged, jobs } = scenario();
    await generate();
    if (reason === 'gap') inspection.seams.poses[4].pairs[0].status = 'gap';
    if (reason === 'unmeasured') inspection.seams.poses.pop();
    if (reason === 'missing') checks.missing = ['mouth_tongue'];
    if (reason === 'mask') inspection.clips[4].changedOutside = 1;
    if (reason === 'empty mask') inspection.clips[3].changedInside = 0;
    if (reason === 'semantic') checks.semantics = ['collar_high'];
    if (reason === 'misaligned') checks.misaligned = ['eye_R_closed'];
    if (reason === 'duplicate') checks.structure = ['body_inner'];
    await generate('new design');
    assert.equal(s.error, '');
    assert.equal(w.activeVersion, 1);
    assert.equal(w.nextVersion, 2);
    assert.equal(s.svgPending.review.decision, 'pending');
    assert.equal(
      [...adapter.files.keys()].some((k) => k.includes('/v2')),
      false,
    );
    assert.deepEqual(staged, [1]);
    const resumed = open(await store.read(w.id), s.data);
    await resumed.reattach();
    assert.ok(resumed.svgPending);
    assert.equal(jobs.length, 2);
    await resumed.applySvg();
    assert.deepEqual(staged, [1, 2]);
    assert.equal(resumed.data.svgReview.decision, 'manual');
    await resumed.generateSvg('another change', [], '10');
    await resumed.discard();
    assert.ok(!resumed.workspace.activeOperation && !resumed.svgPending);
    assert.equal((await store.read(w.id)).activeVersion, 2);
    assert.deepEqual(staged, [1, 2]);
    assert.equal(jobs.length, 3);
  });
}

test('replacing a highlight uses current clip checks, including restore and manual acceptance', async () => {
  const { s, generate, adapter, inspection, jobs, staged, open, store, w } = scenario();
  const svg = s.production.svg;
  const replacement = Uint8Array.of(8, 9);
  const highlight = 'eye_R_highlight_main';
  const production = new Production(adapter, {
    decodePng: async () => ({ width: 1, height: 1, data: Uint8Array.of(1, 2, 3, 255) }),
  });
  s.production.replacePart = production.replacePart.bind(production);
  s.production.svg = async (...args) => {
    const result = await svg(...args);
    const { textures, data } = result.candidate;
    data.rig.parts.push({ ...data.rig.parts[0], id: highlight, src: './parts/' + highlight + '.png' });
    textures.set(highlight, Uint8Array.of(3));
    return result;
  };
  await generate();
  const original = s.data;
  inspection.clips[1].changedInside = 0;
  const receipt = await s.replace('part', highlight, replacement);
  assert.equal(receipt.status, 'pending', s.error);
  assert.deepEqual(s.svgPending.review.masks, [highlight]);
  assert.equal(w.activeVersion, 1);
  assert.deepEqual(staged, [1]);
  const resumed = open(await store.read(w.id), original);
  await resumed.reattach();
  assert.deepEqual(resumed.svgPending.candidate.textures.get(highlight), replacement);
  assert.equal((await resumed.applySvg()).status, 'committed');
  assert.equal(resumed.data.svgReview.decision, 'manual');
  assert.notEqual(original.assets[highlight], resumed.data.assets[highlight]);
  assert.equal(original.assets.body_inner, resumed.data.assets.body_inner);
  inspection.clips[1].changedInside = 32;
  const next = await resumed.replace('part', highlight, Uint8Array.of(5, 6));
  assert.equal(next.status, 'committed');
  assert.equal(resumed.data.svgReview.decision, 'automatic');
  assert.equal(jobs.length, 1);
});

test('an edit without a new reference uses the current rendered portrait', async () => {
  const { s, generate, jobs, adapter } = scenario();
  await generate();
  const first = s.data;
  await s.adjust({ action: 'move', partId: 'body_inner', dx: 4, dy: 0 });
  const current = s.data;
  assert.notEqual(current.avatar, first.avatar);
  assert.equal(current.svgSource, first.svgSource);
  assert.deepEqual(await adapter.readAsset(current.avatar), Uint8Array.of(24));
  await s.generateSvg('Use this pose', [], '10');
  assert.deepEqual(jobs[1].referenceArtifactIds, [current.avatar]);
});

test('missing clip proof or a wrong parent cannot produce a green candidate', () => {
  const { checks, inspection } = scenario();
  inspection.clips[0].mask = 'foreign';
  inspection.clips.pop();
  assert.deepEqual(assessSvg(checks, inspection, 100).masks, ['eye_R_iris', 'mouth_tongue']);
});

for (const when of ['before-receipt', 'running']) {
  test(
    'reopen ' + when + ' recovers the original reservation and finishes without resubmission',
    async () => {
      const { s, store, w, open, adapter, generate, jobs, lookups, staged } = scenario();
      const submit = adapter.submitImage,
        wait = adapter.waitForImage;
      if (when === 'before-receipt')
        adapter.submitImage = async (req) => {
          await submit(req);
          throw Error('lost receipt');
        };
      else
        adapter.waitForImage = async () => {
          throw Error('page closed');
        };
      await generate();
      const saved = await store.read(w.id);
      assert.equal(saved.activeOperation.failure.retry, 'observe');
      // Snapshot immediately before the interruption was delivered to the old page.
      delete saved.activeOperation.failure;
      await store.save(saved);
      adapter.waitForImage = wait;
      await open(saved).reattach();
      assert.deepEqual(lookups, when === 'running' ? [] : [jobs[0].clientSubmissionId]);
      assert.deepEqual(staged, [1]);
      assert.equal(jobs.length, 1);
      assert.equal(s.data, null);
    },
  );
}

test('cancel preserves the old head and stop outcome, never restarts on restore', async () => {
  const { s, store, w, open, adapter, generate, jobs, staged } = scenario();
  await generate();
  adapter.waitForImage = async (id, signal) => {
    s.stop();
    signal.throwIfAborted();
  };
  await generate('blue');
  const saved = await store.read(w.id);
  assert.ok(saved.activeOperation.stopped);
  assert.equal(saved.activeOperation.steps[0].stopOutcome, 'confirmed');
  await open(saved, s.data).reattach();
  assert.equal(jobs.length, 2);
  assert.deepEqual(staged, [1]);
  assert.equal(saved.activeVersion, 1);
});

test('slot changes and PNG-only artists do not dispatch a new format', async () => {
  const { s, generate, selection, jobs } = scenario();
  selection.revision = '11';
  await generate();
  assert.match(s.error, /changed/);
  selection.supportsSvg = false;
  selection.revision = '10';
  await generate();
  assert.match(s.error, /SVG/);
  assert.equal(jobs.length, 0);
});

test('missing author and terminal transport failures retain all inputs until explicit retry', async () => {
  const { s, store, w, open, adapter, generate, jobs } = scenario();
  const submit = adapter.submitImage;
  adapter.submitImage = async () => {
    throw issue('AI_MEDIA_OPTION_UNSUPPORTED', 'configure_svg_author');
  };
  await generate('keep expression');
  const saved = await store.read(w.id);
  const op = saved.activeOperation;
  assert.equal(op.failure.actionHint, 'configure_svg_author');
  assert.equal(op.failure.retry, 'submit');
  assert.equal(op.instruction, 'keep expression');
  assert.deepEqual(await adapter.readAsset(op.images[0]), source);
  const session = open(saved);
  adapter.submitImage = submit;
  await session.reattach();
  assert.equal(jobs.length, 0);
  const wait = adapter.waitForImage;
  adapter.waitForImage = async () => {
    throw Object.assign(issue('AI_PROVIDER_UNAVAILABLE'), { status: 'failed' });
  };
  await session.resume('10');
  assert.equal(jobs.length, 1);
  assert.equal(saved.activeOperation.failure.retry, 'submit');
  adapter.waitForImage = wait;
  await session.resume('10');
  assert.equal(jobs.length, 2);
  assert.equal(session.data.version, 1);
  assert.equal(session.error, '');
});

test('local color edit has no model call, survives review, and rolls back only the selected texture', async () => {
  const { s, w, adapter, inspection, jobs, store, open, staged } = scenario();
  const prepare = s.production.svg;
  s.production.svg = async (...args) => {
    const result = await prepare(...args);
    const { data, textures } = result.candidate;
    data.rig.parts.push({ ...data.rig.parts[0], id: 'nose', src: './parts/nose.png' });
    textures.set('nose', Uint8Array.of(91));
    return result;
  };
  s.production.io = {
    decodePng: async () => ({ width: 1, height: 1, data: Uint8ClampedArray.of(128, 128, 128, 200) }),
    encodePng: async raster => Uint8Array.from(raster.data),
  };
  await s.importArtwork(source);
  const original = s.data;
  const edit = { ...defaultRetouch('body_inner', 1), color: '#de8211', strength: 80 };
  inspection.clips[0].changedOutside = 1;
  assert.equal((await s.adjust(edit)).status, 'pending');
  assert.deepEqual([...s.svgPending.candidate.textures.keys()], ['body_inner']);
  assert.equal(w.activeVersion, 1);
  const restored = open(await store.read(w.id), original);
  await restored.reattach();
  assert.deepEqual(restored.svgPending.candidate.textures, s.svgPending.candidate.textures);
  await restored.applySvg();
  const next = restored.data;
  assert.equal(next.svgSource, original.svgSource);
  assert.equal(next.assets.nose, original.assets.nose);
  assert.notEqual(next.assets.body_inner, original.assets.body_inner);
  assert.deepEqual(next.rig, { ...original.rig, version: 'v2' });
  assert.deepEqual(await adapter.readAsset(original.assets.body_inner), source);
  assert.equal((await adapter.readAsset(next.assets.body_inner))[3], 200);
  assert.notEqual((await restored.adjust(edit)).status, 'committed');
  await restored.rollback(1);
  assert.deepEqual(restored.data.assets, original.assets);
  assert.deepEqual(staged, [1, 2, 1]);
  assert.equal(jobs.length, 0);
});

test('five-point and part pivots reuse textures, five-version pruning preserves the live SVG', async () => {
  const { s, w, adapter, generate, jobs } = scenario();
  await generate();
  const source = s.data.svgSource,
    asset = s.data.assets.body_inner,
    anchors = anchorsOf(s.data.rig);
  anchors.neckPivot[0] += 4;
  await s.adjust({ action: 'anchors', anchors });
  assert.equal(s.error, '');
  assert.equal(s.data.rig.parts[0].pivot[0], 316);
  for (let i = 0; i < 4; i++)
    await s.adjust({ action: 'pivot', partId: 'body_inner', pivot: [318 + i, 315] });
  assert.deepEqual(w.keptVersions, [2, 3, 4, 5, 6]);
  assert.equal(jobs.length, 1);
  assert.ok(adapter.files.has(source) && adapter.files.has(asset));
  assert.equal(s.data.assets.body_inner, asset);
});

test('pre-dispatch SDK option rejection keeps the generic action hint and only retries on demand', async () => {
  const { adapter, generate, w, store, open, jobs } = scenario();
  const send = adapter.submitImage;
  const hint = 'inspect_reason_code_and_retry_with_corrected_request';
  adapter.submitImage = async () => {
    throw issue('ai-media-option-unsupported', hint);
  };
  await generate('short sleeves');
  const saved = await store.read(w.id);
  assert.deepEqual(saved.activeOperation.failure, {
    message: 'A failure',
    reasonCode: 'ai-media-option-unsupported',
    actionHint: hint,
    retry: 'submit',
  });
  adapter.submitImage = send;
  const session = open(saved);
  await session.reattach();
  assert.equal(jobs.length, 0);
  await session.resume('10');
  assert.equal(jobs.length, 1);
  assert.equal(session.data.version, 1);
});

test('a temporarily absent lookup receipt is observed again with the original ID', async () => {
  const { s, generate, adapter, jobs, store, open, w, staged } = scenario();
  const submit = adapter.submitImage;
  adapter.submitImage = async (request) => {
    await submit(request);
    throw Error('connection closed during submission');
  };
  await generate();
  assert.equal(s.error, '');
  const lookup = adapter.lookupSubmission;
  adapter.lookupSubmission = async () => {
    throw issue('ai-media-job-not-found');
  };
  const restored = open(await store.read(w.id));
  await restored.reattach();
  assert.equal(restored.workspace.activeOperation.failure.retry, 'observe');
  assert.equal(jobs.length, 1);
  adapter.lookupSubmission = lookup;
  await restored.resume('10');
  assert.deepEqual(staged, [1]);
  assert.equal(jobs.length, 1);
});

test('a local SVG adjustment with no visible stencil pixels is reviewed, with no upload or new job', async () => {
  const { s, store, w, inspection, generate, jobs, staged, open } = scenario();
  await generate();
  const first = s.data;
  inspection.clips[0].changedInside = 0;
  await s.adjust({ action: 'move', partId: 'body_inner', dx: 3, dy: 0 });
  assert.equal(s.svgPending.review.decision, 'pending');
  assert.deepEqual(s.svgPending.review.masks, ['eye_R_iris']);
  assert.equal(w.activeVersion, 1);
  const restored = open(await store.read(w.id), first);
  await restored.reattach();
  assert.equal(restored.svgPending.review.decision, 'pending');
  await restored.discard();
  assert.equal(restored.workspace.activeVersion, 1);
  await restored.adjust({ action: 'move', partId: 'body_inner', dx: 3, dy: 0 });
  await restored.applySvg();
  assert.deepEqual(staged, [1, 2]);
  assert.equal(restored.data.svgReview.decision, 'manual');
  assert.deepEqual(restored.data.assets, first.assets);
  assert.equal(restored.data.svgSource, first.svgSource);
  assert.equal(jobs.length, 1);
});

test('refresh after SVG adoption reuses the exact local asset even if the Runtime artifact expires', async () => {
  const { adapter, generate, jobs, open, store, w, adopted, staged } = scenario();
  const write = adapter.writeJson;
  let interrupt = true;
  adapter.writeJson = async (p, v) => {
    if (interrupt && v.activeOperation?.steps?.[0]?.path) throw Error('interrupted after adopt');
    return write(p, v);
  };
  await generate();
  assert.equal(adopted.length, 1);
  const saved = await store.read(w.id);
  assert.equal(saved.activeOperation.steps[0].jobId, 'job-1');
  assert.equal(saved.activeOperation.steps[0].path, undefined);
  interrupt = false;
  adapter.waitForImage = async () => {
    throw Error('expired');
  };
  const restored = open(saved);
  await restored.reattach();
  assert.deepEqual(staged, [1]);
  assert.equal(adopted.length, 1);
  assert.equal(jobs.length, 1);
  assert.equal(restored.data.svgSource, adopted[0]);
});

test('all seven distinct poses must be measured before automatic staging', () => {
  const { checks, inspection } = scenario();
  inspection.seams.poses[2] = inspection.seams.poses[3];
  const review = assessSvg(checks, inspection, 90);
  assert.equal(review.decision, 'pending');
  assert.ok(review.unmeasured.includes('poses'));
});
