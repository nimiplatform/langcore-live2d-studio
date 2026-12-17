import test from 'node:test';
import assert from 'node:assert/strict';
import { DirectorSession } from '../src/forge/directorSession.ts';
import { Production } from '../src/forge/production.ts';
import { newWorkspace, WorkspaceStore } from '../src/forge/workspaceStore.ts';
import { memoryAdapter } from './storage.mjs';
import { fakePngBytes, readTag, makeRasterForTag, ANCHORS } from './sheets.mjs';

const png = (tag) => fakePngBytes(864, 1152, tag);
const plan = {
  framing: 'waist',
  characterSummary: 'Hazel',
  hairColorAndStyle: 'Brown',
  eyeColor: 'Brown',
  outfitSummary: 'Dress',
  hasStarryEyes: false,
  optionalLayers: [{ id: 'opt_cat_ears', visualDescription: 'fluffy' }],
};
const call = (name, args) => ({ type: 'tool-call', toolCall: { name, id: 'call_0', arguments: args } });
const carrier = { type: 'reasoning-continuity', carrier: { kind: 'opaque', version: 1, payload: [1, 2, 3] } };
const respond = (...items) => ({
  items,
  finishReason: items.some((i) => i.type === 'tool-call') ? 'tool-calls' : 'stop',
  traceId: 'trace',
});
const makeTurn = () => respond(carrier, call('update_plan', plan));

function studio() {
  const a = memoryAdapter(),
    w = newWorkspace('Hazel'),
    store = new WorkspaceStore(a);
  const jobs = [],
    turns = [],
    responses = [],
    staged = [],
    failures = new Set();
  let directorRevision = '5',
    active = 0;
  const host = {
    stage: async (v) => staged.push(v),
    preview: async () => png('preview'),
    inspect: async () => ({ preview: png('preview'), seams: { poses: [] } }),
  };
  const io = {
    decodePng: async (bytes) => makeRasterForTag(readTag(bytes)),
    encodePng: async () => png('encoded'),
    locateLandmarks: async () => ({ anchors: ANCHORS }),
    normalizeCanvas: (r) => r,
  };
  const open = (workspace = w, data = null) =>
    new DirectorSession(store, workspace, data, host, new Production(a, io));
  const session = open();
  Object.assign(a, {
    getImageSelection: async () => ({ revision: '4', role: 'reference', modelSummary: 'artist' }),
    getDirectorSelection: async () => ({
      available: true,
      selection: { revision: directorRevision, modelSummary: 'director' },
    }),
    uploadReference: async (p) => 'art-' + p.split('/').pop(),
    streamDirectorTurn: async (input) => {
      turns.push(input);
      if (!input.tools.length) return respond({ type: 'text', text: 'Hair follows the head.' }, carrier);
      return responses.shift();
    },
    submitImage: async (request) => {
      const saved = await store.read(w.id);
      const step = saved.activeOperation.steps.find(
        (s) => s.submission?.clientSubmissionId === request.clientSubmissionId,
      );
      assert.ok(step, 'reservation before submit');
      assert.equal(++active, 1);
      jobs.push({ request, target: step.targetId });
      return String(jobs.length);
    },
    waitForImage: async (id) => {
      active--;
      const target = jobs[Number(id) - 1].target;
      if (failures.delete(target)) throw Error('failed');
      return target;
    },
    getJobStatus: async () => 'failed',
    adoptArtifact: async (id, path) => a.writeAsset(path, png(id), false),
    cancel: async () => 'unconfirmed',
  });
  return {
    a,
    w,
    store,
    open,
    session,
    turns,
    responses,
    jobs,
    staged,
    failures,
    host,
    switchModel: () => (directorRevision = '7'),
  };
}

test('planning denies generation, expired plan does nothing, approved serial build + isolated review + targeted edit + rollback', async () => {
  const h = studio(),
    { session: s, responses: r, turns, jobs, w } = h;
  r.push(makeTurn(), makeTurn());
  await s.send('portrait', [png('source')]);
  assert.equal(s.phase, 'AWAITING_CONFIRM', s.error);
  await s.send('revise it');
  assert.deepEqual(
    turns[0].tools.map((t) => t.name),
    ['get_character_state', 'update_plan'],
  );
  await s.confirm(1);
  assert.match(s.error, /latest/);
  assert.equal(jobs.length, 0);
  await Promise.all([s.confirm(2), s.confirm(2)]);
  assert.equal(s.error, '');
  assert.equal(jobs.length, 10);
  assert.equal(h.staged.length, 1);
  assert.equal(s.data.rig.parts.length, 38);
  assert.equal(s.data.diagnostics.alignment.face_base.status, 'uncertain');
  assert.equal(Object.keys(s.data.diagnostics.alignment).length, 9);
  assert.deepEqual(s.data.diagnostics.parts.face_base.bounds, s.data.rig.parts.find(p => p.id === 'face_base').bounds);
  assert.deepEqual(turns.at(-1).tools, []);
  assert.equal(turns.at(-1).messages.length, 1);
  assert.equal(turns.at(-1).messages[0].parts[1].type, 'artifact-ref');
  assert.ok(jobs.every((j) => j.request.prompt.includes('Canvas lock')));
  const before = s.data.assets;
  h.switchModel();
  r.push(
    respond(carrier, call('get_character_state', { partId: 'hair_bangs' })),
    respond(
      carrier,
      call('generate_layers', {
        targets: [
          {
            targetKind: 'sheet',
            targetId: 'hair_bangs',
            mode: 'generate',
            instruction: 'soften tips',
            references: [1, 2],
          },
        ],
      }),
    ),
  );
  await s.send('bangs', [png('source'), png('second')]);
  assert.equal(s.error, '');
  assert.equal(turns[3].selection.revision, '7');
  assert.ok(!JSON.stringify(turns[3].messages.slice(0, -1)).includes('opaque'));
  const replay = turns[4].messages.at(-1).turnItems;
  assert.deepEqual(replay[0].output, carrier);
  assert.equal(replay[1].output.toolCall.id, replay[2].toolResult.toolCallId);
  assert.equal(jobs.length, 11);
  assert.equal(jobs.at(-1).request.referenceArtifactIds.length, 3);
  assert.deepEqual(
    Object.keys(before).filter((k) => before[k] !== s.data.assets[k]),
    ['hair_bangs'],
  );
  r.push(respond(call('adjust_rig', { action: 'move', partId: 'hair_bangs', dx: 4, dy: 3 })));
  await s.send('move');
  assert.equal(w.activeVersion, 3, s.error);
  await s.rollback(2);
  assert.equal(w.activeVersion, 2);
  await s.replace('part', 'hair_bangs', png('hair_bangs'));
  assert.equal(w.activeVersion, 4, s.error);
  assert.equal(jobs.length, 11);
  assert.ok(!JSON.stringify(await h.store.chat(w.id)).includes('opaque'));
});

test('a failed index after commit cannot undo the edit or leave the next edit on stale data', async () => {
  const { session, a, w, store } = studio();
  await session.quick([png('source')]);
  const x = v => v.rig.parts.find(p => p.id === 'hair_bangs').bounds.x;
  const initial = x(session.data);
  const write = a.writeJson;
  a.writeJson = async (path, value) => {
    if (path === 'workspaces/index.json') throw Error('index unavailable');
    return write(path, value);
  };
  const move = dx => session.adjust({ action: 'move', partId: 'hair_bangs', dx, dy: 0 });
  const second = await move(1);
  assert.equal(second.status, 'committed');
  assert.match(second.error, /index unavailable/);
  assert.equal((await store.read(w.id)).activeVersion, 2);
  assert.equal(x(session.data), initial + 1);
  a.writeJson = write;
  assert.equal((await move(2)).status, 'committed');
  assert.equal(x(await store.version(w.id, 3)), initial + 3);
});

test('local edits stay offline, stale ABA writes fail and redisplay never edits a second time', async () => {
  const { session, a, w, store, open, host, jobs, turns } = studio();
  await session.quick([png('source')]);
  const initial = session.data;
  const edit = { action: 'move', partId: 'hair_bangs', dx: 1, dy: 0 };
  const uploads = [];
  a.uploadReference = async (p) => {
    uploads.push(p);
    return p;
  };
  const second = await session.adjust(edit);
  assert.equal(second.status, 'committed');
  assert.deepEqual(
    [second.version, second.display, second.preview, second.comment],
    [2, 'shown', 'saved', undefined],
  );
  const stale = open(await store.read(w.id), session.data);
  await session.rollback(1);
  await session.rollback(2);
  assert.ok(w.revision > second.revision);
  assert.equal((await stale.adjust(edit)).status, 'conflict');
  await assert.rejects(store.save(stale.workspace), /Character changed/);
  assert.equal((await store.read(w.id)).nextVersion, 3);
  const stage = host.stage;
  host.stage = async () => {
    throw Error('display interrupted');
  };
  const third = await session.adjust(edit);
  assert.equal(third.status, 'committed');
  assert.equal(third.display, 'failed');
  assert.equal(third.version, 3);
  assert.equal(session.displayFailed, 3);
  const committed = await store.version(w.id, 3);
  const x = (v) => v.rig.parts.find((p) => p.id === 'hair_bangs').bounds.x;
  assert.equal(x(committed), x(initial) + 2);
  assert.deepEqual(committed.assets, initial.assets);
  host.stage = stage;
  const retry = await session.redisplay();
  assert.equal(retry.status, 'displayed');
  assert.equal(retry.revision, third.revision);
  assert.equal(w.nextVersion, 4);
  assert.equal(session.displayFailed, undefined);
  assert.deepEqual(session.data, committed);
  await session.replace('part', 'hair_bangs', png('hair_bangs'));
  assert.equal(w.activeVersion, 4);
  assert.deepEqual([uploads.length, turns.length, jobs.length], [0, 0, 9]);
});

test('unauthorized calls and incomplete tool turns cannot reach paid work', async () => {
  const { session: s, responses, jobs } = studio();
  responses.push(respond(call('generate_layers', {})), { ...makeTurn(), finishReason: 'length' });
  await s.send('do it now', [png('source')]);
  assert.match(s.error, /unavailable/);
  await s.send('again');
  assert.match(s.error, /Incomplete/);
  assert.equal(jobs.length, 0);
});

test('no director: nine core images, failed layer only is resumed, 36 parts, no review calls', async () => {
  const { session: s, failures, jobs, turns, w } = studio();
  failures.add('face_base');
  await s.quick([png('source')]);
  assert.equal(w.activeVersion, 0);
  assert.equal(w.activeOperation.steps.filter((t) => t.path).length, 8);
  await s.resume();
  assert.equal(s.data.rig.parts.length, 36, s.error);
  assert.equal(jobs.length, 10);
  assert.equal(jobs.at(-1).target, 'face_base');
  assert.equal(turns.length, 0);
});

test('the current failure shows rejected artwork without publishing it or resubmitting completed layers', async () => {
  const { session: s, a, store, w, jobs, failures } = studio();
  const adopt = a.adoptArtifact;
  a.adoptArtifact = (id, path) => adopt(id === 'expr_alt' ? 'face_base' : id, path);
  failures.add('arms');
  await s.quick([png('source')]);
  const partial = (await store.chat(w.id)).at(-1);
  assert.deepEqual(partial.failed, ['arms', 'expr_alt']);
  assert.equal(w.activeOperation.steps.find(s => s.targetId === 'expr_alt').alignment.status, 'rejected');
  assert.equal(partial.images.length, 1);
  assert.equal(readTag(await a.readAsset(partial.images[0])), 'face_base');
  assert.equal(w.activeVersion, 0);
  await s.resume();
  const notices = (await store.chat(w.id)).filter((m) => m.notice === 'partial');
  assert.equal(notices.length, 1);
  assert.deepEqual(notices[0].failed, ['expr_alt']);
  a.adoptArtifact = adopt;
  await s.resume();
  assert.deepEqual(jobs.slice(9).map((job) => job.target), ['arms', 'expr_alt', 'expr_alt']);
  assert.equal(w.activeVersion, 1, s.error);
  assert.ok(!s.chat.some((m) => m.notice === 'partial'));
});

test('optional failure still stages the core, observation error does not roll it back', async () => {
  const { session: s, failures, responses, w, a, jobs, turns } = studio();
  failures.add('opt_cat_ears');
  responses.push(makeTurn());
  await s.send('start', [png('source')]);
  const stream = a.streamDirectorTurn;
  a.streamDirectorTurn = async () => {
    throw Error('review failed');
  };
  await s.confirm(1);
  assert.equal(s.data.rig.parts.length, 36);
  assert.equal(w.activeVersion, 1);
  assert.deepEqual(w.lastRun.failed, ['opt_cat_ears']);
  assert.equal(s.chat.at(-1).notice, 'reviewFailed');
  const count = jobs.length;
  a.streamDirectorTurn = stream;
  await s.review(1);
  assert.equal(s.error, '');
  assert.equal(turns.at(-1).tools.length, 0);
  assert.equal(turns.at(-1).messages.length, 1);
  assert.equal(w.activeVersion, 1);
  assert.equal(jobs.length, count);
});

test('stop cancels only the in-flight job and preserves previous layers', async () => {
  const { session: s, a, w, jobs } = studio();
  const wait = a.waitForImage;
  let stopped;
  a.waitForImage = async (id, signal) => {
    if (id === '2') {
      s.stop();
      signal.throwIfAborted();
    }
    return wait(id, signal);
  };
  a.cancel = async (id) => {
    stopped = id;
    return 'unconfirmed';
  };
  await s.quick([png('source')]);
  assert.equal(stopped, '2');
  assert.equal(jobs.length, 2);
  assert.ok(w.activeOperation.steps[0].path);
  assert.equal(w.activeOperation.steps[1].stopOutcome, 'unconfirmed');
});

test('refresh before receipt uses UUID, observes only and never submits a new image', async () => {
  const { session: s, open, a, w, store, jobs } = studio();
  const submit = a.submitImage;
  a.submitImage = async (request) => {
    await submit(request);
    throw Error('connection lost');
  };
  await s.quick([png('source')]);
  const saved = await store.read(w.id);
  a.lookupSubmission = async (id) => {
    assert.equal(id, jobs[0].request.clientSubmissionId);
    return '1';
  };
  await open(saved).reattach();
  assert.ok(saved.activeOperation.steps[0].path);
  assert.equal(jobs.length, 1);
  assert.equal(saved.activeVersion, 0);
});

test('revocation blocks late tool output and all further writes', async () => {
  const { session: s, a, w, store } = studio();
  a.streamDirectorTurn = async () => {
    a.account.abort();
    return makeTurn();
  };
  await s.send('portrait', [png('source')]);
  assert.equal((await store.read(w.id)).plan, undefined);
  assert.equal((await store.chat(w.id)).length, 1);
});

test('manual recut uses edited mouth landmark, preserves unrelated sources and costs no new images', async () => {
  const { session: s, jobs, w } = studio();
  await s.quick([png('source')]);
  const before = s.data;
  const mouthCenter = [ANCHORS.mouthCenter[0] + 2, ANCHORS.mouthCenter[1] + 3];
  await s.adjust({ action: 'recut', anchors: { ...ANCHORS, mouthCenter } });
  assert.equal(s.error, '');
  assert.equal(w.activeVersion, 2);
  assert.equal(jobs.length, 9);
  assert.deepEqual(s.data.rig.mouthCenter, mouthCenter);
  assert.deepEqual(s.data.rig.parts.find((p) => p.id === 'mouth_closed').pivot, mouthCenter);
  assert.equal(s.data.assets.hair_bangs, before.assets.hair_bangs);
  assert.equal(s.data.assets.back_hair, before.assets.back_hair);
});

test('multiple edit calls do not bypass the per-turn limit or submit work before validation', async () => {
  const { session: s, jobs, responses, w } = studio();
  await s.quick([png('source')]);
  const layer = call('generate_layers', {
    targets: [{ targetKind: 'part', targetId: 'hair_bangs', mode: 'generate', instruction: 'refine' }],
  });
  const copy = structuredClone(layer);
  copy.toolCall.id = 'call_1';
  responses.push(respond(layer, copy));
  await s.send('refine');
  assert.match(s.error, /one edit batch/);
  assert.equal(w.activeVersion, 1);
  assert.equal(jobs.length, 9);
});

test('candidate QA happens before version reservation, asset writes and stage changes', async () => {
  const { session, w, store, a, host, staged, turns, jobs } = studio();
  await session.quick([png('source')]);
  const previous = session.data;
  const files = structuredClone(a.files);
  const next = w.nextVersion;
  const counts = [turns.length, jobs.length, staged.length];
  for (const mode of ['render failure', 'gap', 'unmeasurable']) {
    host.inspect = async candidate => {
      assert.equal(candidate.data.rig.parts.find(p => p.id === 'face_base').bounds.x,
        previous.rig.parts.find(p => p.id === 'face_base').bounds.x + 5);
      assert.equal(w.nextVersion, next);
      if (mode === 'render failure') throw Error(mode);
      return { preview: png('never stored'), seams: {
        poses: [{ pose: 'TURN_LEFT', pairs: [{ pair: ['face_base', 'body_inner'], status: mode }] }],
      } };
    };
    await session.adjust({ action: 'move', partId: 'face_base', dx: 5, dy: 0 });
    assert.match(session.error, /render failure|layers meet/);
    if (mode === 'render failure') assert.equal(session.lastInspection, undefined);
    else assert.equal(session.lastInspection.seams.poses[0].pairs[0].status, mode);
    assert.equal(session.data, previous);
    assert.equal(w.nextVersion, next);
    assert.equal((await store.read(w.id)).activeVersion, 1);
    assert.deepEqual(a.files, files);
    assert.deepEqual([turns.length, jobs.length, staged.length], counts);
  }
});

test('a failed local texture candidate leaves the previous head, last run and immutable files intact', async () => {
  const { session, w, store, a, host, jobs, turns } = studio();
  await session.quick([png('source')]);
  const previous = structuredClone(session.data);
  const previousRun = structuredClone(w.lastRun);
  const protectedFiles = () => [...a.files.keys()].filter(k => /\/(parts|versions|qa)\//.test(k));
  const paths = protectedFiles();
  host.inspect = async ({ data, textures }) => {
    assert.equal(data.assets.hair_bangs, previous.assets.hair_bangs);
    assert.deepEqual([...textures.keys()], ['hair_bangs']);
    throw Error('candidate texture failed to load');
  };
  await session.replace('part', 'hair_bangs', png('hair_bangs'));
  assert.match(session.error, /texture failed/);
  assert.deepEqual(session.data, previous);
  assert.deepEqual(w.lastRun, previousRun);
  assert.deepEqual(protectedFiles(), paths);
  const stored = await store.read(w.id);
  assert.deepEqual([stored.activeVersion, stored.nextVersion], [1, 2]);
  assert.deepEqual([jobs.length, turns.length], [9, 0]);
});
