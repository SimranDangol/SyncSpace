import { createServer } from "node:http";
import { createApp } from "./app.js";
import { config } from "./config.js";
import { attachCollaborationWebSocket } from "./sync/hocuspocus.js";

const SHUTDOWN_TIMEOUT_MS = 5000;

const app = createApp();
const httpServer = createServer(app);
const closeWebSockets = attachCollaborationWebSocket(httpServer);

httpServer.listen(config.port, () => {
  console.log(
    `[syncspace-server] listening on http://localhost:${config.port} (WS /collaboration, env=${config.nodeEnv})`,
  );
});

let isShuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;
  console.log(`[syncspace-server] received ${signal}, shutting down gracefully...`);

  const forceTimer = setTimeout(() => {
    console.error("[syncspace-server] forced exit after shutdown timeout");
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceTimer.unref();

  try {
    await closeWebSockets();
    await new Promise<void>((resolve, reject) => {
      httpServer.close((err) => (err ? reject(err) : resolve()));
    });
    clearTimeout(forceTimer);
    process.exit(0);
  } catch (error) {
    console.error("[syncspace-server] error during shutdown:", error);
    process.exit(1);
  }
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});

process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
