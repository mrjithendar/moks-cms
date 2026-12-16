## D-371 Every draft sent as a file counts as a Git article, also when the file has not changed (owner's request, 2026-12-16)

- **Why.** The owner asked that drafts pushed through the API count as Git: they come from jithendar.com's content
  workflow. That workflow sends articles only through `PUT /api/v1/posts/by-path/<collection>/<slug>.mdx`
  (`scripts/push-content.py`), and every path of that endpoint already gives a draft source `git` (D-199 new file,
  D-366 changed file, D-369 create mode) except one: a file that matches its draft exactly (`unchanged`) wrote nothing
  and added nothing, so a draft with no calendar item stayed out of Source = GitHub.
- **What changed.** An `unchanged` push of a draft or post in review that belongs to no live calendar item now parks it
  as a Git article (`parkGitItem`, reason `unchanged_push`): source `git`, no date, nothing spent, the post not written.
  A draft that has any calendar item (a crew draft, or a Git item already) keeps it.
- **Other API callers are not marked git.** Only the by-path endpoint (and `scripts/push-post.ts`, which calls the same
  `pushPostFile`) sets source `git`, and both take the article as its MDX file from a repository. `POST /api/v1/posts`
  (JSON), the MCP tools and the admin never call it, so they keep their own sources; no marker from the workflow is
  needed.
- **Rollback.** Revert the pull request. Items it parked can be removed with the statements of
  `src/db/rollback/0108_git_drafts_in_calendar.down.sql`, with `unchanged_push` in place of `migration_0108`.
