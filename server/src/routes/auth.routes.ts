import { Router } from "express";
import { demoLogin } from "../controllers/auth.controller.js";
import { asyncHandler } from "../middleware/asyncHandler.js";

export const authRouter = Router();

authRouter.post("/auth/demo-login", asyncHandler(demoLogin));
