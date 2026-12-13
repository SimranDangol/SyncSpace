import type { RequestHandler } from "express";
import type { DocumentRole } from "../generated/prisma/client.js";
import { ForbiddenError, UnauthorizedError } from "../errors/AppError.js";
import { findDocumentRole, recordAuditEvent } from "../services/authorization.service.js";

export function requireRole(...allowedRoles: DocumentRole[]): RequestHandler {
  return async (req, _res, next) => {
    try {
      if (!req.auth?.userId) {
        throw new UnauthorizedError();
      }

      const documentId = req.params.documentId;
      if (typeof documentId !== "string" || !documentId) {
        throw new ForbiddenError("A document membership is required", "DOCUMENT_ACCESS_DENIED");
      }

      const role = await findDocumentRole(documentId, req.auth.userId);
      if (!role || !allowedRoles.includes(role)) {
        await recordAuditEvent(documentId, req.auth.userId, "api_access_rejected");
        throw new ForbiddenError("You do not have permission to perform this action", "INSUFFICIENT_DOCUMENT_ROLE");
      }

      next();
    } catch (error) {
      next(error);
    }
  };
}
