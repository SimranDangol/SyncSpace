import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client.js";
import { config } from "../config.js";
import { logger } from "../logger.js";

const adapter = new PrismaPg(config.databaseUrl, {
  onPoolError: (error) => logger.error("Unexpected PostgreSQL pool error", { error }),
});

export const prisma = new PrismaClient({ adapter });
