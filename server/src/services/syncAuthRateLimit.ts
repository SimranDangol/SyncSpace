const WINDOW_MS = 60_000;
export const MAX_SYNC_AUTH_FAILURES = 20;

const failuresByKey = new Map<string, number[]>();

function prune(key: string, now: number): number[] {
  const cutoff = now - WINDOW_MS;
  const entries = (failuresByKey.get(key) ?? []).filter((time) => time > cutoff);
  if (entries.length === 0) failuresByKey.delete(key);
  else failuresByKey.set(key, entries);
  return entries;
}

export function authAttemptKey(
  userId: string | null,
  documentName: string,
): string {
  return userId ? `user:${userId}` : `doc:${documentName}`;
}

export function isAuthRateLimited(key: string, now = Date.now()): boolean {
  return prune(key, now).length >= MAX_SYNC_AUTH_FAILURES;
}

export function recordAuthFailure(key: string, now = Date.now()): void {
  const entries = prune(key, now);
  entries.push(now);
  failuresByKey.set(key, entries);
}

export function clearAuthFailures(key: string): void {
  failuresByKey.delete(key);
}

export function resetSyncAuthAttemptsForTests(): void {
  failuresByKey.clear();
}
