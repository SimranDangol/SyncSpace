import type { ResolvedPos } from "@tiptap/pm/model";
import type { Selection } from "@tiptap/pm/state";

export function createSafeTextSelection(
  anchor: ResolvedPos,
  head: ResolvedPos,
): Selection;
