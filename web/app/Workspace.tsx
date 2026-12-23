"use client";

import { useCallback, useEffect, useState } from "react";

import { API_URL } from "./env";

type WorkspaceDocument = {
  id: string;
  title: string;
  ownerId: string;
  ownerDisplayName?: string;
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

type InviteRole = "EDITOR" | "COMMENTER" | "VIEWER";
type InviteEmailStatus = "sent" | "not_configured" | "failed" | "disabled" | "unavailable";

const inviteEmailNotice: Record<InviteEmailStatus, string> = {
  sent: "Resend accepted the notification email; check spam if it doesn't arrive.",
  not_configured: "No email was sent because server email is not configured.",
  failed: "The member was added, but the notification email failed to send.",
  disabled: "Email notifications are disabled in this environment.",
  unavailable: "No email address is available for this account.",
};

function roleColor(role: string): string {
  const key = role.toLowerCase();
  return key === "owner" ? "#0f766e" : "#47506b";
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
 * Workspace screen: document list, members & invite controls for the selected
 * document, and today's activity. Opening a document hands off to the editor.
 */
export default function Workspace({
  token,
  onOpenDocument,
  onSignOut,
  onSessionExpired,
}: {
  token: string;
  onOpenDocument: (document: { id: string; title: string }) => void;
  onSignOut: () => void;
  onSessionExpired: () => void;
}) {
  const [documents, setDocuments] = useState<WorkspaceDocument[]>([]);
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [activity, setActivity] = useState<ActivityItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [showNewForm, setShowNewForm] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [creating, setCreating] = useState(false);
  const [myId, setMyId] = useState<string | null>(null);
  const [busyMemberId, setBusyMemberId] = useState<string | null>(null);
  const [confirmingRemoveId, setConfirmingRemoveId] = useState<string | null>(null);
  const [confirmingDeleteDocId, setConfirmingDeleteDocId] = useState<string | null>(null);
  const [deletingDocId, setDeletingDocId] = useState<string | null>(null);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<InviteRole>("EDITOR");
  const [inviting, setInviting] = useState(false);
  const [memberNotice, setMemberNotice] = useState("");

  const loadDocumentsAndMe = useCallback(async () => {
    const headers = { authorization: `Bearer ${token}` };
    try {
      const [documentsResponse, meResponse] = await Promise.all([
        fetch(`${API_URL}/documents`, { headers, cache: "no-store" }),
        fetch(`${API_URL}/auth/me`, { headers, cache: "no-store" }),
      ]);
      if (documentsResponse.status === 401 || meResponse.status === 401) {
        onSessionExpired();
        return;
      }
      if (!documentsResponse.ok) throw new Error("Could not load your documents.");

      const documentsBody = (await documentsResponse.json().catch(() => ({}))) as {
        documents?: WorkspaceDocument[];
      };
      const loadedDocs = Array.isArray(documentsBody.documents) ? documentsBody.documents : [];
      setDocuments(loadedDocs);
      setSelectedDocId((current) =>
        current && loadedDocs.some((doc) => doc.id === current) ? current : (loadedDocs[0]?.id ?? null),
      );

      if (meResponse.ok) {
        const meBody = (await meResponse.json().catch(() => ({}))) as {
          user?: { id?: string };
        };
        setMyId(meBody.user?.id ?? null);
      }
      if (loadedDocs.length === 0) {
        setMembers([]);
        setActivity([]);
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

  const loadSelectedDetails = useCallback(
    async (documentId: string | null) => {
      if (!documentId) {
        setMembers([]);
        setActivity([]);
        return;
      }
      const headers = { authorization: `Bearer ${token}` };
      try {
        const [membersResponse, activityResponse] = await Promise.all([
          fetch(`${API_URL}/documents/${documentId}/members`, {
            headers,
            cache: "no-store",
          }),
          fetch(`${API_URL}/documents/${documentId}/activity?limit=10`, {
            headers,
            cache: "no-store",
          }),
        ]);
        if (membersResponse.status === 401 || activityResponse.status === 401) {
          onSessionExpired();
          return;
        }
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
      } catch {
        // Keep workspace usable even if side-panel details fail transiently.
      }
    },
    [onSessionExpired, token],
  );

  useEffect(() => {
    const timer = window.setTimeout(() => void loadDocumentsAndMe(), 0);
    return () => window.clearTimeout(timer);
  }, [loadDocumentsAndMe]);

  useEffect(() => {
    if (!selectedDocId) return;
    const timer = window.setTimeout(() => void loadSelectedDetails(selectedDocId), 0);
    return () => window.clearTimeout(timer);
  }, [loadSelectedDetails, selectedDocId]);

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

  async function deleteDocument(document: WorkspaceDocument) {
    setDeletingDocId(document.id);
    setError("");
    setMemberNotice("");
    try {
      const response = await fetch(`${API_URL}/documents/${document.id}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${token}` },
      });
      if (response.status === 401) {
        onSessionExpired();
        return;
      }
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as {
          error?: { message?: string };
        };
        throw new Error(body.error?.message ?? "Could not delete the document.");
      }
      setConfirmingDeleteDocId(null);
      await loadDocumentsAndMe();
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "Could not delete the document.");
    } finally {
      setDeletingDocId(null);
    }
  }

  async function inviteMember(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedDocId) return;
    const email = inviteEmail.trim();
    if (!email) return;
    setInviting(true);
    setMemberNotice("");
    setError("");
    try {
      const response = await fetch(`${API_URL}/documents/${selectedDocId}/members`, {
        method: "PUT",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ email, role: inviteRole }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        member?: Member;
        emailNotificationStatus?: InviteEmailStatus;
        error?: { message?: string };
      };
      if (response.status === 401) {
        onSessionExpired();
        return;
      }
      if (!response.ok || !body.member) {
        throw new Error(body.error?.message ?? "Could not invite that user.");
      }
      setInviteEmail("");
      const emailNotice = body.emailNotificationStatus
        ? inviteEmailNotice[body.emailNotificationStatus]
        : "They can sign in to access the document.";
      setMemberNotice(
        `Added ${body.member.displayName} as ${body.member.role.toLowerCase()}. ${emailNotice}`,
      );
      await loadSelectedDetails(selectedDocId);
      window.dispatchEvent(new Event("syncspace:activity-changed"));
    } catch (inviteError) {
      setError(inviteError instanceof Error ? inviteError.message : "Could not invite that user.");
    } finally {
      setInviting(false);
    }
  }

  async function changeMemberRole(member: Member, role: string) {
    if (!selectedDocId) return;
    setBusyMemberId(member.id);
    setMemberNotice("");
    setError("");
    try {
      const response = await fetch(
        `${API_URL}/documents/${selectedDocId}/members/${member.id}`,
        {
          method: "PATCH",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ role }),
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
        throw new Error(body.error?.message ?? "Could not change the role.");
      }
      setMemberNotice(
        `${member.displayName} is now ${role.toLowerCase()}. Their open editors will reconnect with the new role.`,
      );
      await loadSelectedDetails(selectedDocId);
      window.dispatchEvent(new Event("syncspace:activity-changed"));
    } catch (changeError) {
      setError(changeError instanceof Error ? changeError.message : "Could not change the role.");
    } finally {
      setBusyMemberId(null);
    }
  }

  async function removeMember(member: Member) {
    if (!selectedDocId) return;
    setBusyMemberId(member.id);
    setMemberNotice("");
    setError("");
    try {
      const response = await fetch(
        `${API_URL}/documents/${selectedDocId}/members/${member.id}`,
        {
          method: "DELETE",
          headers: { authorization: `Bearer ${token}` },
        },
      );
      if (response.status === 401) {
        onSessionExpired();
        return;
      }
      if (!response.ok) {
        throw new Error("Could not remove the member.");
      }
      setConfirmingRemoveId(null);
      setMemberNotice(`${member.displayName} was removed from ${selectedDoc?.title ?? "the document"}.`);
      await loadSelectedDetails(selectedDocId);
      window.dispatchEvent(new Event("syncspace:activity-changed"));
    } catch (removeError) {
      setError(removeError instanceof Error ? removeError.message : "Could not remove the member.");
    } finally {
      setBusyMemberId(null);
    }
  }

  const namesById = new Map(members.map((member) => [member.id, member.displayName]));
  const selectedDoc = documents.find((document) => document.id === selectedDocId) ?? null;
  const canManageMembers = selectedDoc?.role === "OWNER";
  const dotColors = ["#0f766e", "#5b8a72", "#47506b", "#3f7d6b"];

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
            disabled={!selectedDoc}
            onClick={() => selectedDoc && onOpenDocument({ id: selectedDoc.id, title: selectedDoc.title })}
          >
            Editor
          </button>
          <button
            type="button"
            className="workspace-nav"
            disabled={!selectedDoc}
            onClick={() => selectedDoc && onOpenDocument({ id: selectedDoc.id, title: selectedDoc.title })}
          >
            Sync Lab
          </button>
          <button type="button" className="workspace-nav" onClick={onSignOut}>
            Sign out
          </button>
        </nav>

        <h2 className="workspace-members-title">
          {selectedDoc ? `Members · ${selectedDoc.title}` : "Members"}
        </h2>
        {memberNotice && (
          <p className="member-notice" role="status">
            {memberNotice}
          </p>
        )}
        {canManageMembers && (
          <form className="invite-member-form" onSubmit={inviteMember}>
            <input
              type="email"
              value={inviteEmail}
              onChange={(event) => setInviteEmail(event.target.value)}
              placeholder="Invite by email"
              aria-label="Collaborator email"
              maxLength={254}
              required
            />
            <div className="invite-member-actions">
              <select
                aria-label="Invited role"
                value={inviteRole}
                disabled={inviting}
                onChange={(event) => setInviteRole(event.target.value as InviteRole)}
              >
                <option value="EDITOR">Editor</option>
                <option value="COMMENTER">Commenter</option>
                <option value="VIEWER">Viewer</option>
              </select>
              <button type="submit" disabled={inviting || !inviteEmail.trim()}>
                {inviting ? "Inviting…" : "Invite"}
              </button>
            </div>
          </form>
        )}
        <ul className="workspace-members">
          {members.map((member) => {
            const showControls =
              canManageMembers && member.id !== myId && member.role !== "OWNER";
            return (
              <li key={member.id}>
                <span
                  className="member-avatar"
                  style={{ backgroundColor: roleColor(member.role) }}
                  aria-hidden="true"
                >
                  {member.displayName.charAt(0).toUpperCase()}
                </span>
                <span className="member-main">
                  <span>
                    {member.displayName}
                    {member.id === myId ? " (you)" : ""}
                    {!showControls ? `, ${member.role.toLowerCase()}` : ""}
                  </span>
                  {showControls && (
                    <span className="member-controls">
                      <select
                        aria-label={`Role for ${member.displayName}`}
                        value={member.role}
                        disabled={busyMemberId !== null}
                        onChange={(event) =>
                          void changeMemberRole(member, event.target.value)
                        }
                      >
                        <option value="EDITOR">Editor</option>
                        <option value="COMMENTER">Commenter</option>
                        <option value="VIEWER">Viewer</option>
                      </select>
                      {confirmingRemoveId === member.id ? (
                        <>
                          <button
                            type="button"
                            className="member-remove-button"
                            disabled={busyMemberId !== null}
                            onClick={() => void removeMember(member)}
                          >
                            {busyMemberId === member.id ? "Removing…" : "Confirm remove"}
                          </button>
                          <button
                            type="button"
                            className="member-remove-button"
                            disabled={busyMemberId !== null}
                            onClick={() => setConfirmingRemoveId(null)}
                          >
                            Keep
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="member-remove-button"
                          disabled={busyMemberId !== null}
                          onClick={() => setConfirmingRemoveId(member.id)}
                        >
                          Remove
                        </button>
                      )}
                    </span>
                  )}
                </span>
              </li>
            );
          })}
          {!selectedDoc && <li className="workspace-members-empty">Create a document to invite collaborators.</li>}
          {selectedDoc && members.length === 0 && <li className="workspace-members-empty">Loading members…</li>}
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
                <th scope="col">Created</th>
                <th scope="col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {documents.map((document) => (
                <tr
                  key={document.id}
                  className={document.id === selectedDocId ? "is-selected-doc" : undefined}
                >
                  <td>
                    <button
                      type="button"
                      className="document-name-button"
                      onClick={() => onOpenDocument({ id: document.id, title: document.title })}
                    >
                      {document.title}
                    </button>
                  </td>
                  <td>
                    {document.ownerDisplayName ??
                      namesById.get(document.ownerId) ??
                      document.ownerId.slice(0, 8)}
                  </td>
                  <td className="capitalize-cell">{document.role.toLowerCase()}</td>
                  <td>{formatEdited(document.createdAt)}</td>
                  <td className="document-actions-cell">
                    <button
                      type="button"
                      className="member-remove-button"
                      onClick={() => setSelectedDocId(document.id)}
                    >
                      {document.id === selectedDocId ? "Selected" : "Manage"}
                    </button>
                    {document.role === "OWNER" && (
                      confirmingDeleteDocId === document.id ? (
                        <>
                          <button
                            type="button"
                            className="member-remove-button"
                            disabled={deletingDocId !== null}
                            onClick={() => void deleteDocument(document)}
                          >
                            {deletingDocId === document.id ? "Deleting…" : "Confirm"}
                          </button>
                          <button
                            type="button"
                            className="member-remove-button"
                            disabled={deletingDocId !== null}
                            onClick={() => setConfirmingDeleteDocId(null)}
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="member-remove-button"
                          disabled={deletingDocId !== null}
                          onClick={() => setConfirmingDeleteDocId(document.id)}
                        >
                          Delete
                        </button>
                      )
                    )}
                  </td>
                </tr>
              ))}
              {documents.length === 0 && (
                <tr>
                  <td colSpan={5}>No documents yet. Create your first one above.</td>
                </tr>
              )}
            </tbody>
          </table>
        )}

        <h2 className="workspace-today-title">
          {selectedDoc ? `Today · ${selectedDoc.title}` : "Today"}
        </h2>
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
      </section>
    </div>
  );
}
