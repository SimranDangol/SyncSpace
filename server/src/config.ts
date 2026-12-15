import "dotenv/config";
import { z } from "zod";

// No localhost/secret defaults: deployment must provide every required
// value through the environment (see server README). Optional integrations
// (Resend, Gemini) stay optional, but their URL/sender settings are
// required rather than silently defaulting.
const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]),
  PORT: z.coerce.number().int().min(1).max(65535),
  CORS_ORIGIN: z.string().trim().min(1),
  DATABASE_URL: z.string().url(),
  JWT_SECRET: z.string().min(32),
  APP_URL: z.string().url(),
  RESEND_API_KEY: z.string().trim().optional(),
  EMAIL_FROM: z.string().trim().min(3),
  GEMINI_API_KEY: z.string().trim().optional(),
  GEMINI_MODEL: z.string().trim().optional(),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error("Invalid server environment configuration:", parsed.error.flatten().fieldErrors);
  process.exit(1);
}

const corsOrigins = parsed.data.CORS_ORIGIN.split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

/**
 * Validated runtime configuration for the SyncSpace Express + Hocuspocus server.
 */
export const config = Object.freeze({
  nodeEnv: parsed.data.NODE_ENV,
  port: parsed.data.PORT,
  corsOrigins,
  databaseUrl: parsed.data.DATABASE_URL,
  jwtSecret: parsed.data.JWT_SECRET,
  appUrl: parsed.data.APP_URL,
  resendApiKey: parsed.data.RESEND_API_KEY,
  emailFrom: parsed.data.EMAIL_FROM,
  geminiApiKey: parsed.data.GEMINI_API_KEY,
  // gemini-2.5-flash was shut down for new projects on 2026-12-01 (404);
  // its Google-recommended replacement is gemini-3.5-flash-lite. Override
  // with GEMINI_MODEL when Google retires this one too.
  geminiModel: parsed.data.GEMINI_MODEL || "gemini-3.5-flash-lite",
});
