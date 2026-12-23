import { closeDatabase } from "../database.js";
import { prisma } from "../lib/prisma.js";

export async function initializeDatabase(): Promise<void> {
  await prisma.$connect();
}

export async function closeDatabaseConnections(): Promise<void> {
  await closeDatabase();
}
