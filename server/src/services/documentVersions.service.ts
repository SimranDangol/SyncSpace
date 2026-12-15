import * as Y from "yjs";
import { prisma } from "../lib/prisma.js";
import { hocuspocus } from "../sync/hocuspocus.js";
import { storeDocumentState } from "../database.js";

export type VersionReason = "manual" | "branch_merge" | "before_restore" | "restored";

/**
 * Reads the live Yjs state from the sync server when the document is loaded,
 * falling back to the persisted Postgres copy.
 */
export async function readCurrentDocumentState(
  documentName: string,
): Promise<Uint8Array | null> {
  try {
    const connection = await hocuspocus.openDirectConnection(documentName);
    try {
      let state: Uint8Array | null = null;
      await connection.transact((document) => {
        state = Y.encodeStateAsUpdate(document);
      });
      return state;
    } finally {
      await connection.disconnect();
    }
  } catch {
    const stored = await prisma.collaborativeDocument.findUnique({
      where: { documentName },
      select: { state: true },
    });
    return stored?.state ?? null;
  }
}

/**
 * Stores the current document state as a version. Returns null when the
 * document has no state yet.
 */
export async function captureDocumentVersion(
  documentId: string,
  authorId: string,
  reason: VersionReason,
) {
  const state = await readCurrentDocumentState(documentId);
  if (!state || state.length === 0) return null;
  return prisma.documentVersion.create({
    data: {
      documentId,
      authorId,
      snapshot: Buffer.from(state),
      reason,
    },
    select: { id: true, reason: true, createdAt: true },
  });
}

function cloneNode(
  node: Y.XmlElement | Y.XmlText | Y.XmlHook,
): Y.XmlElement | Y.XmlText | null {
  if (node instanceof Y.XmlElement) {
    const clone = new Y.XmlElement(node.nodeName);
    for (const [key, value] of Object.entries(node.getAttributes())) {
      if (typeof value === "string") clone.setAttribute(key, value);
    }
    const children = node
      .toArray()
      .map(cloneNode)
      .filter((child): child is Y.XmlElement | Y.XmlText => child !== null);
    if (children.length > 0) clone.insert(0, children);
    return clone;
  }

  if (node instanceof Y.XmlText) {
    const clone = new Y.XmlText();
    const delta = node.toDelta();
    if (delta.length > 0) clone.applyDelta(delta);
    return clone;
  }

  // XmlHook nodes are rendering hooks, not document content.
  return null;
}

/**
 * Replaces the default Tiptap fragment with the contents of a stored snapshot.
 * Restoring creates new CRDT items, so every connected client converges on the
 * restored content without deleting the version history.
 */
export async function restoreDocumentSnapshot(
  documentName: string,
  snapshot: Uint8Array,
): Promise<Uint8Array | null> {
  const target = new Y.Doc();
  let restoredState: Uint8Array | null = null;

  try {
    Y.applyUpdate(target, snapshot);
    const targetFragment = target.getXmlFragment("default");
    const clones = targetFragment
      .toArray()
      .map(cloneNode)
      .filter((child): child is Y.XmlElement | Y.XmlText => child !== null);

    const connection = await hocuspocus.openDirectConnection(documentName);
    try {
      await connection.transact((document) => {
        const fragment = document.getXmlFragment("default");
        if (fragment.length > 0) fragment.delete(0, fragment.length);
        if (clones.length > 0) fragment.insert(0, clones);
        restoredState = Y.encodeStateAsUpdate(document);
      });
    } finally {
      await connection.disconnect();
    }
  } finally {
    target.destroy();
  }

  if (restoredState) {
    await storeDocumentState(documentName, restoredState);
  }
  return restoredState;
}
