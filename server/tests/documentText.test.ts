process.env.DATABASE_URL ??= "postgresql://user:password@localhost:5432/syncspace_test";
process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-chars!!";

import assert from "node:assert/strict";
import { test } from "node:test";
import * as Y from "yjs";
import {
  paragraphsFromYDoc,
  splitSentences,
} from "../src/services/documentText.service.js";

function paragraphWithText(text: string): Y.XmlElement {
  const paragraph = new Y.XmlElement("paragraph");
  const content = new Y.XmlText();
  content.insert(0, text);
  paragraph.insert(0, [content]);
  return paragraph;
}

test("paragraphsFromYDoc reads top-level block text", () => {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  fragment.insert(0, [
    paragraphWithText("Hello world."),
    paragraphWithText("Second paragraph stays intact."),
  ]);

  assert.deepEqual(paragraphsFromYDoc(doc), [
    "Hello world.",
    "Second paragraph stays intact.",
  ]);
  doc.destroy();
});

test("paragraphsFromYDoc merges formatted runs into one string", () => {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement("paragraph");
  const content = new Y.XmlText();
  content.applyDelta([
    { insert: "Plain " },
    { insert: "bold", attributes: { bold: true } },
    { insert: " tail." },
  ]);
  paragraph.insert(0, [content]);
  doc.getXmlFragment("default").insert(0, [paragraph]);

  assert.deepEqual(paragraphsFromYDoc(doc), ["Plain bold tail."]);
  doc.destroy();
});

test("splitSentences splits on sentence punctuation", () => {
  assert.deepEqual(splitSentences("One here. Two there! Is it three?"), [
    "One here.",
    "Two there!",
    "Is it three?",
  ]);
});

test("splitSentences keeps an unpunctuated paragraph whole", () => {
  assert.deepEqual(splitSentences("branch only paragraph"), ["branch only paragraph"]);
});

test("splitSentences returns nothing for empty text", () => {
  assert.deepEqual(splitSentences("   "), []);
});
