import { createServer } from "node:http";
import { createApp } from "./app.js";
import { config } from "./config.js";
import { logger } from "./logger.js";
import { attachCollaborationWebSocket } from "./sync/hocuspocus.js";

const SHUTDOWN_TIMEOUT_MS = 5000;
const CONNECTION_GRACE_PERIOD_MS = 3000;

const app = createApp();
const httpServer = createServer(app);
const closeWebSockets = attachCollaborationWebSocket(httpServer);

httpServer.listen(config.port, () => {
  logger.info("Server listening", { port: config.port, websocketPath: "/collaboration", environment: config.nodeEnv });
});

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
