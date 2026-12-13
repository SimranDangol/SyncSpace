import { hocuspocus } from "../sync/hocuspocus.js";

export interface HealthStatus {
  status: "ok";
  service: string;
  uptimeSeconds: number;
  documents: number;
  connections: number;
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
    timestamp: new Date().toISOString(),
  };
}
