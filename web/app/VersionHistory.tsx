"use client";

import { useCallback, useEffect, useState } from "react";

const API_URL =
  (process.env.NEXT_PUBLIC_API_URL?.trim() || "http://localhost:1234").replace(/\/+$/, "");

type DocumentVersion = {
  id: string;
  reason: string;
  createdAt: string;
  author: { id: string; displayName: string } | null;
};

const REASON_LABELS: Record<string, string> = {
  manual: "Manual save",
  branch_merge: "After branch merge",
  before_restore: "Safety copy before restore",
  restored: "Restored version",
};

function formatTimestamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * Version history panel. Saving captures the current document on the server;
 * restoring replaces main content but first stores a safety copy, so nothing
 * is ever erased.
 */
export default function VersionHistory({
  token,
  documentName,
  readOnly,
  onSessionExpired,
}: {
  token: string;
  documentName: string;
  readOnly: boolean;
  onSessionExpired: () => void;
}) {
  const [versions, setVersions] = useState<DocumentVersion[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const loadVersions = useCallback(
    async () => {
      try {
        const response = await fetch(
          `${API_URL}/documents/${encodeURIComponent(documentName)}/versions`,
          {
            headers: { authorization: `Bearer ${token}` },
            cache: "no-store",
          },
        );
        const body = (await response.json().catch(() => ({}))) as {
          versions?: DocumentVersion[];
          error?: { message?: string };
        };
        if (response.status === 401) {
          onSessionExpired();
          return;
        }
        if (!response.ok) {
          throw new Error(body.error?.message ?? "Could not load version history.");
        }
        setVersions(Array.isArray(body.versions) ? body.versions : []);
        setError("");
      } catch (loadError) {
        setError(
          loadError instanceof Error ? loadError.message : "Could not load version history.",
        );
      } finally {
        setLoading(false);
      }
    },
    [documentName, onSessionExpired, token],
  );

  useEffect(() => {
    const initial = window.setTimeout(() => void loadVersions(), 0);
    const refresh = () => void loadVersions();
    const interval = window.setInterval(refresh, 30_000);
    window.addEventListener("focus", refresh);
    window.addEventListener("syncspace:activity-changed", refresh);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(interval);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("syncspace:activity-changed", refresh);
    };
  }, [loadVersions]);

  async function saveVersion() {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(
        `${API_URL}/documents/${encodeURIComponent(documentName)}/versions`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${token}` },
        },
      );
      const body = (await response.json().catch(() => ({}))) as {
        error?: { message?: string };
      };
      if (response.status === 401) {
        onSessionExpired();
        return;
      }
      if (!response.ok) {
        throw new Error(body.error?.message ?? "Could not save a version.");
      }
      setNotice("Saved a version of the current document.");
      await loadVersions();
      window.dispatchEvent(new Event("syncspace:activity-changed"));
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Could not save a version.");
    } finally {
      setSaving(false);
    }
  }

  async function restoreVersion(versionId: string) {
    setRestoringId(versionId);
    setError("");
    setNotice("");
    try {
      const response = await fetch(
        `${API_URL}/documents/${encodeURIComponent(documentName)}/versions/${versionId}/restore`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${token}` },
        },
      );
      const body = (await response.json().catch(() => ({}))) as {
        error?: { message?: string };
      };
      if (response.status === 401) {
        onSessionExpired();
        return;
      }
      if (!response.ok) {
        throw new Error(body.error?.message ?? "Could not restore this version.");
      }
      setConfirmingId(null);
      setNotice(
        "Restored. The previous content was kept as a safety version, so it can be restored again.",
      );
      await loadVersions();
      window.dispatchEvent(new Event("syncspace:activity-changed"));
    } catch (restoreError) {
      setError(
        restoreError instanceof Error ? restoreError.message : "Could not restore this version.",
      );
    } finally {
      setRestoringId(null);
    }
  }

  return (
    <section className="version-history" aria-labelledby="version-history-title">
      <div className="activity-log-heading">
        <div>
          <p className="eyebrow">NOTHING IS ERASED</p>
          <h2 id="version-history-title">Version history</h2>
        </div>
        <button type="button" onClick={saveVersion} disabled={saving || readOnly}>
          {saving ? "Saving…" : "Save version"}
        </button>
      </div>

      <p className="version-history-description">
        Save a snapshot before risky edits. A version is also saved automatically after a
        branch merge, and the current content is kept as a safety copy before any restore.
      </p>

      {notice && (
        <p className="branch-message" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="branch-message is-error" role="alert">
          {error}
        </p>
      )}

      {loading ? (
        <p className="activity-empty">Loading versions…</p>
      ) : versions.length === 0 ? (
        <p className="activity-empty">
          No versions yet. Changes to this document merge a version after the next branch
          merge, or save one above.
        </p>
      ) : (
        <ol className="activity-list">
          {versions.map((version) => (
            <li key={version.id} className="version-row">
              <span className="activity-dot" aria-hidden="true" />
              <div className="activity-body">
                <p>
                  <strong>{REASON_LABELS[version.reason] ?? version.reason}</strong>
                  {version.author ? (
                    <>
                      <span aria-hidden="true"> · </span>
                      {version.author.displayName}
                    </>
                  ) : null}
                </p>
                <time dateTime={version.createdAt}>{formatTimestamp(version.createdAt)}</time>
              </div>
              {confirmingId === version.id ? (
                <span className="version-confirm">
                  <span>Replace current content?</span>
                  <button
                    type="button"
                    onClick={() => void restoreVersion(version.id)}
                    disabled={restoringId !== null}
                  >
                    {restoringId === version.id ? "Restoring…" : "Yes, restore"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmingId(null)}
                    disabled={restoringId !== null}
                  >
                    Cancel
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  className="version-restore-button"
                  onClick={() => setConfirmingId(version.id)}
                  disabled={readOnly || restoringId !== null}
                >
                  Restore
                </button>
              )}
            </li>
          ))}
        </ol>
      )}
      {readOnly && (
        <p className="branch-hint">Viewers and commenters cannot save or restore versions.</p>
      )}
    </section>
  );
}
