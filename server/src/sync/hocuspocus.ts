import type { Server as HttpServer } from "node:http";
import { Database } from "@hocuspocus/extension-database";
import { Hocuspocus, type WebSocketLike } from "@hocuspocus/server";
import crossws from "crossws/adapters/node";
import { config } from "../config.js";
import { fetchDocumentState, storeDocumentState, waitForPendingDocumentStores } from "../database.js";
import { logger } from "../logger.js";
import { verifyAccessToken } from "../auth/token.js";
import { findDocumentRole, recordAuditEvent } from "../services/authorization.service.js";
import { AppError, UnauthorizedError, ForbiddenError } from "../errors/AppError.js";
import {
  authAttemptKey,
  clearAuthFailures,
  isAuthRateLimited,
  recordAuthFailure,
} from "../services/syncAuthRateLimit.js";

type ClientConnection = ReturnType<Hocuspocus["handleConnection"]>;

const COLLABORATION_PATH = "/collaboration";

/**
 * Editing activity is grouped: at most one "Edited the document" entry per
 * user per document per window, so the activity feed stays readable.
 */
const EDIT_ACTIVITY_WINDOW_MS = 5 * 60 * 1000;
const lastEditActivityAt = new Map<string, number>();

function shouldLogEditActivity(documentName: string, userId: string): boolean {
  const now = Date.now();
  if (lastEditActivityAt.size > 1000) {
    for (const [key, at] of lastEditActivityAt) {
      if (now - at >= EDIT_ACTIVITY_WINDOW_MS) lastEditActivityAt.delete(key);
    }
  }
  const key = `${documentName}:${userId}`;
  const previous = lastEditActivityAt.get(key);
  if (previous !== undefined && now - previous < EDIT_ACTIVITY_WINDOW_MS) return false;
  lastEditActivityAt.set(key, now);
  return true;
}

/**
 * Shared Hocuspocus instance with Postgres-backed Yjs document state.
 */
export const hocuspocus = new Hocuspocus({
  name: "syncspace-sync",
  quiet: true,
  async onAuthenticate({ token, documentName, connectionConfig }) {
    let userId: string | null = null;
    const documentKey = authAttemptKey(null, documentName);
    try {
      if (isAuthRateLimited(documentKey)) {
        throw new AppError(
          429,
          "SYNC_AUTH_RATE_LIMITED",
          "Too many failed connection attempts for this document. Try again in a minute.",
        );
      }
      if (!token) throw new UnauthorizedError();
      userId = verifyAccessToken(token);
      if (isAuthRateLimited(authAttemptKey(userId, documentName))) {
        throw new AppError(
          429,
          "SYNC_AUTH_RATE_LIMITED",
          "Too many failed connection attempts. Try again in a minute.",
        );
      }
      const role = await findDocumentRole(documentName, userId);
      if (!role) {
        throw new ForbiddenError("Document membership is required", "DOCUMENT_ACCESS_DENIED");
      }

      connectionConfig.readOnly = role === "VIEWER" || role === "COMMENTER";
      clearAuthFailures(documentKey);
      clearAuthFailures(authAttemptKey(userId, documentName));
      await recordAuditEvent(documentName, userId, "sync_connection_authenticated");
      return { userId, role };
    } catch (error) {
      recordAuthFailure(documentKey);
      if (userId) recordAuthFailure(authAttemptKey(userId, documentName));
      await recordAuditEvent(documentName, userId, "sync_connection_rejected");
      logger.info("Rejected collaboration connection", {
        documentName,
        userId,
        reason: error instanceof Error ? error.message : "authentication_failed",
      });
      throw error;
    }
  },
  async onChange({ context, documentName }) {
    const userId = (context as { userId?: unknown } | undefined)?.userId;
    const role = (context as { role?: unknown } | undefined)?.role;
    // Direct (server-internal) connections carry no user context and are skipped.
    if (typeof userId !== "string" || role === "VIEWER" || role === "COMMENTER") return;
    if (!shouldLogEditActivity(documentName, userId)) return;
    // Branch documents report against their parent so the feed stays in one place.
    const parentDocumentId = documentName.split(":branch:")[0] ?? documentName;
    try {
      await recordAuditEvent(parentDocumentId, userId, "document_edited", {
        description: "Edited the document",
        visible: true,
      });
    } catch (error) {
      logger.error("Could not record edit activity", {
        documentName,
        userId,
        reason: error instanceof Error ? error.message : "unknown_error",
      });
    }
  },
  extensions: [
    new Database({
      fetch: ({ documentName }) => fetchDocumentState(documentName),
      store: ({ documentName, state }) => storeDocumentState(documentName, state),
    }),
  ],
});

function isCollaborationPath(rawUrl: string | undefined): boolean {
  const pathname = (rawUrl ?? "/").split("?")[0].split("#")[0];
  return pathname === COLLABORATION_PATH || pathname.startsWith(`${COLLABORATION_PATH}/`);
}

/**
 * Attaches Hocuspocus WebSocket handling to the Node HTTP server at `/collaboration`.
 * Returns a cleanup callback used during graceful shutdown.
 */
export function attachCollaborationWebSocket(httpServer: HttpServer): () => Promise<void> {
  const connectionsByPeerId = new Map<string, ClientConnection>();

  const wsAdapter = crossws({
    hooks: {
      open(peer) {
        const clientConnection = hocuspocus.handleConnection(
          peer.websocket as unknown as WebSocketLike,
          peer.request as Request,
        );
        connectionsByPeerId.set(peer.id, clientConnection);
      },
      message(peer, message) {
        connectionsByPeerId.get(peer.id)?.handleMessage(message.uint8Array());
      },
      pong(peer) {
        connectionsByPeerId.get(peer.id)?.touch();
      },
      close(peer, event) {
        connectionsByPeerId.get(peer.id)?.handleClose({
          code: event.code ?? 1000,
          reason: event.reason ?? "",
        });
        connectionsByPeerId.delete(peer.id);
      },
    },
  });

  httpServer.on("upgrade", (request, socket, head) => {
    if (!isCollaborationPath(request.url)) {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    const origin = request.headers.origin;
    if (origin && !config.corsOrigins.includes(origin)) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    void wsAdapter.handleUpgrade(request, socket, head).catch((error: unknown) => {
      logger.error("WebSocket upgrade failed", { error });
      if (!socket.destroyed) {
        socket.destroy();
      }
    });
  });

  return async () => {
    hocuspocus.closeConnections();
    hocuspocus.flushPendingStores();
    await wsAdapter.close(1001, "Server shutting down");
    await waitForPendingDocumentStores();
  };
}
