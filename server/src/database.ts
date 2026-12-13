import { Pool } from "pg";
import { config } from "./config.js";
import { logger } from "./logger.js";

export const databasePool = new Pool({
  connectionString: config.databaseUrl,
  max: 5,
  connectionTimeoutMillis: 10_000,
  idleTimeoutMillis: 30_000,
  keepAlive: true,
});

databasePool.on("error", (error) => {
  logger.error("Unexpected idle PostgreSQL client error", { error });
});

export async function initializeDatabase(): Promise<void> {
  await databasePool.query(`
    CREATE TABLE IF NOT EXISTS collaborative_documents (
      document_name TEXT PRIMARY KEY,
      state BYTEA NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);

  await databasePool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id UUID PRIMARY KEY,
      username TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);

  const demoUsers = [
    ["00000000-0000-4000-8000-000000000001", "owner", "Owner"],
    ["00000000-0000-4000-8000-000000000002", "editor", "Editor"],
    ["00000000-0000-4000-8000-000000000003", "viewer", "Viewer"],
  ] as const;

  for (const [id, username, displayName] of demoUsers) {
    await databasePool.query(
      `INSERT INTO users (id, username, display_name)
       VALUES ($1, $2, $3)
       ON CONFLICT (username) DO NOTHING`,
      [id, username, displayName],
    );
  }
}

export interface DemoUser {
  id: string;
  username: string;
  displayName: string;
}

export async function findDemoUser(username: string): Promise<DemoUser | null> {
  const result = await databasePool.query<{
    id: string;
    username: string;
    display_name: string;
  }>(
    `SELECT id, username, display_name
     FROM users
     WHERE username = $1`,
    [username],
  );

  const user = result.rows[0];
  return user
    ? { id: user.id, username: user.username, displayName: user.display_name }
    : null;
}

const pendingStores = new Set<Promise<void>>();

export async function fetchDocumentState(
  documentName: string,
): Promise<Uint8Array | null> {
  const result = await databasePool.query<{ state: Buffer }>(
    "SELECT state FROM collaborative_documents WHERE document_name = $1",
    [documentName],
  );
  return result.rows[0]?.state ?? null;
}

export async function storeDocumentState(
  documentName: string,
  state: Uint8Array,
): Promise<void> {
  const write = databasePool
    .query(
      `INSERT INTO collaborative_documents (document_name, state)
       VALUES ($1, $2)
       ON CONFLICT (document_name)
       DO UPDATE SET state = EXCLUDED.state, updated_at = CURRENT_TIMESTAMP`,
      [documentName, Buffer.from(state)],
    )
    .then(() => undefined);

  pendingStores.add(write);
  try {
    await write;
  } finally {
    pendingStores.delete(write);
  }
}

export async function waitForPendingDocumentStores(): Promise<void> {
  const results = await Promise.allSettled([...pendingStores]);
  const failedStore = results.find(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );

  if (failedStore) {
    throw failedStore.reason;
  }
}

export async function closeDatabase(): Promise<void> {
  await databasePool.end();
}
