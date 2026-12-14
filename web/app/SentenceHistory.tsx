"use client";

import { useCallback, useEffect, useState } from "react";

const API_URL =
  (process.env.NEXT_PUBLIC_API_URL?.trim() || "http://localhost:1234").replace(/\/+$/, "");

type SentenceEntry = {
  text: string;
  paragraphIndex: number;
  firstSeen: {
    versionId: string;
    reason: string;
    createdAt: string;
    authorName: string;
  } | null;
};

const REASON_LABELS: Record<string, string> = {
  manual: "manual save",
  branch_merge: "branch merge",
  before_restore: "safety copy",
  restored: "restore",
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
 * Sentence history derived from saved versions: each sentence in the current
 * document is matched to the earliest saved version that contained it.
 */
export default function SentenceHistory({
  token,
  documentName,
  onSessionExpired,
}: {
  token: string;
  documentName: string;
  onSessionExpired: () => void;
}) {
  const [sentences, setSentences] = useState<SentenceEntry[]>([]);
  const [selected, setSelected] = useState(0);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const response = await fetch(
        `${API_URL}/documents/${encodeURIComponent(documentName)}/sentence-history`,
        {
          headers: { authorization: `Bearer ${token}` },
          cache: "no-store",
        },
      );
      const body = (await response.json().catch(() => ({}))) as {
        sentences?: SentenceEntry[];
        error?: { message?: string };
      };
      if (response.status === 401) {
        onSessionExpired();
        return;
      }
      if (!response.ok) {
        throw new Error(body.error?.message ?? "Could not load sentence history.");
      }
      setSentences(Array.isArray(body.sentences) ? body.sentences : []);
      setError("");
    } catch (loadError) {
      setError(
        loadError instanceof Error ? loadError.message : "Could not load sentence history.",
      );
    } finally {
      setLoading(false);
    }
  }, [documentName, onSessionExpired, token]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    window.addEventListener("syncspace:activity-changed", load);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("syncspace:activity-changed", load);
    };
  }, [load]);

  const visible = sentences.filter((sentence) =>
    sentence.text.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const current = visible[selected] ?? visible[0] ?? null;

  return (
    <section className="sentence-panel" aria-label="Sentence history">
      <p className="version-history-description">
        Pick a sentence to see who saved it first. “First seen” comes from saved versions —
        save a version to start tracking new text.
      </p>

      {error && (
        <p className="branch-message is-error" role="alert">
          {error}
        </p>
      )}

      <input
        type="search"
        className="sentence-search"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setSelected(0);
        }}
        placeholder="Search sentences…"
        aria-label="Search sentences"
      />

      {loading ? (
        <p className="activity-empty">Loading sentences…</p>
      ) : visible.length === 0 ? (
        <p className="activity-empty">No sentences match. Save a version first.</p>
      ) : (
        <>
          <ol className="sentence-list">
            {visible.map((sentence, index) => (
              <li key={`${sentence.paragraphIndex}-${index}`}>
                <button
                  type="button"
                  aria-pressed={current === sentence}
                  onClick={() => setSelected(index)}
                >
                  {sentence.text}
                </button>
              </li>
            ))}
          </ol>
          {current && (
            <div className="sentence-detail" role="status">
              <p className="sentence-detail-text">“{current.text}”</p>
              {current.firstSeen ? (
                <p>
                  First saved by <strong>{current.firstSeen.authorName}</strong> ·{" "}
                  {formatTimestamp(current.firstSeen.createdAt)} ·{" "}
                  {REASON_LABELS[current.firstSeen.reason] ?? current.firstSeen.reason}
                </p>
              ) : (
                <p>Not in any saved version yet — save a version to track it.</p>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
