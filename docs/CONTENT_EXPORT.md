# Content export and import

A portable copy of the site's content (D-138, since 2026-12-03): one Markdown file per post and page with every field
in its front matter (or one JSON file per post and page), plus categories, tags, authors, redirects and a media
manifest, in one zip with a versioned manifest. Admin → Tools → Export & import makes it and imports it again, on this
site or another moks-cms site, as drafts.

[Backups](BACKUPS.md) are something else: they restore this site (every table, every file, configuration, signed).
An export is for moving content elsewhere, or for reading it with ordinary tools. It is not a backup: it leaves out
accounts, comments, settings and everything that is not content.

Code: `src/lib/content-export/` (`format.ts` the format, pure; `export.ts` reading and writing the zip; `jobs.ts` the
background export with media files; `import.ts` the import), `src/app/admin/export/`,
`src/app/api/admin/content-export/`, migration `0065_content_export.sql`. Tests: `tests/content-export.test.ts`.

## The zip

`jithendar.com-content-20261203-1015.zip` (the site's host and the time, UTC). Everything sits in one folder of the
same name without `.zip`:

```text
jithendar.com-content-20261203-1015/
├── README.txt                    what this is
├── manifest.json                 format, version, variant, filters, counts, the front matter fields, what is left out
├── posts/<collection>/<slug>.md  one file per post (collection: blog, news, projects); .json in the JSON variant
├── pages/<slug>.md               one file per page; .json in the JSON variant
├── categories.json               every category: slug, label, intro, icon, tone, sort, dates
├── tags.json                     the tags of the exported posts: [{ "tag": "kubernetes", "posts": 4 }]
├── authors.json                  the bylines of the exported posts: their public author profile
├── redirects.json                every redirect of the site (from, to, gone = answered 410, hits, dates)
└── media/
    ├── manifest.json             the media the exported posts and pages use, with URLs (below)
    └── files/<id>/<filename>     the files themselves, only in an export "with media files"
```

### manifest.json

```json
{
  "format": "moks-cms-content-export",
  "version": 1,
  "variant": "markdown",
  "generator": "moks-cms",
  "generatedAt": "2026-12-03T04:45:00.000Z",
  "site": { "url": "https://jithendar.com", "host": "jithendar.com" },
  "filters": { "scopes": ["blog", "news", "projects", "pages"], "statuses": ["published"], "from": null, "to": null },
  "includesMediaFiles": false,
  "counts": { "posts": 93, "pages": 6, "categories": 8, "tags": 120, "authors": 1, "redirects": 14, "media": 210, "mediaFiles": 0 },
  "fields": { "post": ["id", "collection", "slug", "title", "…"], "page": ["slug", "title", "…"] },
  "excluded": { "post": { "body": "…", "authorId": "…", "deletedAt": "…" }, "page": { "body": "…", "deletedAt": "…" } }
}
```

- `format` is always `moks-cms-content-export`. An importer refuses anything else.
- `version` is the format version, now **1**. It goes up only when a change would make an older importer misread a
  file (a field renamed, a meaning changed). Adding a field does not raise it: an importer ignores fields it does not
  know. An importer refuses a version newer than its own, with a message saying so.
- `variant` is `markdown` or `json`.
- `fields` lists the front matter fields of a post and of a page in file order; `excluded` names every column that is
  not in the files, with the reason.

### A post (Markdown variant)

```markdown
---
id: 3f7c…
collection: blog
slug: argo-cd-install
title: Installing Argo CD on k3s
description: …
category: kubernetes
tags:
  - argo-cd
  - gitops
contentType: tutorial
status: published
publishedAt: 2026-11-20T04:30:00.000Z
updatedAt: null
canonicalUrl: null
featuredImage:
  src: /media/9a1e…/cover.webp
  alt: …
  width: 1600
  height: 900
sources: []
corrections: []
sponsored: false
sponsor: null
related:
  - blog/argo-cd-deploy
seoTitle: …
seoDescription: …
socialTitle: null
socialDescription: null
socialImage: null
noindex: false
membersOnly: false
previewPercent: null
discussion: open
cornerstone: true
version: 7
author: jithendar-dharmapuri
createdAt: 2026-11-19T12:00:00.000Z
savedAt: 2026-11-20T04:31:10.000Z
---
The body, exactly as stored (Markdown with the site's shortcodes).
```

- The front matter is YAML (1.2, core schema). Instants are ISO 8601 in UTC; empty values are `null`.
- The body follows the closing `---` byte for byte: reading the file back gives the stored body exactly.
- **Every column of the `post` table is in the front matter** except those `excluded` names: `body` (below the front
  matter), `authorId` (an account id means nothing elsewhere: `author` holds the author's public slug in its place) and
  `deletedAt` (the trash is never exported). The list is derived from the table, so a column added later is exported
  without a code change; `tests/content-export.test.ts` fails when a column is neither exported nor excluded with a
  reason.
- Never exported, whatever the table: a column whose name says it holds a secret (`password`, `hash`, `token`,
  `secret`, `salt`, `email`…) or names a person of this site (`…By`, `…ById`, `…UserId`, `userId`, `actor`). A future
  password-protected post's hash, or `redirect.createdBy` (an admin's sign-in), never leaves the site.
- A page has the same layout with the `page` table's columns (`slug`, `title`, `description`, `updatedAt`, `savedAt`,
  `seoTitle`, `seoDescription`, `featuredImage`, `noindex`, `sortOrder`, `version`, …).

### The JSON variant

The same fields, with `body` as one more field, one object per file (`posts/blog/argo-cd-install.json`). Everything
else in the zip is the same.

### authors.json

The public author profile of each byline the exported posts carry: `slug`, `displayName`, `jobTitle`, `bio`, `sameAs`,
`updatedAt`. Never the account behind it: no user id, email address, password hash, session or token.

### media/manifest.json

```json
{
  "media": [
    {
      "id": "9a1e…", "filename": "cover.webp", "contentType": "image/webp", "kind": "images", "visibility": "public",
      "sizeBytes": 81234, "width": 1600, "height": 900, "alt": "…", "title": "", "caption": "", "description": "",
      "tags": [], "createdAt": "…", "sha256": "…",
      "url": "https://jithendar.com/media/9a1e…/cover.webp",
      "file": "media/files/9a1e…/cover.webp",
      "usedBy": ["posts/blog/argo-cd-install.md"]
    }
  ],
  "missing": [{ "id": "…", "usedBy": ["…"] }],
  "siteImages": [{ "path": "/images/argo/01.png", "url": "https://jithendar.com/images/argo/01.png", "usedBy": ["…"] }]
}
```

- `media`: the media library items the exported posts and pages use (in the body, as cover or social image). `file`
  is the path in the zip when media files are included, otherwise `null` (fetch `url`; a `private` item's URL works
  only for signed-in staff). Storage keys and who uploaded a file are this site's own and are not listed.
- `missing`: references to media this site no longer has.
- `siteImages`: `/images/…` files. They belong to the site's repository and are listed with their URLs only.

## Making an export

Admin → Tools → Export & import → Export. Choose:

| Option | Meaning |
|---|---|
| Collections | Articles (`blog`), News, Projects, Pages |
| Status of posts | published, scheduled, draft, in review, archived. The trash is never exported. Pages have no status |
| From, To | Posts by publication date (a post never published: the day it was created); pages by their last update (or save). Whole days in editorial time (Asia/Kolkata), compared in UTC. Empty: no limit |
| Format | Markdown or JSON |
| Include media files | Adds `media/files/` (below) |

**Without media files** the zip is written straight into the response (`GET /api/admin/content-export?scopes=…&statuses=…&from=…&to=…&variant=…`)
as it is built and is stored nowhere.

**With media files** it is a background job (job kind `content_export`, its own 15-second worker loop in
`lib/scheduler.ts`, one at a time across replicas, row in `content_export`). The job streams the zip to the media
bucket as a multipart upload under `jithendar/www/tmp/exports/<random>/<name>.zip`, reading each file from the
bucket as it goes. The page shows its progress and a Stop button (it stops before its next file). When it is done the
page lists it with a **Download** link: each click goes through `GET /api/admin/content-export/<id>/download`, which
is audited and redirects to a **presigned link valid for 15 minutes** (`DOWNLOAD_LINK_SECONDS`). The archive is
**deleted 24 hours after it was made** (`ARCHIVE_KEEP_MS`; the row stays, marked expired), the same age at which the
bucket's lifecycle rule for `jithendar/www/tmp/` deletes it as a backstop ([MEDIA.md](MEDIA.md)). Both expiries are
technical constants, not settings. Without media storage (Cloudflare R2 or Amazon S3) the option is disabled and the
page says why.

`content_export` (migration 0065) is a table of its own: `backup_run`'s checks, its one-operation queue and the
Backups page all assume a backup, a verification or a restore. It is never backed up (`lib/backup/catalog.ts`), and
an erasure of the admin who made an export unlinks them from it (`lib/privacy/inventory.ts`, [PRIVACY.md](PRIVACY.md)).

## Importing

Admin → Tools → Export & import → Import: upload the zip (Markdown or JSON variant, up to 10 MB: the server-action
body limit; export without media files, which are not imported anyway). The importer:

1. finds `manifest.json` (at the top of the zip or one folder down) and checks it with zod: `format`, a `version` it
   reads (1), `variant`;
2. reads every `posts/<collection>/<slug>.(md|json)` and `pages/<slug>.(md|json)` (at most 1 MiB each, 64 MiB of text
   in all) and checks each with zod: the importer's schema (`importPostSchema`, `importPageSchema` in `format.ts`),
   then the post service's own (`postInput`, `lib/posts.ts`). A file that fails is reported and the rest go on;
3. creates every post as a **new draft**: no publication date, whatever its file says, through the same
   `createPost` as the editor (validation, revision, audit `post.create`). It never changes an existing post: a
   `collection/slug` that is taken (the trash included) gets `-imported`, then `-imported-2`, …, and the report says
   so. `related` entries that point at a post this import renamed follow it. `discussion` (open, locked, closed) is
   set as the comments page sets it. Fields the file has that this site does not know are ignored; `id`, `version`,
   `status`, the dates and `author` are set by the import;
4. creates **pages in the trash**: a page has no draft state, so a new page would be live at once. Restoring it
   (Pages → Trash) publishes it. A taken or reserved slug gets `-imported` the same way. A cover image this site does
   not have is dropped (with a warning); a link with a forbidden scheme refuses the page, as the editor does;
5. creates the categories the posts use and this site lacks, from `categories.json` (label, intro, icon, tone; an
   icon or colour this site does not have becomes the default). A category missing from `categories.json` is not
   invented: the report says so and the drafts show it as a warning. Tags come with the posts (the report lists the
   new ones);
6. **creates no account**: a byline whose slug matches an author profile here keeps that author; any other becomes the
   importing admin's (the report says which);
7. does not import `redirects.json` (a redirect changes live addresses: add the ones you need in Admin → Redirects)
   or media files (upload them to Media and update the drafts: their warnings name every image not found here).

The report lists each file: created, created under a new slug (old → new), or not imported with the reason and the
issues, plus what each draft still needs before it can be published. The import is audited as `content.import` (with
counts), each page as `page.import`.

## Who may, and what is recorded

Admins only, checked on the server for every route and action; a demo account sees the page but cannot export,
download or import. Audit log entries (severity notice, category "Posts, pages & comments"): `content.export` (a
download without media files: options and counts), `content.export.request`, `content.export.cancel`,
`content.export.download` (each presigned link issued), `content.import`.

An export holds drafts and the whole text of members-only posts: keep it private. It never holds email addresses,
password hashes, sessions, API keys, tokens or other secrets (`tests/content-export.test.ts` searches every file of an
export for the users' addresses, hash-looking values and credential-named fields).
