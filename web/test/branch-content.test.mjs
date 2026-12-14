import assert from "node:assert/strict";
import test from "node:test";
import {
  PARAGRAPH_STATUS,
  compareParagraphs,
  defaultMergeSelection,
  nextMergeSelection,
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

test("initial selection checks branch changes but never conflicts", () => {
  const rows = compareParagraphs(
    ["Intro", "Budget", "Risks"],
    ["Intro", "Budget raised", "Risks"],
    ["Intro", "Budget lowered", "Risks", "Appendix"],
  );

  const { selected } = nextMergeSelection(new Set(), new Map(), rows, true);

  assert.deepEqual([...selected], [3]);
});

test("a newly changed paragraph is auto-selected exactly once", () => {
  const initialRows = compareParagraphs(["Intro"], ["Intro"], ["Intro"]);
  const initial = nextMergeSelection(new Set(), new Map(), initialRows, true);

  const editedRows = compareParagraphs(["Intro"], ["Intro"], ["Intro", "New idea"]);
  const next = nextMergeSelection(
    initial.selected,
    initial.statuses,
    editedRows,
  );

  assert.deepEqual([...next.selected], [1]);

  const repeated = nextMergeSelection(
    next.selected,
    next.statuses,
    compareParagraphs(["Intro"], ["Intro"], ["Intro", "New idea"]),
  );
  assert.deepEqual([...repeated.selected], [1]);
});

test("a changed paragraph the user deselected is not re-selected", () => {
  const rows = compareParagraphs(["Intro"], ["Intro"], ["Intro", "New idea"]);
  const initial = nextMergeSelection(new Set(), new Map(), rows, true);
  const deselected = new Set([...initial.selected].filter((index) => index !== 1));

  const next = nextMergeSelection(deselected, initial.statuses, rows);

  assert.deepEqual([...next.selected], []);
});

test("a new conflict is never auto-selected", () => {
  const initialRows = compareParagraphs(["Intro"], ["Intro"], ["Intro", "Branch idea"]);
  const initial = nextMergeSelection(new Set(), new Map(), initialRows, true);

  const conflictRows = compareParagraphs(
    ["Intro"],
    ["Intro", "Main idea"],
    ["Intro", "Branch idea"],
  );
  const next = nextMergeSelection(initial.selected, initial.statuses, conflictRows);

  assert.deepEqual([...next.selected], []);
});

test("selection drops rows removed from the branch", () => {
  const rows = compareParagraphs(
    ["Intro", "Budget"],
    ["Intro", "Budget"],
    ["Intro", "Branch idea", "Extra"],
  );
  const initial = nextMergeSelection(new Set(), new Map(), rows, true);
  assert.deepEqual([...initial.selected], [1, 2]);

  const shorterRows = compareParagraphs(["Intro", "Budget"], ["Intro", "Budget"], ["Intro"]);
  const next = nextMergeSelection(initial.selected, initial.statuses, shorterRows);

  assert.deepEqual([...next.selected], []);
});
