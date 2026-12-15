import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import type { Request } from "express";
import { verifyAccessToken } from "../auth/token.js";

/**
 * Rate-limit key: the authenticated user when we can identify one, otherwise
 * the client IP. Document routes run after auth, so req.auth is normally set;
 * the token check keeps the key stable for routes mounted before auth.
 */
export function rateLimitKeyFor(userId: string | null, ip: string): string {
  return userId ? `user:${userId}` : `ip:${ip}`;
}

export function documentRateLimitKey(req: Request): string {
  const authUserId = req.auth?.userId ?? null;
  if (authUserId) return rateLimitKeyFor(authUserId, "");

  const header = req.get("authorization") ?? req.headers.authorization;
  const token =
    typeof header === "string" && header.startsWith("Bearer ")
      ? header.slice("Bearer ".length)
      : null;
  if (token) {
    try {
      return rateLimitKeyFor(verifyAccessToken(token), "");
    } catch {
      // Fall through to the IP key for invalid tokens.
    }
  }
  return rateLimitKeyFor(null, ipKeyGenerator(req.ip ?? ""));
}

export const documentApiRateLimit = rateLimit({
  windowMs: 60_000,
  limit: 120,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  keyGenerator: documentRateLimitKey,
  handler(_req, res) {
    const requestId = res.getHeader("x-request-id");
    res.status(429).json({
      error: {
        code: "API_RATE_LIMITED",
        message: "Too many requests. Try again in a minute.",
        ...(typeof requestId === "string" ? { requestId } : {}),
      },
    });
  },
});
