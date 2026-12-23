import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { after, before, describe, test } from "node:test";
import {
  HocuspocusProvider,
  HocuspocusProviderWebsocket,
} from "@hocuspocus/provider";
import * as Y from "yjs";
import { createApp } from "../src/app.js";
import { createAccessToken } from "../src/auth/token.js";
import { fetchDocumentState } from "../src/database.js";
import { prisma } from "../src/lib/prisma.js";
import { initializeDatabase } from "../src/services/database.service.js";
import { attachCollaborationWebSocket } from "../src/sync/hocuspocus.js";

// Real query probe ($connect() alone is lazy and would falsely report ready).
const dbReady = await prisma
  .$queryRaw`SELECT 1`
  .then(() => true)
  .catch(() => false);
const skip = dbReady ? false : "requires a reachable DATABASE_URL";

let ownerId = "";
let editorId = "";
let viewerId = "";

let httpServer: Server | null = null;
let closeWebSockets: (() => Promise<void>) | null = null;
let baseUrl = "";
const documentId = `apitest-sync-${randomUUID()}`;

type Client = {
  doc: Y.Doc;
  provider: HocuspocusProvider;
  socket: HocuspocusProviderWebsocket;
  scope: string | null;
  authFailed: boolean;
};

const clients: Client[] = [];

async function waitFor(
  label: string,
  check: () => boolean | Promise<boolean>,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`Timed out waiting for: ${label}`);
}

async function connectClient(userId: string): Promise<Client> {
  const doc = new Y.Doc();
  const socket = new HocuspocusProviderWebsocket({
    url: `${baseUrl}/collaboration`,
  });
  const client: Client = {
    doc,
    provider: null as unknown as HocuspocusProvider,
    socket,
    scope: null,
    authFailed: false,
  };
  const provider = new HocuspocusProvider({
    websocketProvider: socket,
    name: documentId,
    token: createAccessToken(userId),
    document: doc,
    onAuthenticated: ({ scope }) => {
      client.scope = scope;
    },
    onAuthenticationFailed: () => {
      client.authFailed = true;
    },
  });
  client.provider = provider;
  clients.push(client);
  provider.attach();
  return client;
}

function storedText(state: Uint8Array | null): string {
  if (!state) return "";
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  const text = doc.getXmlFragment("default").toString();
  doc.destroy();
  return text;
}

describe("sync permissions (integration)", { skip }, () => {
  before(async () => {
    await initializeDatabase();
    const owner = await prisma.user.create({
      data: { displayName: "Sync permission test owner" },
    });
    const editor = await prisma.user.create({
      data: { displayName: "Sync permission test editor" },
    });
    const viewer = await prisma.user.create({
      data: { displayName: "Sync permission test viewer" },
    });
    ownerId = owner.id;
    editorId = editor.id;
    viewerId = viewer.id;

    await prisma.document.create({
      data: {
        id: documentId,
        title: "Sync permission test document",
        ownerId,
        members: {
          createMany: {
            data: [
              { userId: ownerId, role: "OWNER" },
              { userId: editorId, role: "EDITOR" },
              { userId: viewerId, role: "VIEWER" },
            ],
          },
        },
      },
    });

    httpServer = createServer(createApp());
    closeWebSockets = attachCollaborationWebSocket(httpServer);
    await new Promise<void>((resolve) =>
      httpServer!.listen(0, "127.0.0.1", resolve),
    );
    const address = httpServer.address();
    assert.ok(address && typeof address === "object");
    baseUrl = `ws://127.0.0.1:${address.port}`;
  });

  test("an editor's change syncs and persists, and is logged once as grouped activity", async () => {
    const editor = await connectClient(editorId);
    await waitFor(
      "editor authenticated",
      () => editor.scope !== null && !editor.authFailed,
    );
    assert.notEqual(
      editor.scope,
      "readonly",
      "editors must get a writable connection",
    );

    const paragraph = new Y.XmlElement("paragraph");
    const text = new Y.XmlText();
    text.insert(0, "editor text that should persist");
    paragraph.insert(0, [text]);
    editor.doc.getXmlFragment("default").insert(0, [paragraph]);

    await waitFor("editor text stored", async () =>
      storedText(await fetchDocumentState(documentId)).includes(
        "editor text that should persist",
      ),
    );

    await waitFor("grouped edit-activity audit row", async () => {
      const rows = await prisma.auditLog.findMany({
        where: { documentId, event: "document_edited", userId: editorId },
      });
      return rows.length >= 1;
    });
  });

  test("a viewer connects read-only and their edit never reaches the server", async () => {
    const viewer = await connectClient(viewerId);
    await waitFor(
      "viewer authenticated read-only",
      () => viewer.scope === "readonly",
    );

    const paragraph = new Y.XmlElement("paragraph");
    const text = new Y.XmlText();
    text.insert(0, "viewer text that must not persist");
    paragraph.insert(0, [text]);
    viewer.doc.getXmlFragment("default").insert(0, [paragraph]);

    // Longer than the server's store debounce: a leaked update would land by now.
    await new Promise((resolve) => setTimeout(resolve, 3000));
    const stored = storedText(await fetchDocumentState(documentId));
    assert.equal(stored.includes("viewer text that must not persist"), false);
    assert.equal(stored.includes("editor text that should persist"), true);
  });

  test("a non-member cannot connect", async () => {
    const outsider = await connectClient(randomUUID());
    await waitFor("outsider authentication failed", () => outsider.authFailed);
    assert.equal(outsider.scope, null);
  });

  after(async () => {
    for (const client of clients) {
      try {
        client.provider.destroy();
        client.socket.destroy();
        client.doc.destroy();
      } catch {
        // Best-effort cleanup only.
      }
    }
    await closeWebSockets?.().catch(() => undefined);
    if (httpServer) {
      await new Promise<void>((resolve) => httpServer!.close(() => resolve()));
    }
    await prisma.collaborativeDocument.deleteMany({
      where: { documentName: documentId },
    });
    await prisma.auditLog.deleteMany({ where: { documentId } });
    await prisma.document.deleteMany({ where: { id: documentId } });
    await prisma.user.deleteMany({
      where: { id: { in: [ownerId, editorId, viewerId] } },
    });
    await prisma.$disconnect().catch(() => undefined);
  });
});
