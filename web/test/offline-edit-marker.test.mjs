import assert from "node:assert/strict";
import test from "node:test";
import "fake-indexeddb/auto";
import { clearDocument, IndexeddbPersistence, storeState } from "y-indexeddb";
import * as Y from "yjs";
import {
  hasPendingOfflineEdits,
  setPendingOfflineEdits,
} from "../app/offlineEditMarker.mjs";

test("pending offline-edit marker survives reopening persistence", async () => {
  const databaseName = `syncspace-test-${Date.now()}-${Math.random()}`;
  const originalDocument = new Y.Doc();
  const originalPersistence = new IndexeddbPersistence(databaseName, originalDocument);

  try {
    await originalPersistence.whenSynced;
    originalDocument.getText("content").insert(0, "Offline draft");
    await storeState(originalPersistence, true);
    await setPendingOfflineEdits(originalPersistence, true);
    await originalPersistence.destroy();
    originalDocument.destroy();

    // A reload creates a new Y.Doc and persistence object backed by the same IndexedDB.
    const reloadedDocument = new Y.Doc();
    const reloadedPersistence = new IndexeddbPersistence(databaseName, reloadedDocument);
    try {
      await reloadedPersistence.whenSynced;
      assert.equal(reloadedDocument.getText("content").toString(), "Offline draft");
      assert.equal(await hasPendingOfflineEdits(reloadedPersistence), true);

      await setPendingOfflineEdits(reloadedPersistence, false);
      assert.equal(await hasPendingOfflineEdits(reloadedPersistence), false);
    } finally {
      await reloadedPersistence.destroy();
      reloadedDocument.destroy();
    }
  } finally {
    await clearDocument(databaseName);
  }
});
