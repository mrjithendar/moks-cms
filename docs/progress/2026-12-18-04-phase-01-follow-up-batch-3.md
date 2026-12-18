## Phase 01 follow-up, batch 3 (D-450, 2026-12-18)

### What changed

- `src/lib/crewai/format.ts` `noReplaySourceText`, used by `src/components/crewai/CrewEditor.tsx`; the crew page's
  "cannot be replayed" note (`src/app/admin/crewai/crews/[crew]/page.tsx`) no longer prints an empty flow list
  (backlog row 31).
- Rows 12, 14 and 25 reviewed and kept, with reasons in D-450; row 33 left to its later phase.
- Batch 2's decision renumbered from D-448 to D-449: D-448 was also claimed by the Editorial sub-items change, which
  failed `scripts/check-doc-ids.mjs` on master.
- Docs: D-450; phase-01-reconciliation.md batch 3 rows and the Duplication and Events tables.
- No migration, setting, route or dependency.

### Commands and results (local, 2026-12-18)

- `npx vitest run tests/crewai-replay-text.test.ts tests/crewai-console.test.ts`: 2 files, 20 tests passed.
- `node scripts/check-doc-ids.mjs`, typecheck and lint: see the PR.

### Open issues

- Owner decisions unchanged: X discovery setting, finder on or off, the agent bound mismatch and crew vs flow time
  limits (D-449).
