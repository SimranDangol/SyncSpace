import { createHash, randomBytes } from "node:crypto";
import { Resend } from "resend";
import { AppError } from "../errors/AppError.js";
import { config } from "../config.js";
import { logger } from "../logger.js";
import { prisma } from "../lib/prisma.js";

const TOKEN_LIFETIME_MS = 30 * 60 * 1000;

function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export async function sendVerificationEmail(
  user: { id: string; email: string },
): Promise<void> {
  if (!config.resendApiKey) {
    logger.error("Verification email configuration is missing", {
      missing: "RESEND_API_KEY",
    });
    throw new AppError(
      503,
      "EMAIL_DELIVERY_FAILED",
      "Verification email is not configured. Contact the administrator.",
    );
  }

  const token = randomBytes(32).toString("base64url");
  await prisma.emailVerificationToken.deleteMany({ where: { userId: user.id } });
  await prisma.emailVerificationToken.create({
    data: {
      userId: user.id,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + TOKEN_LIFETIME_MS),
    },
  });

  const verificationUrl = new URL("/verify-email", config.appUrl);
  verificationUrl.searchParams.set("token", token);
  const resend = new Resend(config.resendApiKey);
  const { error } = await resend.emails.send({
    from: config.emailFrom,
    to: user.email,
    subject: "Verify your SyncSpace email",
    text: `Verify your email within 30 minutes: ${verificationUrl.toString()}`,
    html: `<p>Verify your SyncSpace email within 30 minutes:</p><p><a href="${verificationUrl.toString()}">Verify email</a></p>`,
  });

  if (error) {
    await prisma.emailVerificationToken.deleteMany({ where: { tokenHash: hashToken(token) } });
    logger.error("Resend rejected verification email", {
      providerError: {
        name: error.name,
        message: error.message,
        statusCode: error.statusCode,
      },
    });
    throw new AppError(
      503,
      "EMAIL_DELIVERY_FAILED",
      "Unable to send verification email. Check the sender configuration and try again.",
    );
  }
}

export async function verifyEmailToken(token: string): Promise<boolean> {
  const tokenHash = hashToken(token);
  const record = await prisma.emailVerificationToken.findUnique({
    where: { tokenHash },
    include: { user: true },
  });
  if (!record || record.expiresAt <= new Date()) {
    if (record) {
      await prisma.emailVerificationToken.delete({ where: { id: record.id } });
    }
    return false;
  }

  await prisma.$transaction([
    prisma.user.update({
      where: { id: record.userId },
      data: { emailVerifiedAt: new Date() },
    }),
    prisma.documentMember.upsert({
      where: {
        documentId_userId: { documentId: "syncspace-demo", userId: record.userId },
      },
      update: {},
      create: {
        documentId: "syncspace-demo",
        userId: record.userId,
        role: "EDITOR",
      },
    }),
    prisma.emailVerificationToken.deleteMany({ where: { userId: record.userId } }),
  ]);
  return true;
}
