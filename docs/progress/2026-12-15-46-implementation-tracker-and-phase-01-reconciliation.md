## Implementation tracker and Phase 01 reconciliation (Phase 02 follow-up, 2026-12-15)

- `docs/engineering/implementation-progress.md`: one section per phase (01 to 15) with the owner's fields and status
  words, each status backed by PR numbers, merge commits, CI and release runs. Phases 01, 02 and 04 filled from
  #570, #574, #575, #577, #578 and #579; the others record their state on 2026-12-15. Includes the LiteLLM budget
  record read with `get_llm_usage` (read only: $84.51 of $100, no reset period, no spend alert applied).
- `docs/engineering/phase-01-reconciliation.md`: every Phase 01 finding (G-*) against the PRs since #571: fixed,
  partly fixed, verified open (code re-read), open or owner decision, with its owner phase; and the eight backlog
  rows Phase 02 owns.
- Documentation only. Checks: `npm run docs:check`.
