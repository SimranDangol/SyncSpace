import { Router } from "express";
import {
  addDocumentMember,
  createDocument,
  deleteDocument,
  getDocument,
  listDocumentMembers,
  listDocuments,
  removeDocumentMember,
} from "../controllers/documents.controller.js";
import { asyncHandler } from "../middleware/asyncHandler.js";
import { requireAuth } from "../middleware/requireAuth.js";
import { requireRole } from "../middleware/requireRole.js";

export const documentsRouter = Router();

documentsRouter.use("/documents", requireAuth);
documentsRouter.get("/documents", asyncHandler(listDocuments));
documentsRouter.post("/documents", asyncHandler(createDocument));
documentsRouter.get(
  "/documents/:documentId",
  requireRole("OWNER", "EDITOR", "COMMENTER", "VIEWER"),
  asyncHandler(getDocument),
);
documentsRouter.delete(
  "/documents/:documentId",
  requireRole("OWNER"),
  asyncHandler(deleteDocument),
);
documentsRouter.get(
  "/documents/:documentId/members",
  requireRole("OWNER", "EDITOR", "COMMENTER", "VIEWER"),
  asyncHandler(listDocumentMembers),
);
documentsRouter.put(
  "/documents/:documentId/members",
  requireRole("OWNER"),
  asyncHandler(addDocumentMember),
);
documentsRouter.delete(
  "/documents/:documentId/members/:userId",
  requireRole("OWNER"),
  asyncHandler(removeDocumentMember),
);
