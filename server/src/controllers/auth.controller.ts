import type { Request, Response } from "express";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { config } from "../config.js";
import { findDemoUser } from "../database.js";
import { UnauthorizedError } from "../errors/AppError.js";

const demoLoginSchema = z.object({
  username: z.enum(["owner", "editor", "viewer"]),
});

const TOKEN_LIFETIME_SECONDS = 15 * 60;

/**
 * Demo-only sign-in. The JWT contains the user's identity, never a document role.
 */
export async function demoLogin(req: Request, res: Response): Promise<void> {
  const { username } = demoLoginSchema.parse(req.body);
  const user = await findDemoUser(username);

  if (!user) {
    throw new UnauthorizedError("Unknown demo user", "INVALID_DEMO_USER");
  }

  const token = jwt.sign({}, config.jwtSecret, {
    algorithm: "HS256",
    subject: user.id,
    issuer: "syncspace-server",
    audience: "syncspace-api",
    expiresIn: TOKEN_LIFETIME_SECONDS,
  });

  res.status(200).json({
    token,
    tokenType: "Bearer",
    expiresIn: TOKEN_LIFETIME_SECONDS,
    user: {
      id: user.id,
      username: user.username,
      displayName: user.displayName,
    },
  });
}
