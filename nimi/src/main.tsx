import { createRoot } from 'react-dom/client';
import { getLocalIntegrationProvider } from '@nimiplatform/sdk/app';
import { ReviewProvider } from './forge/reviewProvider';
import { waitForNimiShell, type NimiAppScope } from '@nimiplatform/app-shell';
import { clearLocalCharacterPacks, clearRemoteCharacterPacks } from '../../src/characters/registry';
import { configureNimiSpeech } from '../../src/engine/speech';
import { StudioPreferencesContext } from '../../src/studioPreferences';
import { openStudioPreferences } from './studioPreferences';
import { I18nProvider } from '../../src/i18n/translations';
import { NimiModelPillSlot } from './NimiModelPillSlot';
import { SpeechModelControl } from '../../src/components/SpeechPanel';
import { WorkspaceManager } from './forge/workspaceManager';
import './workshop.css';
import { createStudioAdapter } from './nimiAdapter';
import { Studio } from './create/CreateSidebar';

const root = createRoot(document.getElementById('root')!);

let lifetime = new AbortController();
let active: NimiAppScope | null | undefined;
let view: string | null | undefined;
let current: WorkspaceManager | undefined;
function show(scope: NimiAppScope | null, viewKey: string | null) {
  if (active === scope && view === viewKey) return;
  const retained = !!viewKey && viewKey === view;
  view = viewKey;
  active = scope;
  configureNimiSpeech(null);
  // A retained Web view owns the canvas and unsent work. Only its old
  // connection has ended. New operations must wait for a fresh adapter.
  if (retained && !scope) return;
  lifetime.abort();
  lifetime = new AbortController();
  const { signal } = lifetime;
  if (!retained) {
    current = undefined;
    root.render(null);
    clearRemoteCharacterPacks();
    clearLocalCharacterPacks();
  }
  const adapter = scope ? createStudioAdapter(scope) : null;
  configureNimiSpeech(adapter?.synthesizeSpeech ?? null);
  const report = (error: unknown) => {
    if (signal.aborted || scope?.signal.aborted) return;
    feedback.textContent = error instanceof Error ? error.message : String(error);
  };
  feedback.textContent = '';
  void openStudioPreferences(adapter, signal, report)
    .then(async (preferences) => {
      if (signal.aborted || scope?.signal.aborted) return;
      const provider = scope && shell.bootstrap.carrier === 'managed-web'
        ? getLocalIntegrationProvider(scope.client) : null;
      const review = provider && adapter && scope
        ? new ReviewProvider(provider, scope.client.storage, adapter, AbortSignal.any([signal, scope.signal]),
            async (...args) => (await import('./forge/poseReview')).reviewPoses(...args))
        : undefined;
      if (review) void review.cleanExpired().catch(report);
      const manager = adapter ? new WorkspaceManager(adapter, review) : null;
      await manager?.restore(report, current);
      if (signal.aborted || scope?.signal.aborted) return;
      current = manager ?? undefined;
      const canConfigureModels = !scope || Boolean(scope.features.modelSettings);
      root.render(
        <StudioPreferencesContext.Provider value={preferences} key={viewKey ?? 'guest'}>
          <I18nProvider>
            <SpeechModelControl.Provider
              value={adapter && canConfigureModels ? <NimiModelPillSlot slot="speech" /> : null}
            >
              <Studio manager={manager} canConfigureModels={canConfigureModels} />
            </SpeechModelControl.Provider>
          </I18nProvider>
        </StudioPreferencesContext.Provider>,
      );
    })
    .catch(report);
}

const feedback = document.createElement('div');
feedback.setAttribute('role', 'alert');
document.getElementById('root')!.before(feedback);

show(null, null);
const shell = await waitForNimiShell();
shell.addEventListener('nimi:scope-change', ({ detail }) => show(detail.scope, detail.viewKey));
shell.addEventListener('nimi:revoked', () => show(null, null));
show(shell.scope, shell.snapshot.webView?.viewKey ?? shell.scope?.viewKey ?? null);
