process.env.DATABASE_URL ??= "postgresql://user:password@localhost:5432/syncspace_test";
process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-chars!!";

import assert from "node:assert/strict";
import { test } from "node:test";
import jwt from "jsonwebtoken";
import {
  createAccessToken,
  verifyAccessToken,
} from "../src/auth/token.js";

test("access token round-trips the user id", () => {
  const token = createAccessToken("user-123");
  assert.equal(verifyAccessToken(token), "user-123");
});

test("tampered tokens are rejected", () => {
  const token = createAccessToken("user-123");
  const tampered = `${token.slice(0, -2)}xx`;
  assert.throws(() => verifyAccessToken(tampered));
});

test("tokens signed with a different secret are rejected", () => {
  const forged = jwt.sign({}, "a-completely-different-secret-value", {
    algorithm: "HS256",
    subject: "user-123",
    issuer: "syncspace-server",
    audience: "syncspace-api",
    expiresIn: 3600,
  });
  assert.throws(() => verifyAccessToken(forged));
});

test("tokens without a subject are rejected", () => {
  const forged = jwt.sign({}, process.env.JWT_SECRET!, {
    algorithm: "HS256",
    issuer: "syncspace-server",
    audience: "syncspace-api",
    expiresIn: 3600,
  });
  assert.throws(() => verifyAccessToken(forged));
});
