"use client";

import type { Editor as TiptapEditor } from "@tiptap/react";
import { useCallback, useEffect, useState } from "react";
import { paragraphsFromDocJson } from "./branchContent.mjs";

const API_URL =
  (process.env.NEXT_PUBLIC_API_URL?.trim() || "http://localhost:1234").replace(/\/+$/, "");

type DocumentComment = {
  id: string;
  body: string;
  anchorText: string | null;
  mentions: string[];
  resolved: boolean;
  createdAt: string;
  author: { id: string; displayName: string } | null;
};

type Member = {
  id: string;
  displayName: string;
  role: string;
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
 * Document comments with paragraph anchors and member mentions. Roles are
 * checked on the server; viewers can read but not post.
 */
export default function Comments({
  token,
  documentName,
  mainEditor,
  onSessionExpired,
}: {
  token: string;
  documentName: string;
  mainEditor: TiptapEditor | null;
  onSessionExpired: () => void;
}) {
  const [comments, setComments] = useState<DocumentComment[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [myId, setMyId] = useState<string | null>(null);
  const [role, setRole] = useState<string | null>(null);
  const [anchors, setAnchors] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [posting, setPosting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const [body, setBody] = useState("");
  const [anchor, setAnchor] = useState("");
  const [selectedMentions, setSelectedMentions] = useState<Set<string>>(new Set());
  const [error, setError] = useState("");

  const refreshAnchors = useCallback(() => {
    if (!mainEditor) return;
    const paragraphs = paragraphsFromDocJson(mainEditor.getJSON()).filter(
      (text) => text.trim().length > 0,
    );
    setAnchors(paragraphs);
    setAnchor((current) =>
      current && paragraphs.includes(current) ? current : "",
    );
  }, [mainEditor]);

  const loadComments = useCallback(async () => {
    const headers = { authorization: `Bearer ${token}` };
    const encoded = encodeURIComponent(documentName);
    try {
      const [commentsResponse, membersResponse, documentResponse, meResponse] =
        await Promise.all([
          fetch(`${API_URL}/documents/${encoded}/comments`, {
            headers,
            cache: "no-store",
          }),
          fetch(`${API_URL}/documents/${encoded}/members`, {
            headers,
            cache: "no-store",
          }),
          fetch(`${API_URL}/documents/${encoded}`, {
            headers,
            cache: "no-store",
          }),
          fetch(`${API_URL}/auth/me`, { headers, cache: "no-store" }),
        ]);

      if (
        commentsResponse.status === 401 ||
        membersResponse.status === 401 ||
        documentResponse.status === 401 ||
        meResponse.status === 401
      ) {
        onSessionExpired();
        return;
      }
      if (!commentsResponse.ok) {
        throw new Error("Could not load comments.");
      }

      const commentsBody = (await commentsResponse.json().catch(() => ({}))) as {
        comments?: DocumentComment[];
      };
      setComments(Array.isArray(commentsBody.comments) ? commentsBody.comments : []);

      if (membersResponse.ok) {
        const membersBody = (await membersResponse.json().catch(() => ({}))) as {
          members?: Member[];
        };
        setMembers(Array.isArray(membersBody.members) ? membersBody.members : []);
      }
      if (documentResponse.ok) {
        const documentBody = (await documentResponse.json().catch(() => ({}))) as {
          document?: { role?: string };
        };
        setRole(documentBody.document?.role ?? null);
      }
      if (meResponse.ok) {
        const meBody = (await meResponse.json().catch(() => ({}))) as {
          user?: { id?: string };
        };
        setMyId(meBody.user?.id ?? null);
      }
      setError("");
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Could not load comments.");
    } finally {
      setLoading(false);
    }
  }, [documentName, onSessionExpired, token]);

  useEffect(() => {
    const initial = window.setTimeout(() => {
      void loadComments();
      refreshAnchors();
    }, 0);
    const refresh = () => {
      void loadComments();
      refreshAnchors();
    };
    const interval = window.setInterval(refresh, 30_000);
    window.addEventListener("focus", refresh);
    window.addEventListener("syncspace:activity-changed", refresh);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(interval);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("syncspace:activity-changed", refresh);
    };
  }, [loadComments, refreshAnchors]);

  useEffect(() => {
    if (!mainEditor) return;
    const refresh = () => refreshAnchors();
    mainEditor.on("update", refresh);
    return () => {
      mainEditor.off("update", refresh);
    };
  }, [mainEditor, refreshAnchors]);

  function toggleMention(userId: string) {
    setSelectedMentions((previous) => {
      const next = new Set(previous);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });
  }

  async function postComment(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = body.trim();
    if (!text) return;
    setPosting(true);
    setError("");
    try {
      const response = await fetch(
        `${API_URL}/documents/${encodeURIComponent(documentName)}/comments`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            body: text,
            anchorText: anchor || undefined,
            mentions: [...selectedMentions],
          }),
        },
      );
      const responseBody = (await response.json().catch(() => ({}))) as {
        error?: { message?: string };
      };
      if (response.status === 401) {
        onSessionExpired();
        return;
      }
      if (!response.ok) {
        throw new Error(responseBody.error?.message ?? "Could not post the comment.");
      }
      setBody("");
      setSelectedMentions(new Set());
      await loadComments();
      window.dispatchEvent(new Event("syncspace:activity-changed"));
    } catch (postError) {
      setError(postError instanceof Error ? postError.message : "Could not post the comment.");
    } finally {
      setPosting(false);
    }
  }

  async function toggleResolved(commentId: string) {
    setBusyId(commentId);
    setError("");
    try {
      const response = await fetch(
        `${API_URL}/documents/${encodeURIComponent(documentName)}/comments/${commentId}/resolve`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${token}` },
        },
      );
      if (response.status === 401) {
        onSessionExpired();
        return;
      }
      if (!response.ok) {
        const responseBody = (await response.json().catch(() => ({}))) as {
          error?: { message?: string };
        };
        throw new Error(responseBody.error?.message ?? "Could not update the comment.");
      }
      await loadComments();
    } catch (toggleError) {
      setError(
        toggleError instanceof Error ? toggleError.message : "Could not update the comment.",
      );
    } finally {
      setBusyId(null);
    }
  }

  async function deleteComment(commentId: string) {
    setBusyId(commentId);
    setError("");
    try {
      const response = await fetch(
        `${API_URL}/documents/${encodeURIComponent(documentName)}/comments/${commentId}`,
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
        throw new Error("Could not delete the comment.");
      }
      setConfirmingDeleteId(null);
      await loadComments();
    } catch (deleteError) {
      setError(
        deleteError instanceof Error ? deleteError.message : "Could not delete the comment.",
      );
    } finally {
      setBusyId(null);
    }
  }

  const canComment = role === "OWNER" || role === "EDITOR" || role === "COMMENTER";
  const memberNames = new Map(members.map((member) => [member.id, member.displayName]));

  return (
    <section className="comments-panel" aria-labelledby="comments-title">
      <div className="activity-log-heading">
        <div>
          <p className="eyebrow">DISCUSS THIS DOCUMENT</p>
          <h2 id="comments-title">Comments</h2>
        </div>
      </div>

      {error && (
        <p className="branch-message is-error" role="alert">
          {error}
        </p>
      )}

      {canComment ? (
        <form className="comment-form" onSubmit={postComment}>
          <label htmlFor="comment-anchor">Anchor paragraph (optional)</label>
          <select
            id="comment-anchor"
            value={anchor}
            onChange={(event) => setAnchor(event.target.value)}
            disabled={anchors.length === 0}
          >
            <option value="">Whole document</option>
            {anchors.map((text, index) => (
              <option key={`${index}-${text.slice(0, 24)}`} value={text}>
                {text.length > 80 ? `${text.slice(0, 80)}…` : text}
              </option>
            ))}
          </select>

          <label htmlFor="comment-body">Comment</label>
          <textarea
            id="comment-body"
            value={body}
            onChange={(event) => setBody(event.target.value)}
            maxLength={1000}
            rows={3}
            placeholder="Write a comment…"
          />

          {members.filter((member) => member.id !== myId).length > 0 && (
            <div className="mention-picker">
              <span>Mention:</span>
              {members
                .filter((member) => member.id !== myId)
                .map((member) => (
                  <button
                    key={member.id}
                    type="button"
                    className="mention-chip"
                    aria-pressed={selectedMentions.has(member.id)}
                    onClick={() => toggleMention(member.id)}
                  >
                    @{member.displayName}
                  </button>
                ))}
            </div>
          )}

          <button type="submit" disabled={posting || !body.trim()}>
            {posting ? "Posting…" : "Post comment"}
          </button>
        </form>
      ) : (
        role !== null && (
          <p className="branch-hint">Viewers can read comments but cannot post them.</p>
        )
      )}

      {loading ? (
        <p className="activity-empty">Loading comments…</p>
      ) : comments.length === 0 ? (
        <p className="activity-empty">No comments yet. Start the discussion above.</p>
      ) : (
        <ol className="activity-list">
          {comments.map((comment) => {
            const isAuthor = myId !== null && comment.author?.id === myId;
            const canModerateNow =
              isAuthor || role === "OWNER" || role === "EDITOR";
            const mentionsYou = myId !== null && comment.mentions.includes(myId);
            return (
              <li
                key={comment.id}
                className={`comment-row${comment.resolved ? " is-resolved" : ""}`}
              >
                <span className="activity-dot" aria-hidden="true" />
                <div className="activity-body">
                  <p>
                    <strong>{comment.author?.displayName ?? "A member"}</strong>
                    <span aria-hidden="true"> · </span>
                    {formatTimestamp(comment.createdAt)}
                    {comment.resolved && (
                      <span className="comment-resolved-badge">Resolved</span>
                    )}
                    {mentionsYou && !isAuthor && (
                      <span className="comment-mention-badge">Mentions you</span>
                    )}
                  </p>
                  {comment.anchorText && (
                    <p className="comment-anchor">On: “{comment.anchorText}”</p>
                  )}
                  <p className="comment-body-text">{comment.body}</p>
                  {comment.mentions.length > 0 && (
                    <p className="comment-mentions">
                      {comment.mentions.map((id) => `@${memberNames.get(id) ?? "A member"}`).join(" ")}
                    </p>
                  )}
                </div>
                {canComment && canModerateNow && (
                  <span className="comment-actions">
                    <button
                      type="button"
                      onClick={() => void toggleResolved(comment.id)}
                      disabled={busyId !== null}
                    >
                      {comment.resolved ? "Reopen" : "Resolve"}
                    </button>
                    {confirmingDeleteId === comment.id ? (
                      <>
                        <button
                          type="button"
                          onClick={() => void deleteComment(comment.id)}
                          disabled={busyId !== null}
                        >
                          {busyId === comment.id ? "Deleting…" : "Confirm delete"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmingDeleteId(null)}
                          disabled={busyId !== null}
                        >
                          Keep
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmingDeleteId(comment.id)}
                        disabled={busyId !== null}
                      >
                        Delete
                      </button>
                    )}
                  </span>
                )}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
