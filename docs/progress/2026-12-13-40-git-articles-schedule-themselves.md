## Git articles schedule themselves, no crew drafts (D-223, 2026-12-13)

- `src/lib/editorial/pipeline.ts`: Git items skip Ready for review; `actOnGit` schedules regardless of policy.
- `src/lib/editorial/eligibility.ts`, `publication.ts`: no approval requirement for source git.
- `src/lib/editorial/git-import.ts`: no `schedule_origin = 'person'`; migration `0091_git_items_auto_schedule.sql`.
- `src/lib/seo-agent/orchestrate.ts`: crew drafting refused for Git items; Calendar/Topics hide the buttons.
- Tests: `tests/article-quality.test.ts` (D-223), `tests/editorial-git-import.test.ts`.
