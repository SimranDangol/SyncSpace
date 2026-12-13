import { randomUUID } from "node:crypto";
import type { RequestHandler } from "express";
import { logger } from "../logger.js";

/**
 * Assigns a server-generated correlation ID and emits a compact access log.
 * Client-provided IDs are deliberately not trusted as they can be malformed or spoofed.
 */
export const requestContext: RequestHandler = (req, res, next) => {
  const requestId = randomUUID();
  const startedAt = Date.now();
  res.setHeader("x-request-id", requestId);

  res.on("finish", () => {
    logger.info("HTTP request", {
      requestId,
      method: req.method,
      path: req.path,
      statusCode: res.statusCode,
      durationMs: Date.now() - startedAt,
    });
  });

  next();
};
