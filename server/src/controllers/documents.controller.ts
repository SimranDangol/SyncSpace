import { randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import { z } from "zod";
import * as Y from "yjs";
import { prisma } from "../lib/prisma.js";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
} from "../errors/AppError.js";
import { hocuspocus } from "../sync/hocuspocus.js";
import {
  captureDocumentVersion,
  readCurrentDocumentState,
  restoreDocumentSnapshot,
} from "../services/documentVersions.service.js";
import {
  paragraphsFromSnapshot,
  paragraphsFromYDoc,
  splitSentences,
} from "../services/documentText.service.js";
import { analyseDocument } from "../services/aiAssistant.service.js";
import { notifyMentionedMembers } from "../services/mentionNotifications.service.js";
import { sendMembershipInvitationEmail } from "../services/membershipInvitationEmail.service.js";
import { logger } from "../logger.js";

const createDocumentSchema = z.strictObject({
  title: z.string().trim().min(1).max(120),
});

const createBranchSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  content: z.array(z.string().max(4000)).max(500).optional(),
  state: z.string().max(8_000_000).optional(),
});

const mergeBranchSchema = z.strictObject({
  mergedSections: z.array(z.number().int().nonnegative()).max(500),
  conflictSections: z.array(z.number().int().nonnegative()).max(500).optional(),
});

const activityQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

const createCommentSchema = z.strictObject({
  body: z.string().trim().min(1).max(1000),
  anchorText: z.string().trim().max(500).optional(),
  mentions: z.array(z.uuid()).max(20).optional(),
});

function isPrismaUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "P2002";
}

function decodeClientState(value: string | undefined): Uint8Array | null {
  if (!value || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
  try {
    const buffer = Buffer.from(value, "base64");
    if (buffer.length === 0) return null;
    const check = new Y.Doc();
    Y.applyUpdate(check, buffer);
    check.destroy();
    return new Uint8Array(buffer);
  } catch {
    return null;
  }
}

/**
 * Reads the live in-memory Yjs state so a new branch copies exactly what
 * connected clients see, not a lagging database snapshot.
 */
async function readLiveDocumentState(documentName: string): Promise<Uint8Array | null> {
  try {
    const connection = await hocuspocus.openDirectConnection(documentName);
    try {
      let state: Uint8Array | null = null;
      await connection.transact((document) => {
        state = Y.encodeStateAsUpdate(document);
      });
      return state;
    } finally {
      await connection.disconnect();
    }
  } catch {
    return null;
  }
}

async function closeDocumentAndBranchConnections(documentId: string): Promise<void> {
  const branches = await prisma.documentBranch.findMany({
    where: { documentId },
    select: { documentName: true },
  });
  hocuspocus.closeConnections(documentId);
  for (const branch of branches) {
    hocuspocus.closeConnections(branch.documentName);
  }
}

export async function listDocuments(req: Request, res: Response): Promise<void> {
  if (!req.auth?.userId) throw new UnauthorizedError();
  const memberships = await prisma.documentMember.findMany({
    where: { userId: req.auth.userId },
    include: {
      document: {
        include: {
          owner: { select: { displayName: true } },
        },
      },
    },
    orderBy: { document: { createdAt: "desc" } },
  });

  res.status(200).json({
    documents: memberships.map(({ document, role }) => ({
      id: document.id,
      title: document.title,
      ownerId: document.ownerId,
      ownerDisplayName: document.owner.displayName,
      role,
      createdAt: document.createdAt,
    })),
  });
}

export async function createDocument(req: Request, res: Response): Promise<void> {
  if (!req.auth?.userId) throw new UnauthorizedError();
  const input = createDocumentSchema.safeParse(req.body);
  if (!input.success) {
    throw new BadRequestError("Document details are invalid", "INVALID_DOCUMENT");
  }

  const documentId = randomUUID();
  const document = await prisma.$transaction(async (transaction) => {
    const created = await transaction.document.create({
      data: {
        id: documentId,
        title: input.data.title,
        ownerId: req.auth!.userId,
        members: {
          create: { userId: req.auth!.userId, role: "OWNER" },
        },
      },
    });
    await transaction.auditLog.create({
      data: {
        documentId,
        userId: req.auth!.userId,
        event: "document_created",
        description: "Created the document",
        visible: true,
      },
    });
    return created;
  });

  res.status(201).json({
    document: {
      id: document.id,
      title: document.title,
      ownerId: document.ownerId,
      role: "OWNER",
      createdAt: document.createdAt,
    },
  });
}

export async function createDocumentBranch(req: Request, res: Response): Promise<void> {
  if (!req.auth?.userId) throw new UnauthorizedError();
  const documentId = req.params.documentId;
  const input = createBranchSchema.safeParse(req.body);
  if (typeof documentId !== "string" || !input.success) {
    throw new BadRequestError("Branch details are invalid", "INVALID_BRANCH");
  }

  const source = await prisma.collaborativeDocument.findUnique({
    where: { documentName: documentId },
    select: { state: true },
  });
  const clientState = decodeClientState(input.data.state);
  if (!source && !clientState) {
    throw new ConflictError(
      "Open and sync the document before creating a branch",
      "DOCUMENT_STATE_NOT_READY",
    );
  }
  const sourceState =
    clientState ??
    (await readLiveDocumentState(documentId)) ??
    source?.state ??
    null;
  if (!sourceState) {
    throw new ConflictError(
      "Open and sync the document before creating a branch",
      "DOCUMENT_STATE_NOT_READY",
    );
  }
  const sourceBuffer = Buffer.from(sourceState);

  const branchId = randomUUID();
  const branchDocumentName = `${documentId}:branch:${branchId}`;
  let branch;
  try {
    branch = await prisma.$transaction(async (transaction) => {
      const createdBranch = await transaction.documentBranch.create({
        data: {
          id: branchId,
          documentId,
          name: input.data.name,
          documentName: branchDocumentName,
          snapshot: sourceBuffer,
          baseContent: input.data.content ?? [],
          createdBy: req.auth!.userId,
        },
      });
      await transaction.collaborativeDocument.create({
        data: {
          documentName: branchDocumentName,
          state: sourceBuffer,
        },
      });
      await transaction.auditLog.create({
        data: {
          documentId,
          userId: req.auth!.userId,
          event: "document_branch_created",
          description: `Created the branch “${input.data.name}”`,
          visible: true,
        },
      });
      return createdBranch;
    });
  } catch (error) {
    if (isPrismaUniqueViolation(error)) {
      throw new ConflictError(
        "A branch with that name already exists",
        "BRANCH_NAME_TAKEN",
      );
    }
    throw error;
  }

  res.status(201).json({
    branch: {
      id: branch.id,
      documentId: branch.documentId,
      name: branch.name,
      documentName: branch.documentName,
      baseContent: Array.isArray(branch.baseContent)
        ? branch.baseContent.filter((entry): entry is string => typeof entry === "string")
        : [],
      createdBy: branch.createdBy,
      createdAt: branch.createdAt,
    },
  });
}

export async function listDocumentBranches(req: Request, res: Response): Promise<void> {
  const documentId = req.params.documentId;
  if (typeof documentId !== "string") {
    throw new BadRequestError("Document ID is invalid", "INVALID_DOCUMENT_ID");
  }
  const branches = await prisma.documentBranch.findMany({
    where: { documentId },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      documentId: true,
      name: true,
      documentName: true,
      baseContent: true,
      createdBy: true,
      createdAt: true,
    },
  });
  res.status(200).json({
    branches: branches.map((branch) => ({
      ...branch,
      baseContent: Array.isArray(branch.baseContent)
        ? branch.baseContent.filter((entry): entry is string => typeof entry === "string")
        : [],
    })),
  });
}

export async function recordBranchMerge(req: Request, res: Response): Promise<void> {
  if (!req.auth?.userId) throw new UnauthorizedError();
  const documentId = req.params.documentId;
  const branchId = req.params.branchId;
  const input = mergeBranchSchema.safeParse(req.body);
  if (typeof documentId !== "string" || typeof branchId !== "string" || !input.success) {
    throw new BadRequestError("Merge details are invalid", "INVALID_BRANCH_MERGE");
  }

  const branch = await prisma.documentBranch.findUnique({
    where: { id: branchId },
    select: { documentId: true },
  });
  if (!branch || branch.documentId !== documentId) {
    throw new BadRequestError("Branch does not exist", "BRANCH_NOT_FOUND");
  }

  await prisma.$transaction([
    prisma.auditLog.create({
      data: {
        documentId,
        userId: req.auth.userId,
        event: `document_branch_merged:${input.data.mergedSections.length}_sections`,
        description: `Merged ${input.data.mergedSections.length} section${
          input.data.mergedSections.length === 1 ? "" : "s"
        } from a branch into main`,
        visible: true,
      },
    }),
    ...(input.data.conflictSections?.length
      ? [
          prisma.auditLog.create({
            data: {
              documentId,
              userId: req.auth.userId,
              event: `document_branch_merge_conflicts:${input.data.conflictSections.length}`,
              description: `Included ${input.data.conflictSections.length} conflicting section${
                input.data.conflictSections.length === 1 ? "" : "s"
              } in a merge`,
              visible: true,
            },
          }),
        ]
      : []),
  ]);

  await captureDocumentVersion(documentId, req.auth.userId, "branch_merge");

  res.status(200).json({ mergedSections: input.data.mergedSections.length });
}

export async function getDocument(req: Request, res: Response): Promise<void> {
  const documentId = req.params.documentId;
  if (typeof documentId !== "string") {
    throw new BadRequestError("Document ID is invalid", "INVALID_DOCUMENT_ID");
  }
  const document = await prisma.document.findUnique({
    where: { id: documentId },
  });
  const role = await prisma.documentMember.findUnique({
    where: {
      documentId_userId: { documentId, userId: req.auth!.userId },
    },
    select: { role: true },
  });
  if (!document) {
    throw new NotFoundError("Document is unavailable", "DOCUMENT_NOT_FOUND");
  }
  if (!role) {
    throw new ForbiddenError("Document membership is required", "DOCUMENT_ACCESS_DENIED");
  }
  res.status(200).json({
    document: {
      id: document.id,
      title: document.title,
      ownerId: document.ownerId,
      role: role.role,
      createdAt: document.createdAt,
    },
  });
}

export async function deleteDocument(req: Request, res: Response): Promise<void> {
  const documentId = req.params.documentId;
  if (typeof documentId !== "string") {
    throw new BadRequestError("Document ID is invalid", "INVALID_DOCUMENT_ID");
  }
  const branches = await prisma.documentBranch.findMany({
    where: { documentId },
    select: { documentName: true },
  });
  await prisma.$transaction([
    prisma.auditLog.create({
      data: {
        documentId,
        userId: req.auth!.userId,
        event: "document_deleted",
        description: "Deleted the document",
        visible: true,
      },
    }),
    prisma.collaborativeDocument.deleteMany({
      where: { documentName: { in: [documentId, ...branches.map(({ documentName }) => documentName)] } },
    }),
    prisma.document.delete({ where: { id: documentId } }),
  ]);
  hocuspocus.closeConnections(documentId);
  for (const branch of branches) {
    hocuspocus.closeConnections(branch.documentName);
  }
  res.status(204).end();
}

export async function listDocumentMembers(req: Request, res: Response): Promise<void> {
  const documentId = req.params.documentId;
  if (typeof documentId !== "string") {
    throw new BadRequestError("Document ID is invalid", "INVALID_DOCUMENT_ID");
  }
  const members = await prisma.documentMember.findMany({
    where: { documentId },
    include: {
      user: { select: { id: true, username: true, email: true, displayName: true } },
    },
    orderBy: { createdAt: "asc" },
  });
  res.status(200).json({
    members: members.map(({ user, role }) => ({ ...user, role })),
  });
}

type AuditEventRow = {
  id: string;
  event: string;
  description: string | null;
  visible: boolean;
  userId: string | null;
  createdAt: Date;
};

/**
 * Reads audit rows for one document and resolves actor display names.
 * The activity feed passes `visibleOnly` so members only see the friendly
 * events; the audit endpoint returns the technical record as well.
 */
async function readAuditEvents(
  documentId: string,
  limit: number,
  visibleOnly: boolean,
): Promise<
  Array<{
    id: string;
    event: string;
    description: string;
    visible: boolean;
    actor: { id: string; displayName: string } | null;
    createdAt: Date;
  }>
> {
  const events: AuditEventRow[] = await prisma.auditLog.findMany({
    where: visibleOnly ? { documentId, visible: true } : { documentId },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: {
      id: true,
      event: true,
      description: true,
      visible: true,
      userId: true,
      createdAt: true,
    },
  });

  const userIds = [
    ...new Set(events.map((event) => event.userId).filter((id): id is string => Boolean(id))),
  ];
  const users = userIds.length
    ? await prisma.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, displayName: true },
      })
    : [];
  const namesById = new Map(users.map((user) => [user.id, user.displayName]));

  return events.map((event) => ({
    id: event.id,
    event: event.event,
    description:
      event.description ?? event.event.replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase()),
    visible: event.visible,
    actor: event.userId
      ? { id: event.userId, displayName: namesById.get(event.userId) ?? "A member" }
      : null,
    createdAt: event.createdAt,
  }));
}

function parseAuditLimit(req: Request): number {
  const query = activityQuerySchema.safeParse(req.query);
  if (!query.success) {
    throw new BadRequestError("Activity query is invalid", "INVALID_ACTIVITY_QUERY");
  }
  return query.data.limit;
}

export async function listDocumentActivity(req: Request, res: Response): Promise<void> {
  const documentId = req.params.documentId;
  if (typeof documentId !== "string") {
    throw new BadRequestError("Document ID is invalid", "INVALID_DOCUMENT_ID");
  }

  const activity = await readAuditEvents(documentId, parseAuditLimit(req), true);
  res.status(200).json({
    activity: activity.map(({ visible: _visible, ...event }) => event),
  });
}

/**
 * Full technical audit trail for one document (connects, rejections, role
 * changes, edits). Membership is enforced by the route's requireRole check.
 */
export async function listDocumentAudit(req: Request, res: Response): Promise<void> {
  const documentId = req.params.documentId;
  if (typeof documentId !== "string") {
    throw new BadRequestError("Document ID is invalid", "INVALID_DOCUMENT_ID");
  }

  const audit = await readAuditEvents(documentId, parseAuditLimit(req), false);
  res.status(200).json({ audit });
}

export async function listDocumentVersions(req: Request, res: Response): Promise<void> {
  const documentId = req.params.documentId;
  if (typeof documentId !== "string") {
    throw new BadRequestError("Document ID is invalid", "INVALID_DOCUMENT_ID");
  }
  const versions = await prisma.documentVersion.findMany({
    where: { documentId },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: {
      id: true,
      reason: true,
      createdAt: true,
      author: { select: { id: true, displayName: true } },
    },
  });
  res.status(200).json({ versions });
}

export async function createDocumentVersion(req: Request, res: Response): Promise<void> {
  const documentId = req.params.documentId;
  if (typeof documentId !== "string" || !req.auth?.userId) {
    throw new BadRequestError("Document ID is invalid", "INVALID_DOCUMENT_ID");
  }
  const version = await captureDocumentVersion(documentId, req.auth.userId, "manual");
  if (!version) {
    throw new ConflictError(
      "Open and sync the document before saving a version",
      "DOCUMENT_STATE_NOT_READY",
    );
  }
  await prisma.auditLog.create({
    data: {
      documentId,
      userId: req.auth.userId,
      event: "document_version_saved",
      description: "Saved a version of the document",
      visible: true,
    },
  });
  res.status(201).json({ version });
}

export async function restoreDocumentVersion(req: Request, res: Response): Promise<void> {
  const documentId = req.params.documentId;
  const versionId = req.params.versionId;
  if (
    typeof documentId !== "string" ||
    typeof versionId !== "string" ||
    !req.auth?.userId
  ) {
    throw new BadRequestError("Version identifier is invalid", "INVALID_VERSION");
  }

  const version = await prisma.documentVersion.findUnique({
    where: { id: versionId },
    select: { id: true, documentId: true, snapshot: true },
  });
  if (!version || version.documentId !== documentId) {
    throw new BadRequestError("Version does not exist", "VERSION_NOT_FOUND");
  }

  // Keep the current content as a safety version before replacing anything.
  await captureDocumentVersion(documentId, req.auth.userId, "before_restore");

  const restoredState = await restoreDocumentSnapshot(documentId, version.snapshot);
  if (!restoredState) {
    throw new ConflictError("Could not restore this version", "VERSION_RESTORE_FAILED");
  }

  const restored = await prisma.documentVersion.create({
    data: {
      documentId,
      authorId: req.auth.userId,
      snapshot: Buffer.from(restoredState),
      reason: "restored",
    },
    select: { id: true, reason: true, createdAt: true },
  });
  await prisma.auditLog.create({
    data: {
      documentId,
      userId: req.auth.userId,
      event: "document_version_restored",
      description: "Restored a previous version of the document",
      visible: true,
    },
  });

  res.status(200).json({ version: restored, restoredFrom: version.id });
}

export async function listDocumentComments(req: Request, res: Response): Promise<void> {
  const documentId = req.params.documentId;
  if (typeof documentId !== "string") {
    throw new BadRequestError("Document ID is invalid", "INVALID_DOCUMENT_ID");
  }
  const comments = await prisma.documentComment.findMany({
    where: { documentId },
    orderBy: [{ resolved: "asc" }, { createdAt: "desc" }],
    take: 100,
    select: {
      id: true,
      body: true,
      anchorText: true,
      mentions: true,
      resolved: true,
      createdAt: true,
      author: { select: { id: true, displayName: true } },
    },
  });
  res.status(200).json({
    comments: comments.map((comment) => ({
      ...comment,
      mentions: Array.isArray(comment.mentions)
        ? comment.mentions.filter((entry): entry is string => typeof entry === "string")
        : [],
    })),
  });
}

export async function createDocumentComment(req: Request, res: Response): Promise<void> {
  const documentId = req.params.documentId;
  const input = createCommentSchema.safeParse(req.body);
  if (typeof documentId !== "string" || !req.auth?.userId || !input.success) {
    throw new BadRequestError("Comment details are invalid", "INVALID_COMMENT");
  }

  const mentionIds = [...new Set(input.data.mentions ?? [])].filter(
    (id) => id !== req.auth!.userId,
  );
  if (mentionIds.length > 0) {
    const members = await prisma.documentMember.findMany({
      where: { documentId, userId: { in: mentionIds } },
      select: { userId: true },
    });
    if (members.length !== mentionIds.length) {
      throw new BadRequestError(
        "A mentioned user is not a member of this document",
        "INVALID_MENTION",
      );
    }
  }

  const comment = await prisma.$transaction(async (transaction) => {
    const created = await transaction.documentComment.create({
      data: {
        documentId,
        authorId: req.auth!.userId,
        body: input.data.body,
        anchorText: input.data.anchorText || null,
        mentions: mentionIds,
      },
      select: {
        id: true,
        body: true,
        anchorText: true,
        mentions: true,
        resolved: true,
        createdAt: true,
        author: { select: { id: true, displayName: true } },
      },
    });
    await transaction.auditLog.create({
      data: {
        documentId,
        userId: req.auth!.userId,
        event: "document_comment_created",
        description: "Added a comment",
        visible: true,
      },
    });
    return created;
  });

  void notifyMentionedMembers({
    documentId,
    authorId: req.auth!.userId,
    body: input.data.body,
    mentionIds,
  }).catch((notifyError: unknown) => {
    logger.error("Mention notification failed", {
      documentId,
      reason: notifyError instanceof Error ? notifyError.message : "unknown_error",
    });
  });

  res.status(201).json({ comment });
}

async function findCommentForModeration(
  documentId: string,
  commentId: string,
  userId: string,
) {
  const comment = await prisma.documentComment.findUnique({
    where: { id: commentId },
    select: { id: true, documentId: true, authorId: true, resolved: true },
  });
  if (!comment || comment.documentId !== documentId) {
    throw new BadRequestError("Comment does not exist", "COMMENT_NOT_FOUND");
  }
  if (comment.authorId === userId) return comment;

  const role = await prisma.documentMember.findUnique({
    where: { documentId_userId: { documentId, userId } },
    select: { role: true },
  });
  if (role?.role !== "OWNER" && role?.role !== "EDITOR") {
    throw new ForbiddenError("Only the author, owner, or an editor can do this", "INSUFFICIENT_PERMISSION");
  }
  return comment;
}

export async function toggleDocumentCommentResolution(
  req: Request,
  res: Response,
): Promise<void> {
  const documentId = req.params.documentId;
  const commentId = req.params.commentId;
  if (typeof documentId !== "string" || typeof commentId !== "string" || !req.auth?.userId) {
    throw new BadRequestError("Comment identifier is invalid", "INVALID_COMMENT");
  }
  const comment = await findCommentForModeration(documentId, commentId, req.auth.userId);
  const updated = await prisma.documentComment.update({
    where: { id: comment.id },
    data: { resolved: !comment.resolved },
    select: { id: true, resolved: true },
  });
  res.status(200).json({ comment: updated });
}

export async function deleteDocumentComment(req: Request, res: Response): Promise<void> {
  const documentId = req.params.documentId;
  const commentId = req.params.commentId;
  if (typeof documentId !== "string" || typeof commentId !== "string" || !req.auth?.userId) {
    throw new BadRequestError("Comment identifier is invalid", "INVALID_COMMENT");
  }
  const comment = await findCommentForModeration(documentId, commentId, req.auth.userId);
  await prisma.documentComment.delete({ where: { id: comment.id } });
  res.status(204).end();
}

export async function getVersionPreview(req: Request, res: Response): Promise<void> {
  const documentId = req.params.documentId;
  const versionId = req.params.versionId;
  if (typeof documentId !== "string" || typeof versionId !== "string") {
    throw new BadRequestError("Version identifier is invalid", "INVALID_VERSION");
  }
  const version = await prisma.documentVersion.findUnique({
    where: { id: versionId },
    select: {
      id: true,
      documentId: true,
      reason: true,
      createdAt: true,
      snapshot: true,
      author: { select: { displayName: true } },
    },
  });
  if (!version || version.documentId !== documentId) {
    throw new BadRequestError("Version does not exist", "VERSION_NOT_FOUND");
  }
  res.status(200).json({
    version: {
      id: version.id,
      reason: version.reason,
      createdAt: version.createdAt,
      author: version.author,
      paragraphs: paragraphsFromSnapshot(version.snapshot),
    },
  });
}

export async function getSentenceHistory(req: Request, res: Response): Promise<void> {
  const documentId = req.params.documentId;
  if (typeof documentId !== "string") {
    throw new BadRequestError("Document ID is invalid", "INVALID_DOCUMENT_ID");
  }

  const versions = await prisma.documentVersion.findMany({
    where: { documentId },
    orderBy: { createdAt: "asc" },
    take: 50,
    select: {
      id: true,
      reason: true,
      createdAt: true,
      snapshot: true,
      author: { select: { displayName: true } },
    },
  });
  const sentencesByVersion = versions.map((version) => {
    const sentences = new Set<string>();
    for (const paragraph of paragraphsFromSnapshot(version.snapshot)) {
      for (const sentence of splitSentences(paragraph)) sentences.add(sentence);
    }
    return { version, sentences };
  });

  let currentParagraphs: string[] = [];
  const currentState = await readCurrentDocumentState(documentId);
  if (currentState) {
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, currentState);
      currentParagraphs = paragraphsFromYDoc(doc);
    } catch {
      currentParagraphs = [];
    } finally {
      doc.destroy();
    }
  }
  if (currentParagraphs.length === 0 && versions.length > 0) {
    currentParagraphs = paragraphsFromSnapshot(versions[versions.length - 1]!.snapshot);
  }

  const sentences: {
    text: string;
    paragraphIndex: number;
    firstSeen: {
      versionId: string;
      reason: string;
      createdAt: Date;
      authorName: string;
    } | null;
  }[] = [];
  currentParagraphs.forEach((paragraph, paragraphIndex) => {
    for (const text of splitSentences(paragraph)) {
      const match = sentencesByVersion.find((entry) => entry.sentences.has(text));
      sentences.push({
        text,
        paragraphIndex,
        firstSeen: match
          ? {
              versionId: match.version.id,
              reason: match.version.reason,
              createdAt: match.version.createdAt,
              authorName: match.version.author.displayName,
            }
          : null,
      });
      if (sentences.length >= 200) return;
    }
  });

  res.status(200).json({ sentences });
}

export async function getDocumentAssistant(req: Request, res: Response): Promise<void> {
  const documentId = req.params.documentId;
  if (typeof documentId !== "string") {
    throw new BadRequestError("Document ID is invalid", "INVALID_DOCUMENT_ID");
  }
  const result = await analyseDocument(documentId);
  res.status(200).json(result);
}

export async function addDocumentMember(req: Request, res: Response): Promise<void> {
  const documentId = req.params.documentId;
  const input = z
    .union([
      z.strictObject({
        userId: z.uuid(),
        role: z.enum(["EDITOR", "COMMENTER", "VIEWER"]),
      }),
      z.strictObject({
        email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
        role: z.enum(["EDITOR", "COMMENTER", "VIEWER"]),
      }),
    ])
    .safeParse(req.body);
  if (typeof documentId !== "string" || !input.success) {
    throw new BadRequestError("Membership details are invalid", "INVALID_MEMBERSHIP");
  }

  let targetUserId: string;
  if ("userId" in input.data) {
    targetUserId = input.data.userId;
  } else {
    const invitedUser = await prisma.user.findUnique({
      where: { email: input.data.email },
      select: { id: true },
    });
    if (!invitedUser) {
      throw new NotFoundError("No SyncSpace account found with that email", "USER_NOT_FOUND");
    }
    targetUserId = invitedUser.id;
  }

  try {
    const document = await prisma.document.findUnique({
      where: { id: documentId },
      select: { ownerId: true, title: true, owner: { select: { displayName: true } } },
    });
    if (!document) {
      throw new BadRequestError("Document does not exist", "DOCUMENT_NOT_FOUND");
    }
    if (targetUserId === document.ownerId) {
      throw new BadRequestError("The document owner must retain the owner role", "OWNER_ROLE_REQUIRED");
    }
    const member = await prisma.$transaction(async (transaction) => {
      const updatedMember = await transaction.documentMember.upsert({
        where: { documentId_userId: { documentId, userId: targetUserId } },
        update: { role: input.data.role },
        create: {
          documentId,
          userId: targetUserId,
          role: input.data.role,
        },
        include: {
          user: { select: { id: true, email: true, displayName: true } },
        },
      });
      await transaction.auditLog.create({
        data: {
          documentId,
          userId: req.auth!.userId,
          event: "document_member_role_changed",
          description: `Changed ${updatedMember.user.displayName}’s role to ${input.data.role.toLowerCase()}`,
          visible: true,
        },
      });
      return updatedMember;
    });
    await closeDocumentAndBranchConnections(documentId);
    const emailNotificationStatus = await sendMembershipInvitationEmail({
      documentId,
      documentTitle: document.title,
      inviterName: document.owner.displayName,
      recipientEmail: member.user.email,
      role: member.role,
    });
    res.status(200).json({
      member: { ...member.user, role: member.role },
      emailNotificationStatus,
    });
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "P2003") {
      throw new BadRequestError("User or document does not exist", "MEMBERSHIP_TARGET_NOT_FOUND");
    }
    throw error;
  }
}

/**
 * Changes an existing member's role (PATCH /documents/:id/members/:userId).
 * Owner-only at the route. Writes the audit row in the same transaction,
 * then closes the document's and branches' connections in-process so every
 * client reconnects and is re-checked against the new role.
 */
export async function updateDocumentMember(req: Request, res: Response): Promise<void> {
  const documentId = req.params.documentId;
  const memberUserId = req.params.userId;
  const input = z.strictObject({
    role: z.enum(["EDITOR", "COMMENTER", "VIEWER"]),
  }).safeParse(req.body);
  if (typeof documentId !== "string" || typeof memberUserId !== "string" || !input.success) {
    throw new BadRequestError("Membership details are invalid", "INVALID_MEMBERSHIP");
  }

  const document = await prisma.document.findUnique({
    where: { id: documentId },
    select: { ownerId: true },
  });
  if (!document) {
    throw new NotFoundError("Document does not exist", "DOCUMENT_NOT_FOUND");
  }
  if (memberUserId === document.ownerId) {
    throw new BadRequestError("The document owner must retain the owner role", "OWNER_ROLE_REQUIRED");
  }

  const existing = await prisma.documentMember.findUnique({
    where: { documentId_userId: { documentId, userId: memberUserId } },
    select: { userId: true },
  });
  if (!existing) {
    throw new NotFoundError("Member does not exist", "MEMBER_NOT_FOUND");
  }

  const updatedMember = await prisma.$transaction(async (transaction) => {
    const updated = await transaction.documentMember.update({
      where: { documentId_userId: { documentId, userId: memberUserId } },
      data: { role: input.data.role },
      include: {
        user: { select: { id: true, email: true, displayName: true } },
      },
    });
    await transaction.auditLog.create({
      data: {
        documentId,
        userId: req.auth!.userId,
        event: "document_member_role_changed",
        description: `Changed ${updated.user.displayName}’s role to ${input.data.role.toLowerCase()}`,
        visible: true,
      },
    });
    return updated;
  });
  await closeDocumentAndBranchConnections(documentId);
  res.status(200).json({ member: { ...updatedMember.user, role: updatedMember.role } });
}

export async function removeDocumentMember(req: Request, res: Response): Promise<void> {
  const documentId = req.params.documentId;
  const memberUserId = req.params.userId;
  if (typeof documentId !== "string" || typeof memberUserId !== "string") {
    throw new BadRequestError("Membership identifier is invalid", "INVALID_MEMBERSHIP");
  }
  if (memberUserId === req.auth!.userId) {
    throw new BadRequestError("Owners cannot remove themselves", "CANNOT_REMOVE_SELF");
  }

  const document = await prisma.document.findUnique({
    where: { id: documentId },
    select: { ownerId: true },
  });
  if (!document) {
    throw new BadRequestError("Document does not exist", "DOCUMENT_NOT_FOUND");
  }
  if (memberUserId === document.ownerId) {
    throw new BadRequestError("The document owner cannot be removed", "OWNER_ROLE_REQUIRED");
  }
  const removedUser = await prisma.user.findUnique({
    where: { id: memberUserId },
    select: { displayName: true },
  });
  await prisma.$transaction([
    prisma.documentMember.delete({
      where: { documentId_userId: { documentId, userId: memberUserId } },
    }),
    prisma.auditLog.create({
      data: {
        documentId,
        userId: req.auth!.userId,
        event: "document_member_removed",
        description: `Removed ${removedUser?.displayName ?? "a member"} from the document`,
        visible: true,
      },
    }),
  ]);
  await closeDocumentAndBranchConnections(documentId);
  res.status(204).end();
}
