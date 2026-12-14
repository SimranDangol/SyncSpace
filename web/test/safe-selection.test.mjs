import assert from "node:assert/strict";
import test from "node:test";
import { Schema } from "@tiptap/pm/model";
import { Selection, TextSelection } from "@tiptap/pm/state";
import { createSafeTextSelection } from "../app/safeSelection.js";

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { content: "text*", group: "block" },
    text: { group: "inline" },
    bulletList: { content: "listItem+", group: "block" },
    listItem: { content: "paragraph block*" },
  },
});

function makeListDocument() {
  return schema.node("doc", null, [
    schema.node("bulletList", null, [
      schema.node("listItem", null, [
        schema.node("paragraph", null, [schema.text("item")]),
      ]),
    ]),
  ]);
}

test("selection inside a list container moves to valid inline content without warning", () => {
  const document = makeListDocument();
  const invalidAnchor = document.resolve(1);
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args);

  try {
    const selection = createSafeTextSelection(invalidAnchor, invalidAnchor);
    assert.ok(selection instanceof Selection);
    assert.equal(selection.$from.parent.inlineContent, true);
    assert.deepEqual(warnings, []);
  } finally {
    console.warn = originalWarn;
  }
});

test("valid inline selections retain text-selection behavior", () => {
  const document = makeListDocument();
  const anchor = document.resolve(4);
  const head = document.resolve(5);

  assert.ok(createSafeTextSelection(anchor, head) instanceof TextSelection);
});
