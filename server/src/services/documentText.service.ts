import * as Y from "yjs";

/**
 * Plain-text extraction from stored Yjs snapshots. Mirrors the browser's
 * paragraph extraction so server features (sentence history, replay,
 * assistant) read exactly what editors see.
 */
export function nodeText(node: Y.XmlElement | Y.XmlText | Y.XmlHook): string {
  if (node instanceof Y.XmlText) {
    // toString() would wrap formatted runs in tags like <bold>…</bold>;
    // the delta carries the plain text directly.
    const delta = node.toDelta() as { insert?: unknown }[];
    return delta
      .map((op) => (typeof op.insert === "string" ? op.insert : ""))
      .join("");
  }
  if (node instanceof Y.XmlElement) {
    const separator =
      node.nodeName === "bulletList" || node.nodeName === "orderedList" ? " " : "";
    return node
      .toArray()
      .map(nodeText)
      .join(separator)
      .trim();
  }
  return "";
}

export function paragraphsFromYDoc(doc: Y.Doc): string[] {
  return doc.getXmlFragment("default").toArray().map(nodeText);
}

export function paragraphsFromSnapshot(snapshot: Uint8Array): string[] {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, snapshot);
    return paragraphsFromYDoc(doc);
  } catch {
    return [];
  } finally {
    doc.destroy();
  }
}

export function splitSentences(paragraph: string): string[] {
  const trimmed = paragraph.trim();
  if (!trimmed) return [];
  const matches = trimmed.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g);
  if (!matches) return [trimmed];
  return matches.map((sentence) => sentence.trim()).filter(Boolean);
}

export function firstSentence(paragraph: string): string {
  return splitSentences(paragraph)[0] ?? paragraph.trim();
}
