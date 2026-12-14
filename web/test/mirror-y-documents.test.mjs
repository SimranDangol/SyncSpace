import assert from "node:assert/strict";
import test from "node:test";
import * as Y from "yjs";
import { linkYDocuments } from "../app/mirrorYDocuments.mjs";

test("side-by-side demo editors mirror edits through the shared Yjs document", () => {
  const primary = new Y.Doc();
  const companion = new Y.Doc();
  primary.getText("content").insert(0, "Shared draft");

  const unlink = linkYDocuments(primary, companion);
  try {
    assert.equal(companion.getText("content").toString(), "Shared draft");

    companion.getText("content").insert(12, " from the second editor");
    assert.equal(
      primary.getText("content").toString(),
      "Shared draft from the second editor",
    );

    primary.getText("content").insert(0, "Updated: ");
    assert.equal(
      companion.getText("content").toString(),
      "Updated: Shared draft from the second editor",
    );
  } finally {
    unlink();
    primary.destroy();
    companion.destroy();
  }
});
