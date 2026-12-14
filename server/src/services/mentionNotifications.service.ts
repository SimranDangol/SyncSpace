import { Resend } from "resend";
import { config } from "../config.js";
import { logger } from "../logger.js";
import { prisma } from "../lib/prisma.js";

/**
 * Emails mentioned members about a new comment. Best-effort by design: when
 * Resend is not configured, or a member has no verified email, the in-app
 * mention is the notification and nothing fails.
 */
export async function notifyMentionedMembers(input: {
  documentId: string;
  authorId: string;
  body: string;
  mentionIds: string[];
}): Promise<{ sent: number }> {
  if (input.mentionIds.length === 0) return { sent: 0 };
  if (!config.resendApiKey) {
    logger.info("Mention email skipped: RESEND_API_KEY is not configured", {
      documentId: input.documentId,
      mentions: input.mentionIds.length,
    });
    return { sent: 0 };
  }

  const [author, document, recipients] = await Promise.all([
    prisma.user.findUnique({
      where: { id: input.authorId },
      select: { displayName: true },
    }),
    prisma.document.findUnique({
      where: { id: input.documentId },
      select: { title: true },
    }),
    prisma.user.findMany({
      where: {
        id: { in: input.mentionIds },
        email: { not: null },
        emailVerifiedAt: { not: null },
      },
      select: { email: true },
    }),
  ]);

  const title = document?.title ?? "a SyncSpace document";
  const authorName = author?.displayName ?? "A member";
  const excerpt = input.body.length > 300 ? `${input.body.slice(0, 300)}…` : input.body;
  const resend = new Resend(config.resendApiKey);
  let sent = 0;

  for (const recipient of recipients) {
    if (!recipient.email) continue;
    const { error } = await resend.emails.send({
      from: config.emailFrom,
      to: recipient.email,
      subject: `You were mentioned in ${title}`,
      text: `${authorName} mentioned you in ${title}:\n\n${excerpt}`,
    });
    if (error) {
      logger.error("Mention email failed", {
        documentId: input.documentId,
        providerError: { name: error.name, message: error.message },
      });
    } else {
      sent += 1;
    }
  }

  return { sent };
}
