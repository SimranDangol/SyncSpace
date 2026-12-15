# SyncSpace — Metrics, KPIs, and Improvement Areas

How success is measured, what the current baselines are (measured, not
guessed), what failure looks like, and which metric points at which
improvement. Numbers below come from the repository's own probes and test
suites; anything not yet instrumented is marked as such.

## KPI table

| Area | Metric | How it is measured | Current baseline | Success target | Failure signal |
| --- | --- | --- | --- | --- | --- |
| Sync correctness | % of clients ending with identical Yjs state after concurrent edits + random disconnects | `web/scripts/load-probe.mts` (state-vector comparison across simultaneous clients) | 100% state match at 5/10/25/50 clients (local probe, 14 Dec 2026) | 100% at every tested count | Any state mismatch between clients |
| Sync latency | Time for a client to reach synced state | Load probe min/avg/max per batch | Local: 5 clients 557/869/980 ms (min/avg/max); 50 clients ≈ 983/1350/1696 ms | p95 < 2 s locally at 50 clients | p95 grows super-linearly with clients |
| Offline recovery | % of demoted-offline scenarios where edits are (a) refused by server and (b) preserved as a verified private copy | Automated: `server/tests/branchDemotion.test.ts`, web recovery tests; browser e2e `web/scripts/branch-demotion-browser-e2e.mjs` | 100% in automated + real-browser runs (the run that found the `onSynced` race initially failed this — see REFLECTION.md) | 100%; zero silent data loss | Any refused edit lost without a private copy |
| Permission enforcement | Viewer/removed-member write attempts that reach stored state | API tests (403s), live-WebSocket permission test, audit `api_access_rejected` events | 0 bypasses in tests; viewer sync edits never persisted | 0 bypasses, every attempt logged in `audit_log` | Any viewer-originated item in stored Yjs state |
| Persistence | Document intact after server restart | Postgres state round-trip test; deploy restarts on Render | Round-trip test passes; state lives in Postgres `BYTEA`, not memory | 0 document loss across restarts | Missing/empty document after restart |
| Test health | Automated tests passing; CI green rate | `pnpm test` in `web/` (21) and `server/` (36); GitHub Actions CI on every push/PR | 57/57 pass locally; CI runs the same suites against ephemeral Postgres | 100% pass, CI green on `main` | Red CI on main; skipped integration suites in CI |
| Availability (free tier) | Cold-start latency after idle sleep; `/health` uptime | Render free instance sleeps after inactivity; `/health` returns `status`, `uptimeSeconds`, live `connections`/`documents` counters | Wake ≈ 50 s (Render banner); health checks every 5 s in deploy logs | Health 200 after wake; first-hit latency budget acknowledged in README | Repeated 5xx/health failures; connections counter stuck at 0 while users active |
| Load ceiling | Clients before latency degrades | Load probe batches (5→50) on one process | Sync still correct and ≈1.35 s avg at 50 local clients. True ceiling on free tier is lower/unmeasured | Honest documented number, re-measured on target hardware | Latency cliff or disconnects before documented ceiling |
| Branch merge safety | Main content deleted/overwritten by merges | Merge design + tests: merge only appends selected paragraphs | 0 deletions by construction; conflicts never auto-selected (unit-tested) | 0 data loss; 100% conflicts flagged for human choice | Any merge overwriting/deleting main paragraphs silently |

## Instrumentation that exists today

- **Load probe** (`web/scripts/load-probe.mts`) — sync latency + state-vector equality.
- **Health endpoint** (`GET /health`) — status, uptime, in-memory document/connection counters.
- **Audit log** (`audit_log` table) — every connect, rejection, role change, grouped edit (1/user/doc/5 min), branch/merge/restore event, with actor + timestamp. Powers both the user activity feed and the full Sync Lab audit view.
- **Test suites + CI** — correctness regression gate on every push.
- **Browser e2e** (`branch-demotion-browser-e2e.mjs`) — real-browser recovery assertion + screenshot.

## Not yet instrumented (known gaps → improvement backlog)

| Gap | Why it matters | Improvement |
| --- | --- | --- |
| No production latency histograms (only local probe) | Free-tier/remote latency is the real user experience | Add `/metrics`-style counters: sync-applied latency, auth failures, store duration; log p50/p95 |
| No user-facing analytics (deliberate) | Can't measure retention/activation without invading privacy | Opt-in, aggregate-only counters (documents created, branches merged) with no content logging |
| No alerting on health/version skew | A sleeping free instance looks "down" to first visitors | External uptime pinger + keep-warm schedule; surface "waking up" state in UI |
| No conflict-rate metric | Paragraph-level conflicts may be frequent in real use | Count flagged conflicts per merge in audit log; if high, invest in semantic merge |
| No accessibility/i18n metrics | Responsive tested (390–1440px) but not screen-reader/keyboard audited | Add a11y pass (labels exist on most controls; verify focus order in drawers) |
| Password reset absent (feature, not metric) | Real accounts can lock themselves out | Implement reset flow before promoting email signup over demo login |

## Improvement areas ranked by metric impact

1. **Cold-start latency (availability KPI)** — biggest user-visible pain on free tiers. Mitigations: keep-warm ping every ~10 min, honest "waking up" UI state, or paid hobby instance.
2. **Horizontal scaling (load ceiling KPI)** — single Express process holds API + sockets. Next step is Redis pub/sub between Hocuspocus instances; measurable via probe on 2 instances.
3. **Merge intelligence (conflict-rate KPI)** — positional paragraph diff flags false conflicts after inserts. Next: anchor-based comparison (stable paragraph ids) before semantic diffing.
4. **Auth hardening** — httpOnly cookies + password reset replace `sessionStorage` tokens; measurable by security review checklist, not vanity metrics.
5. **Snapshot storage growth** — full-Yjs-copy versions grow linearly; measure DB size/doc, then delta/compaction strategy if it dominates.
