## Articles pushed from Git go through the calendar (D-199, KAN-45, 2026-12-13)

- `src/lib/editorial/git-import.ts` (new): `enterCalendar` (item, `git_import` draft row, `article_drafted`,
  add_images_to_draft_flow), `afterGitUpdate` (a second push), `notPreparingFromGit` / `preparingFromGitCount`.
- `src/lib/post-files.ts`: a new file enters the calendar; a Git draft pushed again keeps its cover and is checked again;
  the answer carries `calendar`.
- `src/lib/editorial/pipeline.ts`: the images step accepts the `git_import` draft; Git items always take the quality
  step. `draft-images.ts` `itemFor` accepts it too.
- `src/lib/editorial/quality/gate.ts`, `approve.ts`: the gate is required for Git items.
- `src/lib/posts.ts` (`listPosts`, `postCounts`), `src/app/admin/posts/page.tsx`: Git articles being prepared are not
  listed; a note links to the pipeline.
- `src/lib/seo-intel/calendar.ts`, calendar page and pipeline page: source "Pushed from Git".
- Tests: `tests/editorial-git-import.test.ts` (new); `tests/post-files.test.ts` (a pushed post is refused publishing
  before its checks and approval).
- Manual steps: none. After release, the next new article pushed to jithendar.com shows in Editorial calendar →
  Pipeline as "from Git", not in Posts.
