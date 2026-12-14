"use client";

import { useCallback, useEffect, useState } from "react";

const API_URL =
  (process.env.NEXT_PUBLIC_API_URL?.trim() || "http://localhost:1234").replace(/\/+$/, "");

type ActivityItem = {
  id: string;
  event: string;
  description: string;
  actor: { id: string; displayName: string } | null;
  createdAt: string;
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
 * User-facing activity feed. Reads server-written audit events so the browser
 * never decides what happened in a document.
 */
export default function ActivityLog({
  token,
  documentName,
  title = "Recent activity",
  onSessionExpired,
}: {
  token: string;
  documentName: string;
  title?: string;
  onSessionExpired: () => void;
}) {
  const [activity, setActivity] = useState<ActivityItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");

  const loadActivity = useCallback(
    async (background = false) => {
      if (background) setRefreshing(true);
      try {
        const response = await fetch(
          `${API_URL}/documents/${encodeURIComponent(documentName)}/activity?limit=25`,
          {
            headers: { authorization: `Bearer ${token}` },
            cache: "no-store",
          },
        );
        const body = (await response.json().catch(() => ({}))) as {
          activity?: ActivityItem[];
          error?: { message?: string };
        };
        if (response.status === 401) {
          onSessionExpired();
          return;
        }
        if (!response.ok) {
          throw new Error(body.error?.message ?? "Could not load document activity.");
        }
        setActivity(Array.isArray(body.activity) ? body.activity : []);
        setError("");
      } catch (loadError) {
        setError(
          loadError instanceof Error ? loadError.message : "Could not load document activity.",
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [documentName, onSessionExpired, token],
  );

  useEffect(() => {
    const initial = window.setTimeout(() => void loadActivity(), 0);
    const refresh = () => void loadActivity(true);
    const interval = window.setInterval(refresh, 30_000);
    window.addEventListener("focus", refresh);
    window.addEventListener("syncspace:activity-changed", refresh);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(interval);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("syncspace:activity-changed", refresh);
    };
  }, [loadActivity]);

  return (
    <section className="activity-log" aria-labelledby="activity-log-title">
      <div className="activity-log-heading">
        <div>
          <p className="eyebrow">WHAT CHANGED</p>
          <h2 id="activity-log-title">{title}</h2>
        </div>
        <button
          type="button"
          onClick={() => void loadActivity(true)}
          disabled={refreshing}
        >
          {refreshing ? "Refreshing…" : "Refresh"}
        </button>
      </div>

      {error && (
        <p className="branch-message is-error" role="alert">
          {error}
        </p>
      )}

      {loading ? (
        <p className="activity-empty">Loading activity…</p>
      ) : activity.length === 0 ? (
        <p className="activity-empty">
          No activity yet. Create a branch or merge sections to see it here.
        </p>
      ) : (
        <ol className="activity-list">
          {activity.map((item) => (
            <li key={item.id}>
              <span className="activity-dot" aria-hidden="true" />
              <div className="activity-body">
                <p>
                  <strong>{item.actor?.displayName ?? "System"}</strong>
                  <span aria-hidden="true"> · </span>
                  {item.description}
                </p>
                <time dateTime={item.createdAt}>{formatTimestamp(item.createdAt)}</time>
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
