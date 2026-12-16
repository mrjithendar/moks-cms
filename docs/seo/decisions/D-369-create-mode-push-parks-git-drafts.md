## D-369 A create-mode push of a draft with no calendar item parks it as a Git article (owner's request, 2026-12-16)

- **Why.** After D-366 was released, a read-only check of production on 2026-12-16 found that migration 0108 parked
  only the three drafts whose files are in the content ledger (`bundled_import`). The other 32 Git drafts were made by
  pushes through the API (PUT by-path) before D-199 or on 2026-12-13, so the ledger has no row for them and the
  database holds nothing else that proves their file is in the repository (audit `post.create` is the same for a
  JSON create). Under Source = GitHub the owner still saw 5 active items, not the 37 drafts from the repository.
  A migration with a list of slugs would put one site's content into the CMS, so the evidence has to come from the
  site's repository itself.
- **What changed.** `pushPostFile` with `createOnly` (PUT by-path `?mode=create`, the site's "create" content run)
  still never changes an existing post. When that post is a draft or in review, not in the trash, and belongs to no
  live calendar item, it now also gets a parked Git item (`parkGitItem`, reason `create_push`, as in D-366: source
  `git`, `calendar_created`, no date, nothing spent). The answer is still `exists`, with `calendar` saying where. A
  draft that has any calendar item (a crew draft, or a Git item already), a published post and a post in the trash
  are left as they are, and a second run adds nothing (fingerprint `git:<collection>/<slug>`). A failure is a warning
  in the answer; the post is untouched either way.
- **Backfill.** Once released, one manual run of jithendar.com's content workflow in create mode
  (`push-content.py --all-posts --create-only`) parks the drafts whose files are in the repository. It creates a new
  draft only for a repository article that has no post, which on 2026-12-16 was none of the articles checked.
- **Rollback.** Revert the pull request. The items it parked can be removed with the statements of
  `src/db/rollback/0108_git_drafts_in_calendar.down.sql`, with `create_push` in place of `migration_0108`; they delete
  only items that are still parked, and the posts are never changed.
