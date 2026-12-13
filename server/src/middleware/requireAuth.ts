import type { RequestHandler } from "express";
import { UnauthorizedError } from "../errors/AppError.js";
import { verifyAccessToken } from "../auth/token.js";

export const requireAuth: RequestHandler = (req, _res, next) => {
  const authorization = req.header("authorization");
  if (!authorization?.startsWith("Bearer ")) {
    next(new UnauthorizedError());
    return;
  }

  try {
    req.auth = { userId: verifyAccessToken(authorization.slice(7)) };
    next();
  } catch (error) {
    next(error);
  }
};
