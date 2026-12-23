import type { Request, Response } from "express";
import { getHealthStatus, getReadinessStatus } from "../services/health.service.js";

/**
 * Handles GET /health requests for uptime checks and Render wake-ups.
 */
export function getHealth(_req: Request, res: Response): void {
  const health = getHealthStatus();
  res.status(200).json(health);
}

/**
 * Handles GET /health/ready requests by verifying database connectivity.
 */
export async function getReadiness(_req: Request, res: Response): Promise<void> {
  const readiness = await getReadinessStatus();
  res.status(readiness.status === "ok" ? 200 : 503).json(readiness);
}
