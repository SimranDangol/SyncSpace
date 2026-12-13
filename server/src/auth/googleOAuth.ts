import { randomBytes, timingSafeEqual } from "node:crypto";
import { OAuth2Client } from "google-auth-library";
import { config } from "../config.js";

const STATE_COOKIE = "syncspace_google_state";

export function googleOAuthClient(): OAuth2Client {
  if (!config.googleClientId || !config.googleClientSecret) {
    throw new Error("Google sign-in is not configured");
  }
  return new OAuth2Client(
    config.googleClientId,
    config.googleClientSecret,
    config.googleCallbackUrl,
  );
}

export function createGoogleState(): string {
  return randomBytes(32).toString("base64url");
}

export function googleStateCookie(state: string): string {
  return `${STATE_COOKIE}=${state}; HttpOnly; SameSite=Lax; Path=/auth/google; Max-Age=600${config.nodeEnv === "production" ? "; Secure" : ""}`;
}

export function clearGoogleStateCookie(): string {
  return `${STATE_COOKIE}=; HttpOnly; SameSite=Lax; Path=/auth/google; Max-Age=0${config.nodeEnv === "production" ? "; Secure" : ""}`;
}

export function matchesGoogleState(cookieHeader: string | undefined, state: string): boolean {
  const value = cookieHeader
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${STATE_COOKIE}=`))
    ?.slice(STATE_COOKIE.length + 1);
  if (!value) return false;
  const expected = Buffer.from(value);
  const actual = Buffer.from(state);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
