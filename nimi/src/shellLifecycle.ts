import type {
  NimiAppScope,
  NimiAppSessionSnapshot,
  NimiScopeChangeReason,
  NimiShellCarrier,
} from '@nimiplatform/app-shell';

export function isDesktopCarrier(carrier: NimiShellCarrier | undefined): boolean {
  return carrier === 'managed-web' || carrier === 'native';
}

export interface ShellViewState {
  readonly scope: NimiAppScope | null;
  readonly viewKey: string | null;
  readonly mounted: boolean;
  readonly revoked: boolean;
}

export interface ScopeTransitionInput {
  readonly scope: NimiAppScope | null;
  readonly viewKey: string | null;
  readonly retained: boolean;
  readonly reason: NimiScopeChangeReason | 'initial';
}

export type ScopeTransitionAction =
  | { readonly kind: 'noop'; readonly next: ShellViewState }
  | { readonly kind: 'clear-revocation'; readonly next: ShellViewState }
  | { readonly kind: 'retain-offline'; readonly next: ShellViewState }
  | {
      readonly kind: 'remount';
      readonly next: ShellViewState;
      readonly preserveWorkspace: boolean;
      readonly clearPrivateData: boolean;
    };

export const INITIAL_SHELL_VIEW_STATE: ShellViewState = Object.freeze({
  scope: null,
  viewKey: null,
  mounted: false,
  revoked: false,
});

export function planScopeTransition(
  prev: ShellViewState,
  input: ScopeTransitionInput,
): ScopeTransitionAction {
  if (input.reason === 'initial') {
    const normalizedViewKey = input.scope ? input.viewKey : null;
    if (!prev.mounted) {
      return {
        kind: 'remount',
        preserveWorkspace: false,
        clearPrivateData: false,
        next: {
          scope: input.scope,
          viewKey: normalizedViewKey,
          mounted: true,
          revoked: false,
        },
      };
    }
    if (prev.scope === input.scope && prev.viewKey === normalizedViewKey && !prev.revoked) {
      return { kind: 'noop', next: prev };
    }
  }

  if (input.reason === 'revoked') {
    if (prev.mounted && prev.revoked && prev.scope === null && prev.viewKey === null) {
      return { kind: 'noop', next: prev };
    }
    return {
      kind: 'remount',
      preserveWorkspace: false,
      clearPrivateData: true,
      next: { scope: null, viewKey: null, mounted: true, revoked: true },
    };
  }

  if (input.reason === 'signed-out') {
    if (prev.mounted && prev.scope === null && prev.viewKey === null) {
      if (prev.revoked) {
        return {
          kind: 'clear-revocation',
          next: { scope: null, viewKey: null, mounted: true, revoked: false },
        };
      }
      return { kind: 'noop', next: prev };
    }
    return {
      kind: 'remount',
      preserveWorkspace: false,
      clearPrivateData: true,
      next: { scope: null, viewKey: null, mounted: true, revoked: false },
    };
  }

  if (input.scope === null) {
    const canRetain =
      input.retained &&
      input.reason === 'transient-disconnect' &&
      !prev.revoked &&
      Boolean(input.viewKey) &&
      input.viewKey === prev.viewKey;
    if (canRetain) {
      if (prev.scope === null) return { kind: 'noop', next: prev };
      return {
        kind: 'retain-offline',
        next: { scope: null, viewKey: prev.viewKey, mounted: true, revoked: false },
      };
    }
    if (prev.mounted && prev.scope === null && prev.viewKey === null && !prev.revoked) {
      return { kind: 'noop', next: prev };
    }
    return {
      kind: 'remount',
      preserveWorkspace: false,
      clearPrivateData: true,
      next: { scope: null, viewKey: null, mounted: true, revoked: false },
    };
  }

  const nextViewKey = input.viewKey ?? input.scope.viewKey ?? null;
  if (prev.mounted && !prev.revoked && prev.scope === input.scope && prev.viewKey === nextViewKey) {
    return { kind: 'noop', next: prev };
  }
  const preserveWorkspace =
    input.retained && !prev.revoked && Boolean(nextViewKey) && nextViewKey === prev.viewKey;
  const clearPrivateData =
    !preserveWorkspace && (prev.scope !== null || prev.viewKey !== null || prev.revoked);
  return {
    kind: 'remount',
    preserveWorkspace,
    clearPrivateData,
    next: { scope: input.scope, viewKey: nextViewKey, mounted: true, revoked: false },
  };
}

export function initialSessionInput(snapshot: Pick<NimiAppSessionSnapshot, 'revoked' | 'view'>): ScopeTransitionInput {
  if (snapshot.revoked) {
    return { scope: null, viewKey: null, retained: false, reason: 'revoked' };
  }
  const { view } = snapshot;
  return {
    scope: view?.scope ?? null,
    viewKey: view?.viewKey ?? null,
    retained: view?.scope === null,
    reason: view?.scope ? 'connected' : 'initial',
  };
}

export function shouldClearRevocationOnStateChange(
  prev: ShellViewState,
  snapshot: Pick<NimiAppSessionSnapshot, 'identity' | 'runtime' | 'revoked'>,
): boolean {
  return (
    prev.revoked &&
    snapshot.identity.status === 'signed-out' &&
    !snapshot.revoked &&
    snapshot.runtime.status === 'disconnected' &&
    snapshot.runtime.reason === 'signed-out'
  );
}
