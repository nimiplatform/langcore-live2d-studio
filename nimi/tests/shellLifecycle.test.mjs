import assert from 'node:assert/strict';
import test from 'node:test';
import {
  INITIAL_SHELL_VIEW_STATE,
  initialSessionInput,
  isDesktopCarrier,
  planScopeTransition,
  shouldClearRevocationOnStateChange,
} from '../src/shellLifecycle.ts';

function fakeScope(viewKey) {
  return {
    client: {},
    features: { modelSettings: true },
    signal: new AbortController().signal,
    viewKey,
  };
}

test('isDesktopCarrier permits managed-web and native carriers and blocks web/mobile/unknown', () => {
  assert.equal(isDesktopCarrier('managed-web'), true);
  assert.equal(isDesktopCarrier('native'), true);
  assert.equal(isDesktopCarrier('hosted-web'), false);
  assert.equal(isDesktopCarrier('mobile'), false);
  assert.equal(isDesktopCarrier('unknown'), false);
  assert.equal(isDesktopCarrier(undefined), false);
});

test('transient disconnect retains workspace and same-view reconnect preserves it, while manual-disconnect and signed-out clear private data', () => {
  const scopeA1 = fakeScope('view-a');
  const scopeA2 = fakeScope('view-a');

  const init = planScopeTransition(INITIAL_SHELL_VIEW_STATE, {
    scope: null,
    viewKey: null,
    retained: false,
    reason: 'initial',
  });
  assert.equal(init.kind, 'remount');
  assert.equal(init.clearPrivateData, false);
  assert.equal(init.preserveWorkspace, false);

  const dupInit = planScopeTransition(init.next, {
    scope: null,
    viewKey: null,
    retained: false,
    reason: 'initial',
  });
  assert.equal(dupInit.kind, 'noop');

  const connected = planScopeTransition(init.next, {
    scope: scopeA1,
    viewKey: 'view-a',
    retained: false,
    reason: 'connected',
  });
  assert.equal(connected.kind, 'remount');
  assert.equal(connected.preserveWorkspace, false);
  assert.equal(connected.next.viewKey, 'view-a');

  const offline = planScopeTransition(connected.next, {
    scope: null,
    viewKey: 'view-a',
    retained: true,
    reason: 'transient-disconnect',
  });
  assert.equal(offline.kind, 'retain-offline');
  assert.equal(offline.next.scope, null);
  assert.equal(offline.next.viewKey, 'view-a');

  const reconnected = planScopeTransition(offline.next, {
    scope: scopeA2,
    viewKey: 'view-a',
    retained: true,
    reason: 'connected',
  });
  assert.equal(reconnected.kind, 'remount');
  assert.equal(reconnected.preserveWorkspace, true);
  assert.equal(reconnected.clearPrivateData, false);

  // Even from an already-offline retained view, manual-disconnect (retained: false) must clear private state!
  const manualFromOffline = planScopeTransition(offline.next, {
    scope: null,
    viewKey: 'view-a',
    retained: false,
    reason: 'manual-disconnect',
  });
  assert.equal(manualFromOffline.kind, 'remount');
  assert.equal(manualFromOffline.preserveWorkspace, false);
  assert.equal(manualFromOffline.clearPrivateData, true);
  assert.equal(manualFromOffline.next.viewKey, null);

  // Signed-out from offline retained view also clears private state cleanly.
  const signedOutFromOffline = planScopeTransition(offline.next, {
    scope: null,
    viewKey: null,
    retained: false,
    reason: 'signed-out',
  });
  assert.equal(signedOutFromOffline.kind, 'remount');
  assert.equal(signedOutFromOffline.clearPrivateData, true);
  assert.equal(signedOutFromOffline.next.viewKey, null);
});

test('revoked clears private data, deduplicates paired scope-change, and explicit signed-out clears revocation state', () => {
  const scopeA = fakeScope('view-a');
  const connected = planScopeTransition(INITIAL_SHELL_VIEW_STATE, {
    scope: scopeA,
    viewKey: 'view-a',
    retained: false,
    reason: 'connected',
  });

  const revoked = planScopeTransition(connected.next, {
    scope: null,
    viewKey: null,
    retained: false,
    reason: 'revoked',
  });
  assert.equal(revoked.kind, 'remount');
  assert.equal(revoked.clearPrivateData, true);
  assert.equal(revoked.next.revoked, true);
  assert.equal(revoked.next.viewKey, null);

  const dupRevoked = planScopeTransition(revoked.next, {
    scope: null,
    viewKey: null,
    retained: false,
    reason: 'revoked',
  });
  assert.equal(dupRevoked.kind, 'noop');

  assert.equal(
    shouldClearRevocationOnStateChange(revoked.next, {
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected', reason: 'signed-out' },
      revoked: false,
    }),
    true,
  );
  assert.equal(
    shouldClearRevocationOnStateChange(revoked.next, {
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected' },
      revoked: false,
    }),
    false,
  );

  const cleared = planScopeTransition(revoked.next, {
    scope: null,
    viewKey: null,
    retained: false,
    reason: 'signed-out',
  });
  assert.equal(cleared.kind, 'clear-revocation');
  assert.equal(cleared.next.revoked, false);
  assert.equal(cleared.next.viewKey, null);
});

test('cross-account viewKey change never preserves the previous account workspace', () => {
  const scopeA = fakeScope('account-a');
  const scopeB = fakeScope('account-b');
  const mountedA = planScopeTransition(INITIAL_SHELL_VIEW_STATE, {
    scope: scopeA,
    viewKey: 'account-a',
    retained: false,
    reason: 'connected',
  });
  const switchedB = planScopeTransition(mountedA.next, {
    scope: scopeB,
    viewKey: 'account-b',
    retained: true,
    reason: 'connected',
  });
  assert.equal(switchedB.kind, 'remount');
  assert.equal(switchedB.preserveWorkspace, false);
  assert.equal(switchedB.clearPrivateData, true);
  assert.equal(switchedB.next.viewKey, 'account-b');
});

test('late mounting respects revocation and uses the admitted view on desktop and Web', () => {
  const late = planScopeTransition(INITIAL_SHELL_VIEW_STATE, initialSessionInput({ revoked: true, view: null }));
  assert.equal(late.next.revoked, true);
  assert.equal(late.next.scope, null);
  const guest = initialSessionInput({ revoked: false, view: null });
  assert.equal(guest.reason, 'initial');
  const scope = fakeScope('connection-2');
  for (const key of ['connection-2', 'web-1-1']) {
    const next = initialSessionInput({ revoked: false, view: { viewKey: key, scope } });
    assert.equal(next.viewKey, key);
    assert.equal(next.scope, scope);
  }
});
