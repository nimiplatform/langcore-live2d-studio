import test from 'node:test';
import assert from 'node:assert/strict';
import { openTrackingCamera } from '../src/engine/openTrackingCamera.ts';

const timeout = () => new DOMException('Timeout starting video source', 'AbortError');

test('a successful first open needs one video-only device request and no permission query', async () => {
  const stream = {};
  let calls = 0;
  const devices = { getUserMedia: async constraints => {
    calls++;
    assert.equal(constraints.audio, false);
    assert.deepEqual(constraints.video.width, {ideal: 640});
    assert.deepEqual(constraints.video.height, {ideal: 480});
    return stream;
  }};
  const permission = { query: () => assert.fail('unexpected permission query') };
  assert.equal(await openTrackingCamera(devices, permission, () => true), stream);
  assert.equal(calls, 1);
});

test('a granted camera can recover once after Chromium times out releasing its preview', async () => {
  const requests = [], stream = {};
  const devices = { getUserMedia: async constraints => {
    requests.push(constraints);
    if (requests.length === 1) throw timeout();
    return stream;
  }};
  const permission = { query: async ({name}) => { assert.equal(name, 'camera'); return {state:'granted'}; } };
  assert.equal(await openTrackingCamera(devices, permission, () => true), stream);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1], requests[0]);
});

test('a second device failure is surfaced, with no further opens', async () => {
  const failure = new DOMException('Device in use', 'NotReadableError');
  let opens = 0;
  const devices = { getUserMedia: async () => { if (++opens === 1) throw timeout(); throw failure; } };
  await assert.rejects(openTrackingCamera(devices, {query:async()=>({state:'granted'})}, () => true), e => e === failure);
  assert.equal(opens, 2);
});

test('denials, unrelated aborts, absent grants and ended sessions never reopen capture', async () => {
  for (const [error, state, lifecycle] of [
    [new DOMException('Permission denied','NotAllowedError'), 'granted', 'current'],
    [new DOMException('Request was cancelled','AbortError'), 'granted', 'current'],
    [timeout(), 'prompt', 'current'], [timeout(), 'denied', 'current'], [timeout(), 'unavailable', 'current'],
    [timeout(), 'granted', 'already-ended'], [timeout(), 'granted', 'ends-during-query'],
  ]) {
    let opens = 0, active = lifecycle !== 'already-ended';
    const devices = {getUserMedia:async()=>{ opens++; throw error; }};
    const permission = {query:async()=>{
      if (lifecycle === 'ends-during-query') active = false;
      if (state === 'unavailable') throw new TypeError('Permission descriptor unavailable');
      return {state};
    }};
    await assert.rejects(openTrackingCamera(devices, permission, () => active), e => e === error);
    assert.equal(opens, 1);
  }
});
