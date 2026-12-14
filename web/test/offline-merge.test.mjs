import assert from "node:assert/strict";
import test from "node:test";
import * as Y from "yjs";

test("offline edits from two clients converge after reconnecting", () => {
  const initial = new Y.Doc();
  initial.getText("content").insert(0, "Shared notes");
  const initialState = Y.encodeStateAsUpdate(initial);

  const firstClient = new Y.Doc();
  const secondClient = new Y.Doc();
  Y.applyUpdate(firstClient, initialState);
  Y.applyUpdate(secondClient, initialState);

  // Both clients edit independently while disconnected.
  firstClient.getText("content").insert(12, " from Alice");
  secondClient.getText("content").insert(12, " from Bob");

  const firstOfflineUpdate = Y.encodeStateAsUpdate(firstClient);
  const secondOfflineUpdate = Y.encodeStateAsUpdate(secondClient);

  // On reconnect, each client receives the other's update.
  Y.applyUpdate(firstClient, secondOfflineUpdate);
  Y.applyUpdate(secondClient, firstOfflineUpdate);

  assert.equal(
    firstClient.getText("content").toString(),
    secondClient.getText("content").toString(),
  );
  assert.match(firstClient.getText("content").toString(), /from Alice/);
  assert.match(firstClient.getText("content").toString(), /from Bob/);

  // Re-delivering an update is safe and does not duplicate its content.
  Y.applyUpdate(firstClient, secondOfflineUpdate);
  assert.equal(
    firstClient.getText("content").toString(),
    secondClient.getText("content").toString(),
  );

  initial.destroy();
  firstClient.destroy();
  secondClient.destroy();
});
