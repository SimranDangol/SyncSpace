/**
 * Load probe for the SyncSpace sync server.
 *
 * Opens batches of simultaneous editor clients against the shared demo
 * document, measures how long each client takes to reach the synced state,
 * and checks every client ends up with the same Yjs state vector. The probe
 * is read-only: it never edits the document.
 *
 * Usage (from the server folder so tsx resolves):
 *   API_URL=http://localhost:1234 WS_URL=ws://localhost:1234/collaboration \
 *     pnpm exec tsx ../web/scripts/load-probe.mts
 *
 * Environment (both required, no defaults):
 *   API_URL  REST base URL
 *   WS_URL   collaboration WebSocket URL
 *   COUNTS   comma-separated client counts (default 5,10,25,50)
 */
import {
  HocuspocusProvider,
  HocuspocusProviderWebsocket,
} from "@hocuspocus/provider";
import * as Y from "yjs";

const API_URL: string = process.env.API_URL?.trim().replace(/\/+$/, "") ?? "";
if (!API_URL) throw new Error("Set API_URL before running the load probe.");
const WS_URL: string = process.env.WS_URL?.trim() ?? "";
if (!WS_URL) throw new Error("Set WS_URL before running the load probe.");
const DOCUMENT_NAME = "syncspace-demo";
const countsEnv = process.env.COUNTS?.trim() ?? "";
if (!countsEnv) throw new Error("Set COUNTS (comma-separated client counts, e.g. 5,10,25,50) before running the load probe.");
const COUNTS = countsEnv
  .split(",")
  .map((value) => Number.parseInt(value, 10))
  .filter((value) => Number.isInteger(value) && value > 0);
if (COUNTS.length === 0) throw new Error("COUNTS must contain at least one positive client count.");
const BATCH_TIMEOUT_MS = 30_000;

type ClientResult = {
  syncedInMs: number;
  stateVector: string;
};

async function getEditorToken(): Promise<string> {
  const response = await fetch(`${API_URL}/auth/demo-login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "editor" }),
  });
  if (!response.ok) {
    throw new Error(`Demo login failed with status ${response.status}`);
  }
  const body = (await response.json()) as { token?: string };
  if (!body.token) throw new Error("Demo login returned no token");
  return body.token;
}

function runBatch(
  count: number,
  token: string,
): Promise<ClientResult[]> {
  return new Promise((resolve, reject) => {
    const docs: Y.Doc[] = [];
    const providers: HocuspocusProvider[] = [];
    const websockets: HocuspocusProviderWebsocket[] = [];
    const results: ClientResult[] = [];
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      const synced = results.filter(Boolean).length;
      cleanup();
      reject(
        new Error(
          `Timed out after ${BATCH_TIMEOUT_MS}ms with ${synced}/${count} clients synced`,
        ),
      );
    }, BATCH_TIMEOUT_MS);

    function cleanup() {
      clearTimeout(timer);
      for (const provider of providers) provider.destroy();
      for (const websocket of websockets) websocket.destroy();
      for (const doc of docs) doc.destroy();
    }

    for (let index = 0; index < count; index += 1) {
      const doc = new Y.Doc();
      docs.push(doc);
      const clientStartedAt = performance.now();
      const ownIndex = index;
      // One socket per client, matching how the browser app connects.
      const websocketProvider = new HocuspocusProviderWebsocket({ url: WS_URL });
      websockets.push(websocketProvider);
      const provider = new HocuspocusProvider({
        websocketProvider,
        name: DOCUMENT_NAME,
        token,
        document: doc,
        onSynced: ({ state }: { state: boolean }) => {
          if (!state || settled) return;
          results[ownIndex] = {
            syncedInMs: performance.now() - clientStartedAt,
            stateVector: Buffer.from(Y.encodeStateVector(doc)).toString("hex"),
          };
          if (results.filter(Boolean).length === count) {
            settled = true;
            const snapshot = [...results];
            cleanup();
            resolve(snapshot);
          }
        },
      });
      providers.push(provider);
      provider.attach();
    }
  });
}

async function main() {
  const token = await getEditorToken();
  console.log(`Load probe against ${WS_URL} (document: ${DOCUMENT_NAME})`);
  console.log("clients | sync ms (min/avg/max) | states match");
  for (const count of COUNTS) {
    const results = await runBatch(count, token);
    const times = results.map((result) => result.syncedInMs);
    const min = Math.min(...times);
    const max = Math.max(...times);
    const avg = times.reduce((sum, value) => sum + value, 0) / times.length;
    const statesMatch = results.every(
      (result) => result.stateVector === results[0]!.stateVector,
    );
    console.log(
      `${count} | ${min.toFixed(0)}/${avg.toFixed(0)}/${max.toFixed(0)} | ${statesMatch ? "yes" : "NO"}`,
    );
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Load probe failed");
  process.exit(1);
});
