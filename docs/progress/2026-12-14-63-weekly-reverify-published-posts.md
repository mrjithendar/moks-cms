## Weekly lab re-verification of published posts (D-291, KAN-131, 2026-12-14)

- `src/db/migrations/0094_post_reverify.sql` (+ rollback): table `seo_post_reverify`; built-in schedule
  `reverify-published-posts` (`17 * * * *`, Etc/UTC) for `reverify_published_flow`.
- `src/lib/editorial/reverify.ts`: `reverifyCommands`, `pickNext` (a week split over the posts with commands), the
  callbacks `reverifyNextCallback` / `reverifyReportCallback` (routes `/editorial/reverify/next|report` in
  `internal-server.ts`), `requestReverify`, `reverifyForPost`, `brokenLivePosts`.
- `src/lib/editorial/git-import.ts`: the Git lab report keeps `evidence` as `document.lab_evidence`.
- UI: `src/app/admin/posts/[id]/ReverifyPanel.tsx` (Lab re-verification + Re-verify, published posts, admins),
  `src/app/api/admin/posts/[id]/reverify/route.ts`, Needs attention row `reverify` (`NeedsAttention.tsx`, Calendar
  page). User guide: Editorial automation.
- `src/lib/crewai/flows.ts`, `src/lib/seo-agent/client.ts`: the flow's label, schedulable list, `FlowName`.
- seo-agent: `app/flows/reverify.py` (flow, `classify`), SPECS/CRON_FLOWS/FLOW_INFO, workflow definition
  (`max_concurrent=1`, no credentials), `webapp.py` `reverify_next` / `reverify_report`, `draft_images.py` sends the
  Git lab recordings, `lab_verify.py` takes a caller's `purpose`.
- Tests: `tests/editorial-reverify.test.ts`, `tests/editorial-git-import.test.ts`;
  `seo-agent/tests/test_reverify_flow.py`, `test_contract.py`, `test_tools_api.py`, `test_console.py`.
- Commands: vitest on the related files (editorial-reverify, editorial-git-import, calendar-overview, user-guide,
  crewai-console, seo-v2-drafts): pass; `tsc --noEmit`: pass; eslint on changed files: no errors. pytest on the
  related agent files: pass; ruff, mypy: pass. Full suites: CI.
- Open: with KAN-126's shared session, dependent blocks should be re-run as one session (D-291 "Not in this change").
