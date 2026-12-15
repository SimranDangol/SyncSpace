import { Router } from "express";
import {
  addDocumentMember,
  createDocumentBranch,
  createDocument,
  createDocumentComment,
  createDocumentVersion,
  deleteDocument,
  deleteDocumentComment,
  getDocument,
  getDocumentAssistant,
  getSentenceHistory,
  getVersionPreview,
  listDocumentActivity,
  listDocumentAudit,
  listDocumentBranches,
  listDocumentComments,
  listDocumentMembers,
  listDocumentVersions,
  listDocuments,
  recordBranchMerge,
  removeDocumentMember,
  restoreDocumentVersion,
  toggleDocumentCommentResolution,
  updateDocumentMember,
} from "../controllers/documents.controller.js";
import { asyncHandler } from "../middleware/asyncHandler.js";
import { requireAuth } from "../middleware/requireAuth.js";
import { requireRole } from "../middleware/requireRole.js";
import { documentApiRateLimit } from "../middleware/rateLimit.js";

export const documentsRouter = Router();

documentsRouter.use("/documents", requireAuth, documentApiRateLimit);
documentsRouter.get("/documents", asyncHandler(listDocuments));
documentsRouter.post("/documents", asyncHandler(createDocument));
documentsRouter.post(
  "/documents/:documentId/branches",
  requireRole("OWNER", "EDITOR"),
  asyncHandler(createDocumentBranch),
);
documentsRouter.get(
  "/documents/:documentId/branches",
  requireRole("OWNER", "EDITOR", "COMMENTER", "VIEWER"),
  asyncHandler(listDocumentBranches),
);
documentsRouter.post(
  "/documents/:documentId/branches/:branchId/merge",
  requireRole("OWNER", "EDITOR"),
  asyncHandler(recordBranchMerge),
);
documentsRouter.get(
  "/documents/:documentId",
  requireRole("OWNER", "EDITOR", "COMMENTER", "VIEWER"),
  asyncHandler(getDocument),
);
documentsRouter.get(
  "/documents/:documentId/activity",
  requireRole("OWNER", "EDITOR", "COMMENTER", "VIEWER"),
  asyncHandler(listDocumentActivity),
);
documentsRouter.get(
  "/documents/:documentId/audit",
  requireRole("OWNER", "EDITOR", "COMMENTER", "VIEWER"),
  asyncHandler(listDocumentAudit),
);
documentsRouter.get(
  "/documents/:documentId/versions",
  requireRole("OWNER", "EDITOR", "COMMENTER", "VIEWER"),
  asyncHandler(listDocumentVersions),
);
documentsRouter.post(
  "/documents/:documentId/versions",
  requireRole("OWNER", "EDITOR"),
  asyncHandler(createDocumentVersion),
);
documentsRouter.post(
  "/documents/:documentId/versions/:versionId/restore",
  requireRole("OWNER", "EDITOR"),
  asyncHandler(restoreDocumentVersion),
);
documentsRouter.get(
  "/documents/:documentId/versions/:versionId/preview",
  requireRole("OWNER", "EDITOR", "COMMENTER", "VIEWER"),
  asyncHandler(getVersionPreview),
);
documentsRouter.get(
  "/documents/:documentId/sentence-history",
  requireRole("OWNER", "EDITOR", "COMMENTER", "VIEWER"),
  asyncHandler(getSentenceHistory),
);
documentsRouter.post(
  "/documents/:documentId/assistant",
  requireRole("OWNER", "EDITOR"),
  asyncHandler(getDocumentAssistant),
);
documentsRouter.get(
  "/documents/:documentId/comments",
  requireRole("OWNER", "EDITOR", "COMMENTER", "VIEWER"),
  asyncHandler(listDocumentComments),
);
documentsRouter.post(
  "/documents/:documentId/comments",
  requireRole("OWNER", "EDITOR", "COMMENTER"),
  asyncHandler(createDocumentComment),
);
documentsRouter.post(
  "/documents/:documentId/comments/:commentId/resolve",
  requireRole("OWNER", "EDITOR", "COMMENTER"),
  asyncHandler(toggleDocumentCommentResolution),
);
documentsRouter.delete(
  "/documents/:documentId/comments/:commentId",
  requireRole("OWNER", "EDITOR", "COMMENTER"),
  asyncHandler(deleteDocumentComment),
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
documentsRouter.patch(
  "/documents/:documentId/members/:userId",
  requireRole("OWNER"),
  asyncHandler(updateDocumentMember),
);
documentsRouter.delete(
  "/documents/:documentId/members/:userId",
  requireRole("OWNER"),
  asyncHandler(removeDocumentMember),
);
