import { closeDatabase } from "../database.js";
import { prisma } from "../lib/prisma.js";
import { seedDemoUsers } from "./demoUsers.service.js";

export async function initializeDatabase(): Promise<void> {
  await prisma.$connect();
  await seedDemoUsers();
}

export async function closeDatabaseConnections(): Promise<void> {
  await closeDatabase();
}
