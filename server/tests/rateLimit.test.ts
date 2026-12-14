process.env.DATABASE_URL ??= "postgresql://user:password@localhost:5432/syncspace_test";
process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-chars!!";

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { rateLimitKeyFor } from "../src/middleware/rateLimit.js";
import {
  MAX_SYNC_AUTH_FAILURES,
  authAttemptKey,
  clearAuthFailures,
  isAuthRateLimited,
  recordAuthFailure,
  resetSyncAuthAttemptsForTests,
} from "../src/services/syncAuthRateLimit.js";

beforeEach(() => {
  resetSyncAuthAttemptsForTests();
});

test("API rate limit prefers the user id over the IP", () => {
  assert.equal(rateLimitKeyFor("user-1", "203.0.113.9"), "user:user-1");
  assert.equal(rateLimitKeyFor(null, "203.0.113.9"), "ip:203.0.113.9");
});

test("auth attempts are keyed by user when known, else by document", () => {
  assert.equal(authAttemptKey("user-1", "doc-a"), "user:user-1");
  assert.equal(authAttemptKey(null, "doc-a"), "doc:doc-a");
});

test("sync auth attempts block after the failure budget", () => {
  const key = authAttemptKey("user-1", "doc-a");
  const now = 100_000;
  for (let attempt = 0; attempt < MAX_SYNC_AUTH_FAILURES; attempt += 1) {
    recordAuthFailure(key, now);
  }
  assert.equal(isAuthRateLimited(key, now), true);
});

test("sync auth failures expire after the window", () => {
  const key = authAttemptKey(null, "doc-a");
  const now = 100_000;
  for (let attempt = 0; attempt < MAX_SYNC_AUTH_FAILURES; attempt += 1) {
    recordAuthFailure(key, now);
  }
  assert.equal(isAuthRateLimited(key, now + 60_001), false);
});

test("clearing failures unblocks the key immediately", () => {
  const key = authAttemptKey("user-1", "doc-a");
  const now = 100_000;
  for (let attempt = 0; attempt < MAX_SYNC_AUTH_FAILURES; attempt += 1) {
    recordAuthFailure(key, now);
  }
  clearAuthFailures(key);
  assert.equal(isAuthRateLimited(key, now), false);
});

test("failure buckets are independent per key", () => {
  const now = 100_000;
  for (let attempt = 0; attempt < MAX_SYNC_AUTH_FAILURES; attempt += 1) {
    recordAuthFailure(authAttemptKey("user-1", "doc-a"), now);
  }
  assert.equal(isAuthRateLimited(authAttemptKey("user-2", "doc-a"), now), false);
  assert.equal(isAuthRateLimited(authAttemptKey(null, "doc-b"), now), false);
});
