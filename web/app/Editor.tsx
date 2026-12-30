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
import Comments from "./Comments";
import AiAssistant from "./AiAssistant";
import VersionHistory from "./VersionHistory";

const DEFAULT_DOCUMENT_NAME = "syncspace-demo";

function manualDisconnectKey(documentName: string): string {
  return `syncspace:manual-disconnect:${documentName}`;
}

import { API_URL, COLLABORATION_URL } from "./env";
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

function hasSavedManualDisconnect(documentName: string): boolean {
  try {
    return sessionStorage.getItem(manualDisconnectKey(documentName)) === "true";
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
  documentName = DEFAULT_DOCUMENT_NAME,
  documentTitle = "Project notes",
  currentUserName,
  onBackToWorkspace,
  onSwitchUser,
  onSessionExpired,
}: {
  token: string;
  userId: string;
  documentName?: string;
  documentTitle?: string;
  currentUserName?: string;
  onBackToWorkspace?: () => void;
  onSwitchUser?: () => void;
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
      const previousRecovery = await readPrivateRecoveryCopy(userId, documentName);
      if (previousRecovery?.status === "pending") {
        // A previous page load may have stopped after saving the private copy.
        // Finish the clear only after confirming that copy is durable.
        await clearSharedLocalDocument(documentName);
        await markPrivateRecoveryComplete(userId, documentName);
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
      const persistence = new IndexeddbPersistence(documentName, ydoc);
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
  }, [userId, documentName]);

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
      const privateText = await savePrivateRecoveryCopy(sourceDocument, userId, outcome, documentName);
      privateCopyConfirmed = true;
      setRecoveryCopyText(privateText);
      setDocument(null);

      const sharedPersistence = persistenceRef.current;
      if (sharedPersistence) {
        await sharedPersistence.clearData();
      } else {
        await clearDocument(documentName);
      }
      sharedDocumentCleared = true;
      setHasRestoredOfflineEdits(false);
      persistenceRef.current = null;
      documentRef.current = null;
      sourceDocument.destroy();
      await markPrivateRecoveryComplete(userId, documentName);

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
      const freshPersistence = new IndexeddbPersistence(documentName, freshDocument);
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
  }, [userId, documentName]);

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
      key={`${userId}:${documentName}`}
      document={document}
      guest={guest}
      userId={userId}
      localPersistenceAvailable={localPersistenceAvailable}
      token={token}
      documentName={documentName}
      documentTitle={documentTitle}
      currentUserName={currentUserName}
      onBackToWorkspace={onBackToWorkspace}
      onSwitchUser={onSwitchUser}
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
  userId,
  localPersistenceAvailable,
  token,
  documentName,
  documentTitle,
  currentUserName,
  onBackToWorkspace,
  onSwitchUser,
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
  userId: string;
  localPersistenceAvailable: boolean | null;
  token: string;
  documentName: string;
  documentTitle: string;
  currentUserName?: string;
  onBackToWorkspace?: () => void;
  onSwitchUser?: () => void;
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
    hasSavedManualDisconnect(documentName) ? WebSocketStatus.Disconnected : WebSocketStatus.Connecting,
  );
  const [isSynced, setIsSynced] = useState(false);
  const [activeUsers, setActiveUsers] = useState<AwarenessUser[]>([]);
  const [isReadOnly, setIsReadOnly] = useState(true);
  const [isAuthorizationPending, setIsAuthorizationPending] = useState(true);
  const [isRecovering, setIsRecovering] = useState(false);
  const [isManuallyDisconnected, setIsManuallyDisconnected] = useState(() =>
    hasSavedManualDisconnect(documentName),
  );
  const [isBrowserOnline, setIsBrowserOnline] = useState(() =>
    typeof navigator === "undefined" ? true : navigator.onLine,
  );
  const [artificialDelayMs, setArtificialDelayMs] = useState(0);
  const [activePanel, setActivePanel] = useState<
    "none" | "branches" | "comments" | "assistant" | "versions"
  >("none");
  const [screen, setScreen] = useState<"editor" | "synclab">("editor");
  const [docRole, setDocRole] = useState<string | null>(null);
  const [ownerName, setOwnerName] = useState("the owner");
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
    let cancelled = false;
    const headers = { authorization: `Bearer ${token}` };
    const encoded = encodeURIComponent(documentName);
    void fetch(`${API_URL}/documents/${encoded}`, { headers, cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) return;
        const body = (await response.json().catch(() => ({}))) as {
          document?: { role?: string };
        };
        if (!cancelled && body.document?.role) setDocRole(body.document.role);
      })
      .catch(() => undefined);
    void fetch(`${API_URL}/documents/${encoded}/members`, { headers, cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) return;
        const body = (await response.json().catch(() => ({}))) as {
          members?: { displayName: string; role: string }[];
        };
        const owner = body.members?.find((member) => member.role === "OWNER");
        if (!cancelled && owner) setOwnerName(owner.displayName);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [documentName, token]);

  function togglePanel(
    panel: "branches" | "comments" | "assistant" | "versions",
  ) {
    setActivePanel((current) => (current === panel ? "none" : panel));
  }

  useEffect(() => {
    isReadOnlyRef.current = true;
    let activeProvider: HocuspocusProvider | null = null;
    let reauthAttempts = 0;
    let roleRefreshGeneration = 0;
    let reauthFallbackTimer: ReturnType<typeof setTimeout> | null = null;
    let effectActive = true;
    const refreshDocumentRole = async () => {
      const generation = ++roleRefreshGeneration;
      try {
        const response = await fetch(
          `${API_URL}/documents/${encodeURIComponent(documentName)}`,
          {
            headers: { authorization: `Bearer ${token}` },
            cache: "no-store",
          },
        );
        if (!response.ok) {
          throw new Error(`Document role refresh failed with status ${response.status}.`);
        }
        const body = (await response.json()) as {
          document?: { role?: unknown };
        };
        if (
          effectActive &&
          generation === roleRefreshGeneration &&
          typeof body.document?.role === "string"
        ) {
          setDocRole(body.document.role);
        }
      } catch (error) {
        console.error("Could not refresh the current document role:", error);
      }
    };
    const clearReauthFallback = () => {
      if (reauthFallbackTimer) {
        clearTimeout(reauthFallbackTimer);
        reauthFallbackTimer = null;
      }
    };
    // Last resort when same-socket re-auth stalls or no-ops: a fresh socket
    // re-authenticates on open, so a role change can never get stuck
    // showing the previous scope. Skipped while manually disconnected.
    const forceSocketReconnect = () => {
      const ws = activeProvider?.configuration.websocketProvider;
      if (!ws || !effectActive || manuallyDisconnectedRef.current) return;
      ws.disconnect();
      setTimeout(() => {
        if (effectActive && !manuallyDisconnectedRef.current) void ws.connect();
      }, 100);
    };
    const scheduleReauthFallback = () => {
      clearReauthFallback();
      reauthFallbackTimer = setTimeout(() => {
        reauthFallbackTimer = null;
        if (!effectActive || manuallyDisconnectedRef.current) return;
        if (activeProvider && !activeProvider.isAuthenticated) forceSocketReconnect();
      }, 1500);
    };
    const startDisconnected = hasSavedManualDisconnect(documentName);
    manuallyDisconnectedRef.current = startDisconnected;
    const websocketProvider = new HocuspocusProviderWebsocket({
      url: COLLABORATION_URL,
      autoConnect: !startDisconnected,
    });
    const provider = new HocuspocusProvider({
      websocketProvider,
      name: documentName,
      token,
      document,
      onClose: () => {
        // The server closes the document connection in-band on role
        // changes without closing the socket; the provider then marks
        // itself unauthenticated but never re-authenticates by itself, so
        // this session would keep its stale scope forever (e.g. a demoted
        // editor staying writable). Re-authenticate on the open socket so
        // the fresh role applies; bounded so a server that keeps closing
        // cannot loop this. authenticate() no-ops when the socket is
        // disconnected (manual Sync Lab disconnect) or detached.
        //
        // Only an in-band close on the still-open socket means a role
        // change: a real socket close (manual disconnect, network drop,
        // recovery) leaves status disconnected, must stay editable for
        // offline typing, and re-authenticates on reconnect by itself.
        if (activeProvider?.configuration.websocketProvider.status !== WebSocketStatus.Connected) {
          return;
        }
        // Fail closed immediately: the fresh role is not known until the
        // re-auth reply lands, so never keep trusting the stale scope in
        // between (that window is where a just-demoted editor could
        // still type after the revoke).
        isReadOnlyRef.current = true;
        setIsReadOnly(true);
        setIsAuthorizationPending(true);
        if (reauthAttempts >= 3) {
          forceSocketReconnect();
          return;
        }
        reauthAttempts += 1;
        void activeProvider?.authenticate();
        scheduleReauthFallback();
      },
      onAuthenticated: ({ scope }) => {
        clearReauthFallback();
        reauthAttempts = 0;
        void refreshDocumentRole();
        setIsAuthorizationPending(false);
        const readOnly = scope === "readonly";
        isReadOnlyRef.current = readOnly;
        setIsReadOnly(readOnly);
        if (readOnly && hasOfflineEditsRef.current && activeProvider) {
          setIsRecovering(true);
          activeProvider.configuration.websocketProvider.disconnect();
          void onPermissionRecovery(document, "demoted");
        } else if (!readOnly) {
          // A fresh server-verified writable connection is the only safe
          // point to clear the offline marker; clearing on synced can race
          // ahead of authentication with a stale read-only flag.
          hasOfflineEditsRef.current = false;
          void onOfflineEditsChanged(false);
        }
      },
      onAuthenticationFailed: () => {
        clearReauthFallback();
        setIsAuthorizationPending(false);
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
      effectActive = false;
      clearReauthFallback();
      providerRef.current = null;
      provider.destroy();
      websocketProvider.destroy();
    };
  }, [document, documentName, onAccessDenied, onOfflineEditsChanged, onPermissionRecovery, token]);

  useEffect(() => {
    const onDocumentUpdate = (_update: Uint8Array, origin: unknown) => {
      if (origin === providerRef.current) return;
      if (
        manuallyDisconnectedRef.current ||
        connectionStatusRef.current !== WebSocketStatus.Connected ||
        !isSyncedRef.current ||
        (typeof navigator !== "undefined" && !navigator.onLine)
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
      sessionStorage.setItem(manualDisconnectKey(documentName), "true");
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
      sessionStorage.removeItem(manualDisconnectKey(documentName));
    } catch {
      // Reconnect for this session even if storage is unavailable.
    }
    setIsManuallyDisconnected(false);
    setConnectionStatus(WebSocketStatus.Connecting);
    setIsSynced(false);
    void provider.configuration.websocketProvider.connect();
  }

  const roleKey = docRole?.toLowerCase() ?? "";
  const avatarColor =
    roleKey === "owner" ? "#0f766e" : "#47506b";
  const presenceUser = currentUserName?.trim()
    ? { ...guest, name: currentUserName.trim() }
    : guest;
  const userDisplayName = presenceUser.name;
  const savedLabel =
    isConnected && isSynced ? "Saved and synced" : isRecovering ? "Saving private copy…" : statusLabel;
  const localClientId = provider?.awareness?.clientID;
  const remoteUsers =
    localClientId === undefined
      ? []
      : activeUsers.filter((user) => user.clientId !== localClientId);

  const panelButtons = (
    <div className="rail-buttons" role="group" aria-label="Document panels">
      <button
        type="button"
        aria-pressed={activePanel === "branches"}
        className={activePanel === "branches" ? "is-active" : undefined}
        onClick={() => togglePanel("branches")}
      >
        Branches
      </button>
      <button
        type="button"
        aria-pressed={activePanel === "comments"}
        className={activePanel === "comments" ? "is-active" : undefined}
        onClick={() => togglePanel("comments")}
      >
        Comments
      </button>
      <button
        type="button"
        aria-pressed={activePanel === "assistant"}
        className={activePanel === "assistant" ? "is-active" : undefined}
        onClick={() => togglePanel("assistant")}
      >
        Assistant
      </button>
      <button
        type="button"
        aria-pressed={activePanel === "versions"}
        className={activePanel === "versions" ? "is-active" : undefined}
        onClick={() => togglePanel("versions")}
      >
        Versions
      </button>
    </div>
  );

  return (
    <main className="workspace editor-workspace">
      <header className="topbar editor-topbar">
        <div className="topbar-left">
          {onBackToWorkspace ? (
            <button type="button" className="topbar-nav" onClick={onBackToWorkspace}>
              Workspace
            </button>
          ) : (
            <Link className="topbar-nav" href="/" aria-label="SyncSpace home">
              Workspace
            </Link>
          )}
          <span className="topbar-title" id="document-title">{documentTitle}</span>
        </div>
        <nav className="topbar-screen-nav" aria-label="Screens">
          <button
            type="button"
            aria-pressed={screen === "editor"}
            className={screen === "editor" ? "is-active" : undefined}
            onClick={() => setScreen("editor")}
          >
            Editor
          </button>
          <button
            type="button"
            aria-pressed={screen === "synclab"}
            className={screen === "synclab" ? "is-active" : undefined}
            onClick={() => setScreen("synclab")}
          >
            Sync Lab
          </button>
        </nav>
        <div className="topbar-actions">
          <div className="connection-status" role="status" aria-live="polite">
            <span
              className={`status-indicator${isConnected ? " is-connected" : isReconnecting ? " is-reconnecting" : ""}`}
            />
            {savedLabel}
          </div>
          <div className="presence-list" aria-label="People in this document">
            {remoteUsers.map((user) => (
              <span
                className="presence-avatar"
                key={user.clientId}
                style={{ backgroundColor: user.color }}
                title={user.name}
              >
                {user.name.charAt(0).toUpperCase()}
              </span>
            ))}
          </div>
          <span className="topbar-user">
            <span className="topbar-avatar" style={{ backgroundColor: avatarColor }} aria-hidden="true">
              {userDisplayName.charAt(0).toUpperCase()}
            </span>
            {userDisplayName}
            {docRole ? `, ${docRole.toLowerCase()}` : ""}
          </span>
          {onSwitchUser && (
            <button type="button" className="topbar-switch" onClick={onSwitchUser}>
              Sign out
            </button>
          )}
        </div>
      </header>

      {screen === "editor" ? (
      <>
      <div className={`editor-layout${showTwoEditorDemo ? " is-two-editor-demo" : ""}`}>
        <section className="editor-center" aria-labelledby="document-title">
          {showTwoEditorDemo ? (
            <>
            <div className="editor-pair">
              <div className="editor-card">
                <div className="editor-pane-heading">Editor 1 · Shared document</div>
                {provider ? (
                  isAuthorizationPending ? (
                    <p className="loading-message editor-paper" role="status">
                      Checking your edit access…
                    </p>
                  ) : (
                    <CollaborativeEditor
                      document={document}
                      provider={provider}
                      user={presenceUser}
                      readOnly={isReadOnly || isRecovering}
                      onReady={handleEditorReady}
                    />
                  )
                ) : (
                  <p className="loading-message editor-paper">Connecting your document…</p>
                )}
              </div>
              <LocalDemoEditor
                document={document}
                readOnly={isReadOnly || isRecovering}
              />
            </div>
            {panelButtons}
            </>
          ) : (
            <div className="editor-card main-paper">
              <FormattingToolbar editor={mainEditor} />
              <div className="editor-paper-wrap">
                <h1 className="paper-title">{documentTitle}</h1>
                {provider ? (
                  isAuthorizationPending ? (
                    <p className="loading-message editor-paper" role="status">
                      Checking your edit access…
                    </p>
                  ) : (
                    <CollaborativeEditor
                      document={document}
                      provider={provider}
                      user={presenceUser}
                      readOnly={isReadOnly || isRecovering}
                      onReady={handleEditorReady}
                      showToolbar={false}
                    />
                  )
                ) : (
                  <p className="loading-message editor-paper">Connecting your document…</p>
                )}
              </div>
              {isReadOnly && !isAuthorizationPending && !isRecovering && (
                <p className="viewer-banner" role="status">
                  You can read this document. Ask {ownerName} for edit access to change it.
                </p>
              )}
              {panelButtons}
            </div>
          )}
        </section>
      </div>

      {activePanel !== "none" && (
        <div className="side-drawer">
          <div className="side-drawer-head">
            <strong>
              {activePanel === "branches"
                ? "Branches"
                : activePanel === "comments"
                  ? "Comments"
                  : activePanel === "assistant"
                    ? "Assistant"
                    : "Versions"}
            </strong>
            <button type="button" onClick={() => setActivePanel("none")}>
              Close
            </button>
          </div>
          {activePanel === "branches" && (
            <BranchStudio
              token={token}
              userId={userId}
              documentName={documentName}
              mainDocument={document}
              mainEditor={mainEditor}
              guest={presenceUser}
              readOnly={isReadOnly || isRecovering}
              onSessionExpired={onSessionExpired}
            />
          )}
          {activePanel === "comments" && (
            <Comments
              token={token}
              documentName={documentName}
              mainEditor={mainEditor}
              onSessionExpired={onSessionExpired}
            />
          )}
          {activePanel === "assistant" && (
            <AiAssistant
              token={token}
              documentName={documentName}
              mainEditor={mainEditor}
              readOnly={isReadOnly || isRecovering}
              onSessionExpired={onSessionExpired}
            />
          )}
          {activePanel === "versions" && (
            <VersionHistory
              token={token}
              documentName={documentName}
              readOnly={isReadOnly || isRecovering}
              onSessionExpired={onSessionExpired}
            />
          )}
        </div>
      )}
      </>
      ) : (
        <section id="sync-lab" className="synclab-screen" aria-labelledby="sync-lab-title">
          <div className="sync-lab-simple-head">
            <div>
              <h2 id="sync-lab-title">Sync Lab</h2>
              <p>
                Break the connection on purpose, keep typing, then reconnect. Your edits merge
                when you come back — nothing is lost.
              </p>
            </div>
            <span className={`sync-lab-state${isConnected ? " is-connected" : isReconnecting ? " is-reconnecting" : ""}`}>
              {isRecovering ? "Saving private copy…" : statusLabel}
            </span>
          </div>
          <button
            className="demo-toggle"
            type="button"
            aria-expanded={showTwoEditorDemo}
            onClick={() => {
              setShowTwoEditorDemo((visible) => !visible);
              setScreen("editor");
            }}
          >
            {showTwoEditorDemo ? "Back to editor (close demo)" : "Try two-editor demo in Editor"}
          </button>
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
          <ActivityLog
            title="What the server saw"
            token={token}
            documentName={documentName}
            onSessionExpired={onSessionExpired}
          />
          <details className="sync-lab-audit">
            <summary>Full audit log</summary>
            <ActivityLog
              audit
              title="Full audit log"
              token={token}
              documentName={documentName}
              onSessionExpired={onSessionExpired}
            />
          </details>
        </section>
      )}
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
  showToolbar = true,
}: {
  document: Y.Doc;
  provider: HocuspocusProvider;
  user: PresenceUser;
  readOnly: boolean;
  onReady?: (editor: TiptapEditor) => void;
  showToolbar?: boolean;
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
      {showToolbar && <FormattingToolbar editor={editor} />}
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
        className="toolbar-button toolbar-heading-button"
        aria-label="Heading"
        aria-pressed={editor?.isActive("heading", { level: 2 }) ?? false}
        disabled={!editor}
        onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
      >
        Heading
      </button>
      <button
        type="button"
        className="toolbar-button toolbar-heading-button"
        aria-label="Bullet list"
        aria-pressed={editor?.isActive("bulletList") ?? false}
        disabled={!editor}
        onClick={() => editor?.chain().focus().toggleBulletList().run()}
      >
        List
      </button>
    </div>
  );
}
