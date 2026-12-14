import assert from "node:assert/strict";
import test from "node:test";
import "fake-indexeddb/auto";
import { clearDocument, IndexeddbPersistence, storeState } from "y-indexeddb";
import * as Y from "yjs";
import {
  clearSharedLocalDocument,
  markPrivateRecoveryComplete,
  readPrivateRecoveryCopy,
  savePrivateRecoveryCopy,
} from "../app/privateRecovery.ts";
import {
  hasPendingOfflineEdits,
  setPendingOfflineEdits,
} from "../app/offlineEditMarker.mjs";

function makeDocumentWithText(text) {
  const document = new Y.Doc();
  const paragraph = new Y.XmlElement("paragraph");
  const paragraphText = new Y.XmlText();
  paragraphText.insert(0, text);
  paragraph.insert(0, [paragraphText]);
  document.getXmlFragment("default").insert(0, [paragraph]);
  return document;
}

test("offline permission recovery survives reload before the shared cache is cleared", async () => {
  const userId = `recovery-test-${Date.now()}-${Math.random()}`;
  const privateDatabaseName = `syncspace:private-copy:${userId}:syncspace-demo`;
  let sharedDocument;
  let sharedPersistence;

  try {
    await clearDocument("syncspace-demo");

    sharedDocument = makeDocumentWithText("unsynced draft after reload");
    sharedPersistence = new IndexeddbPersistence("syncspace-demo", sharedDocument);
    await sharedPersistence.whenSynced;
    await setPendingOfflineEdits(sharedPersistence, true);
    await storeState(sharedPersistence, true);
    await sharedPersistence.destroy();
    sharedPersistence = null;
    sharedDocument.destroy();
    sharedDocument = null;

    // Simulate a page reload: the Y.Doc and persistence wrapper are recreated.
    sharedDocument = new Y.Doc();
    sharedPersistence = new IndexeddbPersistence("syncspace-demo", sharedDocument);
    await sharedPersistence.whenSynced;
    assert.equal(await hasPendingOfflineEdits(sharedPersistence), true);

    // A read-only reconnect saves and verifies a private copy before clearing local data.
    const savedText = await savePrivateRecoveryCopy(sharedDocument, userId, "demoted");
    assert.equal(savedText, "unsynced draft after reload");
    const pendingCopy = await readPrivateRecoveryCopy(userId);
    assert.deepEqual(pendingCopy, {
      status: "pending",
      outcome: "demoted",
      text: "unsynced draft after reload",
    });
    assert.notEqual(sharedDocument.getXmlFragment("default").length, 0);

    await sharedPersistence.destroy();
    sharedPersistence = null;
    sharedDocument.destroy();
    sharedDocument = null;

    // Simulate another reload after saving the copy but before finishing recovery.
    await clearSharedLocalDocument();
    await markPrivateRecoveryComplete(userId);
    const completedCopy = await readPrivateRecoveryCopy(userId);
    assert.equal(completedCopy?.status, "complete");
    assert.equal(completedCopy?.text, "unsynced draft after reload");

    sharedDocument = new Y.Doc();
    sharedPersistence = new IndexeddbPersistence("syncspace-demo", sharedDocument);
    await sharedPersistence.whenSynced;
    assert.equal(sharedDocument.getXmlFragment("default").length, 0);
    assert.equal(await hasPendingOfflineEdits(sharedPersistence), false);
  } finally {
    await sharedPersistence?.destroy();
    sharedDocument?.destroy();
    await clearDocument("syncspace-demo");
    await clearDocument(privateDatabaseName);
  }
});
