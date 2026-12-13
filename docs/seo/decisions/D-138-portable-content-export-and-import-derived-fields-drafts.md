## D-138 Portable content export and import: derived fields, drafts only, pages to the trash (owner plan P18, 2026-12-03)

- **Why.** Backups (D-108) restore this site; nothing moved content elsewhere or let someone read it with ordinary
  tools. Tools → Export & import writes a zip with one Markdown file per post and page (every field in YAML front
  matter, the body below it byte for byte) or a JSON variant, plus categories, tags, authors, redirects and a media
  manifest with URLs, under a versioned `manifest.json` (`moks-cms-content-export`, version 1). docs/CONTENT_EXPORT.md
  is the format; the same site, or another moks-cms site, imports it.
- **Fields derived from the tables.** A post's and a page's front matter are every column of `post` / `page`
  (drizzle `getTableColumns`), less an explicit list with reasons (`body`, `authorId` → the public `author` slug,
  `deletedAt`) and less any column whose name says it holds a secret or names a person of this site (`…password…`,
  `…hash…`, `…token…`, `…email…`, `…By`, `…ById`). So a new column (cornerstone, pinned…) is exported without a code
  change, a password-protected post's hash or `redirect.createdBy` (an admin's address) never is, and
  tests/content-export.test.ts fails when a column is neither exported nor excluded. Authors are their public profile;
  `user`, `account`, `session`, keys and settings are never read.
- **Without media files the zip is streamed** into the response and stored nowhere. **With media files** it is a
  background job on the existing queue (kind `content_export`, its own 15 s loop like backups, one at a time), writing
  to the media bucket under `jithendar/www/tmp/exports/<random>/` with the backup code's multipart sink, with progress
  and Stop. Download is a presigned link valid **15 minutes** from each (audited) click; the archive is deleted after
  **24 hours** (the tmp/ lifecycle rule is the backstop). Both are technical expiries, not settings. Without media
  storage the option is disabled with the reason.
- **A table of its own** (`content_export`, migration 0065), not `backup_run`: that table's checks (operation, status),
  its single-operation queue (an export would block backups and the reverse) and the Backups page all assume backups,
  verifications and restores. It is excluded from backups; who asked is unlinked on erasure (privacy inventory).
- **Import creates drafts only.** Every post is a new draft through `createPost` (same validation, revision, audit),
  with no publication date (as the push API and bundled posts do); an existing post is never changed: a taken slug gets
  `-imported`, `-imported-2`… and the report says so. `createPost` gained `authorId` for an admin, so a byline whose
  slug matches an author here keeps that author; any other is the importing admin's. **No account is created.**
- **Pages go to the trash.** A page has no draft state, so a new page would be live at once; an imported page is
  created in Pages → Trash, and restoring it is what publishes it.
- **Categories are created only from the export's categories.json** (an icon or tone this site lacks becomes the
  default); a category with no definition is reported, never invented, because its intro is public text. Tags come with
  the posts. **Redirects and media files are not imported**: a redirect changes live addresses (A6), media are
  uploaded by hand from the manifest's URLs; the report says so.
- **Limits are technical guards, not owner numbers**: the upload is the existing server-action body limit (11 MB), a
  post or page file at most 1 MiB (the push API's), 64 MiB of text per archive (zip bombs).
