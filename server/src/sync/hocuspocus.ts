import type { Server as HttpServer } from "node:http";
import { Database } from "@hocuspocus/extension-database";
import { Hocuspocus, type WebSocketLike } from "@hocuspocus/server";
import crossws from "crossws/adapters/node";
import { config } from "../config.js";
import { fetchDocumentState, storeDocumentState, waitForPendingDocumentStores } from "../database.js";
import { logger } from "../logger.js";
import { verifyAccessToken } from "../auth/token.js";
import { findDocumentRole, recordAuditEvent } from "../services/authorization.service.js";
import { UnauthorizedError, ForbiddenError } from "../errors/AppError.js";

type ClientConnection = ReturnType<Hocuspocus["handleConnection"]>;

const COLLABORATION_PATH = "/collaboration";

/**
 * Shared Hocuspocus instance with Postgres-backed Yjs document state.
 */
export const hocuspocus = new Hocuspocus({
  name: "syncspace-sync",
  quiet: true,
  async onAuthenticate({ token, documentName, connectionConfig }) {
    let userId: string | null = null;
    try {
      if (!token) throw new UnauthorizedError();
      userId = verifyAccessToken(token);
      const role = await findDocumentRole(documentName, userId);
      if (!role) {
        throw new ForbiddenError("Document membership is required", "DOCUMENT_ACCESS_DENIED");
      }

      connectionConfig.readOnly = role === "VIEWER" || role === "COMMENTER";
      await recordAuditEvent(documentName, userId, "sync_connection_authenticated");
      return { userId, role };
    } catch (error) {
      await recordAuditEvent(documentName, userId, "sync_connection_rejected");
      logger.info("Rejected collaboration connection", {
        documentName,
        userId,
        reason: error instanceof Error ? error.message : "authentication_failed",
      });
      throw error;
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
  try {
    const pathname = new URL(rawUrl ?? "/", "http://localhost").pathname;
    return pathname === COLLABORATION_PATH || pathname.startsWith(`${COLLABORATION_PATH}/`);
  } catch {
    return false;
  }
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
