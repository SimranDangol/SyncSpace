import { config } from "../config.js";
import { hocuspocus } from "../sync/hocuspocus.js";

export interface HealthStatus {
  status: "ok";
  service: string;
  uptimeSeconds: number;
  documents: number;
  connections: number;
  // Diagnostic only (never the key itself): whether a Gemini key is
  // present in the runtime environment, so a local-analysis fallback can
  // be told apart from a missing deployment variable via GET /health.
  geminiConfigured: boolean;
  timestamp: string;
}

/**
 * Collects runtime health and live Hocuspocus document/connection metrics.
 */
export function getHealthStatus(): HealthStatus {
  return {
    status: "ok",
    service: "syncspace-server",
    uptimeSeconds: Math.floor(process.uptime()),
    documents: hocuspocus.getDocumentsCount(),
    connections: hocuspocus.getConnectionsCount(),
    geminiConfigured: Boolean(config.geminiApiKey),
    timestamp: new Date().toISOString(),
  };
}
