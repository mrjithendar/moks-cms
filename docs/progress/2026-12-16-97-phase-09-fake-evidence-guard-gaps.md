## Phase 09 fix: the fake-evidence guard catches plain and "stylized" requests (D-348, 2026-12-16)

- **Why.** The Phase 15 review found two ways past the guard (`src/lib/media-gen/evidence.ts`). Plain requests such
  as "A terminal showing kubectl get pods", "Bash prompt printing error logs" and "A monitor displaying p99 latency
  spikes" matched none of its phrases. The words "stylized", "abstract", "symbolic", "motif" or "metaphor" anywhere
  near a match let any request through.
- **What changed.** A request is now also refused when a surface (terminal, shell or prompt, console, IDE or editor
  window, monitor, screen, laptop, dashboard, Grafana and the like) sits within 60 characters of real output (a tool
  or command, logs, errors, stack traces, metrics, p50 to p999, CPU, memory, latency, graphs, alerts, results, or a
  figure such as 250 ms or 95%). A style word allows a request only when it names no output at all and asks for no
  screenshot, so "a stylized terminal icon" and "an abstract dashboard motif" still pass. Genuine evidence is
  unaffected: it comes from the Lab's captures, which never go through this check.
- **Files.** `src/lib/media-gen/evidence.ts`, `tests/content-aware-visuals.test.ts` (three new tests),
  `tests/editorial-research-drafting.test.ts` (a plain and a "stylized" request refused by `createJob`).
- **Checks.** The two new bypass tests fail on the old guard (2 failed, 13 passed) and pass with the change (15 of
  15). Typecheck and eslint on the changed files pass. Full suite: 287 files, 3354 passed, 1 skipped, 0 failed.
- **Not changed.** The site's own article-image prompts still skip the check (they carry the "no screenshots,
  terminal windows, logs, dashboards or charts" clause); the guard reads English only. No migration.
