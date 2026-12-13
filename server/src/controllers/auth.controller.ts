import type { Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { ConflictError, UnauthorizedError } from "../errors/AppError.js";
import { createAccessToken, ACCESS_TOKEN_LIFETIME_SECONDS } from "../auth/token.js";
import { hashPassword, verifyAgainstDummyHash, verifyPassword } from "../auth/password.js";
import { sendVerificationEmail, verifyEmailToken } from "../auth/emailVerification.js";
import {
  clearGoogleStateCookie,
  createGoogleState,
  googleOAuthClient,
  googleStateCookie,
  matchesGoogleState,
} from "../auth/googleOAuth.js";
import { BadRequestError } from "../errors/AppError.js";
import { config } from "../config.js";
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
    await sendVerificationEmail({ id: user.id, email: input.email });
    res.status(201).json({
      message: "Account created. Check your email for a verification link.",
      email: user.email,
    });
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

  if (!user.emailVerifiedAt) {
    throw new UnauthorizedError("Verify your email before signing in", "EMAIL_NOT_VERIFIED");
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
      emailVerifiedAt: true,
    },
  });
  if (!user || (user.email && !user.emailVerifiedAt)) {
    throw new UnauthorizedError("A verified account is required", "ACCOUNT_NOT_VERIFIED");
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

const verifyEmailSchema = z.strictObject({ token: z.string().min(32).max(256) });

export async function verifyEmail(req: Request, res: Response): Promise<void> {
  const { token } = verifyEmailSchema.parse(req.body);
  if (!(await verifyEmailToken(token))) {
    throw new BadRequestError("Verification link is invalid or expired", "INVALID_VERIFICATION_TOKEN");
  }
  res.status(200).json({ message: "Email verified. You can now sign in." });
}

export async function resendVerification(req: Request, res: Response): Promise<void> {
  const { email } = z.strictObject({ email: emailSchema }).parse(req.body);
  const user = await prisma.user.findUnique({ where: { email } });
  if (user?.email && !user.emailVerifiedAt && user.passwordHash) {
    await sendVerificationEmail({ id: user.id, email: user.email });
  }
  res.status(200).json({
    message: "If an unverified account exists for that email, a verification link has been sent.",
  });
}

export async function googleLogin(req: Request, res: Response): Promise<void> {
  const state = createGoogleState();
  const client = googleOAuthClient();
  const url = client.generateAuthUrl({
    access_type: "online",
    scope: ["openid", "email", "profile"],
    state,
    prompt: "select_account",
  });
  res.setHeader("Set-Cookie", googleStateCookie(state));
  res.redirect(302, url);
}

export async function googleCallback(req: Request, res: Response): Promise<void> {
  const state = typeof req.query.state === "string" ? req.query.state : "";
  const code = typeof req.query.code === "string" ? req.query.code : "";
  if (!state || !code || !matchesGoogleState(req.headers.cookie, state)) {
    res.setHeader("Set-Cookie", clearGoogleStateCookie());
    throw new UnauthorizedError("Invalid Google sign-in state", "INVALID_OAUTH_STATE");
  }

  const client = googleOAuthClient();
  const { tokens } = await client.getToken(code);
  if (!tokens.id_token) {
    throw new UnauthorizedError("Google did not return a valid identity", "INVALID_GOOGLE_IDENTITY");
  }
  const ticket = await client.verifyIdToken({
    idToken: tokens.id_token,
    audience: config.googleClientId,
  });
  const profile = ticket.getPayload();
  if (!profile?.sub || !profile.email || profile.email_verified !== true) {
    throw new UnauthorizedError("A verified Google email is required", "UNVERIFIED_GOOGLE_EMAIL");
  }

  const existingUser = await prisma.user.findUnique({
    where: { email: profile.email.toLowerCase() },
    select: { id: true },
  });
  const user = await prisma.user.upsert({
    where: { email: profile.email.toLowerCase() },
    update: { emailVerifiedAt: new Date() },
    create: {
      email: profile.email.toLowerCase(),
      displayName: profile.name?.trim().slice(0, 80) || profile.email,
      emailVerifiedAt: new Date(),
    },
  });
  if (!existingUser) {
    await ensureDemoRoomMembership(user.id);
  }
  const token = createAccessToken(user.id);
  res.setHeader("Set-Cookie", clearGoogleStateCookie());
  res.redirect(302, `${config.appUrl}/auth/callback#access_token=${encodeURIComponent(token)}`);
}
