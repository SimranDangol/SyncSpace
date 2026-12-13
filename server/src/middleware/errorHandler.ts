import type { NextFunction, Request, Response } from "express";
import { z, ZodError } from "zod";
import { config } from "../config.js";
import { AppError, NotFoundError } from "../errors/AppError.js";
import { logger } from "../logger.js";

function errorPayload(res: Response, code: string, message: string, details?: unknown) {
  const requestId = res.getHeader("x-request-id");
  return {
    error: {
      code,
      message,
      ...(details !== undefined ? { details } : {}),
      ...(typeof requestId === "string" ? { requestId } : {}),
    },
  };
}

/**
 * Handles unmatched routes by forwarding a structured 404 error to errorHandler.
 */
export function notFoundHandler(req: Request, _res: Response, next: NextFunction): void {
  next(new NotFoundError(`Route ${req.method} ${req.path} not found`, "ROUTE_NOT_FOUND"));
}

function getBodyParserErrorType(err: unknown): string | undefined {
  if (typeof err !== "object" || err === null || !("type" in err)) return undefined;
  return typeof err.type === "string" ? err.type : undefined;
}

/**
 * Central Express error handler. Maps operational errors, Zod validation errors,
 * and malformed JSON bodies into consistent JSON responses without leaking stack traces.
 */
export function errorHandler(err: unknown, _req: Request, res: Response, next: NextFunction): void {
  if (res.headersSent) {
    next(err);
    return;
  }

  if (err instanceof AppError) {
    res.status(err.statusCode).json(errorPayload(res, err.code, err.message, err.details));
    return;
  }

  if (err instanceof ZodError) {
    res.status(400).json(errorPayload(
      res,
      "VALIDATION_ERROR",
      "Request validation failed",
      z.flattenError(err).fieldErrors,
    ));
    return;
  }

  const bodyParserErrorType = getBodyParserErrorType(err);
  if (bodyParserErrorType === "entity.parse.failed") {
    res.status(400).json(errorPayload(res, "INVALID_JSON", "Malformed JSON request body"));
    return;
  }

  if (bodyParserErrorType === "entity.too.large") {
    res.status(413).json(errorPayload(res, "PAYLOAD_TOO_LARGE", "Request body too large"));
    return;
  }

  logger.error("Unexpected request error", {
    requestId: res.getHeader("x-request-id"),
    error: err,
  });
  res.status(500).json(errorPayload(
    res,
    "INTERNAL_SERVER_ERROR",
    config.nodeEnv === "production" ? "Internal server error" : (err as Error)?.message ?? "Internal server error",
  ));
}
