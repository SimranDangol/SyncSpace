# SyncSpace: collaborative documents that survive disconnection

SyncSpace is a collaborative document editor built with Next.js, Tiptap, Yjs, and Hocuspocus that lets users keep editing offline, synchronize changes when they reconnect, and branch a document to try ideas without touching the original.

> **Project status:** Phase 1 features are implemented and tested locally. A public demo and walkthrough video are not published yet.

## Demo

- **Live app:** Not deployed yet.
- **90-second walkthrough:** Not recorded yet.

## What you can try

- Sign in with a demo identity (owner, editor, or viewer) to explore the shared room and its permissions.
- Open **Try two-editor demo** to edit in a side-by-side pair. The second pane is a local Yjs mirror, not a separate user session.
- Open the shared room in another browser tab to test live collaboration through the server.
- Use the Sync Lab to disconnect and reconnect, add artificial delay, and inspect browser connectivity and local persistence.
- Test offline editing and reconnection, including permission-recovery behavior.
- Create a named branch, edit it as its own live Yjs document, compare it with main paragraph by paragraph, and merge only the sections you select. Conflicts are flagged when both documents changed the same paragraph.
- Follow a server-written activity feed of branch creation, merges, role changes, and member removals.
- Save document versions manually or automatically after a branch merge, and restore any version later. Restoring first stores a safety copy of the current content, so nothing is erased.
- Comment on the document, optionally anchored to a paragraph and mentioning members. Commenters can post; viewers can read. Authors (or owners/editors) can resolve or delete a comment.
- Open **Sentences** to find who first saved any sentence, replay saved versions step by step in History, and use **Assistant** for a "What did I miss?" summary plus accept/reject editing suggestions.

Use sample text only in this public demo project.

## Architecture

```text
web/       Next.js + Tiptap UI, Yjs collaboration, browser persistence
server/    Express API + Hocuspocus WebSocket sync server
Postgres   Users, documents, memberships, and persisted Yjs state
```

- **Frontend:** Next.js (TypeScript), Tiptap, Yjs, and `y-indexeddb` for browser-side persistence.
- **Backend:** A standalone Node.js + Express process serves the REST API and Hocuspocus WebSocket endpoint at `/collaboration`. Keeping WebSockets outside serverless routes lets the sync server hold connections open.
- **Persistence and access control:** PostgreSQL stores document state and membership roles. The sync server verifies signed tokens and checks document membership when clients connect; viewers and commenters connect read-only.
- **Permission changes:** The server closes active connections for the document and its branches so clients reconnect and are checked against the updated membership.
- **Branching:** A branch copies the parent document's Yjs state into its own stored sync document and records the parent snapshot and paragraph baseline. Branch editors connect to their own document name and inherit the parent's membership roles.

## A hard problem: offline edits after a permission change

Yjs merges concurrent edits, but it does not decide whether a user is authorized to edit. SyncSpace handles authorization on the server and includes client recovery for local edits that cannot be accepted after access changes: preserve a private copy before clearing stale local state, then reload the server's document. Automated tests cover offline recovery and reload scenarios.

## Run locally

Requirements: Node.js, pnpm, and a PostgreSQL database.

1. Configure the server environment in `server/.env` with at least `DATABASE_URL` and a `JWT_SECRET` of 32 or more characters. Set `APP_URL` and `CORS_ORIGIN` if your frontend is not at `http://localhost:3000`.
2. From `server/`, install dependencies, apply the Prisma migrations, and start the API/sync server:

   ```sh
   pnpm install
   pnpm db:migrate:deploy
   pnpm dev
   ```

3. From `web/`, install dependencies and start Next.js:

   ```sh
   pnpm install
   pnpm dev
   ```

4. Open `http://localhost:3000`. The frontend defaults to the local API and WebSocket server at port `1234`. To use hosted services, configure `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_WS_URL` in the frontend environment.

The server README contains additional configuration details for email verification and Google OAuth.

## Checks

Run from `web/`:

```sh
pnpm test
pnpm lint
pnpm build
```

Run from `server/`:

```sh
pnpm test
pnpm typecheck
```

Server tests cover Yjs text extraction and sentence splitting, the assistant's local analysis rules, rate-limit keys/windows, and access-token verification. See [docs/DESIGN.md](docs/DESIGN.md) for how permissions, offline recovery, branching, and history work — and where the design breaks.

### Load probe (honest numbers)

`web/scripts/load-probe.mts` opens batches of simultaneous clients against the shared demo document, measures time to the synced state, and verifies identical Yjs state vectors. It is read-only. Run it (with the server running) via:

```sh
cd server
pnpm exec tsx ../web/scripts/load-probe.mts
```

Measured 14 Dec 2026 on a local Windows machine, server on localhost, Postgres via a remote Supabase pooler (two runs at 50 clients):

| Clients | Sync time min/avg/max (first run) | Second run @50 | States match |
| --- | --- | --- | --- |
| 5 | 351/869/1007 ms | — | yes |
| 10 | 347/689/1045 ms | — | yes |
| 25 | 679/911/1113 ms | — | yes |
| 50 | 983/1350/1696 ms | 965/1272/1649 ms | yes |

This is a local-machine probe, not a production benchmark: hosted free-tier latency will be higher, and scaling beyond one server still needs shared pub/sub.

## Limits and tradeoffs

- This is a demo, not a production-ready document platform.
- The API and WebSocket sync share one backend process, so they cannot scale independently; multi-instance synchronization would need shared coordination/pub-sub.
- Hosting on free tiers may sleep or pause after inactivity. Wake services and test the public link before showing it.
- Demo identities and shared sample content are public; do not use them for private documents.
- Branch merge appends the selected branch paragraphs to main and never deletes or overwrites main content. Conflict detection is paragraph-level, based on the text captured when the branch was created; it is not a semantic diff.
- The activity feed reads user-visible audit events written by the server. Editing is not logged per keystroke, and events created before the visibility flag was added are not shown.
- Version snapshots are full Yjs state copies kept in Postgres. A restore replaces the live fragment with a new set of CRDT items, so connected clients converge; the version list is capped at the 50 most recent entries shown.
- Comment anchors store the paragraph text at posting time. They do not follow later edits to that paragraph. Mentions show in-app ("Mentions you") and are also emailed when Resend is configured and the member has a verified email; there are no push notifications.
- Sentence history is derived from saved version snapshots (the earliest version containing the sentence) and replay steps through those same snapshots; neither tracks unsaved live typing. The assistant uses Gemini when `GEMINI_API_KEY` is configured on the server, otherwise it runs a clearly labelled local analysis (extractive summary plus rule-based suggestions).

## Next

Deploy the frontend and backend, add their tested public URLs above, record the walkthrough, and verify the flow from a separate browser/device before sharing the demo.
