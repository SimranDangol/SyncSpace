import { prisma } from "../lib/prisma.js";

const DEMO_USERS = [
  { id: "00000000-0000-4000-8000-000000000001", username: "owner", displayName: "Alice" },
  { id: "00000000-0000-4000-8000-000000000002", username: "editor", displayName: "Bo" },
  { id: "00000000-0000-4000-8000-000000000003", username: "viewer", displayName: "Sam" },
] as const;

function isPrismaUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "P2002";
}

export async function seedDemoUsers(): Promise<void> {
  // Concurrent callers (parallel test files on a fresh DB) can both observe
  // the demo rows as missing and race to insert them. A P2002 then means the
  // winning caller committed meanwhile, so retry: its rows are now visible
  // and the inserts above become no-ops instead of crashing the caller.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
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
              title: "Project notes",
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
      return;
    } catch (error) {
      if (attempt < 2 && isPrismaUniqueViolation(error)) continue;
      throw error;
    }
  }
}
