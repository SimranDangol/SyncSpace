import type { DocumentRole } from "../generated/prisma/client.js";
import { prisma } from "../lib/prisma.js";

export async function findDocumentRole(
  documentId: string,
  userId: string,
): Promise<DocumentRole | null> {
  const directMember = await prisma.documentMember.findUnique({
    where: { documentId_userId: { documentId, userId } },
    select: { role: true },
  });
  if (directMember) return directMember.role;

  const branch = await prisma.documentBranch.findUnique({
    where: { documentName: documentId },
    select: { documentId: true },
  });
  if (!branch) return null;

  const parentMember = await prisma.documentMember.findUnique({
    where: {
      documentId_userId: { documentId: branch.documentId, userId },
    },
    select: { role: true },
  });
  return parentMember?.role ?? null;
}

/**
 * The authenticated editor demo uses one shared room. New accounts join as editors;
 * existing demo users retain the owner/editor/viewer roles seeded at startup.
 */
export async function ensureDemoRoomMembership(userId: string): Promise<void> {
  await prisma.documentMember.upsert({
    where: { documentId_userId: { documentId: "syncspace-demo", userId } },
    update: {},
    create: { documentId: "syncspace-demo", userId, role: "EDITOR" },
  });
}

export async function recordAuditEvent(
  documentId: string | null,
  userId: string | null,
  event: string,
  options: { description?: string; visible?: boolean } = {},
): Promise<void> {
  await prisma.auditLog.create({
    data: {
      documentId,
      userId,
      event,
      description: options.description ?? null,
      visible: options.visible ?? false,
    },
  });
}
