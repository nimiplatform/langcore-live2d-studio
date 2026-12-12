import type { StudioPreferences } from '../../src/studioPreferences';
import type { NimiStudioAdapter } from './adapterTypes';

const durableKeys = [
  'live2d-studio-locale',
  'live2d-studio-worn-accessories',
  'live2d-studio-accessory-repo',
  'live2d-studio-bgm-consent',
  'live2d-studio-qq-support-seen',
  'live2d-studio-tour-done',
  'live2d-studio-stage-cast',
  'live2d-studio-brand-guide-dismissed',
  'live2d-studio-privacy-off-warn-dismissed',
];

type PreferenceStore = Pick<NimiStudioAdapter, 'readJson' | 'writeJson'>;

// Each durable choice has its own document. Desktop and Web can change different
// choices without either renderer overwriting the other renderer's snapshot.
export async function openStudioPreferences(
  store: PreferenceStore | null,
  signal: AbortSignal,
  onWriteError: (error: unknown) => void,
): Promise<StudioPreferences> {
  const values = new Map<string, string>();
  const path = (key: string) => 'studio/preferences/' + key + '.json';
  const pluginPrefix = 'langcore:plugin:';
  const pluginPath = path('plugin-settings');
  if (store) {
    const [plugins, ...saved] = await Promise.all([
      store.readJson(pluginPath),
      ...durableKeys.map((key) => store.readJson(path(key))),
    ]);
    signal.throwIfAborted();
    if (plugins !== null) {
      if (typeof plugins !== 'object' || Array.isArray(plugins)) throw new Error('Invalid widget settings.');
      for (const [key, value] of Object.entries(plugins)) {
        if (!key.startsWith(pluginPrefix) || typeof value !== 'string')
          throw new Error('Invalid widget preference.');
        values.set(key, value);
      }
    }
    saved.forEach((value, index) => {
      if (value !== null && typeof value !== 'string') throw new Error('Invalid saved studio preference.');
      if (value !== null) values.set(durableKeys[index], value);
    });
  }
  signal.throwIfAborted();
  let pending = Promise.resolve();
  function change(key: string, value: string | null) {
    signal.throwIfAborted();
    if ((values.get(key) ?? null) === value) return;
    if (value === null) values.delete(key);
    else values.set(key, value);
    const widget = key.startsWith(pluginPrefix);
    if (store && (widget || durableKeys.includes(key))) {
      pending = pending
        .then(async () => {
          signal.throwIfAborted();
          if (widget) {
            await store.writeJson(
              pluginPath,
              Object.fromEntries([...values].filter(([id]) => id.startsWith(pluginPrefix))),
            );
          } else {
            await store.writeJson(path(key), value);
          }
        })
        .catch((error) => {
          if (!signal.aborted) onWriteError(error);
        });
    }
  }
  signal.addEventListener('abort', () => values.clear(), { once: true });
  return {
    signal,
    get length() {
      return values.size;
    },
    key: (index) => [...values.keys()][index] ?? null,
    getItem: (key) => values.get(key) ?? null,
    setItem: change,
    removeItem: (key) => change(key, null),
  };
}
