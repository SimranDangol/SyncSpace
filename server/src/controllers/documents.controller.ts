import { randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import { z } from "zod";
import * as Y from "yjs";
import { prisma } from "../lib/prisma.js";
import { BadRequestError, ConflictError, UnauthorizedError } from "../errors/AppError.js";
import { hocuspocus } from "../sync/hocuspocus.js";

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
    include: { document: true },
    orderBy: { document: { createdAt: "desc" } },
  });

  res.status(200).json({
    documents: memberships.map(({ document, role }) => ({
      id: document.id,
      title: document.title,
      ownerId: document.ownerId,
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
      },
    }),
    ...(input.data.conflictSections?.length
      ? [
          prisma.auditLog.create({
            data: {
              documentId,
              userId: req.auth.userId,
              event: `document_branch_merge_conflicts:${input.data.conflictSections.length}`,
            },
          }),
        ]
      : []),
  ]);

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
  if (!document || !role) {
    throw new BadRequestError("Document is unavailable", "DOCUMENT_NOT_FOUND");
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

export async function addDocumentMember(req: Request, res: Response): Promise<void> {
  const documentId = req.params.documentId;
  const input = z.strictObject({
    userId: z.uuid(),
    role: z.enum(["EDITOR", "COMMENTER", "VIEWER"]),
  }).safeParse(req.body);
  if (typeof documentId !== "string" || !input.success) {
    throw new BadRequestError("Membership details are invalid", "INVALID_MEMBERSHIP");
  }

  try {
    const document = await prisma.document.findUnique({
      where: { id: documentId },
      select: { ownerId: true },
    });
    if (!document) {
      throw new BadRequestError("Document does not exist", "DOCUMENT_NOT_FOUND");
    }
    if (input.data.userId === document.ownerId) {
      throw new BadRequestError("The document owner must retain the owner role", "OWNER_ROLE_REQUIRED");
    }
    const member = await prisma.$transaction(async (transaction) => {
      const updatedMember = await transaction.documentMember.upsert({
        where: { documentId_userId: { documentId, userId: input.data.userId } },
        update: { role: input.data.role },
        create: {
          documentId,
          userId: input.data.userId,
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
        },
      });
      return updatedMember;
    });
    await closeDocumentAndBranchConnections(documentId);
    res.status(200).json({ member: { ...member.user, role: member.role } });
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "P2003") {
      throw new BadRequestError("User or document does not exist", "MEMBERSHIP_TARGET_NOT_FOUND");
    }
    throw error;
  }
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
  await prisma.$transaction([
    prisma.documentMember.delete({
      where: { documentId_userId: { documentId, userId: memberUserId } },
    }),
    prisma.auditLog.create({
      data: {
        documentId,
        userId: req.auth!.userId,
        event: "document_member_removed",
      },
    }),
  ]);
  await closeDocumentAndBranchConnections(documentId);
  res.status(204).end();
}
