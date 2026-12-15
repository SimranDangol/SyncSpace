import { clearDocument, IndexeddbPersistence, storeState } from "y-indexeddb";
import * as Y from "yjs";

export type RecoveryOutcome = "demoted" | "access-denied";
export type RecoveryStatus = "pending" | "complete";

export type PrivateRecoveryCopy = {
  outcome: RecoveryOutcome;
  status: RecoveryStatus;
  text: string;
};

const PRIVATE_COPY_PREFIX = "syncspace:private-copy:";
const STATUS_KEY = "recovery-status";
const OUTCOME_KEY = "recovery-outcome";
const TEXT_KEY = "recovery-text";

function privateCopyName(userId: string, documentName: string): string {
  return `${PRIVATE_COPY_PREFIX}${userId}:${documentName}`;
}

function extractDocumentText(document: Y.Doc): string {
  return document
    .getXmlFragment("default")
    .toString()
    .replace(/<\/(?:paragraph|heading|listItem|blockquote|codeBlock)>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();
}

async function openPrivateCopy(userId: string, documentName: string): Promise<{
  document: Y.Doc;
  persistence: IndexeddbPersistence;
}> {
  const document = new Y.Doc();
  const persistence = new IndexeddbPersistence(privateCopyName(userId, documentName), document);
  await persistence.whenSynced;
  return { document, persistence };
}

export async function readPrivateRecoveryCopy(
  userId: string,
  documentName: string,
): Promise<PrivateRecoveryCopy | null> {
  const { document, persistence } = await openPrivateCopy(userId, documentName);
  try {
    const status = await persistence.get(STATUS_KEY);
    const outcome = await persistence.get(OUTCOME_KEY);
    const savedText = await persistence.get(TEXT_KEY);
    const documentText = extractDocumentText(document);
    if (
      (status !== "pending" && status !== "complete") ||
      (outcome !== "demoted" && outcome !== "access-denied") ||
      typeof savedText !== "string" ||
      documentText !== savedText
    ) {
      return null;
    }
    return { status, outcome, text: savedText };
  } finally {
    await persistence.destroy();
    document.destroy();
  }
}

export async function savePrivateRecoveryCopy(
  sourceDocument: Y.Doc,
  userId: string,
  outcome: RecoveryOutcome,
  documentName: string,
): Promise<string> {
  const sourceUpdate = Y.encodeStateAsUpdate(sourceDocument);
  const { document, persistence } = await openPrivateCopy(userId, documentName);
  let expectedSnapshot: string;
  let savedText: string;

  try {
    Y.applyUpdate(document, sourceUpdate);
    expectedSnapshot = document.getXmlFragment("default").toString();
    savedText = extractDocumentText(document);
    await storeState(persistence, true);
    // Do not mark the copy recoverable until a separate reopen verifies it.
    await persistence.set(STATUS_KEY, "copy-writing");
    await persistence.set(OUTCOME_KEY, outcome);
    await persistence.set(TEXT_KEY, savedText);
  } finally {
    await persistence.destroy();
    document.destroy();
  }

  // Reopen the separate database and verify the copied Yjs content and marker
  // before allowing the shared local database to be cleared.
  const verification = await openPrivateCopy(userId, documentName);
  try {
    const status = await verification.persistence.get(STATUS_KEY);
    const savedSnapshot = verification.document.getXmlFragment("default").toString();
    const savedText = await verification.persistence.get(TEXT_KEY);
    if (
      status !== "copy-writing" ||
      savedSnapshot !== expectedSnapshot ||
      savedText !== extractDocumentText(verification.document)
    ) {
      throw new Error("Private recovery copy could not be verified");
    }
  } finally {
    await verification.persistence.destroy();
    verification.document.destroy();
  }

  await markPrivateRecoveryPending(userId, documentName);
  return savedText;
}

async function markPrivateRecoveryPending(userId: string, documentName: string): Promise<void> {
  const { document, persistence } = await openPrivateCopy(userId, documentName);
  try {
    if (typeof (await persistence.get(TEXT_KEY)) !== "string") {
      throw new Error("Private recovery text is missing");
    }
    await persistence.set(STATUS_KEY, "pending");
  } finally {
    await persistence.destroy();
    document.destroy();
  }
}

export async function markPrivateRecoveryComplete(
  userId: string,
  documentName: string,
): Promise<void> {
  const { document, persistence } = await openPrivateCopy(userId, documentName);
  try {
    await persistence.set(STATUS_KEY, "complete");
  } finally {
    await persistence.destroy();
    document.destroy();
  }
}

export async function clearSharedLocalDocument(
  documentName: string,
): Promise<void> {
  await clearDocument(documentName);
}
