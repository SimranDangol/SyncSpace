import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { after, before, describe, test } from "node:test";
import {
  HocuspocusProvider,
  HocuspocusProviderWebsocket,
  WebSocketStatus,
} from "@hocuspocus/provider";
import { clearDocument, IndexeddbPersistence } from "y-indexeddb";
import * as Y from "yjs";
import { createApp } from "../src/app.js";
import { createAccessToken } from "../src/auth/token.js";
import { fetchDocumentState } from "../src/database.js";
import { prisma } from "../src/lib/prisma.js";
import { initializeDatabase } from "../src/services/database.service.js";
import {
  attachCollaborationWebSocket,
  hocuspocus,
} from "../src/sync/hocuspocus.js";
import {
  isUnsyncedLocalEdit,
  shouldRecoverOnReadOnly,
} from "../../web/app/branchOfflineRecovery.mjs";
import {
  hasPendingOfflineEdits,
  setPendingOfflineEdits,
} from "../../web/app/offlineEditMarker.mjs";
// NOTE: web/app/privateRecovery.ts is imported lazily inside the test
// below. A static import would fail module resolution in environments
// where web dependencies are not installed (e.g. the server-only CI job)
// before the skip logic can run.

/**
 * Branch-editor offline demotion, simulated end to end without a browser:
 * a real branch document on the real sync server, a real IndexedDB-backed
 * Y.Doc (fake-indexeddb), a socket disconnect, offline typing, a simulated
 * reload, a server-side demotion, then a read-only reconnect that must
 * trigger the same save-copy-then-clear recovery the branch editor runs.
 * The trigger decisions come from the helper module BranchCompare uses.
 */
// Real query probe ($connect() alone is lazy and would falsely report ready).
const dbReady = await prisma
  .$queryRaw`SELECT 1`
  .then(() => true)
  .catch(() => false);
const skip = dbReady ? false : "requires a reachable DATABASE_URL";

let ownerId = "";
let editorId = "";

const parentId = `apitest-branch-parent-${randomUUID()}`;
const branchDocName = `${parentId}:branch:${randomUUID()}`;

let httpServer: Server | null = null;
let closeWebSockets: (() => Promise<void>) | null = null;
let baseUrl = "";

type ClientState = {
  status: WebSocketStatus;
  scope: string | null;
  synced: boolean;
  hasOfflineEdits: boolean;
};

const cleanups: Array<() => Promise<void> | void> = [];

async function waitFor(
  label: string,
  check: () => boolean | Promise<boolean>,
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`Timed out waiting for: ${label}`);
}

function appendParagraph(doc: Y.Doc, text: string): void {
  const paragraph = new Y.XmlElement("paragraph");
  const content = new Y.XmlText();
  content.insert(0, text);
  paragraph.insert(0, [content]);
  doc.getXmlFragment("default").push([paragraph]);
}

function fragmentText(doc: Y.Doc): string {
  return doc.getXmlFragment("default").toString();
}

function storedText(state: Uint8Array | null): string {
  if (!state) return "";
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  const text = fragmentText(doc);
  doc.destroy();
  return text;
}

describe("branch editor offline demotion (integration)", { skip }, () => {
  before(async () => {
    await initializeDatabase();
    const owner = await prisma.user.create({
      data: { displayName: "Branch demotion test owner" },
    });
    const editor = await prisma.user.create({
      data: { displayName: "Branch demotion test editor" },
    });
    ownerId = owner.id;
    editorId = editor.id;

    const emptyState = Y.encodeStateAsUpdate(new Y.Doc());
    await prisma.document.create({
      data: {
        id: parentId,
        title: "Branch demotion test parent",
        ownerId,
        members: {
          createMany: {
            data: [
              { userId: ownerId, role: "OWNER" },
              { userId: editorId, role: "EDITOR" },
            ],
          },
        },
      },
    });
    await prisma.$transaction([
      prisma.documentBranch.create({
        data: {
          id: randomUUID(),
          documentId: parentId,
          name: "Demotion test branch",
          documentName: branchDocName,
          snapshot: Buffer.from(emptyState),
          baseContent: [],
          createdBy: ownerId,
        },
      }),
      prisma.collaborativeDocument.create({
        data: { documentName: branchDocName, state: Buffer.from(emptyState) },
      }),
    ]);

    httpServer = createServer(createApp());
    closeWebSockets = attachCollaborationWebSocket(httpServer);
    await new Promise<void>((resolve) =>
      httpServer!.listen(0, "127.0.0.1", resolve),
    );
    const address = httpServer.address();
    assert.ok(address && typeof address === "object");
    baseUrl = `ws://127.0.0.1:${address.port}`;
  });

  test("demoted-while-offline branch edits are refused, saved privately, then cleared", async () => {
    // Mirrors BranchCompare's tracking refs/effects using its helper module.
    const state: ClientState = {
      status: WebSocketStatus.Connecting,
      scope: null,
      synced: false,
      hasOfflineEdits: false,
    };
    const persistenceRef: { current: IndexeddbPersistence | null } = {
      current: null,
    };
    const providerRef: { current: HocuspocusProvider | null } = {
      current: null,
    };

    let doc = new Y.Doc();
    let persistence: IndexeddbPersistence | null = new IndexeddbPersistence(
      branchDocName,
      doc,
    );
    persistenceRef.current = persistence;
    await persistence.whenSynced;
    state.hasOfflineEdits = await hasPendingOfflineEdits(persistence);
    assert.equal(state.hasOfflineEdits, false);

    doc.on("update", (_update: Uint8Array, origin: unknown) => {
      if (
        isUnsyncedLocalEdit({
          fromProvider: origin === providerRef.current,
          fromPersistence: origin === persistenceRef.current,
          connected: state.status === WebSocketStatus.Connected,
          scope: state.scope,
        })
      ) {
        state.hasOfflineEdits = true;
        if (persistenceRef.current) {
          void setPendingOfflineEdits(persistenceRef.current, true).catch(
            () => undefined,
          );
        }
      }
    });

    const socket = new HocuspocusProviderWebsocket({
      url: `${baseUrl}/collaboration`,
    });
    const provider = new HocuspocusProvider({
      websocketProvider: socket,
      name: branchDocName,
      token: createAccessToken(editorId),
      document: doc,
      onAuthenticated: ({ scope }) => {
        state.scope = scope;
        // Mirrors the component: only a fresh writable authentication
        // clears the offline marker (never onSynced, which can race ahead
        // of authentication with a stale scope).
        if (scope !== "readonly") {
          state.hasOfflineEdits = false;
          if (persistenceRef.current) {
            void setPendingOfflineEdits(persistenceRef.current, false).catch(
              () => undefined,
            );
          }
        }
      },
      onSynced: ({ state: synced }) => {
        state.synced = synced;
      },
      onStatus: ({ status }) => {
        state.status = status;
      },
    });
    providerRef.current = provider;
    provider.attach();
    cleanups.push(() => {
      provider.destroy();
      socket.destroy();
    });

    await waitFor(
      "branch editor authenticated writable",
      () => state.scope !== null,
    );
    assert.notEqual(
      state.scope,
      "readonly",
      "parent editor inherits a writable branch connection",
    );

    appendParagraph(doc, "branch base text");
    await waitFor("branch base text stored on server", async () =>
      storedText(await fetchDocumentState(branchDocName)).includes(
        "branch base text",
      ),
    );
    assert.equal(
      state.hasOfflineEdits,
      false,
      "synced edits are not offline edits",
    );

    // Go offline (real socket disconnect) and keep typing in the branch.
    provider.configuration.websocketProvider.disconnect();
    await waitFor(
      "provider disconnected",
      () => state.status === WebSocketStatus.Disconnected,
    );
    appendParagraph(doc, "offline branch draft");
    assert.equal(
      state.hasOfflineEdits,
      true,
      "offline typing is tracked as unsynced",
    );
    await waitFor("offline marker persisted", async () =>
      persistence ? hasPendingOfflineEdits(persistence) : false,
    );

    // Simulate a page reload before reconnecting.
    provider.destroy();
    socket.destroy();
    await persistence.destroy();
    persistence = null;
    doc.destroy();

    // While "away", the owner demotes Bo to viewer; the server closes the
    // branch connections exactly like the role-change endpoint does.
    await prisma.documentMember.update({
      where: { documentId_userId: { documentId: parentId, userId: editorId } },
      data: { role: "VIEWER" },
    });
    hocuspocus.closeConnections(parentId);
    hocuspocus.closeConnections(branchDocName);

    // Reopen the branch: local state and the pending marker are restored.
    doc = new Y.Doc();
    persistence = new IndexeddbPersistence(branchDocName, doc);
    persistenceRef.current = persistence;
    await persistence.whenSynced;
    state.hasOfflineEdits = await hasPendingOfflineEdits(persistence);
    assert.equal(
      state.hasOfflineEdits,
      true,
      "pending offline marker survives the reload",
    );
    assert.ok(
      fragmentText(doc).includes("offline branch draft"),
      "local draft restored from IndexedDB",
    );

    state.scope = null;
    state.synced = false;
    const socket2 = new HocuspocusProviderWebsocket({
      url: `${baseUrl}/collaboration`,
    });
    const provider2 = new HocuspocusProvider({
      websocketProvider: socket2,
      name: branchDocName,
      token: createAccessToken(editorId),
      document: doc,
      onAuthenticated: ({ scope }) => {
        state.scope = scope;
      },
      onStatus: ({ status }) => {
        state.status = status;
      },
    });
    providerRef.current = provider2;
    provider2.attach();
    cleanups.push(() => {
      provider2.destroy();
      socket2.destroy();
    });

    await waitFor("reconnect authenticated", () => state.scope !== null);
    assert.equal(
      state.scope,
      "readonly",
      "demoted editor reconnects read-only on the branch",
    );
    assert.equal(
      shouldRecoverOnReadOnly(state.scope, state.hasOfflineEdits),
      true,
      "branch editor recovery trigger fires",
    );

    // Recovery, in the component's order: save+verify copy first, then clear.
    const { markPrivateRecoveryComplete, readPrivateRecoveryCopy, savePrivateRecoveryCopy } =
      await import("../../web/app/privateRecovery.ts");
    provider2.configuration.websocketProvider.disconnect();
    const savedText = await savePrivateRecoveryCopy(
      doc,
      editorId,
      "demoted",
      branchDocName,
    );
    assert.ok(
      savedText.includes("offline branch draft"),
      "private copy contains the refused draft",
    );
    await persistence.clearData();
    await markPrivateRecoveryComplete(editorId, branchDocName);
    state.hasOfflineEdits = false;

    const copy = await readPrivateRecoveryCopy(editorId, branchDocName);
    assert.equal(copy?.status, "complete");
    assert.ok(copy?.text.includes("offline branch draft"));

    provider2.destroy();
    socket2.destroy();
    await persistence.destroy();
    persistence = null;
    doc.destroy();

    // A fresh open now loads only the server's branch: base text present,
    // refused offline draft absent locally and in the stored state.
    doc = new Y.Doc();
    persistence = new IndexeddbPersistence(branchDocName, doc);
    await persistence.whenSynced;
    state.synced = false;
    const socket3 = new HocuspocusProviderWebsocket({
      url: `${baseUrl}/collaboration`,
    });
    const provider3 = new HocuspocusProvider({
      websocketProvider: socket3,
      name: branchDocName,
      token: createAccessToken(editorId),
      document: doc,
      onSynced: ({ state: synced }) => {
        state.synced = synced;
      },
    });
    provider3.attach();
    cleanups.push(() => {
      provider3.destroy();
      socket3.destroy();
    });

    await waitFor(
      "fresh branch doc synced",
      () => state.synced && fragmentText(doc).includes("branch base text"),
    );
    assert.equal(
      fragmentText(doc).includes("offline branch draft"),
      false,
      "refused draft does not come back after recovery",
    );
    const stored = storedText(await fetchDocumentState(branchDocName));
    assert.ok(stored.includes("branch base text"));
    assert.equal(
      stored.includes("offline branch draft"),
      false,
      "server never accepted the refused draft",
    );

    await provider3.destroy();
    socket3.destroy();
    await persistence.destroy();
    persistence = null;
    doc.destroy();
  });

  after(async () => {
    for (const cleanup of cleanups) {
      try {
        await cleanup();
      } catch {
        // Best-effort cleanup only.
      }
    }
    await closeWebSockets?.().catch(() => undefined);
    if (httpServer) {
      await new Promise<void>((resolve) => httpServer!.close(() => resolve()));
    }
    await prisma.collaborativeDocument.deleteMany({
      where: { documentName: { in: [parentId, branchDocName] } },
    });
    await prisma.auditLog.deleteMany({
      where: { documentId: { in: [parentId, branchDocName] } },
    });
    await prisma.documentBranch.deleteMany({ where: { documentId: parentId } });
    await prisma.document.deleteMany({ where: { id: parentId } });
    await clearDocument(branchDocName).catch(() => undefined);
    await clearDocument(
      `syncspace:private-copy:${editorId}:${branchDocName}`,
    ).catch(() => undefined);
    await prisma.user.deleteMany({ where: { id: { in: [ownerId, editorId] } } });
    await prisma.$disconnect().catch(() => undefined);
  });
});
