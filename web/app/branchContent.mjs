/**
 * Paragraph-level helpers for document branching.
 *
 * A branch stores the plain text of each top-level block at creation time.
 * Comparing those baseline strings with the current main and branch blocks
 * lets the UI highlight changes and warn when both documents edited the same
 * paragraph.
 */

/**
 * Extract readable text from a Tiptap/ProseMirror JSON node.
 */
export function nodeText(node) {
  if (!node || typeof node !== "object") return "";
  if (typeof node.text === "string") return node.text;
  const content = Array.isArray(node.content) ? node.content : [];
  const separator = node.type === "bulletList" || node.type === "orderedList" ? " " : "";
  return content.map(nodeText).join(separator).trim();
}

/**
 * Convert a Tiptap document JSON into ordered paragraph text.
 */
export function paragraphsFromDocJson(docJson) {
  const content = Array.isArray(docJson?.content) ? docJson.content : [];
  return content.map((node) => nodeText(node));
}

export const PARAGRAPH_STATUS = {
  UNCHANGED: "unchanged",
  ALREADY_MERGED: "already-merged",
  BRANCH_CHANGED: "branch-changed",
  CONFLICT: "conflict",
};

/**
 * Compare branch paragraphs against the branch baseline and the current main
 * document.
 *
 * - `unchanged`: branch paragraph still matches the baseline.
 * - `already-merged`: main already contains the branch paragraph text.
 * - `branch-changed`: only the branch changed this paragraph; safe to merge.
 * - `conflict`: main and branch both changed the same paragraph.
 */
export function compareParagraphs(base, main, branch) {
  return branch.map((text, index) => {
    const baseText = base[index] ?? "";
    const mainText = main[index];

    let status;
    if (text === baseText) {
      status = PARAGRAPH_STATUS.UNCHANGED;
    } else if (mainText === text) {
      status = PARAGRAPH_STATUS.ALREADY_MERGED;
    } else if (mainText === undefined || mainText === baseText) {
      status = PARAGRAPH_STATUS.BRANCH_CHANGED;
    } else {
      status = PARAGRAPH_STATUS.CONFLICT;
    }

    return { index, text, baseText, mainText: mainText ?? "", status };
  });
}

/**
 * Default selection for a comparison. Unchanged and already-merged rows start
 * unselected; changed rows start selected; conflicts start unselected so a
 * human must opt in.
 */
export function defaultMergeSelection(rows) {
  return rows
    .filter((row) => row.status === PARAGRAPH_STATUS.BRANCH_CHANGED)
    .map((row) => row.index);
}

/**
 * Compute the next merge selection when comparison rows change.
 *
 * Newly changed paragraphs are selected automatically, changed paragraphs the
 * user deselected stay deselected, and conflicted, unchanged, or already-merged
 * rows are never selected automatically.
 */
export function nextMergeSelection(previous, previousStatuses, rows, isInitial = false) {
  if (isInitial) {
    return {
      selected: new Set(defaultMergeSelection(rows)),
      statuses: new Map(rows.map((row) => [row.index, row.status])),
    };
  }

  const selected = new Set(
    [...previous].filter((index) => rows.some((row) => row.index === index)),
  );
  for (const row of rows) {
    const wasStatus = previousStatuses.get(row.index);
    if (
      row.status === PARAGRAPH_STATUS.BRANCH_CHANGED &&
      wasStatus !== PARAGRAPH_STATUS.BRANCH_CHANGED
    ) {
      selected.add(row.index);
    }
    if (
      row.status === PARAGRAPH_STATUS.UNCHANGED ||
      row.status === PARAGRAPH_STATUS.ALREADY_MERGED
    ) {
      selected.delete(row.index);
    }
    if (
      row.status === PARAGRAPH_STATUS.CONFLICT &&
      wasStatus !== PARAGRAPH_STATUS.CONFLICT
    ) {
      selected.delete(row.index);
    }
  }

  return {
    selected,
    statuses: new Map(rows.map((row) => [row.index, row.status])),
  };
}
