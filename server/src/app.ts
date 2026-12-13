import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import { config } from "./config.js";
import { hocuspocus } from "./sync/hocuspocus.js";

/**
 * Builds the Express application with security headers, strict CORS, health route, and error handling.
 */
export function createApp() {
  const app = express();

  app.disable("x-powered-by");
  app.use(helmet());
  app.use(
    cors({
      origin(origin, callback) {
        // Allow non-browser requests (e.g. curl, Render health checks) with no Origin header.
        if (!origin || config.corsOrigins.includes(origin)) {
          callback(null, true);
          return;
        }
        callback(new Error("Origin not allowed by CORS"));
      },
    }),
  );
  app.use(express.json({ limit: "1mb" }));

  app.get("/health", (_req: Request, res: Response) => {
    res.status(200).json({
      status: "ok",
      service: "syncspace-server",
      uptimeSeconds: Math.floor(process.uptime()),
      documents: hocuspocus.getDocumentsCount(),
      connections: hocuspocus.getConnectionsCount(),
      timestamp: new Date().toISOString(),
    });
  });

  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: "Not found" });
  });

  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    if (err.message === "Origin not allowed by CORS") {
      res.status(403).json({ error: err.message });
      return;
    }

    console.error("[express] unhandled error:", err);
    res.status(500).json({ error: "Internal server error" });
  });

  return app;
}
