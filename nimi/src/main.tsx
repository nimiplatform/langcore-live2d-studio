import { createRoot } from 'react-dom/client';
import { getLocalIntegrationProvider } from '@nimiplatform/sdk/app';
import { ReviewProvider } from './forge/reviewProvider';
import {
  isNimiConnectionRequiredResult,
  requireNimiRuntime,
  waitForNimiShell,
  type NimiShellElement,
} from '@nimiplatform/app-shell';
import { clearLocalCharacterPacks, clearRemoteCharacterPacks } from '../../src/characters/registry';
import { configureNimiSpeech, getSpeechEngine } from '../../src/engine/speech';
import { StudioPreferencesContext } from '../../src/studioPreferences';
import { openStudioPreferences } from './studioPreferences';
import { I18nProvider } from '../../src/i18n/translations';
import { NimiModelPillSlot } from './NimiModelPillSlot';
import { SpeechModelControl } from '../../src/components/SpeechPanel';
import { WorkspaceManager } from './forge/workspaceManager';
import './workshop.css';
import { createStudioAdapter } from './nimiAdapter';
import { Studio } from './create/CreateSidebar';
import {
  INITIAL_SHELL_VIEW_STATE,
  initialSessionInput,
  isDesktopCarrier,
  planScopeTransition,
  shouldClearRevocationOnStateChange,
  type ScopeTransitionInput,
  type ShellViewState,
} from './shellLifecycle';

const root = createRoot(document.getElementById('root')!);

let lifetime = new AbortController();
let viewState: ShellViewState = INITIAL_SHELL_VIEW_STATE;
let current: WorkspaceManager | undefined;
let shellRef: NimiShellElement | null = null;

function applyTransition(input: ScopeTransitionInput) {
  const action = planScopeTransition(viewState, input);
  viewState = action.next;
  if (action.kind === 'noop') return;
  if (action.kind === 'clear-revocation') {
    feedback.textContent = '';
    return;
  }
  configureNimiSpeech(null);
  // A retained Web view owns the canvas and unsent work across transient disconnects.
  // Its old connection has ended; new operations wait for a fresh adapter on reconnect.
  if (action.kind === 'retain-offline') return;

  lifetime.abort();
  lifetime = new AbortController();
  const { signal } = lifetime;
  if (action.clearPrivateData || !action.preserveWorkspace) {
    current = undefined;
    root.render(null);
    clearRemoteCharacterPacks();
    clearLocalCharacterPacks();
    if (action.clearPrivateData) {
      getSpeechEngine().draft = '';
    }
  }
  const { scope, viewKey } = action.next;
  const adapter = scope ? createStudioAdapter(scope) : null;
  configureNimiSpeech(
    adapter
      ? async (text, runSignal) => {
          const ready = await requireNimiRuntime({
            feature: 'Character voice',
            action: 'ai',
            slotId: 'speech',
            signal: runSignal,
          });
          if (!ready.ok) {
            if (isNimiConnectionRequiredResult(ready) && ready.prompted) return null;
            throw new Error('Choose a ready speech model in Nimi.');
          }
          return adapter.synthesizeSpeech(text, runSignal);
        }
      : null,
  );
  const report = (error: unknown) => {
    if (signal.aborted || scope?.signal.aborted) return;
    feedback.textContent = error instanceof Error ? error.message : String(error);
  };
  feedback.textContent = '';
  void openStudioPreferences(adapter, signal, report)
    .then(async (preferences) => {
      if (signal.aborted || scope?.signal.aborted) return;
      const provider =
        scope && isDesktopCarrier(shellRef?.bootstrap.carrier)
          ? getLocalIntegrationProvider(scope.client)
          : null;
      const review =
        provider && adapter && scope
          ? new ReviewProvider(
              provider,
              scope.client.storage,
              adapter,
              AbortSignal.any([signal, scope.signal]),
              async (...args) => (await import('./forge/poseReview')).reviewPoses(...args),
            )
          : undefined;
      if (review) void review.cleanExpired().catch(report);
      const manager = adapter ? new WorkspaceManager(adapter, review) : null;
      await manager?.restore(report, action.preserveWorkspace ? current : undefined);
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

applyTransition({ scope: null, viewKey: null, retained: false, reason: 'initial' });
void waitForNimiShell()
  .then((shell) => {
    shellRef = shell;
    shell.addEventListener('nimi:scope-change', ({ detail }) =>
      applyTransition({
        scope: detail.scope,
        viewKey: detail.viewKey,
        retained: detail.retained,
        reason: detail.reason,
      }),
    );
    shell.addEventListener('nimi:revoked', () =>
      applyTransition({ scope: null, viewKey: null, retained: false, reason: 'revoked' }),
    );
    shell.addEventListener('nimi:state-change', ({ detail }) => {
      if (detail.snapshot.revoked) {
        applyTransition(initialSessionInput(detail.snapshot));
      } else if (shouldClearRevocationOnStateChange(viewState, detail.snapshot)) {
        applyTransition({ scope: null, viewKey: null, retained: false, reason: 'signed-out' });
      }
    });
    applyTransition(initialSessionInput(shell.snapshot));
  })
  .catch(() => {
    // Guest preview stays usable even if `<nimi-shell>` never upgrades.
  });
