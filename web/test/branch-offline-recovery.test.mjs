import assert from "node:assert/strict";
import test from "node:test";
import {
  isUnsyncedLocalEdit,
  shouldRecoverOnAuthFailure,
  shouldRecoverOnReadOnly,
} from "../app/branchOfflineRecovery.mjs";

test("sync traffic from the provider or persistence is not a local offline edit", () => {
  assert.equal(
    isUnsyncedLocalEdit({ fromProvider: true, fromPersistence: false, connected: false, scope: null }),
    false,
  );
  assert.equal(
    isUnsyncedLocalEdit({ fromProvider: false, fromPersistence: true, connected: false, scope: null }),
    false,
  );
});

test("a local edit while connected and writable is not unsynced", () => {
  assert.equal(
    isUnsyncedLocalEdit({ fromProvider: false, fromPersistence: false, connected: true, scope: "writable" }),
    false,
  );
});

test("a local edit while disconnected or read-only is unsynced", () => {
  assert.equal(
    isUnsyncedLocalEdit({ fromProvider: false, fromPersistence: false, connected: false, scope: null }),
    true,
  );
  assert.equal(
    isUnsyncedLocalEdit({ fromProvider: false, fromPersistence: false, connected: true, scope: "readonly" }),
    true,
  );
});

test("a local edit while the browser is offline counts even if socket status lags", () => {
  assert.equal(
    isUnsyncedLocalEdit({
      fromProvider: false,
      fromPersistence: false,
      connected: true,
      browserOnline: false,
      scope: "writable",
    }),
    true,
  );
  // Provider traffic is still excluded when the browser is offline.
  assert.equal(
    isUnsyncedLocalEdit({
      fromProvider: true,
      fromPersistence: false,
      connected: true,
      browserOnline: false,
      scope: "writable",
    }),
    false,
  );
});

test("recovery triggers only on a read-only reconnect that has unsynced edits", () => {
  assert.equal(shouldRecoverOnReadOnly("readonly", true), true);
  assert.equal(shouldRecoverOnReadOnly("readonly", false), false);
  // Role restored before reconnect: writable again, edits sync normally.
  assert.equal(shouldRecoverOnReadOnly("writable", true), false);
});

test("recovery triggers on a refused reconnect that has unsynced edits", () => {
  assert.equal(shouldRecoverOnAuthFailure(true), true);
  assert.equal(shouldRecoverOnAuthFailure(false), false);
});
