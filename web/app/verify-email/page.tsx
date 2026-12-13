"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { z } from "zod";

const API_URL =
  (process.env.NEXT_PUBLIC_API_URL?.trim() || "http://localhost:1234").replace(/\/+$/, "");

type VerificationState = "checking" | "success" | "error";

export default function VerifyEmailPage() {
  const [state, setState] = useState<VerificationState>("checking");

  useEffect(() => {
    const token = new URLSearchParams(window.location.search).get("token");
    window.history.replaceState(null, "", window.location.pathname);
    const parsedToken = z.string().min(32).max(256).safeParse(token);
    if (!parsedToken.success) {
      window.setTimeout(() => setState("error"), 0);
      return;
    }

    void fetch(`${API_URL}/auth/verify-email`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: parsedToken.data }),
    })
      .then((response) => {
        if (!response.ok) throw new Error("Verification failed");
        setState("success");
      })
      .catch(() => setState("error"));
  }, []);

  return (
    <main className="editor-loading px-6">
      <section className="w-full max-w-md rounded-2xl border border-[#e7e9e3] bg-white p-8 text-center shadow-sm">
        <h1 className="text-xl font-semibold text-[#20251f]">
          {state === "checking"
            ? "Verifying your email…"
            : state === "success"
              ? "Email verified"
              : "Verification link unavailable"}
        </h1>
        <p className="mt-3 text-sm leading-6 text-[#71806f]" aria-live="polite">
          {state === "checking"
            ? "Please wait while we confirm your email address."
            : state === "success"
              ? "Your account is ready. Sign in to continue."
              : "This link may have expired or already been used. Request a fresh one from the sign-in page."}
        </p>
        {state !== "checking" && (
          <Link
            className="mt-6 inline-flex rounded-full bg-[#287a59] px-5 py-2.5 text-sm font-medium text-white transition hover:bg-[#22684b]"
            href="/"
          >
            Go to sign in
          </Link>
        )}
      </section>
    </main>
  );
}
