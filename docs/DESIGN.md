# SyncSpace design note

How permissions, offline recovery, branching, and history work — and where the
design breaks. This is the short version behind the README's limits section.

## Architecture in one picture

```text
Browser (Next.js + Tiptap + Yjs + y-indexeddb)
   |  HTTPS REST (auth, documents, branches, versions, comments, assistant)
   |  WebSocket /collaboration (Hocuspocus, JWT in handshake)
Express + Hocuspocus server (single Node process, port 1234 in dev)
   |  Prisma
PostgreSQL (users, documents, members, branches, versions, comments,
            audit_log, collaborative_documents Yjs state as BYTEA)
```

The web app and the sync server are separate processes because Hocuspocus must
hold WebSocket connections open. That rules out serverless routes for sync.

## Permissions on long-lived connections

Roles live in Postgres (`document_members`), never in the browser or only in
the JWT. The JWT carries just the user id.

- On WebSocket connect, `onAuthenticate` verifies the JWT, looks up the
  member's role for that exact document (branches inherit the parent
  document's roles), and marks `VIEWER`/`COMMENTER` connections **read-only**
  via Hocuspocus `connectionConfig.readOnly`.
- Because a connection can outlive a role change, every membership change
  **closes all connections for the document and its branches**. Clients
  reconnect and are re-checked. This is the simple option from the project
  guide (section 15B): everyone briefly reconnects instead of tracking
  per-user connection maps.
- REST routes re-check the role per request with `requireRole`. Viewers and
  commenters can read comments; only owners/editors/commenters can post.
- **Rate limiting:** auth routes are limited per IP (10/15 min). Document APIs
  are limited per authenticated user (120/min, IP fallback). Failed sync
  authentications are counted per user/document (20/min) and then rejected
  with 429 before any further checking.

## Offline edits after a permission change (the hard case)

Yjs merges edits but does not decide authorization. If a user is demoted to
viewer while offline and keeps typing:

1. On reconnect the server marks the connection read-only (or refuses it), so
   the edits never reach the shared document.
2. The client detects the refused/read-only reconnect, **exports the local
   text and saves a private copy** (IndexedDB), and only *then* clears the
   shared local document and reloads the server version. Clearing before the
   copy is confirmed would lose the user's work.
3. The user sees a notice and can download the private copy as a text file.

Automated client tests cover this recovery, including surviving a reload
mid-recovery and a second refused reconnect in a row. The server side is
covered by supertest API integration tests and a live WebSocket permission
test (`server/tests/api.test.ts`, `server/tests/syncPermissions.test.ts`):
viewer save attempts on protected routes return 403, a viewer's sync edit
never reaches the stored document, and a non-member cannot connect. These
tests run against a configured database, clean up their own fixtures, and
skip when no database is reachable. Recovery is per document (including
branch documents, which follow the same save-copy-then-clear order in the
branch editor — covered by `server/tests/branchDemotion.test.ts`, which
simulates disconnect → offline typing → reload → demotion → read-only
reconnect against the live sync server, and by
`web/scripts/branch-demotion-browser-e2e.mjs`, which drives the same flow
through the real rendered UI in Edge/Chrome), and a role restored before reconnect simply syncs the
local edits normally — the pending-offline marker is cleared on sync.

## Branching

A branch is a copy, not a fork of history:

- Creating a branch copies the parent's live Yjs state into its own
  `collaborative_documents` row (`<doc>:branch:<uuid>`) plus a
  `document_branches` row holding the snapshot and the baseline paragraph
  texts at creation time. Branch editors connect to their own document name
  and inherit the parent's membership roles.
- Compare is **positional paragraph comparison** against that baseline:
  unchanged / branch-changed / already-in-main / conflict (both sides changed
  the same paragraph). It is deliberately simple; it is not a semantic diff.
- Merge **appends** the selected branch paragraphs to main. It never deletes
  or overwrites main content, and after appending it records a version
  snapshot and an activity/audit event.

## Versions, sentence history, replay

- A version is a full Yjs state snapshot in `document_versions` with
  author, reason (manual / branch_merge / before_restore / restored), time.
- Restore first captures the current state as a safety version, then replaces
  the live fragment with fresh CRDT items cloned from the snapshot inside one
  transaction, so every connected client converges. History only grows.
- **Sentence history** matches each current sentence to the earliest saved
  version containing it. It does not track unsaved live typing.
- **Replay** steps through those same snapshots oldest → newest. It is
  snapshot replay, not per-keystroke time travel.

## Activity vs audit

One `audit_log` table powers both: every event is recorded server-side with
timestamp, actor, and document. Events flagged `visible` with a short
description (no document text) appear in the user-facing activity feed;
connect/reject events stay technical-only there. Members can read the full
trail via `GET /documents/:id/audit` (shown in a collapsible Sync Lab
panel). Editing events are written by the sync server's `onChange` hook,
grouped to one entry per person per document per five minutes. Role
changes use `PATCH /documents/:id/members/:userId` (owner-only); adding a
new member uses `PUT /documents/:id/members`.

## Assistant and mention emails

- The assistant endpoint reads the live document text. With `GEMINI_API_KEY`
  configured it calls Gemini and returns a summary plus suggestions;
  otherwise it returns a clearly labelled local analysis (extractive summary
  plus rule-based suggestions). Accepting a suggestion appends it to the
  document; rejecting discards it locally.
- Comment mentions are stored as member user ids (validated server-side).
  Mentioned members see an in-app badge, and receive an email through Resend
  when Resend is configured and they have an email address. Demo
  users (Alice/Bo/Sam) have no email, so for them the in-app badge is the
  notification.

## Where the design breaks

- **One sync process.** API and WebSockets share a Node process and in-memory
  Hocuspocus state. Scaling to multiple instances needs shared pub/sub
  between servers (e.g. Redis) — not built.
- **Positional diff.** Inserting a paragraph mid-document shifts indices and
  can flag later paragraphs as changed/conflicting. Text moved between
  paragraphs is not tracked.
- **Comment anchors are snapshots.** An anchor stores the paragraph text at
  posting time; later edits do not move it.
- **History is snapshot-based.** Sentence history and replay only know about
  saved versions, not every keystroke (WYSIWYG-per-keystroke attribution
  would need a different storage model).
- **Free tiers sleep.** Render free instances sleep after idle minutes and
  Supabase free projects pause after a week. Wake the app before demos.
- **Demo-grade identity.** Accounts are active immediately after signup
  (no email verification), but there is no password reset or
  account-management UI yet, and demo identities share one public room —
  sample text only.
