"use client";

import { useCallback, useEffect, useRef, useState } from "react";

const API_URL =
  (process.env.NEXT_PUBLIC_API_URL?.trim() || "http://localhost:1234").replace(/\/+$/, "");

type VersionSummary = {
  id: string;
  reason: string;
  createdAt: string;
  author: { id: string; displayName: string } | null;
};

const REASON_LABELS: Record<string, string> = {
  manual: "Manual save",
  branch_merge: "After branch merge",
  before_restore: "Safety copy",
  restored: "Restored",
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
 * Time-travel replay over saved versions: step or play through snapshots in
 * chronological order and read each one. Restoring stays in Version history.
 */
export default function VersionReplay({
  token,
  documentName,
  onSessionExpired,
}: {
  token: string;
  documentName: string;
  onSessionExpired: () => void;
}) {
  const [versions, setVersions] = useState<VersionSummary[]>([]);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [preview, setPreview] = useState<string[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const timerRef = useRef<number | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch(
        `${API_URL}/documents/${encodeURIComponent(documentName)}/versions`,
        {
          headers: { authorization: `Bearer ${token}` },
          cache: "no-store",
        },
      );
      const body = (await response.json().catch(() => ({}))) as {
        versions?: VersionSummary[];
        error?: { message?: string };
      };
      if (response.status === 401) {
        onSessionExpired();
        return;
      }
      if (!response.ok) {
        throw new Error(body.error?.message ?? "Could not load versions for replay.");
      }
      const chronological = [...(body.versions ?? [])].reverse();
      setVersions(chronological);
      setIndex(Math.max(0, chronological.length - 1));
      setError("");
    } catch (loadError) {
      setError(
        loadError instanceof Error ? loadError.message : "Could not load versions for replay.",
      );
    } finally {
      setLoading(false);
    }
  }, [documentName, onSessionExpired, token]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  const current = versions[index] ?? null;

  useEffect(() => {
    if (!current) return;
    let cancelled = false;
    void fetch(
      `${API_URL}/documents/${encodeURIComponent(documentName)}/versions/${current.id}/preview`,
      {
        headers: { authorization: `Bearer ${token}` },
        cache: "no-store",
      },
    )
      .then(async (response) => {
        if (response.status === 401) {
          onSessionExpired();
          return;
        }
        const body = (await response.json().catch(() => ({}))) as {
          version?: { paragraphs?: string[] };
        };
        if (!cancelled) {
          setPreview(Array.isArray(body.version?.paragraphs) ? body.version!.paragraphs! : []);
        }
      })
      .catch(() => {
        if (!cancelled) setPreview([]);
      });
    return () => {
      cancelled = true;
    };
  }, [current, documentName, onSessionExpired, token]);

  useEffect(() => {
    if (!playing) return;
    timerRef.current = window.setInterval(() => {
      setPlaying((isPlaying) => {
        if (!isPlaying) return false;
        setIndex((value) => {
          if (value >= versions.length - 1) {
            setPlaying(false);
            return value;
          }
          return value + 1;
        });
        return true;
      });
    }, 1600);
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
    };
  }, [playing, versions.length]);

  function togglePlay() {
    if (!playing && index >= versions.length - 1) {
      setIndex(0);
    }
    setPlaying((value) => !value);
  }

  if (loading) return <p className="activity-empty">Loading replay…</p>;
  if (error) {
    return (
      <p className="branch-message is-error" role="alert">
        {error}
      </p>
    );
  }
  if (versions.length === 0) {
    return (
      <p className="activity-empty">
        No saved versions to replay yet. Save a version above, then replay will step through
        your document&apos;s history.
      </p>
    );
  }

  return (
    <section className="replay-panel" aria-label="Version replay">
      <h3 className="replay-title">Replay history</h3>
      <div className="replay-controls">
        <button
          type="button"
          onClick={() => {
            setPlaying(false);
            setIndex((value) => Math.max(0, value - 1));
          }}
          disabled={index === 0}
        >
          ← Prev
        </button>
        <button type="button" onClick={togglePlay}>
          {playing ? "Pause" : "Play"}
        </button>
        <button
          type="button"
          onClick={() => {
            setPlaying(false);
            setIndex((value) => Math.min(versions.length - 1, value + 1));
          }}
          disabled={index >= versions.length - 1}
        >
          Next →
        </button>
      </div>
      {current && (
        <p className="replay-step-label" role="status">
          Version {index + 1} of {versions.length} · {REASON_LABELS[current.reason] ?? current.reason}
          {current.author ? ` · ${current.author.displayName}` : ""} ·{" "}
          {formatTimestamp(current.createdAt)}
        </p>
      )}
      <div className="replay-preview" aria-live="polite">
        {(preview ?? []).length === 0 ? (
          <p className="activity-empty">Loading this version…</p>
        ) : (
          (preview ?? []).map((paragraph, paragraphIndex) => (
            <p key={paragraphIndex}>{paragraph || " "}</p>
          ))
        )}
      </div>
    </section>
  );
}
