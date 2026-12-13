## D-200 A pushed file keeps the post's cover, and a live update with owner blanks is refused (2026-12-13, KAN-46)

- **Problem.** jithendar.com wants a content change merged to master to reach the live post with no paste in Admin →
  Posts (KAN-46): its `content` workflow will send `?live=1` with a `posts:write` key, which `pushPostFile` already
  supported. Two things made that unsafe. A file without `featuredImage` set the post's cover to null, and most
  published posts got their cover in the admin or from the calendar, not in the file (PR #70: 38 of 40 files have
  none). And review drafts carry owner blanks (`[YOUR NUMBER]`, `[YOUR DETAIL: …]`, `[ASK JITHENDAR: …]`) that would
  have gone straight to readers.
- **Decision.**
  - **Covers.** On any update from a file (draft, review or live), a file without `featuredImage` keeps the post's
    cover. Before, only a Git draft in the calendar kept it (D-199). A file that names a cover still replaces it. To
    remove a cover, edit the post in Admin → Posts. The same rule seoTitle and seoDescription already follow.
  - **Blanks.** A live update (`?live=1` on a published, scheduled or archived post) is refused with 400 and the
    blanks listed in `issues` while the title, description, SEO title, SEO description or body still has one:
    `[YOUR …]` or `[ASK …]`, in capitals (`ownerBlanks`, `lib/post-files.ts`). The live post stays as it was. Text
    in HTML comments (a `<Todo>` note becomes one) is not checked, as readers never see it. Drafts may still carry
    blanks.
- **Not changed.** Status and publication date are still never changed from a file; a file still never publishes a
  draft. Other fields the file sets (title, body, related posts, tags…) still come from the file: on a live update the
  repository is the source, and an admin edit not copied into the file is replaced by the next push of that file.
