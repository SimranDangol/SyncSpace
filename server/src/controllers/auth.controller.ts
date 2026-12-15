import type { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { ConflictError, UnauthorizedError } from "../errors/AppError.js";
import { createAccessToken, ACCESS_TOKEN_LIFETIME_SECONDS } from "../auth/token.js";
import { hashPassword, verifyAgainstDummyHash, verifyPassword } from "../auth/password.js";
import { ensureDemoRoomMembership } from "../services/authorization.service.js";
import { verifyAccessToken } from "../auth/token.js";

const emailSchema = z.string().trim().toLowerCase().pipe(z.email().max(254));

const demoLoginSchema = z.strictObject({
  username: z.enum(["owner", "editor", "viewer"]),
});

const signUpSchema = z.strictObject({
  email: emailSchema,
  password: z.string().min(12).max(128),
  displayName: z.string().trim().min(1).max(80),
});

const loginSchema = z.strictObject({
  email: emailSchema,
  password: z.string().min(1).max(128),
});

function authResponse(user: {
  id: string;
  email: string | null;
  username: string | null;
  displayName: string;
}) {
  return {
    token: createAccessToken(user.id),
    tokenType: "Bearer" as const,
    expiresIn: ACCESS_TOKEN_LIFETIME_SECONDS,
    user: {
      id: user.id,
      email: user.email,
      username: user.username,
      displayName: user.displayName,
    },
  };
}

function isUniqueConstraintError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "P2002"
  );
}

/**
 * Demo identities are intentionally public and are not suitable for real user data.
 */
export async function demoLogin(req: Request, res: Response): Promise<void> {
  const { username } = demoLoginSchema.parse(req.body);
  const user = await prisma.user.findUnique({ where: { username } });

  if (!user) {
    throw new UnauthorizedError("Unknown demo user", "INVALID_DEMO_USER");
  }

  res.status(200).json(authResponse(user));
}

export async function signUp(req: Request, res: Response): Promise<void> {
  const input = signUpSchema.parse(req.body);
  const passwordHash = await hashPassword(input.password);

  try {
    const user = await prisma.user.create({
      data: {
        email: input.email,
        passwordHash,
        displayName: input.displayName,
      },
    });

    await ensureDemoRoomMembership(user.id);
    // No email verification step: the account is active immediately and the
    // client is signed in with the returned token.
    res.status(201).json(authResponse(user));
  } catch (error) {
    if (isUniqueConstraintError(error)) {
      throw new ConflictError("An account with this email already exists", "EMAIL_ALREADY_REGISTERED");
    }
    throw error;
  }
}

export async function login(req: Request, res: Response): Promise<void> {
  const input = loginSchema.parse(req.body);
  const user = await prisma.user.findUnique({ where: { email: input.email } });

  if (!user?.passwordHash) {
    await verifyAgainstDummyHash(input.password);
    throw new UnauthorizedError("Invalid email or password", "INVALID_CREDENTIALS");
  }

  const passwordIsValid = await verifyPassword(input.password, user.passwordHash);
  if (!passwordIsValid) {
    throw new UnauthorizedError("Invalid email or password", "INVALID_CREDENTIALS");
  }

  res.status(200).json(authResponse(user));
}

export async function currentUser(req: Request, res: Response): Promise<void> {
  const authorization = req.header("authorization");
  const token = authorization?.startsWith("Bearer ")
    ? authorization.slice("Bearer ".length)
    : "";

  if (!token) {
    throw new UnauthorizedError();
  }

  const userId = verifyAccessToken(token);

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      username: true,
      displayName: true,
    },
  });
  if (!user) {
    throw new UnauthorizedError();
  }
  res.status(200).json({
    user: {
      id: user.id,
      email: user.email,
      username: user.username,
      displayName: user.displayName,
    },
  });
}
