import { prisma } from "../lib/prisma.js";

const DEMO_USERS = [
  { id: "00000000-0000-4000-8000-000000000001", username: "owner", displayName: "Owner" },
  { id: "00000000-0000-4000-8000-000000000002", username: "editor", displayName: "Editor" },
  { id: "00000000-0000-4000-8000-000000000003", username: "viewer", displayName: "Viewer" },
] as const;

export async function seedDemoUsers(): Promise<void> {
  for (const user of DEMO_USERS) {
    await prisma.user.upsert({
      where: { username: user.username },
      update: { displayName: user.displayName },
      create: user,
    });
  }

  const [owner, editor, viewer] = DEMO_USERS;
  const demoDocument = await prisma.document.findUnique({
    where: { id: "syncspace-demo" },
    select: { id: true },
  });
  if (!demoDocument) {
    await prisma.$transaction(async (transaction) => {
      await transaction.document.create({
        data: {
          id: "syncspace-demo",
          title: "Shared demo room",
          ownerId: owner.id,
        },
      });
      await transaction.documentMember.createMany({
        data: [
          { documentId: "syncspace-demo", userId: owner.id, role: "OWNER" },
          { documentId: "syncspace-demo", userId: editor.id, role: "EDITOR" },
          { documentId: "syncspace-demo", userId: viewer.id, role: "VIEWER" },
        ],
      });
    });
  }
}
