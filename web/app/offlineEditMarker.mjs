export const PENDING_OFFLINE_EDITS_KEY = "syncspace:pending-offline-edits";

export async function hasPendingOfflineEdits(persistence) {
  return (await persistence.get(PENDING_OFFLINE_EDITS_KEY)) === 1;
}

export async function setPendingOfflineEdits(persistence, pending) {
  await persistence.set(PENDING_OFFLINE_EDITS_KEY, pending ? 1 : 0);
}
