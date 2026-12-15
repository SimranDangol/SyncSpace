# SyncSpace — Reflection

What I built, what surprised me, what the failures taught me, and what I
would design differently next time — including *how* each conclusion was
reached (usually by a failing test, not by opinion).

## What went well

- **The centrepiece idea worked literally as designed.** Disconnect → keep
  typing → reconnect → merge is visible to any visitor in the Sync Lab, and
  the demotion/private-copy flow survived a real-browser end-to-end run.
- **Server-side permission model held up.** Roles are looked up in Postgres
  on every REST request and every WebSocket connect; the JWT only carries
  identity. Viewer edits provably never reach stored state (live-WebSocket
  test), and demoted-while-offline edits are refused but preserved.
- **Tests escalated in value as they got closer to reality.** Unit tests →
  supertest API tests → live-WebSocket permission tests → simulated reload
  integration → real browser click-through. Each layer caught bugs the
  previous one couldn't (below).

## Surprises and bugs the tests found (and what I concluded)

1. **The `onSynced` race (found only by the browser e2e).** On reconnect,
   the provider emitted `synced` *before* the fresh authentication, while
   our code still held the previous connection's writable scope — so the
   offline marker was cleared and recovery never triggered. Unit tests
   passed because they simulated the intended order, not the real one.
   *Conclusion:* never clear safety markers on optimistic client events;
   clear only on a fresh server-verified writable authentication
   (applied to both branch and main editors). Testing lesson: the glue
   between components is exactly where simulations lie to you.
2. **Socket status lags reality.** Typing immediately after going offline
   can happen while the WebSocket still reports "connected" (TCP partition
   detection takes seconds). *Conclusion:* use the fastest available signal
   (`navigator.onLine`, which flips instantly) in addition to socket state
   when deciding "is this edit unsynced?".
3. **Prisma `$connect()` is lazy.** My CI database probe reported
   "reachable" with no database at all, so integration suites ran instead
   of skipping and failed confusingly. *Conclusion:* probe with a real
   `SELECT 1`; never trust a lazy connect as a health check (the same class
   of bug as health endpoints that only check the process is alive).
4. **Fresh-database seeding order.** API tests passed locally for weeks
   because a long-running dev server had seeded demo users; on CI's empty
   database the demo-login failed. *Conclusion:* every test suite must seed
   its own fixtures (now the API suite calls `initializeDatabase()` in a
   `before` hook) — shared-environment state is invisible coupling.
5. **Cross-package test imports are deployment-shaped.** The branch
   demotion test imports the web app's recovery module; locally both
   `node_modules` exist, in the server-only CI job they didn't
   (`MODULE_NOT_FOUND` before skip logic could run). *Conclusion:* lazy-load
   optional collaborators inside the test after the skip check, and install
   web deps in the server CI job.
6. **Free-tier constraints are architecture.** Render's read-only `/usr/bin`
   broke `corepack enable` (`EROFS`); the fix was `npx pnpm` for build-only
   and plain `node` to start. Similarly, sync *cannot* live in a Next.js
   serverless route, which is why the backend is a long-lived Express
   process. *Conclusion:* hosting constraints belong in the design doc, not
   in surprised-commit messages.
7. **Rate limiters bite test automation.** Repeated browser e2e runs
   exhausted the 10/15-min auth limit and looked like an app bug. *Conclusion:*
   test harnesses should budget login calls and say so in their output.

## Decisions I would revisit

| Decision made | Why at the time | What I would do now |
| --- | --- | --- |
| Tokens in `sessionStorage` | Cross-site cookies (Vercel↔Render) need `SameSite=None; Secure` + CORS credentials; third-party cookie blocking made Bearer simpler for a demo | Keep Bearer for the demo, but design the auth module so httpOnly cookies can drop in; document the XSS trade-off (already in README limits) |
| Single Express process for API + sync | One free deploy, in-process `closeConnections` on role change, no service-to-service auth | Keep for v1, but introduce the pub/sub seam (Redis) at the Hocuspocus layer before splitting processes — measurement (load probe at 2 instances) should decide when |
| Append-only branch merge, positional diff | Simplest safe merge: never delete/overwrite main; compare by index against the creation baseline | Stable paragraph IDs (CRDT-level anchors) so inserts don't shift indices and false conflicts disappear; then consider true three-way merge |
| Snapshot-based versions/sentence history | Full Yjs snapshots are simple, restore converges via CRDT replacement | Op-log/event-sourced history if per-keystroke attribution is ever required; snapshots don't scale to large docs |
| Demo users with fixed IDs + public demo-login | Strangers must try the app without signing up (guide requirement) | Keep for public demo, but gate seeding/login behind environment for any non-demo deployment; never reuse demo credentials with real data |
| Google OAuth + email verification built, then removed | Scope creep early: auth should have been minimal (demo + email/password) | Cut earlier. Both were fully working, but they added cookie-state, email-delivery and DB-token surface for a demo whose centrepiece is offline sync. Lesson: sequence features by the demo script, not by completeness |
| History/Sentence panels built, then hidden in UI | Built as Phase-4 extras; user testing showed they distracted from the core story and couldn't be explained quickly | Hide until they can be explained in one sentence each — guide rule: don't claim features you can't explain. Backend kept, panels can return in minutes |
| Strict env (no localhost defaults) introduced late | Defaults are convenient locally and dangerous silently in production (wrong API URL, baked-in sender) | Strict-from-day-one: required keys fail fast with a named error; `NEXT_PUBLIC_*` validated in one module (`web/app/env.ts`) |

## What I would do from day one next time

1. **Write the browser e2e first** for the scariest flow (demotion recovery).
   It found in one run what three layers of Node tests missed.
2. **Instrument metrics before features** (see `METRICS.md`): sync latency
   histogram, auth failure counts, store duration — decisions like
   "positional diff is fine" should be re-checked against a conflict-rate
   counter, not vibes.
3. **Ephemeral CI database from the start** (Postgres service + migrate
   deploy), so "works on my seeded dev DB" can never masquerade as "works".
4. **Responsive-first CSS.** Desktop-first CSS plus patches produced the
   clipped compare heading; designing the drawer/compare grids mobile-first
   would have avoided the retrofit.
5. **Threat-model the demo.** Public demo logins + seeded owner are a
   deliberate, documented trade-off for sample-text-only data — write that
   threat model down before launch, not after questions.

## Future roadmap (driven by METRICS.md)

1. Keep-warm/health UX for free-tier cold starts (availability KPI).
2. Redis pub/sub + load probe at 2 instances (scaling KPI).
3. Stable paragraph anchors → fewer false conflicts (conflict-rate KPI).
4. httpOnly cookie auth + password reset (security checklist KPI).
5. Sentence attribution from op history, if snapshot replay stops being enough.
