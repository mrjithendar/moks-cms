## Phase 13 review: a tested correction waits for an open draft (D-438, 2026-12-17)

- Reviewed Phase 13 (D-356) on master against the spec: dependency inventory, eight statuses, Lab re-check, review
  path, no silent overwrite, human edits kept, reader verification line, and the later changes to the same code
  (KAN-163 decisions, D-349 reverify, KAN-162 emergency control, D-363 article index).
- Fixed in `src/lib/editorial/maintenance.ts`: a correction no longer fills another flow's draft that is still being
  generated, and a correction that passed while another draft was open is submitted by a later scan instead of staying
  stuck at Correction proposed. Needs attention wording for that case.
- Test: `tests/editorial-maintenance.test.ts` (new case fails on master, passes now). Ran the maintenance, reverify,
  publishing governance and draft test files (84 passed), `tsc --noEmit` and eslint on the changed files.
- Noted, not changed: the daily scan and Check now do not look at the editorial emergency control. In CrewAI mode the
  agent already refuses the scan's flow under Drain and Stop; Check now and the legacy worker can still queue a lab
  check and put a correction in the review queue (never publish).
