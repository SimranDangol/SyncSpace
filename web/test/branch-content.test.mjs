import assert from "node:assert/strict";
import test from "node:test";
import {
  PARAGRAPH_STATUS,
  compareParagraphs,
  defaultMergeSelection,
  nodeText,
  paragraphsFromDocJson,
} from "../app/branchContent.mjs";

test("branch content helpers read paragraph text from Tiptap JSON", () => {
  const doc = {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "First" }] },
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Plan" }] },
      { type: "paragraph" },
    ],
  };

  assert.deepEqual(paragraphsFromDocJson(doc), ["First", "Plan", ""]);
  assert.equal(nodeText({ type: "text", text: "Hello" }), "Hello");
  assert.equal(nodeText(null), "");
});

test("comparison distinguishes branch changes, merges, and conflicts", () => {
  const base = ["Intro", "Budget", "Risks"];
  const main = ["Intro", "Budget raised", "Risks"];
  const branch = ["Intro", "Budget lowered", "Risks", "Appendix"];

  const rows = compareParagraphs(base, main, branch);

  assert.equal(rows[0]?.status, PARAGRAPH_STATUS.UNCHANGED);
  assert.equal(rows[1]?.status, PARAGRAPH_STATUS.CONFLICT);
  assert.equal(rows[2]?.status, PARAGRAPH_STATUS.UNCHANGED);
  assert.equal(rows[3]?.status, PARAGRAPH_STATUS.BRANCH_CHANGED);

  assert.deepEqual(defaultMergeSelection(rows), [3]);
});

test("a paragraph already present in main is not offered again", () => {
  const rows = compareParagraphs(["Intro"], ["Intro updated"], ["Intro updated"]);
  assert.equal(rows[0]?.status, PARAGRAPH_STATUS.ALREADY_MERGED);
  assert.deepEqual(defaultMergeSelection(rows), []);
});
