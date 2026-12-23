import { Router } from "express";
import { getHealth, getReadiness } from "../controllers/health.controller.js";
import { asyncHandler } from "../middleware/asyncHandler.js";

export const healthRouter = Router();

healthRouter.get("/health", asyncHandler(getHealth));
healthRouter.get("/health/ready", asyncHandler(getReadiness));
