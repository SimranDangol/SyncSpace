export type ParagraphStatus =
  | "unchanged"
  | "already-merged"
  | "branch-changed"
  | "conflict";

export type ParagraphComparison = {
  index: number;
  text: string;
  baseText: string;
  mainText: string;
  status: ParagraphStatus;
};

export const PARAGRAPH_STATUS: {
  UNCHANGED: "unchanged";
  ALREADY_MERGED: "already-merged";
  BRANCH_CHANGED: "branch-changed";
  CONFLICT: "conflict";
};

export function nodeText(node: unknown): string;
export function paragraphsFromDocJson(docJson: unknown): string[];
export function compareParagraphs(
  base: string[],
  main: string[],
  branch: string[],
): ParagraphComparison[];
export function defaultMergeSelection(rows: ParagraphComparison[]): number[];
