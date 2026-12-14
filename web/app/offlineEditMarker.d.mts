export const PENDING_OFFLINE_EDITS_KEY: string;

export interface OfflineEditPersistence {
  get(key: string): Promise<unknown>;
  set(key: string, value: number): Promise<unknown>;
}

export function hasPendingOfflineEdits(
  persistence: OfflineEditPersistence,
): Promise<boolean>;

export function setPendingOfflineEdits(
  persistence: OfflineEditPersistence,
  pending: boolean,
): Promise<void>;
