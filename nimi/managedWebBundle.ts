import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

export const EXCLUDED_COLLECTIONS = new Set(['ai-girls']);

/**
 * Studio calls FilesetResolver.forVisionTasks(...) with the default module flag (false),
 * and Nimi Desktop/Web runtimes support WebAssembly SIMD. Drop the unused ES-module
 * and pre-SIMD fallback binaries, and in Hosted Web release builds relocate the SIMD
 * runtime files under `_releases/<version>/mediapipe/wasm/` so no executable JS/WASM
 * assets sit outside the reviewed release directory.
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

export interface PruneManagedWebOutputOptions {
  readonly mediapipeReleaseDir?: string | null;
}

export function extractHostedWebReleaseDir(assetsDir: string | undefined): string | null {
  if (typeof assetsDir !== 'string') return null;
  const normalized = assetsDir.replace(/\\/g, '/').replace(/^\/+|\/+$/gu, '');
  const match = /^(_releases\/[^/]+)(?:\/|$)/u.exec(normalized);
  return match ? match[1] : null;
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

export function rewriteMediaPipeWasmRelative(code: string, releaseDir: string | null): string {
  if (!releaseDir) return code;
  const target = "const MEDIAPIPE_WASM_RELATIVE = 'mediapipe/wasm';";
  if (!code.includes(target)) {
    throw new Error('Expected MEDIAPIPE_WASM_RELATIVE constant in src/engine/mediapipeAssets.ts');
  }
  return code.replace(
    target,
    `const MEDIAPIPE_WASM_RELATIVE = ${JSON.stringify(`${releaseDir}/mediapipe/wasm`)};`,
  );
}

export function pruneManagedWebOutput(
  outDir: string,
  excluded: readonly ExcludedBundlePack[],
  options: PruneManagedWebOutputOptions = {},
): void {
  const resolvedOutDir = path.resolve(outDir);
  const charactersDir = path.resolve(resolvedOutDir, 'characters');
  for (const pack of excluded) {
    const targetDir = path.resolve(resolvedOutDir, pack.assetRelDir);
    if (!targetDir.startsWith(charactersDir + path.sep)) {
      throw new Error(`Refusing to prune path outside characters/: ${targetDir}`);
    }
    rmSync(targetDir, { recursive: true, force: true });
  }

  const sourceWasmDir = path.resolve(resolvedOutDir, 'mediapipe', 'wasm');
  const releaseDir = options.mediapipeReleaseDir ?? null;

  if (releaseDir) {
    if (!/^_releases\/[^/\\]+$/u.test(releaseDir)) {
      throw new Error(`Invalid mediapipeReleaseDir: ${releaseDir}`);
    }
    const targetWasmDir = path.resolve(resolvedOutDir, releaseDir, 'mediapipe', 'wasm');
    if (!targetWasmDir.startsWith(resolvedOutDir + path.sep)) {
      throw new Error(`Refusing to emit MediaPipe WASM outside output dir: ${targetWasmDir}`);
    }
    if (existsSync(sourceWasmDir)) {
      mkdirSync(targetWasmDir, { recursive: true });
      for (const required of REQUIRED_MEDIAPIPE_WASM_FILES) {
        const srcPath = path.join(sourceWasmDir, required);
        if (!existsSync(srcPath)) {
          throw new Error(`Missing required MediaPipe SIMD asset before relocating: ${srcPath}`);
        }
        copyFileSync(srcPath, path.join(targetWasmDir, required));
      }
      rmSync(sourceWasmDir, { recursive: true, force: true });
    }
    if (existsSync(sourceWasmDir)) {
      throw new Error(`Unversioned MediaPipe WASM directory still exists: ${sourceWasmDir}`);
    }
    for (const required of REQUIRED_MEDIAPIPE_WASM_FILES) {
      const requiredPath = path.join(targetWasmDir, required);
      if (!existsSync(requiredPath)) {
        throw new Error(`Missing required MediaPipe SIMD asset in release dir: ${requiredPath}`);
      }
    }
    return;
  }

  for (const file of UNUSED_MEDIAPIPE_WASM_FILES) {
    rmSync(path.join(sourceWasmDir, file), { force: true });
  }
  for (const required of REQUIRED_MEDIAPIPE_WASM_FILES) {
    const requiredPath = path.join(sourceWasmDir, required);
    if (!existsSync(requiredPath)) {
      throw new Error(`Missing required MediaPipe SIMD asset after pruning: ${requiredPath}`);
    }
  }
}

export function nimiManagedWebBundlePlugin(repoRootDir: string): Plugin {
  const charactersDir = path.resolve(repoRootDir, 'src', 'characters');
  const registryPath = path.resolve(charactersDir, 'registry.ts').replace(/\\/g, '/');
  const mediapipeAssetsPath = path.resolve(repoRootDir, 'src', 'engine', 'mediapipeAssets.ts').replace(/\\/g, '/');
  let excludedPacks: ExcludedBundlePack[] = [];
  let resolvedOutDir = '';
  let hostedWebReleaseDir: string | null = null;

  return {
    name: 'nimi-managed-web-bundle',
    enforce: 'pre',
    configResolved(config) {
      excludedPacks = collectExcludedBundlePacks(charactersDir);
      resolvedOutDir = path.resolve(config.root, config.build.outDir);
      hostedWebReleaseDir = extractHostedWebReleaseDir(config.build.assetsDir);
    },
    transform(code, id) {
      const normalized = id.split('?', 1)[0].replace(/\\/g, '/');
      if (normalized === registryPath) {
        return { code: rewriteRegistryPackGlob(code, excludedPacks), map: null };
      }
      if (normalized === mediapipeAssetsPath && hostedWebReleaseDir) {
        return { code: rewriteMediaPipeWasmRelative(code, hostedWebReleaseDir), map: null };
      }
      return null;
    },
    writeBundle(writeOptions) {
      const targetOutDir = writeOptions.dir ?? resolvedOutDir;
      if (!targetOutDir) return;
      pruneManagedWebOutput(targetOutDir, excludedPacks, { mediapipeReleaseDir: hostedWebReleaseDir });
    },
    closeBundle() {
      if (!resolvedOutDir) return;
      pruneManagedWebOutput(resolvedOutDir, excludedPacks, { mediapipeReleaseDir: hostedWebReleaseDir });
    },
  };
}
