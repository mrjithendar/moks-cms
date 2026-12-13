## Posts pushed as MDX files through the API (2026-11-16, owner request, phase 2 of 3)

Second part of the request in the next entry. A site's CI could send a post only with `npm run push-post`, which
needs a checkout of this repository, Node and a YAML parser: the site repository has none of them since the split on
2026-11-16. The API now takes the file itself.

- **`PUT /api/v1/posts/by-path/<collection>/<slug>[.mdx]`** (scope `posts:draft` or `posts:write`): the body is the
  MDX file. The server parses the frontmatter and validates it with the editor's checks (`src/lib/post-files.ts`).
  A new slug becomes a **draft**; a draft or a post in review is updated; a published, scheduled, archived or trashed
  post is skipped. `?mode=create` never changes an existing post. `?live=1` with a `posts:write` key updates the
  content of a live post (never its status or date), as `push-post --update-live` does. Owner decision: CI pushes
  drafts only, so it holds a `posts:draft` key and does not use `live`.
- **Idempotent:** a post that already holds what the file says answers `unchanged` and nothing is written (no new
  revision). The comparison ignores jsonb key order and compares `updatedAt` as an instant.
- An author's key is kept to the author's own posts (`409` for a slug another author holds).
- `scripts/push-post.ts`: the hint for an image that is not on the site now names the images API.
- The "one push command" of the plan is a small script in the **site** repository (phase 3), because that is where
  it runs: it needs only an HTTP client. Nothing changes in how `push-post` works.
- Files: `src/lib/post-files.ts` (new), `src/app/api/v1/posts/by-path/[collection]/[slug]/route.ts` (new),
  `scripts/push-post.ts`, `src/app/admin/api-keys/page.tsx`, user guide (`src/lib/user-guide.ts`), `docs/EDITOR.md`.
- Tests: `tests/post-files.test.ts` (create, update, unchanged, create-only, live posts, trash, invalid files, keys
  and ownership, the comparison).
- No new dependency. No migration.
- Commands: **not run locally** (no `node_modules`, no package installs); `lint`, `typecheck`, `test` and `build` ran
  in CI on pull request #119 (`ci-moks-cms.yml` run 43917913695, commit `40d45ac`): `lint` pass, `typecheck` pass,
  `build` pass, image built and smoke-tested, `test` 1231 passed and 1 skipped over the three shards
  (`tests/post-files.test.ts`: 9 passed; `tests/push-post.test.ts`: 6 passed). Checked locally: the new files
  transpile (Bun).
- Delivery: #119 was stacked on the phase 1 branch and was merged into that branch 42 seconds after #118 had been
  squash-merged, so it never reached `master`. The same two commits were put on top of `master` and reach it through
  #120; release `pr-118` holds phase 1 only.
- Manual steps: none here. Phase 3 needs a `posts:draft` key and an `images:write` key as secrets of the site
  repository.
