import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  collectExcludedBundlePacks,
  extractHostedWebReleaseDir,
  pruneManagedWebOutput,
  REQUIRED_MEDIAPIPE_WASM_FILES,
  rewriteMediaPipeWasmRelative,
  rewriteRegistryPackGlob,
  UNUSED_MEDIAPIPE_WASM_FILES,
} from '../managedWebBundle.ts';
import { resolveMediaPipeAssetPaths } from '../../src/engine/mediapipeAssets.ts';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

test('collectExcludedBundlePacks selects only ai-girls collection packs and keeps capsules', () => {
  const excluded = collectExcludedBundlePacks(path.join(repoRoot, 'src', 'characters'));
  assert.ok(excluded.length > 0, 'expected ai-girls packs to be discovered');
  assert.ok(excluded.every((pack) => pack.collection === 'ai-girls'));
  assert.ok(excluded.every((pack) => pack.assetRelDir.startsWith('characters/')));
  assert.equal(excluded.some((pack) => pack.id === 'langcore' || pack.id === 'seria'), false);
});

test('rewriteRegistryPackGlob excludes discovered packs and rejects missing glob', () => {
  const sample = "const rawPackModules = import.meta.glob('./*/pack.json', { eager: true });";
  const rewritten = rewriteRegistryPackGlob(sample, [
    { slug: 'ai-claude', id: 'ai-claude', collection: 'ai-girls', assetRelDir: 'characters/ai-claude' },
  ]);
  assert.equal(
    rewritten,
    'const rawPackModules = import.meta.glob(["./*/pack.json","!./ai-claude/pack.json"], { eager: true });',
  );
  assert.throws(() => rewriteRegistryPackGlob('const x = 1;', [
    { slug: 'ai-claude', id: 'ai-claude', collection: 'ai-girls', assetRelDir: 'characters/ai-claude' },
  ]));
});

test('pruneManagedWebOutput removes excluded packs and unused MediaPipe WASM while preserving SIMD assets', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'nimi-managed-web-prune-'));
  try {
    mkdirSync(path.join(root, 'characters', 'ai-claude'), { recursive: true });
    mkdirSync(path.join(root, 'characters', 'seria'), { recursive: true });
    mkdirSync(path.join(root, 'mediapipe', 'wasm'), { recursive: true });
    writeFileSync(path.join(root, 'characters', 'ai-claude', 'rig.json'), '{}');
    writeFileSync(path.join(root, 'characters', 'seria', 'rig.json'), '{}');
    for (const file of [...UNUSED_MEDIAPIPE_WASM_FILES, ...REQUIRED_MEDIAPIPE_WASM_FILES]) {
      writeFileSync(path.join(root, 'mediapipe', 'wasm', file), 'x');
    }

    pruneManagedWebOutput(root, [
      { slug: 'ai-claude', id: 'ai-claude', collection: 'ai-girls', assetRelDir: 'characters/ai-claude' },
    ]);

    assert.equal(existsSync(path.join(root, 'characters', 'ai-claude')), false);
    assert.equal(existsSync(path.join(root, 'characters', 'seria', 'rig.json')), true);
    for (const file of UNUSED_MEDIAPIPE_WASM_FILES) {
      assert.equal(existsSync(path.join(root, 'mediapipe', 'wasm', file)), false);
    }
    for (const file of REQUIRED_MEDIAPIPE_WASM_FILES) {
      assert.equal(existsSync(path.join(root, 'mediapipe', 'wasm', file)), true);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('extractHostedWebReleaseDir and rewriteMediaPipeWasmRelative version Hosted Web MediaPipe assets', () => {
  assert.equal(extractHostedWebReleaseDir('_releases/1.0.1/assets'), '_releases/1.0.1');
  assert.equal(extractHostedWebReleaseDir('assets'), null);
  assert.equal(extractHostedWebReleaseDir(undefined), null);

  const source = "const MEDIAPIPE_WASM_RELATIVE = 'mediapipe/wasm';\nexport const ok = true;";
  assert.equal(rewriteMediaPipeWasmRelative(source, null), source);
  assert.equal(
    rewriteMediaPipeWasmRelative(source, '_releases/1.0.1'),
    'const MEDIAPIPE_WASM_RELATIVE = "_releases/1.0.1/mediapipe/wasm";\nexport const ok = true;',
  );
  assert.throws(() => rewriteMediaPipeWasmRelative('const other = 1;', '_releases/1.0.1'));

  assert.deepEqual(resolveMediaPipeAssetPaths('./', 'mediapipe/wasm'), {
    wasmBase: './mediapipe/wasm',
    modelPath: './mediapipe/face_landmarker.task',
  });
  assert.deepEqual(resolveMediaPipeAssetPaths('/', '_releases/1.0.1/mediapipe/wasm'), {
    wasmBase: '/_releases/1.0.1/mediapipe/wasm',
    modelPath: '/mediapipe/face_landmarker.task',
  });
});

test('pruneManagedWebOutput relocates MediaPipe WASM into _releases/<version>/ and is idempotent', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'nimi-hosted-web-relocate-'));
  try {
    mkdirSync(path.join(root, 'mediapipe', 'wasm'), { recursive: true });
    writeFileSync(path.join(root, 'mediapipe', 'face_landmarker.task'), 'model');
    for (const file of [...UNUSED_MEDIAPIPE_WASM_FILES, ...REQUIRED_MEDIAPIPE_WASM_FILES]) {
      writeFileSync(path.join(root, 'mediapipe', 'wasm', file), `data:${file}`);
    }

    const opts = { mediapipeReleaseDir: '_releases/1.0.1' };
    pruneManagedWebOutput(root, [], opts);
    // Calling a second time (closeBundle after writeBundle) must stay valid and idempotent.
    pruneManagedWebOutput(root, [], opts);

    assert.equal(existsSync(path.join(root, 'mediapipe', 'wasm')), false);
    assert.equal(existsSync(path.join(root, 'mediapipe', 'face_landmarker.task')), true);
    for (const file of REQUIRED_MEDIAPIPE_WASM_FILES) {
      assert.equal(existsSync(path.join(root, '_releases', '1.0.1', 'mediapipe', 'wasm', file)), true);
    }
    for (const file of UNUSED_MEDIAPIPE_WASM_FILES) {
      assert.equal(existsSync(path.join(root, '_releases', '1.0.1', 'mediapipe', 'wasm', file)), false);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
