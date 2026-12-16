# SyncSpace: collaborative documents that survive disconnection

SyncSpace is a collaborative document editor built with Next.js, Tiptap, Yjs, and Hocuspocus that lets users keep editing offline, synchronize changes when they reconnect, and branch a document to try ideas without touching the original.

[![CI](https://github.com/SimranDangol/SyncSpace/actions/workflows/ci.yml/badge.svg)](https://github.com/SimranDangol/SyncSpace/actions/workflows/ci.yml)

**Stack:** Next.js + TypeScript · Tiptap · Yjs + Hocuspocus · Express · PostgreSQL (Prisma) · Vercel / Render / Supabase

## Demo

- **Live app:** [sync-space-sigma-pink.vercel.app](https://sync-space-sigma-pink.vercel.app/) — no signup needed: on the sign-in screen click **Alice, owner** (or Bo, editor / Sam, viewer) to enter the shared demo room.
- **Backend health check:** [syncspace-api-asww.onrender.com/health](https://syncspace-api-asww.onrender.com/health)

<sub>Free-tier backend may take ~50 seconds to wake on the first request after being idle.</sub>

**Watch the 3-minute demo:**

| [![Watch the SyncSpace demo video](docs/screenshots/demo-video-poster.jpg)](docs/final-video-syncspace.mp4) | ![SyncSpace editor: the shared Project notes document, saved and synced while signed in as Alice, owner](docs/screenshots/editor.png) |
| --- | --- |
| **▶ Demo video (3 min) — click to play** | **Editor screenshot** |

![SyncSpace demo video — live collaboration, offline editing and permission recovery](docs/final-video-syncspace.mp4)

**Proof, not promises:** 57/57 automated tests pass · 100% Yjs state match at 50 simultaneous clients (local load probe, ~1.35 s avg sync) · 0 viewer permission bypasses in live-WebSocket tests. Details: [Metrics & KPIs](docs/METRICS.md) · [test results](#test-results-and-load-probe) · [design rationale](docs/DESIGN.md) · [diagrams](docs/DIAGRAMS.md) · [reflection](docs/REFLECTION.md).

**The hard part:** Yjs merges concurrent edits, but it cannot decide who is allowed to edit. SyncSpace enforces permissions on the server and preserves a private copy of offline edits that a later demotion makes unacceptable — see [offline edits after a permission change](#a-hard-problem-offline-edits-after-a-permission-change).

## What you can try

- **Try the three demo roles:** sign in as Alice (owner), Bo (editor), or Sam (viewer) and compare what each role can do in the shared room.
- Open **Try two-editor demo** to edit in a side-by-side pair. The second pane is a local Yjs mirror, not a separate user session.
- Open the shared room in another browser tab to test live collaboration through the server.
- Use the Sync Lab to disconnect and reconnect, add artificial delay, and inspect browser connectivity and local persistence.
- Test offline editing and reconnection, including permission-recovery behavior.
- Create a named branch, edit it as its own live Yjs document, compare it with main paragraph by paragraph, and merge only the sections you select. Conflicts are flagged when both documents changed the same paragraph.
- Follow a server-written activity feed of branch creation, merges, role changes, and member removals.
- Branch merges automatically save a version snapshot on the server, keeping a safety copy of main before the merge.
- Comment on the document, optionally anchored to a paragraph and mentioning members. Commenters can post; viewers can read. Authors (or owners/editors) can resolve or delete a comment.
- Use **Assistant** for a "What did I miss?" summary plus accept/reject editing suggestions.

Use sample text only in this public demo project.

## Screenshots

Responsive on phone (390px) through desktop (1440px) — no horizontal overflow at any tested size.

| Branch compare + merge | Sync Lab (disconnect, delay, reconnect) |
| --- | --- |
| ![Branch compare: changed paragraphs highlighted on main, edited live in the branch](docs/screenshots/branch-compare.png) | ![Sync Lab controls](docs/screenshots/sync-lab.png) |

| Offline demotion recovery (private copy) | Editor on a phone-sized viewport |
| --- | --- |
| ![Branch recovery notice with private-copy download](docs/screenshots/offline-recovery.png) | ![Editor on a phone-sized viewport](docs/screenshots/phone-editor.png) |

## Architecture

```text
web/       Next.js + Tiptap UI, Yjs collaboration, browser persistence
server/    Express API + Hocuspocus WebSocket sync server
Postgres   Users, documents, memberships, and persisted Yjs state
```

<img src="docs/system-architecture.svg" alt="SyncSpace system architecture" width="720">

- **Frontend:** Next.js (TypeScript), Tiptap, Yjs, and `y-indexeddb` for browser-side persistence.
- **Backend:** A standalone Node.js + Express process serves the REST API and Hocuspocus WebSocket endpoint at `/collaboration`. Keeping WebSockets outside serverless routes lets the sync server hold connections open.
- **Persistence and access control:** PostgreSQL stores document state and membership roles. The sync server verifies signed tokens and checks document membership when clients connect; viewers and commenters connect read-only.
- **Permission changes:** The server closes active connections for the document and its branches so clients reconnect and are checked against the updated membership.
- **Branching:** A branch copies the parent document's Yjs state into its own stored sync document and records the parent snapshot and paragraph baseline. Branch editors connect to their own document name and inherit the parent's membership roles.

## A hard problem: offline edits after a permission change

Yjs merges concurrent edits, but it does not decide whether a user is authorized to edit. SyncSpace handles authorization on the server and includes client recovery for local edits that cannot be accepted after access changes: preserve a private copy before clearing stale local state, then reload the server's document. Automated tests cover offline recovery and reload scenarios.

## Documentation

- [Design note](docs/DESIGN.md) — permissions, offline recovery, branching, history, limits, and why each technology was chosen.
- [Metrics & KPIs](docs/METRICS.md) — how success/failure is measured, current baselines (load probe, test counts), and improvement areas ranked by metric.
- [Diagrams](docs/DIAGRAMS.md) — system context, ERD, component/class diagram, and sequence diagrams (live sync, offline recovery, branch merge).
- [Reflection](docs/REFLECTION.md) — what went well, bugs the tests found, decisions revisited, and what would be designed differently.

## Limits and tradeoffs

- This is a demo, not a production-ready document platform.
- The API and WebSocket sync share one backend process, so they cannot scale independently; multi-instance synchronization would need shared coordination/pub-sub.
- Hosting on free tiers may sleep or pause after inactivity. Wake services and test the public link before showing it.
- Demo identities and shared sample content are public; do not use them for private documents.
- Access tokens are kept in `sessionStorage`, so any script running in the page can read them (XSS exposure). That is acceptable for the public demo identities, not for production accounts.
- Branch merge appends the selected branch paragraphs to main and never deletes or overwrites main content. Conflict detection is paragraph-level, based on the text captured when the branch was created; it is not a semantic diff.
- The activity feed reads user-visible audit events written by the server. Editing is grouped server-side into one entry per person per document per five minutes, not logged per keystroke, and events created before the visibility flag was added are not shown. Members can also open the full technical audit trail (`GET /documents/:id/audit`, shown in the Sync Lab).
- Version snapshots are full Yjs state copies kept in Postgres (saved automatically after branch merges); the version History panel is not shown in the current UI.
- Comment anchors store the paragraph text at posting time. They do not follow later edits to that paragraph. Mentions show in-app ("Mentions you") and are also emailed when Resend is configured and the member has an email address; there are no push notifications.
- The assistant uses Gemini when `GEMINI_API_KEY` is configured on the server, otherwise it runs a clearly labelled local analysis (extractive summary plus rule-based suggestions).

## Test results and load probe

### Test results (latest full run)

| Check | Result |
| --- | --- |
| Web unit tests (`web/`, `pnpm test`) | 21/21 pass |
| Server unit + integration tests (`server/`, `pnpm test`) | 36/36 pass |
| Web lint + production build | Pass |
| Server typecheck + production build | Pass |
| Browser e2e: offline branch demotion → private-copy recovery (`web/scripts/branch-demotion-browser-e2e.mjs`) | PASS (real Edge UI, screenshot above) |
| Responsive check 1440/768/390px (`web/scripts/responsive-check.mjs`) | PASS — no horizontal overflow |

Server tests read env from `server/.env` (see Run locally below); there are no hard-coded test secrets or localhost fallbacks in application code.

| Server test run (36/36) | Web test run (21/21) |
| --- | --- |
| ![Server test results: 36 pass, 0 fail](docs/screenshots/test-results-server.png) | ![Web test results: 21 pass, 0 fail](docs/screenshots/test-results-web.png) |

### Load probe (honest numbers)

`web/scripts/load-probe.mts` opens batches of simultaneous clients against the shared demo document, measures time to the synced state, and verifies identical Yjs state vectors. It is read-only. Run it (with the server running) via:

```sh
cd server
API_URL=http://localhost:1234 WS_URL=ws://localhost:1234/collaboration pnpm exec tsx ../web/scripts/load-probe.mts
```

(PowerShell: set `$env:API_URL` and `$env:WS_URL` first, then run the same command without the prefix.)

Measured 14 Dec 2026 on a local Windows machine, server on localhost, Postgres via a remote Supabase pooler (two runs at 50 clients):

| Clients | Sync time min/avg/max (first run) | Second run @50 | States match |
| --- | --- | --- | --- |
| 5 | 351/869/1007 ms | — | yes |
| 10 | 347/689/1045 ms | — | yes |
| 25 | 679/911/1113 ms | — | yes |
| 50 | 983/1350/1696 ms | 965/1272/1649 ms | yes |

This is a local-machine probe, not a production benchmark: hosted free-tier latency will be higher, and scaling beyond one server still needs shared pub/sub.

## Run locally

Requirements: Node.js, pnpm, and a PostgreSQL database.

1. Copy `server/.env.example` to `server/.env` and `web/.env.example` to `web/.env.local`, then fill in every value. Configure the server environment in `server/.env`: `DATABASE_URL`, `JWT_SECRET` (32+ characters), `PORT`, `CORS_ORIGIN`, `APP_URL`, and `EMAIL_FROM` are all required — there are no localhost defaults. Configure the web environment in `web/.env.local`: `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_WS_URL` are required at build time. (No real `.env` values are committed to git — only the empty example templates.)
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

The server README contains additional configuration details for mention emails (Resend) and optional integrations.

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

Server tests cover Yjs text extraction and sentence splitting, the assistant's local analysis rules, rate-limit keys/windows, and access-token verification, plus API and live-WebSocket permission integration tests (viewer edit rejected, owner-only role change and delete, removed member gets 403, full audit endpoint, Postgres persistence round-trip). The integration tests clean up their own fixtures and skip when no database is reachable. See [docs/DESIGN.md](docs/DESIGN.md) for how permissions, offline recovery, branching, and history work — and where the design breaks.
