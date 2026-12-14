"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { z } from "zod";
import EditorLoader from "./EditorLoader";
import Workspace from "./Workspace";

const DEMO_ROLE_CARDS: {
  username: DemoUsername;
  initial: string;
  color: string;
  heading: string;
  description: string;
}[] = [
  {
    username: "owner",
    initial: "A",
    color: "#0f766e",
    heading: "Alice, owner",
    description: "Edits and changes other people's roles",
  },
  {
    username: "editor",
    initial: "B",
    color: "#bf1e63",
    heading: "Bo, editor",
    description: "Writes and comments",
  },
  {
    username: "viewer",
    initial: "S",
    color: "#b45309",
    heading: "Sam, viewer",
    description: "Reads only",
  },
];

const TOKEN_KEY = "syncspace:access-token";
const API_URL =
  (process.env.NEXT_PUBLIC_API_URL?.trim() || "http://localhost:1234").replace(/\/+$/, "");

type AuthUser = {
  id: string;
  email: string | null;
  username: string | null;
  displayName: string;
};

type Mode = "login" | "signup" | "verify";
type DemoUsername = "owner" | "editor" | "viewer";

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

export default function AuthGate() {
  const [ready, setReady] = useState(false);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [displayName, setDisplayName] = useState("");
  const [busy, setBusy] = useState(false);
  const [demoBusy, setDemoBusy] = useState<DemoUsername | null>(null);
  const [view, setView] = useState<"workspace" | "editor">("workspace");
  const [selectedDocument, setSelectedDocument] = useState({
    id: "syncspace-demo",
    title: "Project notes",
  });
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const expireSession = useCallback(() => {
    sessionStorage.removeItem(TOKEN_KEY);
    setAccessToken(null);
    setUser(null);
    setMode("login");
    setNotice("Your session expired. Sign in again.");
  }, []);

  useEffect(() => {
    const token = sessionStorage.getItem(TOKEN_KEY);
    if (!token || !isUnexpiredJwt(token)) {
      sessionStorage.removeItem(TOKEN_KEY);
      if (token) {
        window.setTimeout(() => setNotice("Your session expired. Sign in again."), 0);
      }
      window.setTimeout(() => setReady(true), 0);
      return;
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
      })
      .finally(() => setReady(true));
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
        const failure = responseError(body, "Unable to sign in. Please try again.");
        if (failure.code === "EMAIL_NOT_VERIFIED") {
          setMode("verify");
          setNotice("Verify your email before signing in. We can send a fresh link.");
        } else if (failure.code === "EMAIL_DELIVERY_FAILED") {
          setMode("verify");
          setNotice(
            "Your account was created, but the verification email could not be delivered. Fix the email sender settings, then request a new link.",
          );
        } else {
          setError(failure.message);
        }
        return;
      }

      if (mode === "signup") {
        setMode("verify");
        setNotice("Account created. Check your inbox for a verification link.");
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
    } catch {
      setError("Could not reach SyncSpace. Check that the server is running.");
    } finally {
      setBusy(false);
    }
  }

  async function signInAsDemo(username: DemoUsername) {
    setDemoBusy(username);
    setError("");
    setNotice("");

    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await fetch(`${API_URL}/auth/demo-login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username }),
        signal: controller.signal,
      });
      const body = await readResponse(response);
      if (!response.ok) {
        setError(responseError(body, "Unable to start the demo. Please try again.").message);
        return;
      }

      const token = body.token;
      const account = body.user as AuthUser | undefined;
      if (typeof token !== "string" || !account?.id) {
        setError("The server returned an invalid demo sign-in response.");
        return;
      }

      sessionStorage.setItem(TOKEN_KEY, token);
      setAccessToken(token);
      setUser(account);
    } catch (demoError) {
      setError(
        demoError instanceof DOMException && demoError.name === "AbortError"
          ? "Sign-in timed out. Check that the server is running, then try again."
          : "Could not reach SyncSpace. Check that the server is running.",
      );
    } finally {
      window.clearTimeout(timer);
      setDemoBusy(null);
    }
  }

  async function resendVerification() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`${API_URL}/auth/resend-verification`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const body = await readResponse(response);
      if (!response.ok) {
        setError(responseError(body, "Could not request a verification email.").message);
      } else {
        setNotice(
          typeof body.message === "string"
            ? body.message
            : "If an unverified account exists, a link has been sent.",
        );
      }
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
    setMode("login");
    setView("workspace");
    setNotice("");
  }

  function openDocument(document: { id: string; title: string }) {
    setSelectedDocument(document);
    setView("editor");
  }

  if (!ready) {
    return (
      <main className="editor-loading" role="status">
        Checking your SyncSpace session…
      </main>
    );
  }

  if (user && accessToken) {
    if (view === "workspace") {
      return (
        <Workspace
          token={accessToken}
          currentUserName={user.displayName}
          onOpenDocument={openDocument}
          onSignOut={signOut}
          onSessionExpired={expireSession}
        />
      );
    }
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

  if (mode === "login") {
    return (
      <main className="login-screen">
        <section className="login-hero" aria-labelledby="login-hero-title">
          <span className="brand-mark-light" aria-hidden="true">
            <span className="brand-dot is-light" />
            <span className="brand-dot is-mint" />
            SyncSpace
          </span>
          <h1 id="login-hero-title">
            Collaborative documents that survive disconnection.
          </h1>
          <p>Go offline and keep writing. Your changes merge when you come back.</p>
          <div className="login-diagram" aria-hidden="true">
            <span className="login-node is-a" />
            <span className="login-line is-solid" />
            <span className="login-dot" />
            <span className="login-line is-dashed" />
            <span className="login-dot" />
            <span className="login-line is-solid" />
            <span className="login-node is-b" />
          </div>
        </section>

        <section className="login-panel" aria-labelledby="auth-title">
          <h2 id="auth-title">Who do you want to be?</h2>
          <p className="login-panel-sub">
            No sign-up. The server decides what each role can do.
          </p>

          <div className="role-rows">
            {DEMO_ROLE_CARDS.map((card) => (
              <div className="role-row" key={card.username}>
                <span
                  className="role-avatar"
                  style={{ backgroundColor: card.color }}
                  aria-hidden="true"
                >
                  {card.initial}
                </span>
                <span className="role-row-text">
                  <strong>{card.heading}</strong>
                  <small>{card.description}</small>
                </span>
                <button
                  type="button"
                  className="role-signin"
                  disabled={demoBusy !== null}
                  onClick={() => void signInAsDemo(card.username)}
                >
                  {demoBusy === card.username ? "Please wait…" : "Sign in"}
                </button>
              </div>
            ))}
          </div>

          <div className="auth-divider"><span>or continue with email</span></div>
          <a className="auth-google" href={`${API_URL}/auth/google`}>
            <span aria-hidden="true">G</span>
            Continue with Google
          </a>

          <form className="auth-form" onSubmit={submit}>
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
                  autoComplete="current-password"
                  minLength={1}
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
              <small>Use at least 12 characters.</small>
            </label>
            <button className="auth-submit" type="submit" disabled={busy}>
              {busy ? "Please wait…" : "Sign in"}
            </button>
          </form>
          <p className="auth-switch">
            New to SyncSpace?{" "}
            <button
              type="button"
              onClick={() => {
                setMode("signup");
                setError("");
                setNotice("");
              }}
            >
              Create an account
            </button>
          </p>

          {notice && <p className="auth-notice" role="status">{notice}</p>}
          {error && <p className="auth-error" role="alert">{error}</p>}
        </section>
      </main>
    );
  }

  return (
    <main className="auth-page">
      <section className="auth-card" aria-labelledby="auth-title">
        <Link className="brand auth-brand" href="/" aria-label="SyncSpace home">
          <span className="brand-mark">S</span>
          SyncSpace
        </Link>
        <p className="auth-eyebrow">YOUR SHARED WORKSPACE</p>
        <h1 id="auth-title">
          {mode === "signup"
            ? "Create your account"
            : mode === "verify"
              ? "Verify your email"
              : "Welcome back"}
        </h1>
        <p className="auth-description">
          {mode === "signup"
            ? "Sign up to start collaborating."
            : mode === "verify"
              ? "Check your inbox, or request another verification link."
              : "Sign in to continue to your workspace."}
        </p>

        {mode !== "verify" && (
          <>
            <a
              className="auth-google"
              href={`${API_URL}/auth/google`}
            >
              <span aria-hidden="true">G</span>
              Continue with Google
            </a>
            <div className="auth-divider"><span>or continue with email</span></div>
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
                        <path d="M2.5 12s3.4-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.4 6.5-9.5 6.5S2.5 12 2.5 12Z" stroke="currentColor" strokeWidth="1.7" />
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
                onClick={() => {
                  setMode(mode === "signup" ? "login" : "signup");
                  setError("");
                  setNotice("");
                }}
              >
                {mode === "signup" ? "Sign in" : "Create an account"}
              </button>
            </p>
          </>
        )}

        {mode === "verify" && (
          <div className="auth-form">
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
            <button
              className="auth-submit"
              type="button"
              disabled={busy || !email}
              onClick={() => void resendVerification()}
            >
              {busy ? "Please wait…" : "Resend verification email"}
            </button>
            <p className="auth-switch">
              Already verified?{" "}
              <button type="button" onClick={() => { setMode("login"); setNotice(""); }}>
                Return to sign in
              </button>
            </p>
          </div>
        )}

        {notice && <p className="auth-notice" role="status">{notice}</p>}
        {error && <p className="auth-error" role="alert">{error}</p>}
      </section>
    </main>
  );
}
