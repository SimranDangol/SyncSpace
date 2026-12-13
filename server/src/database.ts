import { prisma } from "./lib/prisma.js";

const pendingStores = new Set<Promise<void>>();

export async function fetchDocumentState(
  documentName: string,
): Promise<Uint8Array | null> {
  const document = await prisma.collaborativeDocument.findUnique({
    where: { documentName },
    select: { state: true },
  });
  return document?.state ?? null;
}

export async function storeDocumentState(
  documentName: string,
  state: Uint8Array,
): Promise<void> {
  const write = prisma.collaborativeDocument.upsert({
    where: { documentName },
    create: { documentName, state: Buffer.from(state) },
    update: { state: Buffer.from(state), updatedAt: new Date() },
  }).then(() => undefined);

  pendingStores.add(write);
  try {
    await write;
  } finally {
    pendingStores.delete(write);
  }
}

export async function waitForPendingDocumentStores(): Promise<void> {
  const results = await Promise.allSettled([...pendingStores]);
  const failedStore = results.find(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  if (failedStore) throw failedStore.reason;
}

export async function closeDatabase(): Promise<void> {
  await waitForPendingDocumentStores();
  await prisma.$disconnect();
}
