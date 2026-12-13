import { closeDatabaseConnections } from "../src/services/database.service.js";
import { prisma } from "../src/lib/prisma.js";
import { seedDemoUsers } from "../src/services/demoUsers.service.js";

try {
  await prisma.$connect();
  await seedDemoUsers();
} finally {
  await closeDatabaseConnections();
}
