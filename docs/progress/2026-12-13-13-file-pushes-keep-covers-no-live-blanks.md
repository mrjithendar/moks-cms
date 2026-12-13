## File pushes keep covers; no owner blanks on live posts (D-200, KAN-46, 2026-12-13)

- `src/lib/post-files.ts`: a file without `featuredImage` keeps the post's cover on every update (was: Git drafts in
  the calendar only); `ownerBlanks` and the 400 refusal of a live update that still has blanks.
- `src/app/api/v1/posts/by-path/[collection]/[slug]/route.ts`, `docs/EDITOR.md`: the rules above.
- Tests: `tests/post-files.test.ts` (blanks refused on a live update and allowed in a `<Todo>` note; the cover kept on
  a draft and a live update).
- Ran: `tsc --noEmit`, eslint on the changed files, full vitest run (2482 passed; one local-only failure in
  `site-files.test.ts` from setting `SITE_CONFIG_DIR`, passes without it).
- Manual steps: none in moks-cms. jithendar.com (KAN-46) sends `?live=1` once its `JITHENDAR_API_KEY` has
  `posts:write`.
