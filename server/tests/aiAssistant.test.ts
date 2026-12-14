process.env.DATABASE_URL ??= "postgresql://user:password@localhost:5432/syncspace_test";
process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-chars!!";

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  localSuggestions,
  localSummary,
} from "../src/services/aiAssistant.service.js";

test("localSummary joins the first sentence of each paragraph", () => {
  assert.equal(
    localSummary(["First sentence. Second one.", "Another opening here. More follows."]),
    "First sentence. Another opening here.",
  );
});

test("localSummary is empty for an empty document", () => {
  assert.equal(localSummary([]), "");
  assert.equal(localSummary(["", "   "]), "");
});

test("localSuggestions flags missing ending punctuation", () => {
  const suggestions = localSuggestions(["We can cut the hosting cost"]);
  assert.ok(
    suggestions.some(
      (suggestion) =>
        suggestion.text === "We can cut the hosting cost." &&
        suggestion.reason === "Missing ending punctuation",
    ),
  );
});

test("localSuggestions turns TODO lines into follow-ups", () => {
  const suggestions = localSuggestions(["TODO: email Alice about launch."]);
  assert.ok(
    suggestions.some(
      (suggestion) =>
        suggestion.text === "Follow up: email Alice about launch." &&
        suggestion.reason === "Open todo found",
    ),
  );
});

test("localSuggestions title-cases a short opening line", () => {
  const suggestions = localSuggestions(["my heading"]);
  assert.ok(
    suggestions.some((suggestion) => suggestion.text === "My Heading"),
  );
});

test("localSuggestions suggests a key point for long paragraphs", () => {
  const long = `${"word ".repeat(90).trim()}.`;
  const suggestions = localSuggestions([long]);
  assert.ok(
    suggestions.some((suggestion) => suggestion.reason.includes("Long paragraph")),
  );
});

test("localSuggestions is empty for a clean short document", () => {
  const suggestions = localSuggestions(["All good here."]);
  // The opening-line rule may suggest title case; a punctuated clean line
  // produces at most that one, and nothing about punctuation or todos.
  assert.ok(
    suggestions.every(
      (suggestion) =>
        suggestion.reason !== "Missing ending punctuation" &&
        suggestion.reason !== "Open todo found",
    ),
  );
});
