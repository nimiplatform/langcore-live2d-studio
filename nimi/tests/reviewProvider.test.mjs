import assert from 'node:assert/strict';
import test from 'node:test';
import { ReviewProvider, reviewDescriptor } from '../src/forge/reviewProvider.ts';

const [review] = reviewDescriptor.operations.map((o) => o.name);
const targetRef = 'test-target';
const ref = 'review-cache/';
const zip = Uint8Array.of(80, 75, 1);
const bytes = Uint8Array.of(137, 80, 78, 71);
function fixture() {
  const files = new Map();
  const delivered = [];
  const replies = [];
  let wake;
  const events = [];
  const provider = {
    async registerProvider(v) {
      assert.equal(v.integrationId, reviewDescriptor.integrationId);
      assert.deepEqual(
        v.operations.map((op) => op.inputSchemaJson),
        reviewDescriptor.operations.map((op) => op.inputSchemaJson)
      );
      events.push('start');
      return { targetRef };
    },
    async unregisterProvider({ targetRef: t }) {
      assert.equal(t, targetRef);
      events.push('stop');
      wake?.({ calls: [], canceledCallIds: [] });
    },
    pollProvider() {
      return new Promise((resolve) => (wake = resolve));
    },
    async completeProvider(reply) {
      replies.push(reply);
      if (reply.callId === 'missing') throw Error('INTEGRATION_MEDIA_UNAVAILABLE');
      if (reply.callId === 'rejected') return { accepted: false };
      if (reply.output) delivered.push(files.get(reply.output.relativePath));
      for (const path of reply.receiveInputs?.destinations ?? []) files.set(path, zip);
      return { accepted: true };
    },
  };
  const service = new ReviewProvider(
    provider,
    {
      assets: {
        async write(r) {
          assert.equal(r.mediaType, 'image/png');
          files.set(r.relativePath, r.body);
          return { sha256: 'digest', sizeBytes: r.body.length };
        },
      },
    },
    {
      readAsset: async (path) => files.get(path),
      removeAsset: async (path) => files.delete(path),
      listAssetPaths: async () => [...files.keys()],
    },
    new AbortController().signal,
    async (materials) => {
      assert.deepEqual([...new Uint8Array(await materials[0].file.arrayBuffer())], [...zip]);
      return {
        result: { summary: 'done', findings: materials.map(({ inputRef }) => ({ inputRef })) },
        png: bytes,
      };
    }
  );
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  const start = async () => {
    service.start(true);
    await tick();
  };
  return {
    files,
    service,
    delivered,
    events,
    start,
    replies,
    poll: (calls) => wake({ calls, canceledCallIds: [] }),
    tick,
  };
}
function request(callId, count = 1) {
  return {
    callId,
    targetRef,
    consumerRef: 'consumer',
    operation: review,
    inputJson: '{}',
    inputAssets: Array.from({ length: count }, () => ({ mediaType: 'application/zip' })),
  };
}
test('one operation accepts ordered ZIPs before rendering and cleans its own files', async (t) => {
  const f = fixture();
  t.after(() => f.service.stop());
  await f.start();
  assert.equal(reviewDescriptor.operations.length, 1);
  f.poll([request('pair', 2)]);
  await f.tick();
  assert.equal(f.replies[0].receiveInputs.destinations.length, 2);
  assert.deepEqual(
    JSON.parse(f.replies[1].resultJson).findings.map((i) => i.inputRef),
    ['1', '2']
  );
  assert.equal(f.replies[1].callId, 'pair');
  assert.deepEqual(f.delivered, [bytes]);
  assert.equal(f.files.size, 0);
});
test('a rejected or uncertain input receipt cannot render, retry or block the next caller', async (t) => {
  const f = fixture();
  t.after(() => f.service.stop());
  await f.start();
  f.poll([request('missing'), request('rejected'), request('next')]);
  await f.tick();
  assert.deepEqual(
    f.replies.map((r) => r.callId),
    ['missing', 'rejected', 'next', 'next']
  );
  assert.deepEqual(f.delivered, [bytes]);
});
test('cleanup only removes expired private cache entries', async (t) => {
  const f = fixture();
  t.after(() => f.service.stop());
  const later = ref + (Date.now() + 30000) + '-later.zip';
  f.files.set(later, zip);
  f.files.set(ref + '1-stale.zip', zip);
  await f.service.cleanExpired();
  assert.deepEqual([...f.files.keys()], [later]);
});
