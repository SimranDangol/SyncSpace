import { randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { BadRequestError, UnauthorizedError } from "../errors/AppError.js";
import { hocuspocus } from "../sync/hocuspocus.js";

const createDocumentSchema = z.strictObject({
  title: z.string().trim().min(1).max(120),
});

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
  await prisma.$transaction([
    prisma.auditLog.create({
      data: {
        documentId,
        userId: req.auth!.userId,
        event: "document_deleted",
      },
    }),
    prisma.collaborativeDocument.deleteMany({ where: { documentName: documentId } }),
    prisma.document.delete({ where: { id: documentId } }),
  ]);
  hocuspocus.closeConnections(documentId);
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
    hocuspocus.closeConnections(documentId);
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
  hocuspocus.closeConnections(documentId);
  res.status(204).end();
}
