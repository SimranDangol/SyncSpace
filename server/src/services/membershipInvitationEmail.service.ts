import { Resend } from "resend";
import { config } from "../config.js";
import { logger } from "../logger.js";

export type MembershipInvitationEmailStatus =
  | "sent"
  | "not_configured"
  | "failed"
  | "disabled"
  | "unavailable";

export function buildMembershipInvitationEmail(input: {
  appUrl: string;
  documentTitle: string;
  inviterName: string;
  role: string;
}): { subject: string; text: string } {
  return {
    subject: `You have access to ${input.documentTitle} on SyncSpace`,
    text: `${input.inviterName} added you to "${input.documentTitle}" as a ${input.role.toLowerCase()}.\n\nSign in to SyncSpace with this email address to open the document:\n${input.appUrl}`,
  };
}

export async function sendMembershipInvitationEmail(input: {
  documentId: string;
  documentTitle: string;
  inviterName: string;
  recipientEmail: string | null;
  role: string;
}): Promise<MembershipInvitationEmailStatus> {
  if (!input.recipientEmail) return "unavailable";
  if (config.nodeEnv === "test") return "disabled";
  if (!config.resendApiKey) {
    logger.info("Membership invitation email skipped: RESEND_API_KEY is not configured", {
      documentId: input.documentId,
    });
    return "not_configured";
  }

  const resend = new Resend(config.resendApiKey);
  const email = buildMembershipInvitationEmail({
    appUrl: config.appUrl,
    documentTitle: input.documentTitle,
    inviterName: input.inviterName,
    role: input.role,
  });

  try {
    const { error } = await resend.emails.send({
      from: config.emailFrom,
      to: input.recipientEmail,
      ...email,
    });
    if (error) {
      logger.error("Membership invitation email failed", {
        documentId: input.documentId,
        providerError: { name: error.name, message: error.message },
      });
      return "failed";
    }
    return "sent";
  } catch (error) {
    logger.error("Membership invitation email failed", {
      documentId: input.documentId,
      error: error instanceof Error ? { name: error.name, message: error.message } : String(error),
    });
    return "failed";
  }
}
