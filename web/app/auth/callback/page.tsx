"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

const ACCESS_TOKEN_KEY = "syncspace:access-token";

type CallbackState =
  | { status: "processing" }
  | { status: "success" }
  | { status: "error"; message: string };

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

export default function AuthCallbackPage() {
  const [state, setState] = useState<CallbackState>({ status: "processing" });
  const callbackHandled = useRef(false);

  useEffect(() => {
    if (callbackHandled.current) return;
    callbackHandled.current = true;

    const finish = (nextState: CallbackState) => {
      window.setTimeout(() => setState(nextState), 0);
    };

    // The API returns the short-lived bearer token in the fragment so it is not
    // sent in the HTTP request. Read it once, then immediately remove it from history.
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    const token = fragment.get("access_token");
    const oauthError = fragment.get("error");
    window.history.replaceState(null, "", window.location.pathname);

    if (oauthError) {
      finish({
        status: "error",
        message: "Google returned an authorization error. Check the server callback logs and OAuth redirect URI.",
      });
      return;
    }

    if (!token) {
      finish({
        status: "error",
        message: "No sign-in token arrived from the server. Check APP_URL and the server callback response.",
      });
      return;
    }

    if (!isUnexpiredJwt(token)) {
      finish({
        status: "error",
        message: "The sign-in token was invalid or expired. Start Google sign-in again and finish within 15 minutes.",
      });
      return;
    }

    try {
      // Session storage keeps the short-lived token available to this tab only.
      sessionStorage.setItem(ACCESS_TOKEN_KEY, token);
      finish({ status: "success" });
    } catch {
      finish({
        status: "error",
        message: "Sign-in succeeded, but this browser could not save the session.",
      });
    }
  }, []);

  return (
    <main className="editor-loading px-6">
      <section className="w-full max-w-md rounded-2xl border border-[#e7e9e3] bg-white p-8 text-center shadow-sm">
        <h1 className="text-xl font-semibold text-[#20251f]">
          {state.status === "processing"
            ? "Completing sign-in…"
            : state.status === "success"
              ? "You’re signed in"
              : "Sign-in failed"}
        </h1>
        <p className="mt-3 text-sm leading-6 text-[#71806f]" aria-live="polite">
          {state.status === "processing"
            ? "Please wait while we finish signing you in."
            : state.status === "success"
              ? "Your Google account is connected for this browser tab."
              : state.message}
        </p>
        {state.status !== "processing" && (
          <Link
            className="mt-6 inline-flex rounded-full bg-[#287a59] px-5 py-2.5 text-sm font-medium text-white transition hover:bg-[#22684b]"
            href={state.status === "success" ? "/" : "/"}
          >
            {state.status === "success" ? "Continue to SyncSpace" : "Back to SyncSpace"}
          </Link>
        )}
      </section>
    </main>
  );
}
