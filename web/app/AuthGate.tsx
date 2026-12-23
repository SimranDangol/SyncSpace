"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import * as Y from "yjs";
import { z } from "zod";
import EditorLoader from "./EditorLoader";
import Workspace from "./Workspace";
import { API_URL } from "./env";

const TOKEN_KEY = "syncspace:access-token";
const STARTUP_LOADER_KEY = "syncspace:startup-loader-shown";

type AuthUser = {
  id: string;
  email: string | null;
  username: string | null;
  displayName: string;
};

type ViewMode = "home" | "login" | "signup";

const emailSchema = z.email().max(254);
const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(128),
});
const signupSchema = z.object({
  email: emailSchema,
  password: z.string().min(12).max(128),
  displayName: z.string().trim().min(1).max(80),
});

function isUnexpiredJwt(token: string): boolean {
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  try {
    const base64 = parts[1]!.replaceAll("-", "+").replaceAll("_", "/");
    const paddedBase64 = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
    const payload = JSON.parse(atob(paddedBase64)) as { exp?: unknown };
    return typeof payload.exp === "number" && payload.exp * 1000 > Date.now();
  } catch {
    return false;
  }
}

async function readResponse(response: Response): Promise<Record<string, unknown>> {
  return (await response.json().catch(() => ({}))) as Record<string, unknown>;
}

function responseError(body: Record<string, unknown>, fallback: string): {
  message: string;
  code?: string;
} {
  const error = body.error as { message?: unknown; code?: unknown } | undefined;
  return {
    message: typeof error?.message === "string" ? error.message : fallback,
    code: typeof error?.code === "string" ? error.code : undefined,
  };
}

function BrandLogo() {
  return (
    <span className="brand-mark" aria-hidden="true">
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none">
        <path
          d="M7 8h8.5a3.5 3.5 0 0 1 0 7H14M17 16H8.5a3.5 3.5 0 0 1 0-7H10"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinecap="round"
        />
        <circle cx="7" cy="8" r="1.8" fill="#5eead4" />
        <circle cx="17" cy="16" r="1.8" fill="#fff" />
      </svg>
    </span>
  );
}

/**
 * Interactive local Yjs CRDT preview on the home page so visitors can test
 * live sync, offline divergence, and deterministic merge before signing up.
 */
function LandingCrdtPreview() {
  const docARef = useRef<Y.Doc | null>(null);
  const docBRef = useRef<Y.Doc | null>(null);
  const offlineRef = useRef(false);

  const [offline, setOffline] = useState(false);
  const [textA, setTextA] = useState("Draft Q4 launch checklist\n- Verify offline sync");
  const [textB, setTextB] = useState("Draft Q4 launch checklist\n- Verify offline sync");
  const [statusNote, setStatusNote] = useState("Connected: edits sync instantly between both panes.");

  useEffect(() => {
    const docA = new Y.Doc();
    const docB = new Y.Doc();
    const initial = "Draft Q4 launch checklist\n- Verify offline sync";
    docA.getText("content").insert(0, initial);
    Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA));

    const onUpdateA = (update: Uint8Array, origin: unknown) => {
      if (origin === "sync" || offlineRef.current) return;
      Y.applyUpdate(docB, update, "sync");
      setTextB(docB.getText("content").toString());
    };
    const onUpdateB = (update: Uint8Array, origin: unknown) => {
      if (origin === "sync" || offlineRef.current) return;
      Y.applyUpdate(docA, update, "sync");
      setTextA(docA.getText("content").toString());
    };

    docA.on("update", onUpdateA);
    docB.on("update", onUpdateB);
    docARef.current = docA;
    docBRef.current = docB;

    return () => {
      docA.off("update", onUpdateA);
      docB.off("update", onUpdateB);
      docA.destroy();
      docB.destroy();
    };
  }, []);

  function applyLocalEdit(side: "a" | "b", nextValue: string) {
    const doc = side === "a" ? docARef.current : docBRef.current;
    if (!doc) return;
    const yText = doc.getText("content");
    const current = yText.toString();
    if (current === nextValue) return;

    doc.transact(() => {
      let start = 0;
      while (start < current.length && start < nextValue.length && current[start] === nextValue[start]) {
        start++;
      }
      let endCurrent = current.length;
      let endNext = nextValue.length;
      while (
        endCurrent > start &&
        endNext > start &&
        current[endCurrent - 1] === nextValue[endNext - 1]
      ) {
        endCurrent--;
        endNext--;
      }
      if (endCurrent > start) {
        yText.delete(start, endCurrent - start);
      }
      if (endNext > start) {
        yText.insert(start, nextValue.slice(start, endNext));
      }
    }, "local");

    if (side === "a") setTextA(nextValue);
    else setTextB(nextValue);
  }

  function toggleConnection() {
    const docA = docARef.current;
    const docB = docBRef.current;
    if (!docA || !docB) return;

    if (!offline) {
      offlineRef.current = true;
      setOffline(true);
      setStatusNote("Offline: type different lines in both panes — edits stay isolated locally.");
      return;
    }

    offlineRef.current = false;
    setOffline(false);
    const updateA = Y.encodeStateAsUpdate(docA, Y.encodeStateVector(docB));
    const updateB = Y.encodeStateAsUpdate(docB, Y.encodeStateVector(docA));
    Y.applyUpdate(docB, updateA, "sync");
    Y.applyUpdate(docA, updateB, "sync");
    setTextA(docA.getText("content").toString());
    setTextB(docB.getText("content").toString());
    setStatusNote("Reconnected: both Yjs CRDT states merged with zero lost edits.");
  }

  return (
    <div className="home-preview-card" aria-label="Interactive offline sync preview">
      <div className="home-preview-bar">
        <span className={`home-preview-pill ${offline ? "is-offline" : "is-online"}`}>
          <span className="home-preview-dot" aria-hidden="true" />
          {offline ? "Disconnected" : "Live sync"}
        </span>
        <span className="home-preview-caption">{statusNote}</span>
        <button type="button" className="home-preview-toggle" onClick={toggleConnection}>
          {offline ? "Reconnect & merge" : "Simulate disconnect"}
        </button>
      </div>
      <div className="home-preview-panes">
        <label className="home-preview-pane">
          <span>Tab A</span>
          <textarea
            aria-label="Preview Tab A editor"
            rows={4}
            value={textA}
            onChange={(event) => applyLocalEdit("a", event.target.value)}
          />
        </label>
        <label className="home-preview-pane">
          <span>Tab B</span>
          <textarea
            aria-label="Preview Tab B editor"
            rows={4}
            value={textB}
            onChange={(event) => applyLocalEdit("b", event.target.value)}
          />
        </label>
      </div>
    </div>
  );
}

export default function AuthGate() {
  const [ready, setReady] = useState(false);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [mode, setMode] = useState<ViewMode>("home");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<"workspace" | "editor">("workspace");
  const [selectedDocument, setSelectedDocument] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const expireSession = useCallback(() => {
    sessionStorage.removeItem(TOKEN_KEY);
    setAccessToken(null);
    setUser(null);
    setSelectedDocument(null);
    setView("workspace");
    setMode("login");
    setNotice("Your session expired. Sign in again.");
  }, []);

  useEffect(() => {
    const startupLoaderShown = sessionStorage.getItem(STARTUP_LOADER_KEY) === "1";
    let initialRenderTimeout: number | undefined;
    if (startupLoaderShown) {
      initialRenderTimeout = window.setTimeout(() => setReady(true), 0);
    } else {
      initialRenderTimeout = window.setTimeout(() => {
        sessionStorage.setItem(STARTUP_LOADER_KEY, "1");
        setReady(true);
      }, 600);
    }

    const token = sessionStorage.getItem(TOKEN_KEY);
    if (!token || !isUnexpiredJwt(token)) {
      sessionStorage.removeItem(TOKEN_KEY);
      if (token) {
        window.setTimeout(() => {
          setMode("login");
          setNotice("Your session expired. Sign in again.");
        }, 0);
      }
      return () => {
        if (initialRenderTimeout !== undefined) window.clearTimeout(initialRenderTimeout);
      };
    }

    void fetch(`${API_URL}/auth/me`, {
      headers: { authorization: `Bearer ${token}` },
      cache: "no-store",
    })
      .then(async (response) => {
        const body = await readResponse(response);
        if (!response.ok) throw new Error("Session expired");
        const currentUser = body.user as AuthUser | undefined;
        if (!currentUser?.id) throw new Error("Invalid session response");
        setAccessToken(token);
        setUser(currentUser);
      })
      .catch(() => {
        sessionStorage.removeItem(TOKEN_KEY);
      });

    return () => {
      if (initialRenderTimeout !== undefined) window.clearTimeout(initialRenderTimeout);
    };
  }, []);

  useEffect(() => {
    if (!accessToken) return;
    const checkExpiry = () => {
      if (!isUnexpiredJwt(accessToken)) expireSession();
    };
    const timer = window.setInterval(checkExpiry, 30_000);
    return () => window.clearInterval(timer);
  }, [accessToken, expireSession]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");

    try {
      const endpoint = mode === "signup" ? "/auth/signup" : "/auth/login";
      const parsed = mode === "signup"
        ? signupSchema.safeParse({ email: email.trim(), password, displayName })
        : loginSchema.safeParse({ email: email.trim(), password });
      if (!parsed.success) {
        setError(parsed.error.issues[0]?.message ?? "Check your sign-in details.");
        return;
      }
      const payload = parsed.data;
      const response = await fetch(`${API_URL}${endpoint}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = await readResponse(response);
      if (!response.ok) {
        setError(responseError(body, "Unable to sign in. Please try again.").message);
        return;
      }

      const token = body.token;
      const account = body.user as AuthUser | undefined;
      if (typeof token !== "string" || !account?.id) {
        setError("The server returned an invalid sign-in response.");
        return;
      }
      sessionStorage.setItem(TOKEN_KEY, token);
      setAccessToken(token);
      setUser(account);
      setPassword("");
    } catch {
      setError("Could not reach SyncSpace. Check that the server is running.");
    } finally {
      setBusy(false);
    }
  }

  function signOut() {
    sessionStorage.removeItem(TOKEN_KEY);
    setAccessToken(null);
    setUser(null);
    setSelectedDocument(null);
    setMode("home");
    setView("workspace");
    setNotice("");
  }

  function openDocument(document: { id: string; title: string }) {
    setSelectedDocument(document);
    setView("editor");
  }

  function goToAuth(target: "login" | "signup") {
    setMode(target);
    setError("");
    setNotice("");
  }

  if (!ready) {
    return (
      <main className="editor-loading" role="status">
        Checking your SyncSpace session…
      </main>
    );
  }

  if (user && accessToken) {
    if (view === "editor" && selectedDocument) {
      return (
        <EditorLoader
          token={accessToken}
          userId={user.id}
          documentName={selectedDocument.id}
          documentTitle={selectedDocument.title}
          currentUserName={user.displayName}
          onBackToWorkspace={() => setView("workspace")}
          onSwitchUser={signOut}
          onSessionExpired={expireSession}
        />
      );
    }
    return (
      <Workspace
        token={accessToken}
        onOpenDocument={openDocument}
        onSignOut={signOut}
        onSessionExpired={expireSession}
      />
    );
  }

  if (mode === "home") {
    return (
      <div className="home-page">
        <header className="home-header">
          <Link className="brand" href="/" aria-label="SyncSpace home">
            <BrandLogo />
            <span>SyncSpace</span>
          </Link>
          <div className="home-header-actions">
            <button type="button" className="home-link-btn" onClick={() => goToAuth("login")}>
              Sign in
            </button>
            <button type="button" className="home-primary-btn" onClick={() => goToAuth("signup")}>
              Get started
            </button>
          </div>
        </header>

        <main className="home-main">
          <section className="home-hero-grid" aria-labelledby="home-title">
            <div className="home-hero">
              <p className="auth-eyebrow">OFFLINE-FIRST COLLABORATIVE DOCUMENTS</p>
              <h1 id="home-title">Write together. Keep working offline.</h1>
              <p className="home-subtitle">
                SyncSpace brings real-time editing and reliable offline sync into one simple workspace.
              </p>
              <div className="home-cta-row">
                <button type="button" className="home-primary-btn" onClick={() => goToAuth("signup")}>
                  Sign up
                </button>
                <button type="button" className="home-secondary-btn" onClick={() => goToAuth("login")}>
                  Log in
                </button>
              </div>
            </div>
            <div
              className="home-hero-image"
              role="img"
              aria-label="SyncSpace collaborative editor interface"
            />
          </section>

          <LandingCrdtPreview />

          <section className="home-features" aria-label="Core capabilities">
            <article className="home-feature-card">
              <h2>Real-time collaboration</h2>
              <p>Edit the same document with live updates and clear presence.</p>
            </article>
            <article className="home-feature-card">
              <h2>Offline-ready</h2>
              <p>Keep writing without a connection, then sync edits when it returns.</p>
            </article>
            <article className="home-feature-card">
              <h2>Branches & roles</h2>
              <p>Explore document branches and share work with server-enforced roles.</p>
            </article>
          </section>
        </main>
      </div>
    );
  }

  return (
    <div className="auth-page">
      <header className="home-header auth-header">
        <Link className="brand" href="/" onClick={() => setMode("home")}>
          <BrandLogo />
          <span>SyncSpace</span>
        </Link>
        <div className="home-header-actions">
          <button type="button" className="home-link-btn" onClick={() => goToAuth("login")}>
            Sign in
          </button>
          <button type="button" className="home-primary-btn" onClick={() => goToAuth("signup")}>
            Get started
          </button>
        </div>
      </header>
      <main className="auth-main">
        <section className="auth-card" aria-labelledby="auth-title">
        <h1 id="auth-title">
          {mode === "signup" ? "Create your account" : "Welcome back"}
        </h1>
        <p className="auth-description">
          {mode === "signup"
            ? "Sign up to create documents, invite collaborators, and edit offline."
            : "Sign in to continue to your workspace."}
        </p>

        <form className="auth-form" onSubmit={submit}>
          {mode === "signup" && (
            <label>
              Display name
              <input
                autoComplete="name"
                maxLength={80}
                required
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
              />
            </label>
          )}
          <label>
            Email
            <input
              autoComplete="email"
              maxLength={254}
              required
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </label>
          <label>
            Password
            <span className="auth-password-input">
              <input
                autoComplete={mode === "signup" ? "new-password" : "current-password"}
                minLength={mode === "signup" ? 12 : 1}
                maxLength={128}
                required
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
              <button
                aria-label={showPassword ? "Hide password" : "Show password"}
                aria-pressed={showPassword}
                className="password-visibility"
                type="button"
                onClick={() => setShowPassword((visible) => !visible)}
              >
                {showPassword ? (
                  <svg aria-hidden="true" viewBox="0 0 24 24" width="19" height="19" fill="none">
                    <path d="M3 3l18 18M10.6 10.7a2 2 0 0 0 2.7 2.7M9.9 5.2A10.8 10.8 0 0 1 12 5c5 0 8.5 4.2 9.5 6.4a1.4 1.4 0 0 1 0 1.2 12.8 12.8 0 0 1-3.1 4M6.2 6.2a13 13 0 0 0-3.7 5.2 1.4 1.4 0 0 0 0 1.2A10.8 10.8 0 0 0 12 19c.8 0 1.5-.1 2.2-.3" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                ) : (
                  <svg aria-hidden="true" viewBox="0 0 24 24" width="19" height="19" fill="none">
                    <path d="M2.5 12s3.4-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.4-6.5-9.5-6.5S2.5 12 2.5 12Z" stroke="currentColor" strokeWidth="1.7" />
                    <circle cx="12" cy="12" r="2.7" stroke="currentColor" strokeWidth="1.7" />
                  </svg>
                )}
              </button>
            </span>
            {mode === "signup" && <small>Use at least 12 characters.</small>}
          </label>
          <button className="auth-submit" type="submit" disabled={busy}>
            {busy ? "Please wait…" : mode === "signup" ? "Create account" : "Sign in"}
          </button>
        </form>
        <p className="auth-switch">
          {mode === "signup" ? "Already have an account?" : "New to SyncSpace?"}{" "}
          <button
            type="button"
            onClick={() => goToAuth(mode === "signup" ? "login" : "signup")}
          >
            {mode === "signup" ? "Sign in" : "Create an account"}
          </button>
        </p>

        {notice && <p className="auth-notice" role="status">{notice}</p>}
        {error && <p className="auth-error" role="alert">{error}</p>}
        </section>
      </main>
    </div>
  );
}
