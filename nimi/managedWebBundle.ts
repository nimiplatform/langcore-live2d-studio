import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

export const EXCLUDED_COLLECTIONS = new Set(['ai-girls']);

/**
 * Studio calls FilesetResolver.forVisionTasks('./mediapipe/wasm') with the default
 * module flag (false), and Nimi Desktop/Web runtimes support WebAssembly SIMD.
 * Drop the unused ES-module and pre-SIMD fallback binaries from the managed-web bundle.
 */
export const UNUSED_MEDIAPIPE_WASM_FILES = [
  'vision_wasm_module_internal.js',
  'vision_wasm_module_internal.wasm',
  'vision_wasm_nosimd_internal.js',
  'vision_wasm_nosimd_internal.wasm',
] as const;

export const REQUIRED_MEDIAPIPE_WASM_FILES = [
  'vision_wasm_internal.js',
  'vision_wasm_internal.wasm',
] as const;

export interface ExcludedBundlePack {
  readonly slug: string;
  readonly id: string;
  readonly collection: string;
  readonly assetRelDir: string;
}

export function collectExcludedBundlePacks(charactersRootDir: string): ExcludedBundlePack[] {
  const excluded: ExcludedBundlePack[] = [];
  for (const entry of readdirSync(charactersRootDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const packPath = path.join(charactersRootDir, entry.name, 'pack.json');
    if (!existsSync(packPath)) continue;
    const raw = JSON.parse(readFileSync(packPath, 'utf8')) as {
      id?: unknown;
      collection?: unknown;
      assetBase?: unknown;
    };
    if (typeof raw.collection !== 'string' || !EXCLUDED_COLLECTIONS.has(raw.collection)) continue;
    if (typeof raw.id !== 'string' || raw.id.length === 0) {
      throw new Error(`Invalid pack id in ${packPath}`);
    }
    if (typeof raw.assetBase !== 'string' || !/^\.\/characters\/[a-z0-9][a-z0-9-]*$/u.test(raw.assetBase)) {
      throw new Error(`Unexpected assetBase "${String(raw.assetBase)}" in ${packPath}`);
    }
    excluded.push({
      slug: entry.name,
      id: raw.id,
      collection: raw.collection,
      assetRelDir: raw.assetBase.slice(2),
    });
  }
  return excluded.sort((a, b) => a.slug.localeCompare(b.slug));
}

export function rewriteRegistryPackGlob(code: string, excluded: readonly ExcludedBundlePack[]): string {
  if (excluded.length === 0) return code;
  const target = "import.meta.glob('./*/pack.json',";
  if (!code.includes(target)) {
    throw new Error('Expected import.meta.glob(\'./*/pack.json\', ...) in src/characters/registry.ts');
  }
  const patterns = ['./*/pack.json', ...excluded.map((pack) => `!./${pack.slug}/pack.json`)];
  return code.replace(target, `import.meta.glob(${JSON.stringify(patterns)},`);
}

export function pruneManagedWebOutput(outDir: string, excluded: readonly ExcludedBundlePack[]): void {
  const resolvedOutDir = path.resolve(outDir);
  const charactersDir = path.resolve(resolvedOutDir, 'characters');
  for (const pack of excluded) {
    const targetDir = path.resolve(resolvedOutDir, pack.assetRelDir);
    if (!targetDir.startsWith(charactersDir + path.sep)) {
      throw new Error(`Refusing to prune path outside characters/: ${targetDir}`);
    }
    rmSync(targetDir, { recursive: true, force: true });
  }

  const wasmDir = path.resolve(resolvedOutDir, 'mediapipe', 'wasm');
  for (const file of UNUSED_MEDIAPIPE_WASM_FILES) {
    rmSync(path.join(wasmDir, file), { force: true });
  }
  for (const required of REQUIRED_MEDIAPIPE_WASM_FILES) {
    const requiredPath = path.join(wasmDir, required);
    if (!existsSync(requiredPath)) {
      throw new Error(`Missing required MediaPipe SIMD asset after pruning: ${requiredPath}`);
    }
  }
}

export function nimiManagedWebBundlePlugin(repoRootDir: string): Plugin {
  const charactersDir = path.resolve(repoRootDir, 'src', 'characters');
  const registryPath = path.resolve(charactersDir, 'registry.ts').replace(/\\/g, '/');
  let excludedPacks: ExcludedBundlePack[] = [];
  let resolvedOutDir = '';

  return {
    name: 'nimi-managed-web-bundle',
    enforce: 'pre',
    configResolved(config) {
      excludedPacks = collectExcludedBundlePacks(charactersDir);
      resolvedOutDir = path.resolve(config.root, config.build.outDir);
    },
    transform(code, id) {
      const normalized = id.split('?', 1)[0].replace(/\\/g, '/');
      if (normalized !== registryPath) return null;
      return { code: rewriteRegistryPackGlob(code, excludedPacks), map: null };
    },
    writeBundle(writeOptions) {
      const targetOutDir = writeOptions.dir ?? resolvedOutDir;
      if (!targetOutDir) return;
      pruneManagedWebOutput(targetOutDir, excludedPacks);
    },
    closeBundle() {
      if (!resolvedOutDir) return;
      pruneManagedWebOutput(resolvedOutDir, excludedPacks);
    },
  };
}
