"use client";

import type { Editor as TiptapEditor } from "@tiptap/react";
import { useState } from "react";

import { API_URL } from "./env";

type AssistantResult = {
  provider: "gemini" | "local";
  summary: string;
  suggestions: { text: string; reason: string }[];
};

type Suggestion = AssistantResult["suggestions"][number] & { id: number; accepted: boolean };

/**
 * Document assistant. Uses Gemini when GEMINI_API_KEY is configured on the
 * server; otherwise the server's local analysis runs and the panel says so.
 * Accepting a suggestion appends it to the document; rejecting removes it.
 */
export default function AiAssistant({
  token,
  documentName,
  mainEditor,
  readOnly,
  onSessionExpired,
}: {
  token: string;
  documentName: string;
  mainEditor: TiptapEditor | null;
  readOnly: boolean;
  onSessionExpired: () => void;
}) {
  const [result, setResult] = useState<AssistantResult | null>(null);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [showSummary, setShowSummary] = useState(false);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingTarget, setLoadingTarget] = useState<"summary" | "suggestions" | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function analyse(target: "summary" | "suggestions") {
    setError("");
    setNotice("");
    if (target === "summary") setShowSummary(true);
    else setShowSuggestions(true);
    // A Gemini result is final for this panel. A local fallback is not:
    // Gemini answers 503/429 during demand spikes, so let the user
    // click again to retry instead of forcing a page reload.
    if (result && result.provider === "gemini") return;

    setLoading(true);
    setLoadingTarget(target);
    try {
      const response = await fetch(
        `${API_URL}/documents/${encodeURIComponent(documentName)}/assistant`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${token}` },
        },
      );
      const body = (await response.json().catch(() => ({}))) as AssistantResult & {
        error?: { message?: string };
      };
      if (response.status === 401) {
        onSessionExpired();
        return;
      }
      if (!response.ok) {
        throw new Error(body.error?.message ?? "Could not analyse the document.");
      }
      setResult(body);
      setSuggestions(
        (body.suggestions ?? []).map((suggestion, index) => ({
          ...suggestion,
          id: index,
          accepted: false,
        })),
      );
    } catch (analyseError) {
      setError(
        analyseError instanceof Error ? analyseError.message : "Could not analyse the document.",
      );
    } finally {
      setLoading(false);
      setLoadingTarget(null);
    }
  }

  function acceptSuggestion(suggestion: Suggestion) {
    if (!mainEditor || readOnly) return;
    mainEditor
      .chain()
      .focus()
      .insertContentAt(mainEditor.state.doc.content.size, {
        type: "paragraph",
        content: [{ type: "text", text: suggestion.text }],
      })
      .run();
    setSuggestions((previous) =>
      previous.map((entry) =>
        entry.id === suggestion.id ? { ...entry, accepted: true } : entry,
      ),
    );
    setNotice("Suggestion added to the end of the document. Delete it there if you don't need it.");
  }

  function rejectSuggestion(suggestionId: number) {
    setSuggestions((previous) => previous.filter((entry) => entry.id !== suggestionId));
  }

  return (
    <section className="assistant-panel" aria-label="Document assistant">
      <p className="version-history-description">
        Ask what you might have missed, or get concrete suggestions you can accept (added to
        the document) or reject.
      </p>

      <div className="assistant-actions">
        <button type="button" onClick={() => void analyse("summary")} disabled={loading}>
          {loading && loadingTarget === "summary" ? "Analysing…" : "What did I miss?"}
        </button>
        <button type="button" onClick={() => void analyse("suggestions")} disabled={loading}>
          {loading && loadingTarget === "suggestions" ? "Analysing…" : "Suggest improvements"}
        </button>
      </div>

      {error && (
        <p className="branch-message is-error" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="branch-message" role="status">
          {notice}
        </p>
      )}

      {result && (
        <p className="assistant-provider" role="status">
          {result.provider === "gemini"
            ? "Analysed with Gemini AI"
            : "Local analysis (set GEMINI_API_KEY on the server for Gemini AI)"}
        </p>
      )}

      {showSummary && result && (
        <div className="assistant-summary">
          <h3>Summary</h3>
          <p>{result.summary || "No text to summarise yet."}</p>
        </div>
      )}

      {showSuggestions && result && (
        <div className="assistant-suggestions">
          <h3>Suggestions</h3>
          {suggestions.length === 0 ? (
            <p className="activity-empty">No suggestions right now. Nice work.</p>
          ) : (
            <ul>
              {suggestions.map((suggestion) => (
                <li key={suggestion.id}>
                  <p className="assistant-suggestion-text">{suggestion.text}</p>
                  <p className="assistant-suggestion-reason">{suggestion.reason}</p>
                  {suggestion.accepted ? (
                    <p className="assistant-accepted">Added to document ✓</p>
                  ) : (
                    <span className="assistant-suggestion-actions">
                      <button
                        type="button"
                        onClick={() => acceptSuggestion(suggestion)}
                        disabled={readOnly || !mainEditor}
                      >
                        Accept
                      </button>
                      <button type="button" onClick={() => rejectSuggestion(suggestion.id)}>
                        Reject
                      </button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {!result && !loading && (
        <p className="activity-empty">Run an analysis to see your summary and suggestions.</p>
      )}
    </section>
  );
}
