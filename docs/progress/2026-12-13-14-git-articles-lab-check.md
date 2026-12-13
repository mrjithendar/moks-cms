## Articles pushed from Git run their marked commands in the lab (D-201, KAN-45, 2026-12-13)

- `seo-agent/app/flows/draft_images.py`: start step `lab` (LabVerification) before `plan`; `seo-agent/app/webapp.py`:
  `git_lab_source`, `git_lab_report`.
- `src/lib/editorial/git-import.ts`: `document.lab` on the `git_import` row (`thread_id = id`),
  `gitLabSourceCallback`, `gitLabReportCallback`, `gitLabWait`; `afterGitUpdate` resets the check and starts the
  images flow again. `src/lib/seo-agent/internal-server.ts`: the two routes.
- `src/lib/editorial/pipeline.ts` (`checkDraftImages` waits for the check; `agent_errors`), `eligibility.ts`,
  `quality/facts.ts`, `draft-flags.ts`, `seo-intel/calendar-schedule.ts`, `seo-intel/handoff.ts`: flags of a
  `git_import` draft count. `src/lib/seo-agent/callbacks.ts`: `storeDraftMedia` accepts the `git_import` row.
- User guide: the editorial pipeline guide says what happens to a pushed article.
- Tests: `tests/editorial-git-import.test.ts` (7 new), `seo-agent/tests/test_research_drafting.py` (2 new),
  `test_contract.py`, `conftest.py`.
- Manual steps: none. After release, a new article pushed with a marked command shows a `lab` step in its
  add_images_to_draft_flow run.
