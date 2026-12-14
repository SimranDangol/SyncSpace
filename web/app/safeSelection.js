import { Selection, TextSelection } from "@tiptap/pm/state";

export function createSafeTextSelection(anchor, head) {
  if (anchor.parent.inlineContent && head.parent.inlineContent) {
    return TextSelection.between(anchor, head);
  }

  const direction = head.pos >= anchor.pos ? 1 : -1;
  return Selection.near(anchor, direction);
}
