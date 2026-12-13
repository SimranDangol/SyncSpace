import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import {
  demoLogin,
  currentUser,
  googleCallback,
  googleLogin,
  login,
  resendVerification,
  signUp,
  verifyEmail,
} from "../controllers/auth.controller.js";
import { asyncHandler } from "../middleware/asyncHandler.js";

export const authRouter = Router();

const authRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false,
  handler(_req, res) {
    const requestId = res.getHeader("x-request-id");
    res.status(429).json({
      error: {
        code: "AUTH_RATE_LIMITED",
        message: "Too many authentication attempts. Try again later.",
        ...(typeof requestId === "string" ? { requestId } : {}),
      },
    });
  },
});

authRouter.post("/auth/demo-login", authRateLimit, asyncHandler(demoLogin));
authRouter.post("/auth/signup", authRateLimit, asyncHandler(signUp));
authRouter.post("/auth/login", authRateLimit, asyncHandler(login));
authRouter.get("/auth/me", asyncHandler(currentUser));
authRouter.post("/auth/verify-email", authRateLimit, asyncHandler(verifyEmail));
authRouter.post("/auth/resend-verification", authRateLimit, asyncHandler(resendVerification));
authRouter.get("/auth/google", authRateLimit, asyncHandler(googleLogin));
authRouter.get("/auth/google/callback", asyncHandler(googleCallback));
