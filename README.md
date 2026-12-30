# SyncSpace

SyncSpace is a collaborative document app for teams that need to keep working when a connection drops. It combines live editing, offline persistence, document sharing, branches, comments, and document roles in one workspace.

It is built with Next.js and TypeScript on the front end, and Express, Hocuspocus, PostgreSQL, and Prisma on the backend.

[![CI](https://github.com/SimranDangol/SyncSpace/actions/workflows/ci.yml/badge.svg)](https://github.com/SimranDangol/SyncSpace/actions/workflows/ci.yml)

> **Clients reached identical state with up to 50 concurrent users in a local test** (~1.35 s average sync latency at 50 clients, 0 permission bypasses, and 100% offline-demotion recovery in a local test).

## Try it

- **Live app:** [sync-space-sigma-pink.vercel.app](https://sync-space-sigma-pink.vercel.app/)
- **API health:** [syncspace-api-asww.onrender.com/health](https://syncspace-api-asww.onrender.com/health)
- **Demo video:** [Watch on Google Drive](https://drive.google.com/file/d/1RqXw5UVbl54vIa5Lwijl5KeZNnjbqsKQ/view?usp=sharing)

The hosted backend may take around 50 seconds to wake from Render's free-tier idle state.

## Product screenshots

These are captures from the working app's final local browser checks:

<p align="center">
  <img src="docs/screenshots/final-checks/live-presence-cursors.png" alt="Two users editing the same document with live cursors" width="48%">
  <img src="docs/screenshots/final-checks/role-change.png" alt="Workspace showing member roles and document activity" width="48%">
</p>
<p align="center">
  <img src="docs/screenshots/final-checks/version-save-restore.png" alt="Versions panel with a saved snapshot and restore controls" width="48%">
  <img src="docs/screenshots/final-checks/commenter-flow.png" alt="Commenter view with the comments panel open" width="48%">
</p>

## What you can do

- Create and open documents.
- Edit with another person in real time.
- Keep typing offline and sync changes when the connection returns.
- Invite collaborators and choose their document role.
- Work in a branch, compare changes, and merge selected paragraphs.
- Leave comments and use the document assistant's summary or improvement analysis.
- Review document activity and save or restore version snapshots from the Versions panel.
- Try the `/demo` route, which redirects to the main app.

## How the main pieces fit together

```text
web/       Next.js UI, Tiptap, Yjs, y-indexeddb (Vercel)
server/    Express REST API and Hocuspocus WebSocket server (Render)
Postgres   Accounts, documents, memberships, branches, versions, and activity
```

The browser stores CRDT updates locally for offline use. Yjs resolves concurrent changes, and Hocuspocus carries live updates over the WebSocket connection.

The REST API and WebSocket server are deployed together because role changes and connection invalidation need to be coordinated for the document session.

## Roles: frontend and backend

SyncSpace uses `OWNER`, `EDITOR`, `COMMENTER`, and `VIEWER`.

The role is **assigned and checked by the server**. A browser cannot make itself an editor or owner by changing frontend state:

- REST endpoints call the server authorization layer before document or member actions.
- Hocuspocus looks up the user's PostgreSQL membership during WebSocket authentication.
- `VIEWER` and `COMMENTER` connections are marked read-only.
- Role changes or removals close affected active connections so clients re-authenticate against the updated role.

The frontend role is a **display and usability layer**, not an authorization boundary. It decides which buttons and controls to show, and mirrors the role returned by the server. This includes hiding edit controls and showing a read-only message for lower roles. The backend remains the final authority even if someone bypasses or modifies the UI.

## Challenges and tradeoffs

### Keeping offline and server authorization in sync

Offline edits can continue while a member is demoted or removed. Reconnecting must not silently allow stale local edits. SyncSpace therefore re-authenticates before clearing offline markers and protects refused edits with a separate private recovery copy.

### Merging document branches

Branches copy document state, but merging is not a full text-engineering merge. SyncSpace compares paragraphs and asks for attention when both sides changed the same paragraph. This is useful for document review, but it is intentionally not presented as AST or semantic merging.

### Hosting long-lived connections

Vercel serverless routes are not a good fit for persistent Hocuspocus connections, so the REST API and WebSocket server run together on Render. A larger deployment could require shared pub/sub and connection coordination across multiple backend instances.

### Free-tier hosting

The Render backend may sleep and the Supabase project may pause when inactive. Cold starts can add noticeable delay.

### Token storage

The demo stores access tokens in `sessionStorage` for simpler cross-origin REST and WebSocket authentication. A production deployment would use a more hardened refresh-token/cookie strategy.

## Next improvements

These are proposed follow-ups, not features currently included in the app:

1. **Harden authentication for production.** Replace demo token storage with secure, short-lived sessions and a hardened refresh-token/cookie strategy.
2. **Improve operational reliability.** Use an always-on backend, add monitoring and database backups, and test recovery from service or database outages.
3. **Prepare real-time sync to scale.** Add shared pub/sub and distributed connection coordination before running multiple backend instances.
4. **Expand accessibility and mobile testing.** Check keyboard and screen-reader workflows, and exercise the editor and workspace—not only the landing page—on mobile and tablet sizes.

## Architecture

<img src="docs/system-architecture.svg" alt="SyncSpace system architecture" width="720">

For implementation details, see [Design](docs/DESIGN.md), [Diagrams](docs/DIAGRAMS.md), [Metrics](docs/METRICS.md), and [Reflection](docs/REFLECTION.md).

## Verification

Verified locally on 23 Dec 2026:

- Web unit tests: **21/21 passed**.
- Server tests: **36/36 passed**, including API integration, sync permissions, and offline-demotion integration coverage.
- Load probe (local test): **100% identical Yjs state** across 5, 10, 25, and 50 concurrent users (`~1.35 s` avg sync latency at 50 clients).
- CI (`browser-e2e` job): runs responsive smoke (`browser:smoke`) and two-user collaboration / roles / comments / version restore / delete (`browser:final`) in headless Chromium against ephemeral Postgres. (`browser:demotion` runs locally with a freshly restarted API.)
- Web lint: passed.
- Web TypeScript check: passed.
- Production web build: passed.
- Server Prisma generation/typecheck: passed.
- Responsive landing/auth smoke check: passed at 320×700, 390×844, 768×1024, 1024×768, and 1440×900.
- Browser smoke observations included signup/login, owner/editor/viewer roles, document creation and editing, comments, assistant analysis, Sync Lab disconnect/reconnect, branches/conflicts/merge, and version-history loading.

Final local browser checks, 23 Dec 2026:

| Flow | Result | Screenshot |
| --- | --- | --- |
| Two isolated users: presence, shared cursors, and edits in both directions | Passed | [Live collaboration](docs/screenshots/final-checks/live-presence-cursors.png) |
| Owner changes a member's role and verifies the server state | Passed | [Role change](docs/screenshots/final-checks/role-change.png) |
| Owner removes a member through the confirmation flow | Passed | [Remove member](docs/screenshots/final-checks/remove-member.png) |
| COMMENTER stays read-only and can post a comment | Passed | [Commenter flow](docs/screenshots/final-checks/commenter-flow.png) |
| Save a version, edit, then restore the saved content | Passed | [Version save and restore](docs/screenshots/final-checks/version-save-restore.png) |
| Owner deletes a document through the confirmation flow | Passed | [Delete document](docs/screenshots/final-checks/delete-document.png) |
| Edit a branch offline, demote the editor, reconnect, and recover the refused draft privately | Passed | [Offline demotion recovery](docs/screenshots/final-checks/offline-demotion.png) |

The offline-demotion run used a freshly restarted local API to avoid auth-rate-limit interference. The E2E confirmed the private-copy download contained the refused draft and that the shared editor reloaded without it.

Run the project checks from the relevant folders:

```sh
cd web
pnpm test
pnpm lint
pnpm browser:smoke
pnpm browser:responsive

cd ../server
pnpm test
pnpm typecheck
```

## Run locally

Requirements: Node.js 22+, pnpm, and PostgreSQL.

1. Copy `server/.env.example` to `server/.env` and `web/.env.example` to `web/.env.local`.
2. Fill in the database, JWT, CORS, API URL, and WebSocket URL settings.
3. Start the backend:

   ```sh
   cd server
   pnpm install
   pnpm db:migrate:deploy
   pnpm dev
   ```

4. Start the frontend:

   ```sh
   cd web
   pnpm install
   pnpm dev
   ```

5. Open `http://localhost:3000` and create an account.
