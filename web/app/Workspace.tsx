"use client";

import { useCallback, useEffect, useState } from "react";

const API_URL =
  (process.env.NEXT_PUBLIC_API_URL?.trim() || "http://localhost:1234").replace(/\/+$/, "");
const DEMO_DOCUMENT_ID = "syncspace-demo";

type WorkspaceDocument = {
  id: string;
  title: string;
  ownerId: string;
  role: string;
  createdAt: string;
};

type Member = {
  id: string;
  displayName: string;
  role: string;
};

type ActivityItem = {
  id: string;
  description: string;
  actor: { id: string; displayName: string } | null;
  createdAt: string;
};

function roleColor(role: string): string {
  const key = role.toLowerCase();
  if (key === "owner") return "#3535e6";
  if (key === "editor") return "#bf1e63";
  if (key === "viewer") return "#0a7d5c";
  return "#5b5b7a";
}

function formatEdited(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const today = new Date();
  const sameDay =
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate();
  if (sameDay) {
    return date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
  }
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function formatClock(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
}

/**
 * Workspace screen: document list, members of the shared room, and today's
 * activity. Opening a document hands off to the collaborative editor.
 */
export default function Workspace({
  token,
  currentUserName,
  onOpenDocument,
  onSignOut,
  onSessionExpired,
}: {
  token: string;
  currentUserName: string;
  onOpenDocument: (document: { id: string; title: string }) => void;
  onSignOut: () => void;
  onSessionExpired: () => void;
}) {
  const [documents, setDocuments] = useState<WorkspaceDocument[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [activity, setActivity] = useState<ActivityItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [showNewForm, setShowNewForm] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    const headers = { authorization: `Bearer ${token}` };
    try {
      const [documentsResponse, membersResponse, activityResponse] = await Promise.all([
        fetch(`${API_URL}/documents`, { headers, cache: "no-store" }),
        fetch(`${API_URL}/documents/${DEMO_DOCUMENT_ID}/members`, {
          headers,
          cache: "no-store",
        }),
        fetch(`${API_URL}/documents/${DEMO_DOCUMENT_ID}/activity?limit=10`, {
          headers,
          cache: "no-store",
        }),
      ]);
      if (
        documentsResponse.status === 401 ||
        membersResponse.status === 401 ||
        activityResponse.status === 401
      ) {
        onSessionExpired();
        return;
      }
      if (!documentsResponse.ok) throw new Error("Could not load your documents.");

      const documentsBody = (await documentsResponse.json().catch(() => ({}))) as {
        documents?: WorkspaceDocument[];
      };
      setDocuments(Array.isArray(documentsBody.documents) ? documentsBody.documents : []);

      if (membersResponse.ok) {
        const membersBody = (await membersResponse.json().catch(() => ({}))) as {
          members?: Member[];
        };
        setMembers(Array.isArray(membersBody.members) ? membersBody.members : []);
      }
      if (activityResponse.ok) {
        const activityBody = (await activityResponse.json().catch(() => ({}))) as {
          activity?: ActivityItem[];
        };
        setActivity(Array.isArray(activityBody.activity) ? activityBody.activity : []);
      }
      setError("");
    } catch (loadError) {
      setError(
        loadError instanceof Error ? loadError.message : "Could not load your documents.",
      );
    } finally {
      setLoading(false);
    }
  }, [onSessionExpired, token]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);

  async function createDocument(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = newTitle.trim();
    if (!title) return;
    setCreating(true);
    setError("");
    try {
      const response = await fetch(`${API_URL}/documents`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ title }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        document?: { id: string; title: string };
        error?: { message?: string };
      };
      if (response.status === 401) {
        onSessionExpired();
        return;
      }
      if (!response.ok || !body.document) {
        throw new Error(body.error?.message ?? "Could not create the document.");
      }
      onOpenDocument({ id: body.document.id, title: body.document.title });
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : "Could not create it.");
    } finally {
      setCreating(false);
    }
  }

  const namesById = new Map(members.map((member) => [member.id, member.displayName]));
  const dotColors = ["#d97706", "#3535e6", "#0a7d5c", "#bf1e63"];

  return (
    <div className="workspace-screen">
      <aside className="workspace-sidebar">
        <span className="brand-mark-light" aria-hidden="true">
          <span className="brand-dot is-light" />
          <span className="brand-dot is-mint" />
          SyncSpace
        </span>
        <nav aria-label="Workspace">
          <span className="workspace-nav is-active" aria-current="page">Workspace</span>
          <button
            type="button"
            className="workspace-nav"
            onClick={() => onOpenDocument({ id: DEMO_DOCUMENT_ID, title: "Project notes" })}
          >
            Editor
          </button>
          <button
            type="button"
            className="workspace-nav"
            onClick={() => onOpenDocument({ id: DEMO_DOCUMENT_ID, title: "Project notes" })}
          >
            Sync Lab
          </button>
          <button type="button" className="workspace-nav" onClick={onSignOut}>
            Switch user
          </button>
        </nav>

        <h2 className="workspace-members-title">Members</h2>
        <ul className="workspace-members">
          {members.map((member) => (
            <li key={member.id}>
              <span
                className="member-avatar"
                style={{ backgroundColor: roleColor(member.role) }}
                aria-hidden="true"
              >
                {member.displayName.charAt(0).toUpperCase()}
              </span>
              <span>
                {member.displayName}, {member.role.toLowerCase()}
              </span>
            </li>
          ))}
          {members.length === 0 && <li className="workspace-members-empty">Loading members…</li>}
        </ul>
      </aside>

      <section className="workspace-main" aria-labelledby="workspace-title">
        <div className="workspace-heading-row">
          <h1 id="workspace-title">Your documents</h1>
          <button type="button" className="primary-pill" onClick={() => setShowNewForm((v) => !v)}>
            New document
          </button>
        </div>

        {showNewForm && (
          <form className="new-document-form" onSubmit={createDocument}>
            <input
              type="text"
              value={newTitle}
              onChange={(event) => setNewTitle(event.target.value)}
              placeholder="Document name"
              aria-label="New document name"
              maxLength={120}
              autoFocus
            />
            <button type="submit" disabled={creating || !newTitle.trim()}>
              {creating ? "Creating…" : "Create and open"}
            </button>
          </form>
        )}

        {error && (
          <p className="branch-message is-error" role="alert">
            {error}
          </p>
        )}

        {loading ? (
          <p className="activity-empty">Loading your documents…</p>
        ) : (
          <table className="documents-table">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Owner</th>
                <th scope="col">Your role</th>
                <th scope="col">Edited</th>
              </tr>
            </thead>
            <tbody>
              {documents.map((document) => (
                <tr key={document.id}>
                  <td>
                    <button
                      type="button"
                      className="document-name-button"
                      onClick={() => onOpenDocument({ id: document.id, title: document.title })}
                    >
                      {document.title}
                    </button>
                  </td>
                  <td>{namesById.get(document.ownerId) ?? document.ownerId.slice(0, 8)}</td>
                  <td className="capitalize-cell">{document.role.toLowerCase()}</td>
                  <td>{formatEdited(document.createdAt)}</td>
                </tr>
              ))}
              {documents.length === 0 && (
                <tr>
                  <td colSpan={4}>No documents yet. Create your first one above.</td>
                </tr>
              )}
            </tbody>
          </table>
        )}

        <h2 className="workspace-today-title">Today</h2>
        {activity.length === 0 ? (
          <p className="activity-empty">No activity yet today.</p>
        ) : (
          <ol className="workspace-activity">
            {activity.map((item, index) => (
              <li key={item.id}>
                <time dateTime={item.createdAt}>{formatClock(item.createdAt)}</time>
                <span
                  className="activity-dot"
                  style={{ backgroundColor: dotColors[index % dotColors.length] }}
                  aria-hidden="true"
                />
                <span>
                  {item.actor ? `${item.actor.displayName} ` : ""}
                  {item.description.charAt(0).toLowerCase() + item.description.slice(1)}
                </span>
              </li>
            ))}
          </ol>
        )}
        <p className="workspace-signed-as">Signed in as {currentUserName}</p>
      </section>
    </div>
  );
}
