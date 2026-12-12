import assert from 'node:assert/strict';
export function memoryAdapter() {
  const account = new AbortController(),
    files = new Map();
  return {
    account,
    signal: account.signal,
    files,
    async readJson(p) {
      return structuredClone(files.get(p) ?? null);
    },
    async writeJson(p, v) {
      account.signal.throwIfAborted();
      files.set(p, JSON.parse(JSON.stringify(v)));
    },
    async removeJson(p) {
      files.delete(p);
    },
    async writeAsset(p, b, overwrite) {
      account.signal.throwIfAborted();
      assert.ok(overwrite || !files.has(p), 'immutable path collision: ' + p);
      files.set(p, b);
    },
    async readAsset(p) {
      assert.ok(files.has(p), 'missing ' + p);
      return files.get(p);
    },
    async removeAsset(p) {
      files.delete(p);
    },
    async listAssetPaths(prefix) {
      return [...files.keys()].filter((p) => p.startsWith(prefix));
    },
  };
}
