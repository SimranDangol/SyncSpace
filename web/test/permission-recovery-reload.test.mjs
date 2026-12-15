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
    const savedText = await savePrivateRecoveryCopy(sharedDocument, userId, "demoted", "syncspace-demo");
    assert.equal(savedText, "unsynced draft after reload");
    const pendingCopy = await readPrivateRecoveryCopy(userId, "syncspace-demo");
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
    await clearSharedLocalDocument("syncspace-demo");
    await markPrivateRecoveryComplete(userId, "syncspace-demo");
    const completedCopy = await readPrivateRecoveryCopy(userId, "syncspace-demo");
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

test("recovery is per-document and a second refused reconnect keeps the copy intact", async () => {
  const userId = `recovery-test-${Date.now()}-${Math.random()}`;
  const documentName = `recovery-doc-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const privateDatabaseName = `syncspace:private-copy:${userId}:${documentName}`;
  let sharedDocument;
  let sharedPersistence;
  let demoDocument;
  let demoPersistence;

  try {
    // Shared local state for the document under recovery, plus unrelated
    // local state for the default demo document that must not be touched.
    sharedDocument = makeDocumentWithText("refused draft in a custom document");
    sharedPersistence = new IndexeddbPersistence(documentName, sharedDocument);
    await sharedPersistence.whenSynced;
    await storeState(sharedPersistence, true);
    await sharedPersistence.destroy();
    sharedPersistence = null;
    sharedDocument.destroy();
    sharedDocument = null;

    demoDocument = makeDocumentWithText("unrelated demo text");
    demoPersistence = new IndexeddbPersistence("syncspace-demo", demoDocument);
    await demoPersistence.whenSynced;
    await storeState(demoPersistence, true);
    await demoPersistence.destroy();
    demoPersistence = null;
    demoDocument.destroy();
    demoDocument = null;

    // Reload, then the refused reconnect saves the private copy.
    sharedDocument = new Y.Doc();
    sharedPersistence = new IndexeddbPersistence(documentName, sharedDocument);
    await sharedPersistence.whenSynced;
    const savedText = await savePrivateRecoveryCopy(sharedDocument, userId, "demoted", documentName);
    assert.equal(savedText, "refused draft in a custom document");

    // A second refused reconnect in a row re-saves the same local document;
    // the copy stays correct instead of corrupting or duplicating content.
    const savedAgain = await savePrivateRecoveryCopy(sharedDocument, userId, "demoted", documentName);
    assert.equal(savedAgain, "refused draft in a custom document");
    const pendingCopy = await readPrivateRecoveryCopy(userId, documentName);
    assert.deepEqual(pendingCopy, {
      status: "pending",
      outcome: "demoted",
      text: "refused draft in a custom document",
    });
    // No copy exists for the default demo document under this user.
    assert.equal(await readPrivateRecoveryCopy(userId, "syncspace-demo"), null);

    // Finishing recovery clears only this document's shared local state.
    await sharedPersistence.destroy();
    sharedPersistence = null;
    sharedDocument.destroy();
    sharedDocument = null;
    await clearSharedLocalDocument(documentName);
    await markPrivateRecoveryComplete(userId, documentName);

    sharedDocument = new Y.Doc();
    sharedPersistence = new IndexeddbPersistence(documentName, sharedDocument);
    await sharedPersistence.whenSynced;
    assert.equal(sharedDocument.getXmlFragment("default").length, 0);

    demoDocument = new Y.Doc();
    demoPersistence = new IndexeddbPersistence("syncspace-demo", demoDocument);
    await demoPersistence.whenSynced;
    assert.equal(demoDocument.getXmlFragment("default").toString().includes("unrelated demo text"), true);
  } finally {
    await sharedPersistence?.destroy();
    sharedDocument?.destroy();
    await demoPersistence?.destroy();
    demoDocument?.destroy();
    await clearDocument(documentName);
    await clearDocument("syncspace-demo");
    await clearDocument(privateDatabaseName);
  }
});
