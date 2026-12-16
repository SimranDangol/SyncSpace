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
import { clearDocument, IndexeddbPersistence } from "y-indexeddb";
import * as Y from "yjs";
import {
  hasPendingOfflineEdits,
  setPendingOfflineEdits,
} from "./offlineEditMarker.mjs";
import {
  markPrivateRecoveryComplete,
  readPrivateRecoveryCopy,
  savePrivateRecoveryCopy,
  type RecoveryOutcome,
} from "./privateRecovery";
import {
  isUnsyncedLocalEdit,
  shouldRecoverOnAuthFailure,
  shouldRecoverOnReadOnly,
} from "./branchOfflineRecovery.mjs";
import {
  PARAGRAPH_STATUS,
  compareParagraphs,
  nextMergeSelection,
  paragraphsFromDocJson,
  type ParagraphComparison,
  type ParagraphStatus,
} from "./branchContent.mjs";

import { API_URL, COLLABORATION_URL } from "./env";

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
  userId,
  documentName,
  mainDocument,
  mainEditor,
  guest,
  readOnly,
  onSessionExpired,
}: {
  token: string;
  userId: string;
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
    <>
    <section className="branch-studio" aria-labelledby="branch-studio-title">
      <h2 id="branch-studio-title" className="branches-sidebar-title">Branches</h2>

      <form className="branch-create-form" onSubmit={createBranch}>
        <label htmlFor="branch-name">New branch</label>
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
            {busy ? "Creating…" : "New branch"}
          </button>
        </div>
        {readOnly && (
          <p className="branch-hint">Viewers and commenters cannot create or merge branches.</p>
        )}
      </form>

      {error && <p className="branch-message is-error" role="alert">{error}</p>}
      {notice && <p className="branch-message" role="status">{notice}</p>}

      <div className="branch-main-item" aria-current="true">main</div>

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
                {activeBranch?.id === branch.id ? "Comparing" : "Compare"}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>

      {activeBranch && (
        <BranchCompare
          key={activeBranch.id}
          branch={activeBranch}
          token={token}
          userId={userId}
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
    </>
  );
}

function BranchCompare({
  branch,
  token,
  userId,
  guest,
  mainEditor,
  readOnly,
  onSessionExpired,
  onClose,
  onMerged,
}: {
  branch: BranchSummary;
  token: string;
  userId: string;
  guest: PresenceUser;
  mainEditor: TiptapEditor | null;
  readOnly: boolean;
  onSessionExpired: () => void;
  onClose: () => void;
  onMerged: (count: number) => void;
}) {
  const [document, setDocument] = useState(() => new Y.Doc());
  const persistenceRef = useRef<IndexeddbPersistence | null>(null);
  const providerRef = useRef<HocuspocusProvider | null>(null);
  const [provider, setProvider] = useState<HocuspocusProvider | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<WebSocketStatus>(
    WebSocketStatus.Connecting,
  );
  const connectionStatusRef = useRef(connectionStatus);
  const scopeRef = useRef<string | null>(null);
  const hasOfflineEditsRef = useRef(false);
  const recoveringRef = useRef(false);
  const [branchReadOnly, setBranchReadOnly] = useState(true);
  const [recoveryNotice, setRecoveryNotice] = useState("");
  const [recoveryCopyText, setRecoveryCopyText] = useState("");
  const [rows, setRows] = useState<ParagraphComparison[]>([]);
  const [mainParagraphs, setMainParagraphs] = useState<string[]>([]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [mergeError, setMergeError] = useState("");
  const [merging, setMerging] = useState(false);
  const initializedSelection = useRef(false);
  const previousStatusRef = useRef<Map<number, ParagraphStatus>>(new Map());
  const selectionRef = useRef<Set<number>>(new Set());

  // Same recovery order as the main editor: verify the private copy first,
  // only then clear the shared branch cache and reload the server version.
  const recoverBranchDocument = useCallback(
    async (outcome: RecoveryOutcome): Promise<void> => {
      if (recoveringRef.current) return;
      recoveringRef.current = true;
      setRecoveryNotice("Saving your unsynced branch edits to a private browser copy…");
      let copyConfirmed = false;
      try {
        const savedText = await savePrivateRecoveryCopy(
          document,
          userId,
          outcome,
          branch.documentName,
        );
        copyConfirmed = true;
        setRecoveryCopyText(savedText);
        const persistence = persistenceRef.current;
        if (persistence) {
          await persistence.clearData();
        } else {
          await clearDocument(branch.documentName);
        }
        await markPrivateRecoveryComplete(userId, branch.documentName);
        hasOfflineEditsRef.current = false;
        setBranchReadOnly(true);
        setDocument(new Y.Doc());
        setRecoveryNotice(
          outcome === "demoted"
            ? "Your unsynced branch edits were saved as a private copy. The branch is reloading with your current permissions."
            : "Your unsynced branch edits were saved as a private copy because access was refused.",
        );
      } catch (error) {
        console.error("Could not finish branch offline permission recovery:", error);
        setRecoveryNotice(
          copyConfirmed
            ? "Your private copy is saved, but the local branch cache could not be cleared. Your original local edits are still available in this tab."
            : "The private copy could not be confirmed, so the local branch document was not cleared. Keep this tab open and try again.",
        );
      } finally {
        recoveringRef.current = false;
      }
    },
    [branch.documentName, document, userId],
  );

  useEffect(() => {
    const persistence = new IndexeddbPersistence(branch.documentName, document);
    persistenceRef.current = persistence;
    let active = true;
    void persistence.whenSynced
      .then(async () => {
        if (!active) return;
        if (await hasPendingOfflineEdits(persistence)) {
          hasOfflineEditsRef.current = true;
        }
        const existingCopy = await readPrivateRecoveryCopy(userId, branch.documentName);
        if (!active || !existingCopy) return;
        setRecoveryCopyText(existingCopy.text);
        setRecoveryNotice((previous) =>
          previous
            ? previous
            : "A private copy of unsynced branch edits from an earlier recovery is saved in this browser.",
        );
      })
      .catch(() => undefined);
    return () => {
      active = false;
      persistenceRef.current = null;
      void persistence.destroy();
    };
  }, [branch.documentName, document, userId]);

  // Track edits made in this tab while disconnected (provider/persistence
  // origins are sync traffic, not local edits) and persist the marker so a
  // later session still knows recovery is needed.
  useEffect(() => {
    const onDocumentUpdate = (_update: Uint8Array, origin: unknown) => {
      if (
        isUnsyncedLocalEdit({
          fromProvider: origin === providerRef.current,
          fromPersistence: origin === persistenceRef.current,
          connected: connectionStatusRef.current === WebSocketStatus.Connected,
          browserOnline: typeof navigator === "undefined" ? true : navigator.onLine,
          scope: scopeRef.current,
        })
      ) {
        hasOfflineEditsRef.current = true;
        const persistence = persistenceRef.current;
        if (persistence) {
          void setPendingOfflineEdits(persistence, true).catch(() => undefined);
        }
      }
    };
    document.on("update", onDocumentUpdate);
    return () => document.off("update", onDocumentUpdate);
  }, [document]);

  useEffect(() => {
    let reauthAttempts = 0;
    let reauthFallbackTimer: ReturnType<typeof setTimeout> | null = null;
    let effectActive = true;
    let activeBranchProvider: HocuspocusProvider | null = null;
    const clearReauthFallback = () => {
      if (reauthFallbackTimer) {
        clearTimeout(reauthFallbackTimer);
        reauthFallbackTimer = null;
      }
    };
    // Last resort when same-socket re-auth stalls or no-ops: a fresh
    // socket re-authenticates on open, so a role change can never get
    // stuck showing the previous scope. Skipped during recovery, which
    // disconnects the socket on purpose.
    const forceSocketReconnect = () => {
      const ws = activeBranchProvider?.configuration.websocketProvider;
      if (!ws || !effectActive || recoveringRef.current) return;
      ws.disconnect();
      setTimeout(() => {
        if (effectActive && !recoveringRef.current) void ws.connect();
      }, 100);
    };
    const scheduleReauthFallback = () => {
      clearReauthFallback();
      reauthFallbackTimer = setTimeout(() => {
        reauthFallbackTimer = null;
        if (!effectActive || recoveringRef.current) return;
        if (activeBranchProvider && !activeBranchProvider.isAuthenticated) forceSocketReconnect();
      }, 1500);
    };
    const websocketProvider = new HocuspocusProviderWebsocket({ url: COLLABORATION_URL });
    const branchProvider = new HocuspocusProvider({
      websocketProvider,
      name: branch.documentName,
      token,
      document,
      onClose: () => {
        // Same in-band server close as the main editor on role changes:
        // re-authenticate on the open socket (bounded) so the branch
        // picks up its fresh scope instead of keeping a stale one.
        // Only an in-band close on the still-open socket means a role
        // change; a real socket close leaves status disconnected and
        // re-authenticates on reconnect by itself.
        if (branchProvider.configuration.websocketProvider.status !== WebSocketStatus.Connected) {
          return;
        }
        // Fail closed immediately: never trust the stale scope while
        // the fresh role is still being confirmed.
        scopeRef.current = "readonly";
        setBranchReadOnly(true);
        if (reauthAttempts >= 3) {
          forceSocketReconnect();
          return;
        }
        reauthAttempts += 1;
        void branchProvider.authenticate();
        scheduleReauthFallback();
      },
      onAuthenticated: ({ scope }) => {
        clearReauthFallback();
        reauthAttempts = 0;
        const readOnlyScope = scope === "readonly";
        scopeRef.current = readOnlyScope ? "readonly" : "writable";
        setBranchReadOnly(readOnlyScope);
        if (shouldRecoverOnReadOnly(scope, hasOfflineEditsRef.current)) {
          branchProvider.configuration.websocketProvider.disconnect();
          void recoverBranchDocument("demoted");
        } else if (!readOnlyScope) {
          // A fresh server-verified writable connection is the only safe
          // point to clear the offline marker; clearing on synced can race
          // ahead of authentication with stale scope from a prior socket.
          hasOfflineEditsRef.current = false;
          const persistence = persistenceRef.current;
          if (persistence) {
            void setPendingOfflineEdits(persistence, false).catch(() => undefined);
          }
        }
      },
      onAuthenticationFailed: () => {
        clearReauthFallback();
        setBranchReadOnly(true);
        scopeRef.current = "readonly";
        if (shouldRecoverOnAuthFailure(hasOfflineEditsRef.current)) {
          branchProvider.configuration.websocketProvider.disconnect();
          void recoverBranchDocument("access-denied");
        } else {
          onSessionExpired();
        }
      },
      onStatus: ({ status }) => {
        connectionStatusRef.current = status;
        if (status !== WebSocketStatus.Connected) {
          scopeRef.current = null;
        }
        setConnectionStatus(status);
      },
    });
    activeBranchProvider = branchProvider;
    branchProvider.attach();
    providerRef.current = branchProvider;
    queueMicrotask(() => setProvider(branchProvider));

    return () => {
      effectActive = false;
      clearReauthFallback();
      providerRef.current = null;
      branchProvider.destroy();
      websocketProvider.destroy();
    };
  }, [branch.documentName, document, onSessionExpired, recoverBranchDocument, token]);

  const downloadRecoveryCopy = useCallback(() => {
    if (!recoveryCopyText) return;
    const blob = new Blob([recoveryCopyText], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = window.document.createElement("a");
    link.href = url;
    link.download = "syncspace-private-recovery-copy.txt";
    link.click();
    URL.revokeObjectURL(url);
  }, [recoveryCopyText]);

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

        {recoveryNotice && (
          <p className="recovery-message" role="status">
            {recoveryNotice}{" "}
            {recoveryCopyText && (
              <button type="button" onClick={downloadRecoveryCopy}>
                Download private copy
              </button>
            )}
          </p>
        )}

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
