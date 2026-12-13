"use client";

import { Collaboration } from "@tiptap/extension-collaboration";
import CollaborationCaret from "@tiptap/extension-collaboration-caret";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import {
  HocuspocusProvider,
  WebSocketStatus,
  type StatesArray,
} from "@hocuspocus/provider";
import Link from "next/link";
import { useEffect, useState } from "react";
import { IndexeddbPersistence } from "y-indexeddb";
import * as Y from "yjs";

const DOCUMENT_NAME = "syncspace-demo";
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

export default function Editor({ token }: { token: string }) {
  const [document, setDocument] = useState<Y.Doc | null>(null);
  const [guest, setGuest] = useState<PresenceUser | null>(null);
  const [localPersistenceAvailable, setLocalPersistenceAvailable] = useState(true);

  useEffect(() => {
    const ydoc = new Y.Doc();
    const persistence = new IndexeddbPersistence(DOCUMENT_NAME, ydoc);
    let isActive = true;

    void persistence.whenSynced.then(
      () => {
        if (isActive) {
          setGuest(getGuestUser());
          setDocument(ydoc);
        }
      },
      (error: unknown) => {
        console.error("Could not restore this document from local storage:", error);
        if (isActive) {
          setLocalPersistenceAvailable(false);
          setGuest(getGuestUser());
          setDocument(ydoc);
        }
      },
    );

    return () => {
      isActive = false;
      void persistence.destroy().finally(() => ydoc.destroy());
    };
  }, []);

  return document && guest ? (
    <CollaborativeDocument
      document={document}
      guest={guest}
      localPersistenceAvailable={localPersistenceAvailable}
      token={token}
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
}: {
  document: Y.Doc;
  guest: PresenceUser;
  localPersistenceAvailable: boolean;
  token: string;
}) {
  const [provider, setProvider] = useState<HocuspocusProvider | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<WebSocketStatus>(
    WebSocketStatus.Connecting,
  );
  const [isSynced, setIsSynced] = useState(false);
  const [activeUsers, setActiveUsers] = useState<AwarenessUser[]>([]);
  const [isReadOnly, setIsReadOnly] = useState(true);

  useEffect(() => {
    const provider = new HocuspocusProvider({
      url: COLLABORATION_URL,
      name: DOCUMENT_NAME,
      token,
      document,
      onAuthenticated: ({ scope }) => setIsReadOnly(scope === "readonly"),
      onAwarenessUpdate: ({ states }) => setActiveUsers(getAwarenessUsers(states)),
      onStatus: ({ status }) => setConnectionStatus(status),
      onSynced: ({ state }) => setIsSynced(state),
    });
    let isActive = true;
    queueMicrotask(() => {
      if (isActive) setProvider(provider);
    });

    return () => {
      isActive = false;
      provider.destroy();
    };
  }, [document, token]);

  const isConnected = connectionStatus === WebSocketStatus.Connected;
  const statusLabel = isConnected
    ? isSynced
      ? "Live · Synced"
      : "Live · Syncing"
    : connectionStatus === WebSocketStatus.Connecting
      ? "Connecting…"
      : "Disconnected · Reconnecting";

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
            <span className={`status-indicator${isConnected ? " is-connected" : ""}`} />
            {statusLabel}
          </div>
        </div>
      </header>

      <section className="document-shell" aria-labelledby="document-title">
        <div className="document-heading">
          <p className="eyebrow">SHARED DEMO ROOM</p>
          <h1 id="document-title">Untitled document</h1>
          <p className="document-hint">
            Open this page in another tab to try live collaboration.
          </p>
        </div>

        <div className="editor-card">
          {provider ? (
            <CollaborativeEditor
              document={document}
              provider={provider}
              user={guest}
              readOnly={isReadOnly}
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
        <p className="demo-notice">
          This is a shared demo room. Anyone who can reach the server can edit it.
        </p>
      </section>
    </main>
  );
}

function CollaborativeEditor({
  document,
  provider,
  user,
  readOnly,
}: {
  document: Y.Doc;
  provider: HocuspocusProvider;
  user: PresenceUser;
  readOnly: boolean;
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
      attributes: {
        class: "sync-editor",
        "aria-label": "Collaborative document editor",
      },
    },
  });

  useEffect(() => {
    editor?.setEditable(!readOnly);
  }, [editor, readOnly]);

  return (
    <>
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
