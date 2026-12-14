"use client";

import { Collaboration } from "@tiptap/extension-collaboration";
import CollaborationCaret from "@tiptap/extension-collaboration-caret";
import { EditorContent, useEditor, type Editor as TiptapEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import {
  HocuspocusProvider,
  HocuspocusProviderWebsocket,
  WebSocketStatus,
  type StatesArray,
} from "@hocuspocus/provider";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { clearDocument, IndexeddbPersistence } from "y-indexeddb";
import * as Y from "yjs";
import {
  clearSharedLocalDocument,
  markPrivateRecoveryComplete,
  readPrivateRecoveryCopy,
  savePrivateRecoveryCopy,
  type RecoveryOutcome,
} from "./privateRecovery";
import {
  hasPendingOfflineEdits,
  setPendingOfflineEdits,
} from "./offlineEditMarker.mjs";
import { createSafeTextSelection } from "./safeSelection";
import { linkYDocuments } from "./mirrorYDocuments.mjs";
import BranchStudio from "./BranchStudio";
import ActivityLog from "./ActivityLog";
import VersionHistory from "./VersionHistory";
import Comments from "./Comments";

const DOCUMENT_NAME = "syncspace-demo";
const MANUAL_DISCONNECT_KEY = "syncspace:manual-disconnect:syncspace-demo";
const COLLABORATION_URL =
  process.env.NEXT_PUBLIC_WS_URL?.trim() || "ws://localhost:1234/collaboration";
const GUEST_STORAGE_KEY = "syncspace:demo-guest";
const USER_COLORS = ["#287A59", "#A44E36", "#5264A8", "#8A5CA5", "#A36C1D", "#287F8B"];

type PresenceUser = {
  name: string;
  color: string;
};

type AwarenessUser = PresenceUser & {
  clientId: number;
};

function getGuestUser(): PresenceUser {
  try {
    const saved = sessionStorage.getItem(GUEST_STORAGE_KEY);
    if (saved) {
      const user = JSON.parse(saved) as Partial<PresenceUser>;
      if (
        typeof user.name === "string" &&
        typeof user.color === "string" &&
        USER_COLORS.includes(user.color)
      ) {
        return { name: user.name, color: user.color };
      }
    }
  } catch {
    // Continue with a temporary guest identity if session storage is unavailable.
  }

  const id = crypto.randomUUID().replaceAll("-", "").slice(0, 4).toUpperCase();
  const user = {
    name: `Guest ${id}`,
    color: USER_COLORS[Number.parseInt(id[0] ?? "0", 16) % USER_COLORS.length]!,
  };

  try {
    sessionStorage.setItem(GUEST_STORAGE_KEY, JSON.stringify(user));
  } catch {
    // Presence remains usable even if this browser blocks session storage.
  }
  return user;
}

function hasSavedManualDisconnect(): boolean {
  try {
    return sessionStorage.getItem(MANUAL_DISCONNECT_KEY) === "true";
  } catch {
    return false;
  }
}

function getAwarenessUsers(states: StatesArray): AwarenessUser[] {
  const usersByClient = new Map<number, AwarenessUser>();

  for (const state of states) {
    const user = state.user as Partial<PresenceUser> | undefined;
    if (
      typeof user?.name === "string" &&
      typeof user.color === "string" &&
      USER_COLORS.includes(user.color)
    ) {
      usersByClient.set(state.clientId, {
        clientId: state.clientId,
        name: user.name,
        color: user.color,
      });
    }
  }

  return [...usersByClient.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export default function Editor({
  token,
  userId,
  onSessionExpired,
}: {
  token: string;
  userId: string;
  onSessionExpired: () => void;
}) {
  const [document, setDocument] = useState<Y.Doc | null>(null);
  const [guest, setGuest] = useState<PresenceUser | null>(null);
  const [localPersistenceAvailable, setLocalPersistenceAvailable] = useState<boolean | null>(null);
  const [recoveryNotice, setRecoveryNotice] = useState("");
  const [recoveryCopyText, setRecoveryCopyText] = useState("");
  const [recoveryError, setRecoveryError] = useState("");
  const [accessDenied, setAccessDenied] = useState(false);
  const [hasRestoredOfflineEdits, setHasRestoredOfflineEdits] = useState(false);
  const persistenceRef = useRef<IndexeddbPersistence | null>(null);
  const documentRef = useRef<Y.Doc | null>(null);
  const recoveryInProgressRef = useRef(false);

  useEffect(() => {
    let isActive = true;

    async function initializeEditor() {
      const previousRecovery = await readPrivateRecoveryCopy(userId);
      if (previousRecovery?.status === "pending") {
        // A previous page load may have stopped after saving the private copy.
        // Finish the clear only after confirming that copy is durable.
        await clearSharedLocalDocument();
        await markPrivateRecoveryComplete(userId);
      }
      if (!isActive) return;

      if (previousRecovery) {
        setRecoveryCopyText(previousRecovery.text);
        setRecoveryNotice(
          previousRecovery.outcome === "demoted"
            ? "Your unsynced edits were saved as a private copy before the shared document was refreshed."
            : "Your unsynced edits were saved as a private copy because access was refused.",
        );
      }

      const ydoc = new Y.Doc();
      const persistence = new IndexeddbPersistence(DOCUMENT_NAME, ydoc);
      documentRef.current = ydoc;
      persistenceRef.current = persistence;
      try {
        await persistence.whenSynced;
        const hasOfflineEdits = await hasPendingOfflineEdits(persistence);
        if (isActive) {
          setHasRestoredOfflineEdits(hasOfflineEdits);
          setLocalPersistenceAvailable(true);
          setGuest(getGuestUser());
          setDocument(ydoc);
        }
      } catch (error) {
        console.error("Could not restore this document from local storage:", error);
        if (isActive) {
          setLocalPersistenceAvailable(false);
          setGuest(getGuestUser());
          setDocument(ydoc);
        }
      }
    }

    void initializeEditor().catch((error: unknown) => {
      console.error("Could not safely initialize local document recovery:", error);
      if (isActive) {
        setRecoveryError(
          "SyncSpace could not check the private recovery copy. Local document data was left untouched.",
        );
      }
    });

    return () => {
      isActive = false;
      const persistence = persistenceRef.current;
      const ydoc = documentRef.current;
      persistenceRef.current = null;
      documentRef.current = null;
      void persistence?.destroy().finally(() => ydoc?.destroy());
    };
  }, [userId]);

  const updateOfflineEditMarker = useCallback(async (pending: boolean): Promise<void> => {
    const persistence = persistenceRef.current;
    if (!persistence) return;

    try {
      await setPendingOfflineEdits(persistence, pending);
      setHasRestoredOfflineEdits(pending);
    } catch (error) {
      console.error("Could not persist offline edit status:", error);
    }
  }, []);

  const recoverPermission = useCallback(async (
    sourceDocument: Y.Doc,
    outcome: RecoveryOutcome,
  ): Promise<void> => {
    if (recoveryInProgressRef.current) return;
    recoveryInProgressRef.current = true;
    setRecoveryError("");
    setRecoveryNotice("Saving your unsynced edits to a private browser copy…");
    let privateCopyConfirmed = false;
    let sharedDocumentCleared = false;

    try {
      const privateText = await savePrivateRecoveryCopy(sourceDocument, userId, outcome);
      privateCopyConfirmed = true;
      setRecoveryCopyText(privateText);
      setDocument(null);

      const sharedPersistence = persistenceRef.current;
      if (sharedPersistence) {
        await sharedPersistence.clearData();
      } else {
        await clearDocument(DOCUMENT_NAME);
      }
      sharedDocumentCleared = true;
      setHasRestoredOfflineEdits(false);
      persistenceRef.current = null;
      documentRef.current = null;
      sourceDocument.destroy();
      await markPrivateRecoveryComplete(userId);

      setRecoveryNotice(
        outcome === "demoted"
          ? "Your unsynced edits were saved as a private copy. The shared document is reloading with your current permissions."
          : "Your unsynced edits were saved as a private copy. Your access to the shared document was refused.",
      );

      if (outcome === "access-denied") {
        setAccessDenied(true);
        return;
      }

      const freshDocument = new Y.Doc();
      const freshPersistence = new IndexeddbPersistence(DOCUMENT_NAME, freshDocument);
      documentRef.current = freshDocument;
      persistenceRef.current = freshPersistence;
      await freshPersistence.whenSynced;
      setLocalPersistenceAvailable(true);
      setDocument(freshDocument);
    } catch (error) {
      console.error("Could not finish offline permission recovery:", error);
      setRecoveryError(
        !privateCopyConfirmed
          ? "The private copy could not be confirmed, so the local shared document was not cleared. Keep this tab open and try again."
          : sharedDocumentCleared
            ? "Your private copy is saved and the shared local cache was cleared, but SyncSpace could not finish reloading. Refresh this page to try again."
            : "Your private copy is saved, but SyncSpace could not clear the shared local cache. Your original local edits are still available in this tab.",
      );
    } finally {
      recoveryInProgressRef.current = false;
    }
  }, [userId]);

  const downloadPrivateCopy = useCallback(() => {
    if (!recoveryCopyText) return;
    const blob = new Blob([recoveryCopyText], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = window.document.createElement("a");
    link.href = url;
    link.download = "syncspace-private-recovery-copy.txt";
    link.click();
    URL.revokeObjectURL(url);
  }, [recoveryCopyText]);

  const handleAccessDenied = useCallback(() => setAccessDenied(true), []);

  if (recoveryError) {
    return (
      <main className="workspace">
        <div className="document-shell">
          <p className="recovery-message is-error" role="alert">{recoveryError}</p>
        </div>
      </main>
    );
  }

  if (accessDenied) {
    return (
      <main className="workspace">
        <div className="document-shell">
          <section className="recovery-message" role="status">
            <p>{recoveryNotice || "Access to this shared document was refused."}</p>
            {recoveryCopyText ? (
              <>
                <p>
                  The private copy is stored only in this browser. Download a text copy
                  before clearing this browser’s site data.
                </p>
                <button type="button" onClick={downloadPrivateCopy}>
                  Download private copy
                </button>
              </>
            ) : (
              <p>Sign in with an account that has document access, or ask the owner to invite you.</p>
            )}
          </section>
        </div>
      </main>
    );
  }

  return document && guest ? (
    <CollaborativeDocument
      document={document}
      guest={guest}
      localPersistenceAvailable={localPersistenceAvailable}
      token={token}
      hasRestoredOfflineEdits={hasRestoredOfflineEdits}
      onOfflineEditsChanged={updateOfflineEditMarker}
      onPermissionRecovery={recoverPermission}
      onAccessDenied={handleAccessDenied}
      onSessionExpired={onSessionExpired}
      recoveryNotice={recoveryNotice}
      recoveryCopyText={recoveryCopyText}
      onDownloadPrivateCopy={downloadPrivateCopy}
    />
  ) : (
    <main className="workspace">
      <div className="editor-loading" role="status">
        Preparing your shared document…
      </div>
    </main>
  );
}

function CollaborativeDocument({
  document,
  guest,
  localPersistenceAvailable,
  token,
  hasRestoredOfflineEdits,
  onOfflineEditsChanged,
  onPermissionRecovery,
  onAccessDenied,
  onSessionExpired,
  recoveryNotice,
  recoveryCopyText,
  onDownloadPrivateCopy,
}: {
  document: Y.Doc;
  guest: PresenceUser;
  localPersistenceAvailable: boolean | null;
  token: string;
  hasRestoredOfflineEdits: boolean;
  onOfflineEditsChanged: (pending: boolean) => Promise<void>;
  onPermissionRecovery: (document: Y.Doc, outcome: RecoveryOutcome) => Promise<void>;
  onAccessDenied: () => void;
  onSessionExpired: () => void;
  recoveryNotice: string;
  recoveryCopyText: string;
  onDownloadPrivateCopy: () => void;
}) {
  const [showTwoEditorDemo, setShowTwoEditorDemo] = useState(false);
  const [mainEditor, setMainEditor] = useState<TiptapEditor | null>(null);
  const [provider, setProvider] = useState<HocuspocusProvider | null>(null);
  const providerRef = useRef<HocuspocusProvider | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<WebSocketStatus>(() =>
    hasSavedManualDisconnect() ? WebSocketStatus.Disconnected : WebSocketStatus.Connecting,
  );
  const [isSynced, setIsSynced] = useState(false);
  const [activeUsers, setActiveUsers] = useState<AwarenessUser[]>([]);
  const [isReadOnly, setIsReadOnly] = useState(true);
  const [isRecovering, setIsRecovering] = useState(false);
  const [isManuallyDisconnected, setIsManuallyDisconnected] = useState(
    hasSavedManualDisconnect,
  );
  const [isBrowserOnline, setIsBrowserOnline] = useState(() =>
    typeof navigator === "undefined" ? true : navigator.onLine,
  );
  const [artificialDelayMs, setArtificialDelayMs] = useState(0);
  const connectionStatusRef = useRef(connectionStatus);
  const isSyncedRef = useRef(false);
  const hasOfflineEditsRef = useRef(hasRestoredOfflineEdits);
  const isReadOnlyRef = useRef(true);
  const manuallyDisconnectedRef = useRef(false);

  useEffect(() => {
    const updateBrowserNetworkStatus = () => setIsBrowserOnline(navigator.onLine);
    window.addEventListener("online", updateBrowserNetworkStatus);
    window.addEventListener("offline", updateBrowserNetworkStatus);
    updateBrowserNetworkStatus();

    return () => {
      window.removeEventListener("online", updateBrowserNetworkStatus);
      window.removeEventListener("offline", updateBrowserNetworkStatus);
    };
  }, []);

  useEffect(() => {
    let activeProvider: HocuspocusProvider | null = null;
    const startDisconnected = hasSavedManualDisconnect();
    manuallyDisconnectedRef.current = startDisconnected;
    const websocketProvider = new HocuspocusProviderWebsocket({
      url: COLLABORATION_URL,
      autoConnect: !startDisconnected,
    });
    const provider = new HocuspocusProvider({
      websocketProvider,
      name: DOCUMENT_NAME,
      token,
      document,
      onAuthenticated: ({ scope }) => {
        const readOnly = scope === "readonly";
        isReadOnlyRef.current = readOnly;
        setIsReadOnly(readOnly);
        if (readOnly && hasOfflineEditsRef.current && activeProvider) {
          setIsRecovering(true);
          activeProvider.configuration.websocketProvider.disconnect();
          void onPermissionRecovery(document, "demoted");
        }
      },
      onAuthenticationFailed: () => {
        isReadOnlyRef.current = true;
        setIsReadOnly(true);
        if (activeProvider) {
          activeProvider.configuration.websocketProvider.disconnect();
          if (hasOfflineEditsRef.current) {
            setIsRecovering(true);
            void onPermissionRecovery(document, "access-denied");
          } else {
            onAccessDenied();
          }
        }
      },
      onAwarenessUpdate: ({ states }) => setActiveUsers(getAwarenessUsers(states)),
      onStatus: ({ status }) => {
        connectionStatusRef.current = status;
        if (status !== WebSocketStatus.Connected) isSyncedRef.current = false;
        setConnectionStatus(status);
        if (status !== WebSocketStatus.Connected) setIsSynced(false);
      },
      onSynced: ({ state }) => {
        isSyncedRef.current = state;
        setIsSynced(state);
        if (state && !isReadOnlyRef.current) {
          hasOfflineEditsRef.current = false;
          void onOfflineEditsChanged(false);
        }
      },
    });
    provider.attach();
    activeProvider = provider;
    providerRef.current = provider;
    let isActive = true;
    queueMicrotask(() => {
      if (isActive) setProvider(provider);
    });

    return () => {
      isActive = false;
      providerRef.current = null;
      provider.destroy();
      websocketProvider.destroy();
    };
  }, [document, onAccessDenied, onOfflineEditsChanged, onPermissionRecovery, token]);

  useEffect(() => {
    const onDocumentUpdate = (_update: Uint8Array, origin: unknown) => {
      if (origin === providerRef.current) return;
      if (
        manuallyDisconnectedRef.current ||
        connectionStatusRef.current !== WebSocketStatus.Connected ||
        !isSyncedRef.current
      ) {
        hasOfflineEditsRef.current = true;
        void onOfflineEditsChanged(true);
      }
    };
    document.on("update", onDocumentUpdate);
    return () => document.off("update", onDocumentUpdate);
  }, [document, onOfflineEditsChanged]);

  useEffect(() => {
    const activeProvider = providerRef.current;
    if (activeProvider) {
      activeProvider.configuration.flushDelay = artificialDelayMs || false;
    }
  }, [artificialDelayMs, provider]);

  const isConnected = connectionStatus === WebSocketStatus.Connected;
  const statusLabel = isConnected
    ? isSynced
      ? "Live · Synced"
      : "Live · Syncing"
    : connectionStatus === WebSocketStatus.Connecting
      ? "Reconnecting"
      : isManuallyDisconnected
        ? "Offline"
        : "Offline · Reconnect available";
  const isReconnecting = connectionStatus === WebSocketStatus.Connecting;

  const handleEditorReady = useCallback((editor: TiptapEditor) => {
    setMainEditor(editor);
  }, []);

  function disconnectFromSync() {
    if (!provider) return;
    manuallyDisconnectedRef.current = true;
    try {
      sessionStorage.setItem(MANUAL_DISCONNECT_KEY, "true");
    } catch {
      // The current tab can still disconnect even if storage is unavailable.
    }
    setIsManuallyDisconnected(true);
    setIsSynced(false);
    provider.configuration.websocketProvider.disconnect();
  }

  function reconnectToSync() {
    if (!provider) return;
    manuallyDisconnectedRef.current = false;
    try {
      sessionStorage.removeItem(MANUAL_DISCONNECT_KEY);
    } catch {
      // Reconnect for this session even if storage is unavailable.
    }
    setIsManuallyDisconnected(false);
    setConnectionStatus(WebSocketStatus.Connecting);
    setIsSynced(false);
    void provider.configuration.websocketProvider.connect();
  }

  return (
    <main className="workspace">
      <header className="topbar">
        <Link className="brand" href="/" aria-label="SyncSpace home">
          <span className="brand-mark" aria-hidden="true">S</span>
          <span>SyncSpace</span>
        </Link>
        <div className="topbar-actions">
          <div className="presence-list" aria-label="People in this document">
            {activeUsers.map((user) => (
              <span
                className="presence-chip"
                key={user.clientId}
                title={user.name === guest.name ? `${user.name} (you)` : user.name}
              >
                <span className="presence-dot" style={{ backgroundColor: user.color }} />
                {user.name === guest.name ? "You" : user.name}
              </span>
            ))}
          </div>
          <div className="connection-status" role="status" aria-live="polite">
            <span
              className={`status-indicator${isConnected ? " is-connected" : isReconnecting ? " is-reconnecting" : ""}`}
            />
            {statusLabel}
          </div>
        </div>
      </header>

      <section
        className={`document-shell${showTwoEditorDemo ? " is-two-editor-demo" : ""}`}
        aria-labelledby="document-title"
      >
        <div className="document-heading">
          <p className="eyebrow">SHARED DEMO ROOM</p>
          <h1 id="document-title">Untitled document</h1>
          <p className="document-hint">
            Open this page in another tab to try live collaboration.
          </p>
          <button
            className="demo-toggle"
            type="button"
            aria-expanded={showTwoEditorDemo}
            onClick={() => setShowTwoEditorDemo((visible) => !visible)}
          >
            {showTwoEditorDemo ? "Close two-editor demo" : "Try two-editor demo"}
          </button>
        </div>

        <div className={showTwoEditorDemo ? "editor-pair" : undefined}>
          <div className="editor-card">
            {showTwoEditorDemo && <div className="editor-pane-heading">Editor 1 · Shared document</div>}
            {provider ? (
              <CollaborativeEditor
                document={document}
                provider={provider}
                user={guest}
                readOnly={isReadOnly || isRecovering}
                onReady={handleEditorReady}
              />
            ) : (
              <p className="loading-message editor-paper">Connecting your document…</p>
            )}
            <footer className="editor-footer">
              <span>Room: {DOCUMENT_NAME}</span>
              <span>
                {localPersistenceAvailable ? "Saved in this browser" : "Local storage unavailable"}
                {" · "}
                {isSynced ? "All changes synced" : "Waiting for server sync"}
              </span>
            </footer>
          </div>
          {showTwoEditorDemo && (
            <LocalDemoEditor
              document={document}
              readOnly={isReadOnly || isRecovering}
            />
          )}
        </div>
        <section className="sync-lab" aria-labelledby="sync-lab-title">
          <div className="sync-lab-heading">
            <div>
              <p className="eyebrow">EXPERIMENT WITH YOUR CONNECTION</p>
              <h2 id="sync-lab-title">Sync Lab</h2>
            </div>
          <span className={`sync-lab-state${isConnected ? " is-connected" : isReconnecting ? " is-reconnecting" : ""}`}>
              {isRecovering ? "Saving private copy…" : statusLabel}
            </span>
          </div>
          <div className="sync-lab-controls">
            <div className="sync-lab-control sync-lab-browser-network">
              <span className="sync-lab-label">Browser network (DevTools)</span>
              <strong className={isBrowserOnline ? "is-online" : "is-offline"} aria-live="polite">
                {isBrowserOnline ? "Online" : "Offline"}
              </strong>
              <small>
                Test real browser offline mode in DevTools. This is separate from the app&apos;s
                Disconnect button.
              </small>
            </div>
            <div className="sync-lab-control sync-lab-connection">
              <span className="sync-lab-label">Real connection</span>
              <div className="sync-lab-buttons">
                <button
                  type="button"
                  onClick={disconnectFromSync}
                  disabled={!provider || !isConnected || isRecovering}
                >
                  Disconnect
                </button>
                <button
                  type="button"
                  onClick={reconnectToSync}
                  disabled={!provider || isConnected || isReconnecting || isRecovering}
                >
                  Reconnect
                </button>
              </div>
              <small>Disconnect stops updates from travelling to the server.</small>
            </div>
            <div className="sync-lab-control">
              <label className="sync-lab-label" htmlFor="sync-delay">
                Artificial delay <output htmlFor="sync-delay">{artificialDelayMs} ms</output>
              </label>
              <input
                id="sync-delay"
                type="range"
                min="0"
                max="3000"
                step="250"
                value={artificialDelayMs}
                onChange={(event) => setArtificialDelayMs(Number(event.target.value))}
              />
              <small>Delays outgoing edits; it does not disconnect you.</small>
            </div>
            <div className="sync-lab-control sync-lab-persistence">
              <span className="sync-lab-label">Local persistence</span>
              <strong>
                {localPersistenceAvailable === null
                  ? "Checking browser storage…"
                  : localPersistenceAvailable
                    ? "Available"
                    : "Unavailable"}
              </strong>
              <small>
                {localPersistenceAvailable
                  ? "Offline edits are saved in this browser."
                  : "This browser could not restore local edits."}
              </small>
            </div>
          </div>
        </section>
        <ActivityLog
          token={token}
          documentName={DOCUMENT_NAME}
          onSessionExpired={onSessionExpired}
        />
        <VersionHistory
          token={token}
          documentName={DOCUMENT_NAME}
          readOnly={isReadOnly || isRecovering}
          onSessionExpired={onSessionExpired}
        />
        <Comments
          token={token}
          documentName={DOCUMENT_NAME}
          mainEditor={mainEditor}
          onSessionExpired={onSessionExpired}
        />
        <BranchStudio
          token={token}
          documentName={DOCUMENT_NAME}
          mainDocument={document}
          mainEditor={mainEditor}
          guest={guest}
          readOnly={isReadOnly || isRecovering}
          onSessionExpired={onSessionExpired}
        />
        {recoveryNotice && (
          <section className="recovery-message" role="status">
            <p>{recoveryNotice}</p>
            {recoveryCopyText && (
              <button type="button" onClick={onDownloadPrivateCopy}>
                Download private copy
              </button>
            )}
          </section>
        )}
        <p className="demo-notice">
          {isReadOnly
            ? "You have read-only access to this shared demo room."
            : "This is a shared demo room. Only signed-in members can edit it."}
        </p>
      </section>
    </main>
  );
}

function LocalDemoEditor({ document, readOnly }: { document: Y.Doc; readOnly: boolean }) {
  const [mirrorDocument] = useState(() => new Y.Doc());

  useEffect(() => {
    const unlink = linkYDocuments(document, mirrorDocument);
    return unlink;
  }, [document, mirrorDocument]);

  const editor = useEditor({
    immediatelyRender: false,
    editable: false,
    extensions: [
      StarterKit.configure({ undoRedo: false }),
      Collaboration.configure({ document: mirrorDocument }),
    ],
    editorProps: {
      createSelectionBetween: (_view, anchor, head) =>
        createSafeTextSelection(anchor, head),
      attributes: {
        class: "sync-editor",
        "aria-label": "Second collaborative demo editor",
      },
    },
  });

  useEffect(() => {
    editor?.setEditable(!readOnly);
  }, [editor, readOnly]);

  return (
    <div className="editor-card">
      <div className="editor-pane-heading">Editor 2 · Local demo peer</div>
      <FormattingToolbar editor={editor} />
      <div className="editor-paper">
        {editor ? (
          <EditorContent editor={editor} />
        ) : (
          <p className="loading-message">Preparing the second editor…</p>
        )}
      </div>
      <footer className="editor-footer">
        <span>Same shared document</span>
        <span>Changes merge through Yjs and sync to the server</span>
      </footer>
    </div>
  );
}

function CollaborativeEditor({
  document,
  provider,
  user,
  readOnly,
  onReady,
}: {
  document: Y.Doc;
  provider: HocuspocusProvider;
  user: PresenceUser;
  readOnly: boolean;
  onReady?: (editor: TiptapEditor) => void;
}) {
  const editor = useEditor({
    immediatelyRender: false,
    editable: false,
    extensions: [
      StarterKit.configure({ undoRedo: false }),
      Collaboration.configure({ document }),
      CollaborationCaret.configure({ provider, user }),
    ],
    editorProps: {
      createSelectionBetween: (_view, anchor, head) =>
        createSafeTextSelection(anchor, head),
      attributes: {
        class: "sync-editor",
        "aria-label": "Collaborative document editor",
      },
    },
  });

  useEffect(() => {
    editor?.setEditable(!readOnly);
  }, [editor, readOnly]);

  useEffect(() => {
    if (editor) onReady?.(editor);
  }, [editor, onReady]);

  return (
    <>
      <FormattingToolbar editor={editor} />
      <div className="editor-paper">
        {editor ? (
          <EditorContent editor={editor} />
        ) : (
          <p className="loading-message">Preparing your document…</p>
        )}
      </div>
    </>
  );
}

function FormattingToolbar({ editor }: { editor: TiptapEditor | null }) {
  return (
    <div className="toolbar" role="toolbar" aria-label="Text formatting">
      <button
        type="button"
        className="toolbar-button"
        aria-label="Bold"
        aria-pressed={editor?.isActive("bold") ?? false}
        disabled={!editor}
        onClick={() => editor?.chain().focus().toggleBold().run()}
      >
        <strong>B</strong>
      </button>
      <button
        type="button"
        className="toolbar-button italic-button"
        aria-label="Italic"
        aria-pressed={editor?.isActive("italic") ?? false}
        disabled={!editor}
        onClick={() => editor?.chain().focus().toggleItalic().run()}
      >
        <em>I</em>
      </button>
      <span className="toolbar-divider" aria-hidden="true" />
      <button
        type="button"
        className="toolbar-button"
        aria-label="Bullet list"
        aria-pressed={editor?.isActive("bulletList") ?? false}
        disabled={!editor}
        onClick={() => editor?.chain().focus().toggleBulletList().run()}
      >
        ••
      </button>
    </div>
  );
}
