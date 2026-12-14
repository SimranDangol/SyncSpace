import jwt from "jsonwebtoken";
import { config } from "../config.js";
import { UnauthorizedError } from "../errors/AppError.js";

// Demo sessions should survive a manual test pass or a recorded walkthrough.
// A production deployment should use short-lived tokens plus a refresh flow.
export const ACCESS_TOKEN_LIFETIME_SECONDS = 8 * 60 * 60;

export function createAccessToken(userId: string): string {
  return jwt.sign({}, config.jwtSecret, {
    algorithm: "HS256",
    subject: userId,
    issuer: "syncspace-server",
    audience: "syncspace-api",
    expiresIn: ACCESS_TOKEN_LIFETIME_SECONDS,
  });
}

export function verifyAccessToken(token: string): string {
  try {
    const claims = jwt.verify(token, config.jwtSecret, {
      algorithms: ["HS256"],
      issuer: "syncspace-server",
      audience: "syncspace-api",
    });
    if (typeof claims === "string" || !claims.sub) {
      throw new Error("JWT subject is missing");
    }
    return claims.sub;
  } catch {
    throw new UnauthorizedError("Session is invalid or expired", "INVALID_SESSION");
  }
}
