"use client";

import { Collaboration } from "@tiptap/extension-collaboration";
import CollaborationCaret from "@tiptap/extension-collaboration-caret";
import { EditorContent, useEditor, type Editor as TiptapEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import {
  HocuspocusProvider,
  HocuspocusProviderWebsocket,
  WebSocketStatus,
} from "@hocuspocus/provider";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { IndexeddbPersistence } from "y-indexeddb";
import * as Y from "yjs";
import {
  PARAGRAPH_STATUS,
  compareParagraphs,
  nextMergeSelection,
  paragraphsFromDocJson,
  type ParagraphComparison,
  type ParagraphStatus,
} from "./branchContent.mjs";

const API_URL =
  (process.env.NEXT_PUBLIC_API_URL?.trim() || "http://localhost:1234").replace(/\/+$/, "");
const COLLABORATION_URL =
  process.env.NEXT_PUBLIC_WS_URL?.trim() || "ws://localhost:1234/collaboration";

type PresenceUser = { name: string; color: string };

function announceActivity(): void {
  window.dispatchEvent(new Event("syncspace:activity-changed"));
}

function encodeDocumentState(document: Y.Doc): string {
  const state = Y.encodeStateAsUpdate(document);
  let binary = "";
  const chunkSize = 0x8000;
  for (let index = 0; index < state.length; index += chunkSize) {
    binary += String.fromCharCode(...state.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}

type BranchSummary = {
  id: string;
  documentId: string;
  name: string;
  documentName: string;
  baseContent: string[];
  createdBy: string;
  createdAt: string;
};

/**
 * Branch studio: create named branches from the current snapshot, then open a
 * branch beside the main document to edit, compare, and merge selected
 * paragraphs back into main.
 */
export default function BranchStudio({
  token,
  documentName,
  mainDocument,
  mainEditor,
  guest,
  readOnly,
  onSessionExpired,
}: {
  token: string;
  documentName: string;
  mainDocument: Y.Doc;
  mainEditor: TiptapEditor | null;
  guest: PresenceUser;
  readOnly: boolean;
  onSessionExpired: () => void;
}) {
  const [branches, setBranches] = useState<BranchSummary[]>([]);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [activeBranch, setActiveBranch] = useState<BranchSummary | null>(null);

  const loadBranches = useCallback(async () => {
    try {
      const response = await fetch(`${API_URL}/documents/${documentName}/branches`, {
        headers: { authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      const body = (await response.json().catch(() => ({}))) as {
        branches?: BranchSummary[];
        error?: { message?: string };
      };
      if (response.status === 401) {
        onSessionExpired();
        return;
      }
      if (!response.ok) {
        throw new Error(body.error?.message ?? "Could not load branches.");
      }
      setBranches(Array.isArray(body.branches) ? body.branches : []);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Could not load branches.");
    }
  }, [documentName, onSessionExpired, token]);

  useEffect(() => {
    let cancelled = false;
    async function loadInitialBranches() {
      try {
        const response = await fetch(`${API_URL}/documents/${documentName}/branches`, {
          headers: { authorization: `Bearer ${token}` },
          cache: "no-store",
        });
        const body = (await response.json().catch(() => ({}))) as {
          branches?: BranchSummary[];
          error?: { message?: string };
        };
        if (response.status === 401) {
          onSessionExpired();
          return;
        }
        if (!response.ok) {
          throw new Error(body.error?.message ?? "Could not load branches.");
        }
        if (!cancelled) {
          setBranches(Array.isArray(body.branches) ? body.branches : []);
        }
      } catch (loadError) {
        if (!cancelled) {
          setError(loadError instanceof Error ? loadError.message : "Could not load branches.");
        }
      }
    }
    void loadInitialBranches();
    return () => {
      cancelled = true;
    };
  }, [documentName, onSessionExpired, token]);

  async function createBranch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!mainEditor) {
      setError("Wait for the main editor to finish loading, then try again.");
      return;
    }
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError("Give the branch a name.");
      return;
    }

    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`${API_URL}/documents/${documentName}/branches`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          name: trimmedName,
          content: paragraphsFromDocJson(mainEditor.getJSON()),
          state: encodeDocumentState(mainDocument),
        }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        branch?: BranchSummary;
        error?: { message?: string };
      };
      if (response.status === 401) {
        onSessionExpired();
        return;
      }
      if (!response.ok || !body.branch) {
        throw new Error(body.error?.message ?? "Could not create the branch.");
      }
      setName("");
      setNotice(`Branch “${body.branch.name}” created from the current snapshot.`);
      await loadBranches();
      setActiveBranch({ ...body.branch, baseContent: body.branch.baseContent ?? [] });
      announceActivity();
    } catch (createError) {
      setError(
        createError instanceof Error ? createError.message : "Could not create the branch.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="branch-studio" aria-labelledby="branch-studio-title">
      <div className="branch-studio-heading">
        <div>
          <p className="eyebrow">BRANCH WITHOUT TOUCHING MAIN</p>
          <h2 id="branch-studio-title">Document branches</h2>
          <p className="branch-studio-description">
            A branch copies the current document. Edit it on its own, compare it with main,
            then merge only the paragraphs you choose. Main is never overwritten.
          </p>
        </div>
      </div>

      <form className="branch-create-form" onSubmit={createBranch}>
        <label htmlFor="branch-name">New branch name</label>
        <div className="branch-create-row">
          <input
            id="branch-name"
            value={name}
            maxLength={80}
            placeholder="For example: budget-friendly approach"
            onChange={(event) => setName(event.target.value)}
            disabled={busy || readOnly}
          />
          <button type="submit" disabled={busy || readOnly || !mainEditor}>
            {busy ? "Creating…" : "Create branch"}
          </button>
        </div>
        {readOnly && (
          <p className="branch-hint">Viewers and commenters cannot create or merge branches.</p>
        )}
      </form>

      {error && <p className="branch-message is-error" role="alert">{error}</p>}
      {notice && <p className="branch-message" role="status">{notice}</p>}

      {branches.length > 0 && (
        <ul className="branch-list" aria-label="Document branches">
          {branches.map((branch) => (
            <li key={branch.id} className="branch-list-item">
              <div>
                <strong>{branch.name}</strong>
                <span>{new Date(branch.createdAt).toLocaleString()}</span>
              </div>
              <button
                type="button"
                onClick={() => setActiveBranch(branch)}
                aria-pressed={activeBranch?.id === branch.id}
              >
                {activeBranch?.id === branch.id ? "Comparing" : "Compare and edit"}
              </button>
            </li>
          ))}
        </ul>
      )}

      {activeBranch && (
        <BranchCompare
          key={activeBranch.id}
          branch={activeBranch}
          token={token}
          guest={guest}
          mainEditor={mainEditor}
          readOnly={readOnly}
          onSessionExpired={onSessionExpired}
          onClose={() => setActiveBranch(null)}
          onMerged={(count) => {
            setNotice(
              `Merged ${count} paragraph${count === 1 ? "" : "s"} into main. The branch is unchanged.`,
            );
            announceActivity();
          }}
        />
      )}
    </section>
  );
}

function BranchCompare({
  branch,
  token,
  guest,
  mainEditor,
  readOnly,
  onSessionExpired,
  onClose,
  onMerged,
}: {
  branch: BranchSummary;
  token: string;
  guest: PresenceUser;
  mainEditor: TiptapEditor | null;
  readOnly: boolean;
  onSessionExpired: () => void;
  onClose: () => void;
  onMerged: (count: number) => void;
}) {
  const [document] = useState(() => new Y.Doc());
  const persistenceRef = useRef<IndexeddbPersistence | null>(null);
  const [provider, setProvider] = useState<HocuspocusProvider | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<WebSocketStatus>(
    WebSocketStatus.Connecting,
  );
  const [branchReadOnly, setBranchReadOnly] = useState(true);
  const [rows, setRows] = useState<ParagraphComparison[]>([]);
  const [mainParagraphs, setMainParagraphs] = useState<string[]>([]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [mergeError, setMergeError] = useState("");
  const [merging, setMerging] = useState(false);
  const initializedSelection = useRef(false);
  const previousStatusRef = useRef<Map<number, ParagraphStatus>>(new Map());
  const selectionRef = useRef<Set<number>>(new Set());

  useEffect(() => {
    const persistence = new IndexeddbPersistence(branch.documentName, document);
    persistenceRef.current = persistence;
    return () => {
      persistenceRef.current = null;
      void persistence.destroy();
    };
  }, [branch.documentName, document]);

  useEffect(() => {
    const websocketProvider = new HocuspocusProviderWebsocket({ url: COLLABORATION_URL });
    const branchProvider = new HocuspocusProvider({
      websocketProvider,
      name: branch.documentName,
      token,
      document,
      onAuthenticated: ({ scope }) => {
        setBranchReadOnly(scope === "readonly");
      },
      onAuthenticationFailed: () => {
        setBranchReadOnly(true);
        onSessionExpired();
      },
      onStatus: ({ status }) => setConnectionStatus(status),
    });
    branchProvider.attach();
    queueMicrotask(() => setProvider(branchProvider));

    return () => {
      branchProvider.destroy();
      websocketProvider.destroy();
    };
  }, [branch.documentName, document, onSessionExpired, token]);

  useEffect(() => {
    return () => {
      document.destroy();
    };
  }, [document]);

  const editor = useEditor({
    immediatelyRender: false,
    editable: false,
    extensions: [
      StarterKit.configure({ undoRedo: false }),
      Collaboration.configure({ document }),
      ...(provider ? [CollaborationCaret.configure({ provider, user: guest })] : []),
    ],
    editorProps: {
      attributes: {
        class: "sync-editor",
        "aria-label": `Branch editor for ${branch.name}`,
      },
    },
  }, [provider]);

  useEffect(() => {
    editor?.setEditable(!branchReadOnly && !readOnly);
  }, [branchReadOnly, editor, readOnly]);

  const recompute = useCallback(() => {
    if (!editor || !mainEditor) return;
    const main = paragraphsFromDocJson(mainEditor.getJSON());
    const branchParagraphs = paragraphsFromDocJson(editor.getJSON());
    const nextRows = compareParagraphs(branch.baseContent ?? [], main, branchParagraphs);
    setMainParagraphs(main);
    setRows(nextRows);

    const { selected, statuses } = nextMergeSelection(
      selectionRef.current,
      previousStatusRef.current,
      nextRows,
      !initializedSelection.current,
    );
    initializedSelection.current = true;
    previousStatusRef.current = statuses;
    selectionRef.current = selected;
    setSelected(selected);
  }, [branch.baseContent, editor, mainEditor]);

  useEffect(() => {
    if (!editor || !mainEditor) return;
    let active = true;
    const runRecompute = () => {
      if (active) recompute();
    };
    queueMicrotask(runRecompute);
    mainEditor.on("update", runRecompute);
    editor.on("update", runRecompute);
    return () => {
      active = false;
      mainEditor.off("update", runRecompute);
      editor.off("update", runRecompute);
    };
  }, [editor, mainEditor, recompute]);

  function toggle(index: number) {
    const next = new Set(selectionRef.current);
    if (next.has(index)) next.delete(index);
    else next.add(index);
    selectionRef.current = next;
    setSelected(next);
  }

  async function mergeSelected() {
    if (!editor || !mainEditor || selected.size === 0) return;
    const branchNodes = editor.getJSON().content ?? [];
    const ordered = [...selected].sort((a, b) => a - b);
    const nodes = ordered.map((index) => branchNodes[index]).filter(Boolean);
    if (nodes.length === 0) return;

    setMerging(true);
    setMergeError("");
    try {
      mainEditor
        .chain()
        .focus()
        .insertContentAt(mainEditor.state.doc.content.size, nodes)
        .run();

      const conflicts = ordered.filter(
        (index) => rows.find((row) => row.index === index)?.status === PARAGRAPH_STATUS.CONFLICT,
      );
      const response = await fetch(
        `${API_URL}/documents/${branch.documentId}/branches/${branch.id}/merge`,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ mergedSections: ordered, conflictSections: conflicts }),
        },
      );
      if (response.status === 401) {
        onSessionExpired();
        return;
      }
      if (!response.ok) {
        throw new Error("Sections were added to main, but the merge could not be logged.");
      }
      onMerged(ordered.length);
      selectionRef.current = new Set();
      setSelected(new Set());
      recompute();
    } catch (mergeFailure) {
      setMergeError(
        mergeFailure instanceof Error ? mergeFailure.message : "Could not merge the branch.",
      );
    } finally {
      setMerging(false);
    }
  }

  const conflictRows = rows.filter((row) => row.status === PARAGRAPH_STATUS.CONFLICT);
  const selectedConflicts = conflictRows.filter((row) => selected.has(row.index));
  const changedCount = rows.filter(
    (row) => row.status === PARAGRAPH_STATUS.BRANCH_CHANGED,
  ).length;

  return (
    <section className="branch-compare" aria-labelledby="branch-compare-title">
      <div className="branch-compare-heading">
        <div>
          <p className="eyebrow">COMPARE MAIN WITH BRANCH</p>
          <h3 id="branch-compare-title">{branch.name}</h3>
        </div>
        <div className="branch-compare-actions">
          <span
            className={`branch-status${connectionStatus === WebSocketStatus.Connected ? " is-connected" : ""}`}
            role="status"
          >
            {connectionStatus === WebSocketStatus.Connected
              ? branchReadOnly
                ? "Live · read-only"
                : "Live · editable"
              : "Connecting…"}
          </span>
          <button type="button" onClick={onClose}>Close compare</button>
        </div>
      </div>

      <div className="branch-compare-grid">
        <div className="editor-card">
          <div className="editor-pane-heading">Main · current content</div>
          <ol className="branch-paragraph-list">
            {mainParagraphs.length === 0 && <li className="is-empty">Main document is empty.</li>}
            {mainParagraphs.map((text, index) => {
              const row = rows.find((candidate) => candidate.index === index);
              const highlight =
                row?.status === PARAGRAPH_STATUS.CONFLICT
                  ? " is-conflict"
                  : row?.status === PARAGRAPH_STATUS.BRANCH_CHANGED
                    ? " is-changed"
                    : "";
              return (
                <li key={index} className={`branch-paragraph${highlight}`}>
                  {text || <span className="branch-empty-paragraph">Empty paragraph</span>}
                </li>
              );
            })}
          </ol>
        </div>

        <div className="editor-card">
          <div className="editor-pane-heading">Branch · live editor</div>
          <div className="editor-paper">
            {editor ? (
              <EditorContent editor={editor} />
            ) : (
              <p className="loading-message">Preparing the branch editor…</p>
            )}
          </div>
          <footer className="editor-footer">
            <span>Separate Yjs document</span>
            <span>{branchReadOnly ? "Read-only access" : "Changes stay in the branch"}</span>
          </footer>
        </div>
      </div>

      {conflictRows.length > 0 && (
        <p className="branch-conflict-warning" role="alert">
          {conflictRows.length} paragraph{conflictRows.length === 1 ? "" : "s"} changed in both
          main and this branch. Those rows are unchecked by default; select one only if the
          branch version should replace main.
        </p>
      )}

      <div className="branch-merge">
        <div className="branch-merge-heading">
          <strong>Merge into main</strong>
          <span>
            {changedCount} changed paragraph{changedCount === 1 ? "" : "s"} ready · {" "}
            {selected.size} selected
          </span>
        </div>
        <ul className="branch-merge-list">
          {rows.length === 0 && <li className="is-empty">No branch paragraphs yet.</li>}
          {rows.map((row) => {
            const disabled =
              readOnly ||
              branchReadOnly ||
              row.status === PARAGRAPH_STATUS.UNCHANGED ||
              row.status === PARAGRAPH_STATUS.ALREADY_MERGED;
            return (
              <li key={row.index} className={`branch-merge-row status-${row.status}`}>
                <label>
                  <input
                    type="checkbox"
                    checked={selected.has(row.index)}
                    disabled={disabled}
                    onChange={() => toggle(row.index)}
                  />
                  <span className="branch-merge-text">
                    {row.text || <em>Empty paragraph</em>}
                  </span>
                </label>
                <span className="branch-merge-badge">
                  {row.status === PARAGRAPH_STATUS.UNCHANGED && "Unchanged"}
                  {row.status === PARAGRAPH_STATUS.BRANCH_CHANGED && "Branch change"}
                  {row.status === PARAGRAPH_STATUS.ALREADY_MERGED && "Already in main"}
                  {row.status === PARAGRAPH_STATUS.CONFLICT && "Conflict"}
                </span>
              </li>
            );
          })}
        </ul>

        {selectedConflicts.length > 0 && (
          <p className="branch-conflict-warning" role="alert">
            You selected {selectedConflicts.length} conflicting paragraph
            {selectedConflicts.length === 1 ? "" : "s"}. The branch version will be appended to
            main; review the result before relying on it.
          </p>
        )}
        {mergeError && <p className="branch-message is-error" role="alert">{mergeError}</p>}

        <div className="branch-merge-actions">
          <button
            type="button"
            onClick={() => void mergeSelected()}
            disabled={
              merging ||
              selected.size === 0 ||
              readOnly ||
              branchReadOnly ||
              connectionStatus !== WebSocketStatus.Connected
            }
          >
            {merging ? "Merging…" : `Merge ${selected.size || ""} selected into main`}
          </button>
          <small>Only selected paragraphs are appended. Nothing is deleted.</small>
        </div>
      </div>
    </section>
  );
}
