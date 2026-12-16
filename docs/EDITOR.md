# Editor

Status: implemented 2026-10-29.

## Architecture and canonical format

**Markdown is the single source of truth** (`post.body`, `page.body`), exactly what the site renders with
`lib/mdx/compile.ts` (format `md`: raw HTML, JSX, imports and expressions are never executed). The visual editor
(Tiptap 3, already a dependency; MIT, no paid parts) is a view over it:

```
stored Markdown ─parse─▶ editor document ─serialize─▶ stored Markdown      (lib/editor/markdown.ts)
```

- Standard blocks map 1:1: paragraphs, H2–H6 (the title is H1), bold/italic/strike/inline code/links, bulleted,
  numbered and task lists, quotes, dividers, code blocks with language, tables, images with alt text.
- Shortcodes (`:::callout`, `:::figure`, `:::gallery`, `::button`, `::embed`, `::video`, `::audio`, `:::details`,
  `:::faq`, `::toc`), HTML comments and raw HTML/JSX blocks become **protected blocks**: shown as cards, edited as source,
  serialized byte for byte. Unknown shortcodes are preserved too (rendered as plain text on the site).
- Before opening visually, `fidelity()` round-trips the document. If anything meaningful would change (e.g. inline
  raw HTML), the editor opens in **Markdown** mode with the reason, and switching to visual asks first.
  All bundled content round-trips losslessly (tested).
- Safety: links/images accept only `http(s)`, `mailto`, site paths and anchors (editor, save validation, and a
  render-time filter for older content). Embeds only YouTube (privacy mode) and Vimeo (dnt), sandboxed. Pasted HTML
  is reduced to the editor schema. No remote fetching (no SSRF surface).

## Authoring

- Insert blocks with **+** (searchable) or by typing **/** in an empty paragraph (↑/↓, Enter, Esc).
- Block actions (toolbar or keys): move **Alt Shift ↑/↓**, duplicate **Ctrl/⌘ Shift D**, delete **Alt Shift Backspace**;
  undo/redo **Ctrl/⌘ Z / Shift Z**; save **Ctrl/⌘ S**. Drag handles are not required for any action.
- Images: library picker with search and paging; upload by choosing, dropping or pasting; alt text required;
  caption, alignment (centered/wide/full) and size (small/medium/large) via `:::figure`. Galleries via `:::gallery`.
  Removing an image from a post never deletes the file; Media shows where a file is used and refuses deletion while used.
- Featured image: choose, upload, **Generate image** (in the background, from the article or your words, with
  alternatives to choose from; [MEDIA_GENERATION.md](MEDIA_GENERATION.md)), focal point; social image optional.
- In the article: the toolbar's **✨🖼** / **✨🎬** buttons and the `/generate` slash commands create an image or a short
  video for the selected text (or the section the cursor is in; the prompt is prefilled from it and editable). Images go
  through the usual alt text / caption step; videos insert `::video{… loop="true"}` (muted, autoplaying, repeating:
  GIF-style, controls kept) or a normal player; when an admin has switched on more than one video destination
  (R2, Cloudflare Stream, Mux, Bunny Stream) the dialog asks where to save it, and external ones insert `::embed`. Both are disabled with the reason as a tooltip until configured
  ([MEDIA_GENERATION.md](MEDIA_GENERATION.md)).
- **Members only** (sidebar → Access): signed-out readers get the first part of the article and a prompt to sign in or
  create an account; any signed-in reader gets all of it. How much is public: the site default (Admin → Advanced
  settings → Members-only articles, `MEMBERS_PREVIEW_PERCENT`, 30 when unset) or the post's own "Public preview (%)"
  (5–95). The cut is between blocks (never inside a paragraph, list, table or code block), so the preview is the
  smallest run of whole blocks reaching the percentage; an article of a single block cannot be gated. The rest is not
  in the public page at all: `lib/members.ts` splits the body, the page renders the preview, and
  `app/_actions/members.tsx` returns the remainder only to a signed-in session. The public "Ask" index gets the
  preview only (re-index after changing the setting). Structured data marks the page `isAccessibleForFree: false`
  with the gated section `.members-only`. Search engines therefore see and index only the preview. The API
  (`/api/v1/posts`, key with `posts:read`) and the editor preview show the whole article. In MDX files:
  `membersOnly: true`, optional `previewPercent`.
- **Cornerstone article** (sidebar → Search appearance, D-127): marks one of the site's key articles. Readers do not see
  it. Internal linking gives cornerstone targets the owner's priority bonus (empty by default = none; never past the
  relevance cut-off or a limit, [seo/INTERNAL_LINKING.md](seo/INTERNAL_LINKING.md)); after
  `cornerstoneStaleDays` (180) without a substantive update the article becomes a reminder in Recommendations and the
  weekly briefing. Posts → "Cornerstone only" lists them. Saved like every other field (version check, revision); the
  API field is `cornerstone`. It is not frontmatter, so MDX files cannot set it.
- **Pin to the top** (sidebar → Status & publishing, D-128; admins only, authors see it read-only): a pinned post is
  listed first on the homepage lists (Latest, Projects) and on its collection and category pages, most recently
  pinned first (`post.pinned_at`), then every other post by date. Optional **Pinned until** (IST): once past, compared
  in UTC when a page renders, the post is listed by date again; no job clears it, and Posts shows "Pin ended". A new
  pin, or one renewed after it ended, takes the time of that save; saving a post whose pin is in force keeps its time.
  Saved through the normal path (version check, revision, audit `pin`); a pin change purges Cloudflare's copies of the
  listings but pings no search engine and syncs nothing to moks-rag. The API reads `pinnedAt`/`pinnedUntil` and writes
  `pinned`/`pinnedUntil` (admin keys). Duplicates are not pinned. Not frontmatter: MDX files cannot pin.
- **✨ Suggest title / Suggest description** (sidebar → Search appearance, post and page editors, D-131): a model
  suggests up to three SEO titles or meta descriptions from the title, summary and body in the editor (unsaved edits
  included) and, once the post or page is saved, its top Search Console queries of the last 28 days. It follows the
  site style guide the SEO agent drafts against (the site's `config/style-guide.md`, read at run time, D-388; the
  built-in `src/lib/seo-intel/style-guide.ts` while a site has none; see [seo/STYLE_GUIDE.md](seo/STYLE_GUIDE.md)) and is told to use only facts in the article. Options outside the field's
  limits (`src/lib/seo/field-limits.ts`: title 10–110, description 50–160) or naming a number or year the article does
  not state are dropped; when none is left the model is asked once more with the reasons. **Use** puts an option in the
  field, where it can be edited; nothing is saved until Save/Update. One call through LiteLLM's fast alias on the
  site's key (`seo_llm_usage` purpose `seo_meta_suggest`); the buttons are off with the reason when LiteLLM is not
  configured or the key's or its team's budget is used up. Same permission as editing the post or page; 30 suggestions
  per person per 10 minutes. Code: `src/lib/seo/meta-suggest.ts`, `meta-suggest-rules.ts`,
  `src/components/admin/editor/SeoSuggest.tsx`, `src/app/admin/_actions/seo-suggest.ts`.
- **FAQ block** (Insert block → FAQ, D-130): a form with a section title, an optional introduction and question/answer
  pairs (answers in Markdown: bold, links, lists, code; no headings). It writes a `:::faq` shortcode into the body:

  ```md
  :::faq{title="Upgrade questions"}
  ### How long does an upgrade take?

  About **ten minutes** per node.
  :::
  ```

  The page shows a section with the title as an H2 and each question as an H3 with its answer under it (real
  headings: screen readers jump between them; they get ids and a place in the table of contents). The same parse gives
  the page's `FAQPage` JSON-LD (`lib/mdx/faq.ts` `faqParts()` decides what is a question; `compileMdx` collects the
  rendered blocks), so the markup says exactly what readers see: a question without an answer is shown but left out,
  and on a members-only post only an FAQ in the public preview is marked up. In the editor the block is a protected
  block (kept byte for byte); its card has **Edit questions** (the form) and **Edit source**. Pages get FAQPage too.
- **Custom structured data (JSON-LD)** (sidebar → Search appearance, D-130): extra schema.org JSON for something the
  post shows that the site does not describe by itself. Allowed `@type`s: HowTo, SoftwareSourceCode,
  SoftwareApplication, WebApplication, Course, LearningResource, Event, Dataset, VideoObject, Review, ClaimReview,
  Product, Book, ItemList, DefinedTermSet, Quiz. Refused: the page's own kinds (Article, BlogPosting, NewsArticle,
  CreativeWork, WebPage, WebSite, FAQPage, Organization, Person, BreadcrumbList …), any `@id` the page uses for its own
  nodes (the page URL, `#article`, `#faq`, the publisher, the website, the author), a `@context` other than
  schema.org or below the top, keywords other than `@type`, `@id`, `@value`, `@language`, `@list`, more than 16 KiB or
  12 levels. Checked as you type, again when saving (a note on a draft; it blocks publishing) and when the page is
  rendered (an invalid value adds nothing). Emitted as its own `<script type="application/ld+json"
  data-jsonld="custom">`; the API and MDX frontmatter field is `customJsonLd`. Mark up only what the post shows.
- **SEO & readability** (sidebar, D-134, [seo/LIVE_ANALYSIS.md](seo/LIVE_ANALYSIS.md)): an optional **focus keyphrase**
  (saved with the post, API field `focusKeyphrase`, not frontmatter) and a live checklist: where the keyphrase appears
  (title, SEO title, meta description, slug, first paragraph, a subheading; no density score), the content audit's own
  checks (title and description length, one H1, heading order, alt text, internal links, cover image), external links
  and readability (sentence and paragraph length, subheading spacing, passive voice, Flesch reading ease) on the prose
  only. It re-runs 500 ms after typing stops, in an idle moment, so long articles stay smooth.
- Focus mode hides the admin chrome; on phones the settings open as a full-screen drawer.

## Saving and publishing

| Action | Effect |
|---|---|
| Typing | autosaved after 2.5 s as **your** working copy (server, per user and document; browser storage for new posts). Readers never see it. |
| Save draft | commits a draft (new revision) |
| Publish | publishes now, or **schedules** when the publish time (IST) is in the future |
| Update | commits changes to a published post (until then the live version is unchanged) |
| Switch to draft | unpublishes |

- **Pre-publish checklist** (D-134): Publish and Schedule first open a dialog with the SEO & readability checks that
  need attention (and the schedule time). It only warns: *Publish anyway* / *Schedule anyway* always proceeds; *Keep
  editing* closes it. Update on a published post saves without it.
- **Duplicate posts** (`lib/post-duplicates.ts`): a post cannot be published or scheduled with the title or meta
  description of a post that is already published or scheduled, in any collection (the title and SEO title of either
  post, the description and SEO description of either; letter case, accents, punctuation and spacing ignored, no
  similarity score). The refusal names that post's address: update it instead. Changing the title or description of a
  live post is checked for that field only, and other edits of a live post not at all, so posts that were duplicates
  before the check can still be edited, unpublished or archived. A draft (from the editor, a crew or a content import)
  is saved with the same message as something to fix. An admin can press *Publish this copy anyway* (or *Schedule… /
  Update this copy anyway*); the audit entry records the duplicates (`duplicateOf`). The editorial automation never
  overrides: a duplicate holds its post (`validation_failed`, the note names the other address). The API
  (`POST /api/v1/posts`) and file pushes refuse even a new draft with `409`. Tests: `tests/post-duplicates.test.ts`,
  `tests/post-duplicates-ui.test.tsx`.
- **Optimistic concurrency**: every commit carries the version it was based on; a newer save elsewhere returns a
  conflict with *Load latest* (your edits are kept as a recovery copy) or *Overwrite with mine* (the overwritten version
  stays in history).
- **One commit, one transaction**: the row, a slug redirect, the revision, the cleared autosave and the audit entry
  are written together (`lib/posts.ts`, `lib/site-pages.ts`), so a failed save changes nothing and can be retried
  with the same version. Publishing a post that was never saved is a single write too: if it is not ready to
  publish nothing is stored (the text stays in the editor and in browser storage).
- **Recovery**: after a refresh/crash/offline period the editor offers the newer autosaved copy (restore/discard).
- **Revisions**: every commit (create, save, publish, schedule, update, unpublish, restore, scheduled publish) stores a
  snapshot with author and time. Preview any revision; *Load into editor* then Save creates a new revision — history is
  never rewritten. Existing content got a `baseline` revision in migration 0005.
- **Scheduling** is server-side (`lib/scheduler.ts`, every 30 s in each pod): conditional updates publish each post
  exactly once, across replicas and restarts; overdue posts publish as soon as the site is back. Status: Admin → System
  status ("Scheduled publishing & IndexNow"). Times are entered and shown in Asia/Kolkata and stored in UTC.
- After every committed change: content caches are invalidated on all replicas, sitemaps/feeds reflect it on the next
  request, and IndexNow is queued (idempotent job queue; failures never block saving).
- Original publication dates are kept when republishing (imports keep theirs).
- Previews (`/preview/<token>`): staff only, 1-hour tokens, `noindex`, `private, no-store`; the Preview dialog renders
  the unsaved document with the real site components at mobile/tablet/desktop widths.

## Sending MDX files without a build (`npm run push-post`)

Files in `content/{blog,news,projects}/` reach Admin → Posts through the content image: at server start every file that
is not a post yet becomes a **draft** automatically (`bundled-posts.ts`, `syncBundledPosts()`; there is no "Import as
draft" step any more). Each file is imported once (table `bundled_import`), so a post you delete permanently does not
come back on the next start; nothing is published automatically. Without a deploy, `scripts/push-post.ts` sends them to the live site through `/api/v1/posts`
instead:

```sh
export JITHENDAR_API_KEY=jk_…        # Admin → API keys, scopes posts:read + posts:draft (+ posts:write for --update-live)
npm run push-post -- content/blog/my-post.mdx [more.mdx] --dry-run   # check, send nothing
npm run push-post -- content/blog/my-post.mdx
```

- New slug → created as a **draft**, whatever the file's `status`/`publishedAt` say; the byline is the key's owner.
  Review and publish in the editor (the script prints the `/admin/posts/<id>` link).
- Slug already a draft or in review → updated in place from the file (overwrites editor changes to the same fields;
  the previous version stays in Revisions). `seoTitle` and `seoDescription` are sent only when the file has them: a
  file without them keeps the SEO title and meta description set in the editor (the same for the import at setup and
  for new files at start-up, and for `PUT /api/v1/posts/by-path/…` below).
- Published, scheduled or archived → skipped (exit 1) unless `--update-live`, which changes the content but never the
  status or publication date; the live page changes at once.
- Everything is validated before anything is sent (frontmatter schema, slug = file name; then the API's own checks).
- Images: the script refuses a post whose `/images/` file answers non-2xx on the site. Push the file first with
  `PUT /api/v1/images/<path>` (scope `images:write`; SVG included; see [SITE_IMAGES.md](SITE_IMAGES.md)), or upload it
  in Admin → Media and use its `/media/…` URL. Neither needs a build. Media library uploads have no API yet, and the
  media library rejects SVG.
- `--site=https://…` or `JITHENDAR_SITE_URL` targets another site (default `https://jithendar.com`).
- `--create-only` creates new drafts and never changes an existing post (reported as `exists`, exit 0).

**CI does this for you.** When a push to `master` adds an article that is not published and `ci-content.yml` skips the
restart, the workflow runs `push-post --create-only` for each new file, so the draft appears in Admin → Posts within
about a minute of the push, with no restart. It needs the repository secret `JITHENDAR_API_KEY` (Admin → API keys,
scopes `posts:read` + `posts:draft`; **Requires manual configuration**). A `posts:draft` key can create and edit drafts
but can never publish, schedule, archive or delete a post, so a leaked CI secret cannot change what readers see; a key
with `posts:write` still works but can publish. A file it cannot send (no key, or an
`/images/` file that is not live yet, because new images only ship with a restart) is listed in the run summary, and
the workflow then does a rolling restart, which imports it as a draft and makes its images live. Edits to files that are already posts are never sent from CI:
edit those in the editor, or run `push-post` yourself.

Code and design changes still need the image; only articles skip it. Tests: `tests/push-post.test.ts`.

### The same from any HTTP client (`PUT /api/v1/posts/by-path/…`)

`push-post` needs a checkout of this repository and Node. A site's own CI has neither, so the API also takes the file
itself and does the parsing and validation on the server (`src/lib/post-files.ts`):

```sh
# scope posts:draft (or posts:write); the body is the MDX file, frontmatter included
curl -X PUT -H "Authorization: Bearer $KEY" --data-binary @content/blog/my-post.mdx \
  https://jithendar.com/api/v1/posts/by-path/blog/my-post.mdx
# → { "data": { "action": "created", "id": "…", "status": "draft", "url": "/blog/my-post", "admin": "/admin/posts/…" } }
```

| `action` | When |
|---|---|
| `created` | The slug was new: a **draft**, whatever the file's `status` and `publishedAt` say; the byline is the key's owner |
| `updated` | The post was a draft or in review (or live, with `?live=1`) and the file differs; the earlier version stays in Revisions. A file without `featuredImage` keeps the post's cover (D-200) |
| `unchanged` | The post already holds what the file says: nothing is written, so sending a file twice is harmless. A draft or review post with no calendar item still gets a parked Git item (D-371), so it shows under Source = GitHub |
| `exists` | `?mode=create` was given and the post exists: never changed. A draft or review post with no calendar item gets a parked Git item (D-369): it shows under Source = GitHub with nothing spent, and `calendar` says where. A published post is recorded as a Git article at Published, or its calendar item is retagged `git` (D-373) |
| `skipped` | The post is published, scheduled, archived or in the trash (`reason` says which). `?live=1` with a `posts:write` key updates the content of a live post; its status and publication date never change. A published post is still recorded as a Git article at Published (D-373). A live update is refused (400) while the file still has an owner blank such as `[YOUR NUMBER]` or `[ASK JITHENDAR: …]` (D-200) |

- The rules are those of `push-post`, and the checks are the editor's: the frontmatter schema, the slug equal to the
  file name, images that exist (push them first: [SITE_IMAGES.md](SITE_IMAGES.md)), related posts that exist. A file
  that names a related post which is pushed in the same run must be sent after it.
- An author's key creates and updates the author's own posts only; a slug another author holds answers `409`.
- A new slug answers `409` instead of making a draft when a published or scheduled post already has the file's title
  or meta description (the issue names its address), or when the address redirects to a post, which means that post
  was moved in the admin (rename the file to match it, or delete the redirect in Admin → Redirects to use the address
  for a new post). Either way the existing post is the one to update: a second copy is never made silently.
- At most 1 MB a file. Only `content/{blog,news,projects}/`: pages and author profiles are edited in the admin.
- Tests: `tests/post-files.test.ts`.

## Dashboards

Posts: status tabs (all, drafts, review, scheduled, published, archived, trash) with counts, search, pagination,
edit/preview/duplicate/trash per row, bulk publish/draft/archive/trash, and in Trash restore/delete permanently
(confirmed). Duplicates are drafts with a unique `-copy` slug. Pages: search, trash/restore/delete, menu order,
SEO fields, revisions; bundled policy drafts (content/pages) are offered for review and never auto-published.

Bulk SEO editing (`/admin/posts/seo`, linked from Posts, D-123): the SEO title, meta description and noindex of many
posts as fields in one table, with the editor's counters (`src/lib/seo/field-limits.ts`). Filters: missing SEO title,
missing or short meta description (under 70 characters, the SEO checks' minimum), noindex, section, category. Save
sends the changed rows only; each is saved like the editor's Update (`saveExisting` in `actions.ts`: permission,
validation, the row's loaded version, a revision and an audit entry). A row that fails keeps its edit and shows why;
a version conflict offers Load latest or Overwrite with mine (only the SEO fields of the newer version are replaced).

## Permissions (existing roles)

| | admin | author | user |
|---|---|---|---|
| Create, edit, publish, schedule, trash, restore, delete, duplicate posts | all posts | own posts | — |
| Revisions / autosave | all posts | own posts (own autosaves only) | — |
| Pages | ✓ | ✓ | — |
| Media upload/alt text/delete | ✓ | ✓ | — |

Every action is checked server-side (server actions carry Next.js's same-origin check; the JSON image-generation
endpoint checks `Origin`). Autosaves and revisions contain draft text and are only readable through these checks;
logs never include post bodies.

## Not included

- Editor-side syntax highlighting (the language is chosen in the editor; highlighting shows in Preview and on the site).
- Reassigning a post's author (shown read-only).
- Page parents (pages live at the top level by design).
