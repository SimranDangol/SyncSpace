import * as Y from "yjs";

/**
 * Mirrors Yjs updates in both directions between two local documents.
 * The primary document remains connected to the shared Hocuspocus provider.
 */
export function linkYDocuments(primary, mirror) {
  const primaryOrigin = {};
  const mirrorOrigin = {};

  const syncPrimaryToMirror = (update, origin) => {
    if (origin !== mirrorOrigin) {
      Y.applyUpdate(mirror, update, primaryOrigin);
    }
  };
  const syncMirrorToPrimary = (update, origin) => {
    if (origin !== primaryOrigin) {
      Y.applyUpdate(primary, update, mirrorOrigin);
    }
  };

  primary.on("update", syncPrimaryToMirror);
  mirror.on("update", syncMirrorToPrimary);
  Y.applyUpdate(mirror, Y.encodeStateAsUpdate(primary), primaryOrigin);

  return () => {
    primary.off("update", syncPrimaryToMirror);
    mirror.off("update", syncMirrorToPrimary);
  };
}
