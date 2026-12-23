

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import request from "supertest";
import * as Y from "yjs";
import { createApp } from "../src/app.js";
import { createAccessToken } from "../src/auth/token.js";
import { fetchDocumentState, storeDocumentState } from "../src/database.js";
import { prisma } from "../src/lib/prisma.js";
import { initializeDatabase } from "../src/services/database.service.js";

// API integration tests run against the configured Postgres database and
// clean up their own fixtures. Without a reachable database they skip.
// Real query probe ($connect() alone is lazy and would falsely report ready).
const dbReady = await prisma
  .$queryRaw`SELECT 1`
  .then(() => true)
  .catch(() => false);
const skip = dbReady ? false : "requires a reachable DATABASE_URL";

const app = createApp();

let ownerUserId = "";
let ownerToken = "";
let tempUserId = "";
let tempUserToken = "";
let viewerUserId = "";
let viewerToken = "";
let documentId = "";
let signupUserId = "";

async function cleanupFixtures(): Promise<void> {
  if (documentId) {
    await prisma.collaborativeDocument.deleteMany({ where: { documentName: documentId } });
    await prisma.auditLog.deleteMany({ where: { documentId } });
    await prisma.document.deleteMany({ where: { id: documentId } });
  }
  if (tempUserId) {
    await prisma.user.deleteMany({ where: { id: tempUserId } });
  }
  if (viewerUserId) {
    await prisma.user.deleteMany({ where: { id: viewerUserId } });
  }
  if (ownerUserId) {
    await prisma.user.deleteMany({ where: { id: ownerUserId } });
  }
  if (signupUserId) {
    await prisma.user.deleteMany({ where: { id: signupUserId } });
  }
}

describe("documents API (integration)", { skip }, () => {
  before(async () => {
    await initializeDatabase();
  });

  test("fixtures: demo-login removed, owner signup, temp document, editor + viewer members", async () => {
    await request(app)
      .post("/auth/demo-login")
      .send({ username: "owner" })
      .expect(404);

    const ownerSignup = await request(app)
      .post("/auth/signup")
      .send({
        email: `apitest-owner-${randomUUID()}@example.com`,
        password: "test-password-123",
        displayName: "API Test Owner",
      })
      .expect(201);
    ownerUserId = ownerSignup.body.user.id as string;
    ownerToken = ownerSignup.body.token as string;
    assert.ok(ownerToken);

    const created = await prisma.user.create({
      data: { displayName: "API Test Member", username: `apitest-${randomUUID()}` },
    });
    tempUserId = created.id;
    tempUserToken = createAccessToken(tempUserId);

    const viewer = await prisma.user.create({
      data: {
        displayName: "API Test Viewer",
        email: `apitest-viewer-${randomUUID()}@example.com`,
      },
    });
    viewerUserId = viewer.id;
    viewerToken = createAccessToken(viewerUserId);

    const document = await request(app)
      .post("/documents")
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ title: "API test document" })
      .expect(201);
    documentId = document.body.document.id as string;
    assert.ok(documentId);

    await request(app)
      .put(`/documents/${documentId}/members`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ userId: tempUserId, role: "EDITOR" })
      .expect(200);
    const viewerInvite = await request(app)
      .put(`/documents/${documentId}/members`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ email: viewer.email, role: "VIEWER" })
      .expect(200);
    assert.equal(viewerInvite.body.emailNotificationStatus, "disabled");
  });

  test("signup is active immediately (no email verification, no Google routes)", async () => {
    const signedUp = await request(app)
      .post("/auth/signup")
      .send({
        email: `apitest-signup-${randomUUID()}@example.com`,
        password: "test-password-123",
        displayName: "API Test Signup",
      })
      .expect(201);
    signupUserId = signedUp.body.user.id as string;
    assert.ok(signedUp.body.token, "signup returns a token immediately");

    await request(app)
      .get("/auth/me")
      .set("Authorization", `Bearer ${signedUp.body.token}`)
      .expect(200);

    await request(app)
      .post("/auth/verify-email")
      .send({ token: "x".repeat(40) })
      .expect(404);
    await request(app).get("/auth/google").expect(404);
  });

  test("unauthenticated requests are rejected with 401", async () => {
    await request(app).get("/documents").expect(401);
  });

  test("a viewer cannot save a version (403)", async () => {
    await request(app)
      .post(`/documents/${documentId}/versions`)
      .set("Authorization", `Bearer ${viewerToken}`)
      .send({})
      .expect(403);
  });

  test("only the owner can delete a document", async () => {
    await request(app)
      .delete(`/documents/${documentId}`)
      .set("Authorization", `Bearer ${tempUserToken}`)
      .expect(403);
    await request(app)
      .delete(`/documents/${documentId}`)
      .set("Authorization", `Bearer ${viewerToken}`)
      .expect(403);
  });

  test("PATCH role change is owner-only, audited, and re-checked on the next request", async () => {
    await request(app)
      .patch(`/documents/${documentId}/members/${tempUserId}`)
      .set("Authorization", `Bearer ${viewerToken}`)
      .send({ role: "VIEWER" })
      .expect(403);

    const patched = await request(app)
      .patch(`/documents/${documentId}/members/${tempUserId}`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ role: "VIEWER" })
      .expect(200);
    assert.equal(patched.body.member.id, tempUserId);
    assert.equal(patched.body.member.role, "VIEWER");

    await request(app)
      .patch(`/documents/${documentId}/members/${randomUUID()}`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ role: "VIEWER" })
      .expect(404);

    const asMember = await request(app)
      .get(`/documents/${documentId}`)
      .set("Authorization", `Bearer ${tempUserToken}`)
      .expect(200);
    assert.equal(asMember.body.document.role, "VIEWER");
  });

  test("GET audit returns the technical trail to members and rejects non-members", async () => {
    const audit = await request(app)
      .get(`/documents/${documentId}/audit?limit=50`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .expect(200);
    assert.ok(Array.isArray(audit.body.audit));
    assert.ok(
      audit.body.audit.some((event: { event: string }) => event.event === "document_member_role_changed"),
      "audit should contain the role-change event",
    );
    assert.ok(
      audit.body.audit.some((event: { event: string }) => event.event === "api_access_rejected"),
      "audit should contain the rejected viewer attempt",
    );

    const outsiderToken = createAccessToken(randomUUID());
    await request(app)
      .get(`/documents/${documentId}/audit`)
      .set("Authorization", `Bearer ${outsiderToken}`)
      .expect(403);
    await request(app)
      .get(`/documents/${documentId}`)
      .set("Authorization", `Bearer ${outsiderToken}`)
      .expect(403);
  });

  test("a removed member loses access (403)", async () => {
    await request(app)
      .delete(`/documents/${documentId}/members/${tempUserId}`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .expect(204);

    await request(app)
      .get(`/documents/${documentId}`)
      .set("Authorization", `Bearer ${tempUserToken}`)
      .expect(403);
  });

  test("document state persists through the Postgres bytea store", async () => {
    const name = `apitest-persist-${randomUUID()}`;
    try {
      const source = new Y.Doc();
      const paragraph = new Y.XmlElement("paragraph");
      const text = new Y.XmlText();
      text.insert(0, "survives a restart");
      paragraph.insert(0, [text]);
      source.getXmlFragment("default").insert(0, [paragraph]);
      const state = Y.encodeStateAsUpdate(source);
      source.destroy();

      await storeDocumentState(name, state);
      const fetched = await fetchDocumentState(name);
      assert.ok(fetched);
      const restored = new Y.Doc();
      Y.applyUpdate(restored, fetched);
      assert.ok(restored.getXmlFragment("default").toString().includes("survives a restart"));
      restored.destroy();
    } finally {
      await prisma.collaborativeDocument.deleteMany({ where: { documentName: name } });
    }
  });

  test("the owner can delete the test document", async () => {
    await request(app)
      .delete(`/documents/${documentId}`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .expect(204);
  });

  after(async () => {
    await cleanupFixtures().catch(() => undefined);
    await prisma.$disconnect().catch(() => undefined);
  });
});
