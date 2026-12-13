# SyncSpace: collaborative documents that survive disconnection

SyncSpace is a collaborative document editor that keeps working when the network breaks, built with Next.js, Express, Yjs, and Hocuspocus.

> **Status:** Currently in Phase 1 active development (local `web/` frontend scaffolded; `server/` Express + Hocuspocus backend up next). Live demo and 90-second walkthrough video links will be added once Phase 1 is deployed.

## System Architecture

<p align="center">
  <img src="./docs/system-architecture.svg" alt="SyncSpace System Architecture" width="460" />
</p>

### How it works
- **Frontend (`web/`, Vercel):** Next.js (TypeScript) with Tiptap, Yjs (CRDT), `y-indexeddb` (local browser persistence across reloads), and `HocuspocusProvider`. Next.js serves only the UI—no Next.js API route handlers.
- **Unified Backend (`server/`, Render):** A single always-on Node.js + Express process that handles authentication (`POST /auth/demo-login` with signed JWTs), REST endpoints (`/documents`, `/members`, `/audit`), and live WebSocket synchronization (`WS /collaboration`) via Hocuspocus.
  - Keeping the API and Hocuspocus in one Express process gives one deploy, one set of secrets, and allows role changes to close active document connections with a plain in-process function call.
- **Database (Supabase PostgreSQL via `pg`):** Stores `users`, `documents` (with each document's Yjs binary state in a `bytea` column), `members` (document roles), and `audit_log`.

## Repository Layout

```text
SyncSpace/
  web/      Next.js frontend (Vercel)
  server/   Express + Hocuspocus backend (Render)
  docs/     Architecture diagrams
```

## Planned Design Tradeoffs & Limits
- **Single backend process:** Heavy REST requests and live WebSocket sync share one Render free-tier instance and cannot scale independently yet (planned modular split if needed later).
- **Free-tier hosting:** Render's free web service spins down after 15 minutes of inactivity, and Supabase's free project pauses after 7 days of inactivity.
- **Demo auth tokens:** Bearer JWTs stored in browser storage keep cross-origin setup simple for a public demo, though production systems would use stricter token isolation.
