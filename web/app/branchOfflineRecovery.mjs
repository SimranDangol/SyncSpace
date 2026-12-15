/**
 * Pure trigger decisions for branch-editor offline permission recovery.
 * Kept free of React/DOM so the demoted-while-offline flow can be tested
 * automatically (see web/test/branch-offline-recovery.test.mjs and
 * server/tests/branchDemotion.test.ts).
 */

/**
 * A local edit counts as unsynced when it did not arrive from the provider
 * or from local persistence, and it happened while disconnected, while the
 * browser reports offline, or while the connection is read-only. The
 * browser-offline signal matters because the WebSocket status can lag
 * behind a network partition by seconds, while typing has already begun.
 */
export function isUnsyncedLocalEdit({
  fromProvider,
  fromPersistence,
  connected,
  browserOnline = true,
  scope,
}) {
  if (fromProvider || fromPersistence) return false;
  return !connected || !browserOnline || scope === "readonly";
}

/** Reconnect authenticated as read-only with unsynced edits -> save a copy. */
export function shouldRecoverOnReadOnly(scope, hasOfflineEdits) {
  return scope === "readonly" && hasOfflineEdits;
}

/** Reconnect refused outright with unsynced edits -> save a copy. */
export function shouldRecoverOnAuthFailure(hasOfflineEdits) {
  return hasOfflineEdits;
}
