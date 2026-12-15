export function isUnsyncedLocalEdit(input: {
  fromProvider: boolean;
  fromPersistence: boolean;
  connected: boolean;
  browserOnline?: boolean;
  scope: string | null;
}): boolean;

export function shouldRecoverOnReadOnly(scope: string, hasOfflineEdits: boolean): boolean;

export function shouldRecoverOnAuthFailure(hasOfflineEdits: boolean): boolean;
