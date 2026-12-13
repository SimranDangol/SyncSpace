import { createServer } from "node:http";
import { createApp } from "./app.js";
import { config } from "./config.js";
import { logger } from "./logger.js";
import { closeDatabaseConnections, initializeDatabase } from "./services/database.service.js";
import { attachCollaborationWebSocket } from "./sync/hocuspocus.js";

const SHUTDOWN_TIMEOUT_MS = 5000;
const CONNECTION_GRACE_PERIOD_MS = 3000;

const app = createApp();
const httpServer = createServer(app);
const closeWebSockets = attachCollaborationWebSocket(httpServer);

let isShuttingDown = false;

async function shutdown(signal: string, exitCode = 0): Promise<void> {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;
  logger.info("Shutting down", { signal });

  const forceTimer = setTimeout(() => {
    logger.error("Forced exit after shutdown timeout");
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceTimer.unref();
  const connectionTimer = setTimeout(() => {
    logger.error("Closing remaining HTTP connections after grace period");
    httpServer.closeAllConnections();
  }, CONNECTION_GRACE_PERIOD_MS);
  connectionTimer.unref();

  try {
    await closeWebSockets();
    await new Promise<void>((resolve, reject) => {
      httpServer.close((err) => (err ? reject(err) : resolve()));
      httpServer.closeIdleConnections();
    });
    await closeDatabaseConnections();
    clearTimeout(connectionTimer);
    clearTimeout(forceTimer);
    process.exit(exitCode);
  } catch (error) {
    clearTimeout(forceTimer);
    clearTimeout(connectionTimer);
    logger.error("Error during shutdown", { error });
    process.exit(1);
  }
}

httpServer.on("error", (error) => {
  logger.error("HTTP server error", { error });
  void shutdown("server error", 1);
});

async function startServer(): Promise<void> {
  try {
    await initializeDatabase();
    httpServer.listen(config.port, () => {
      logger.info("Server listening", {
        port: config.port,
        websocketPath: "/collaboration",
        environment: config.nodeEnv,
      });
    });
  } catch (error) {
    logger.error("Server startup failed", { error });
    await closeDatabaseConnections().catch((closeError: unknown) => {
      logger.error("Failed to close database pool after startup error", { error: closeError });
    });
    process.exit(1);
  }
}

void startServer();

process.on("unhandledRejection", (reason) => {
  logger.error("Unhandled rejection", { reason });
  void shutdown("unhandled rejection", 1);
});

process.on("uncaughtException", (error) => {
  logger.error("Uncaught exception", { error });
  void shutdown("uncaught exception", 1);
});

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});

process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
