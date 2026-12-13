## Content export: one clock reading for finished and expiry times (2026-12-04)

- **Why.** CI run 47294051153 (PR #301) failed `test (1/4)` on `tests/content-export.test.ts` ("is built into the
  bucket … deleted after a day"): `expiresAt − finishedAt` was 86 399 999 ms, not one day. The completion step took
  `expiresAt` from its own `new Date()`, and `finish()` read the clock again for `finishedAt`; when the millisecond
  ticked between the two, the archive's kept day came out 1 ms short. A flake, not a regression from #301 (the rerun
  on the same commit passed).
- **What changed.** `buildArchive()` passes its one reading as `finishedAt`; `finish()` uses a given `finishedAt` and
  reads the clock only when none is passed (cancelled and failed exports, unchanged).
- **Files.** `src/lib/content-export/jobs.ts`.
- **Commands (local).** `vitest run tests/content-export.test.ts`: 12 passed, the failing test 5 more times in a row:
  passed; `eslint` on the changed file: clean; `tsc --noEmit`: pass. `next build` not run (worktree with symlinked
  node_modules; CI builds it).
