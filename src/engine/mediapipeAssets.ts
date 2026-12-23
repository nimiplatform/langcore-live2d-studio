const MEDIAPIPE_WASM_RELATIVE = 'mediapipe/wasm';
const MEDIAPIPE_MODEL_RELATIVE = 'mediapipe/face_landmarker.task';

function readBaseUrl(): string {
  try {
    const base = import.meta.env.BASE_URL;
    if (typeof base === 'string' && base.length > 0) return base;
  } catch {
    // Plain Node execution (e.g. node --test) has no Vite import.meta.env.
  }
  return './';
}

export function resolveMediaPipeAssetPaths(
  baseUrl: string = readBaseUrl(),
  wasmRelativePath: string = MEDIAPIPE_WASM_RELATIVE,
): { wasmBase: string; modelPath: string } {
  const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  const cleanWasm = wasmRelativePath.replace(/^\/+|\/+$/gu, '');
  const cleanModel = MEDIAPIPE_MODEL_RELATIVE.replace(/^\/+/u, '');
  return {
    wasmBase: `${normalizedBase}${cleanWasm}`,
    modelPath: `${normalizedBase}${cleanModel}`,
  };
}
