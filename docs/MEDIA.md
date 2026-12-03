# Media: Cloudflare R2 and responsive delivery

Status: implemented 2026-10-29. Live R2 checks **require manual configuration** (see the end). AI images and video:
[MEDIA_GENERATION.md](MEDIA_GENERATION.md).

## Architecture

```
 editor (browser) ──server action (≤10 MB images)──▶ site pod ──S3 API──▶ R2 bucket
        │                                              ▲   │              jithendar/www/media/{type}/{yyyy}/{mm}/{id}.{ext}
        └──presigned PUT (video/audio/PDF, ≤200 MB)────┼───┼────────────▶ jithendar/www/tmp/generated/… (AI results before they are kept, 1 day)
                                                       │   │
 reader ──/media/{id}/{name}──▶ site pod ──stream──────┘   └──LiteLLM media API (Generate, MEDIA_GENERATION.md)
        ──/_next/image?url=/media/…&w=…──▶ next/image (sharp) → AVIF/WebP, disk-cached
        ──(video/audio/PDF, when R2_PUBLIC_BASE_URL is set)──301──▶ public R2 domain (Cloudflare CDN, range requests)
```

No new service: storage, validation, image optimisation and the generation calls to LiteLLM run in the existing Next.js app.
A separate image service was not needed — `next/image` already resizes in the pods and is bounded (below).

| Concern | Where |
|---|---|
| R2 client, keys, presigning, config | `src/lib/storage.ts` |
| Legacy S3 (read-only, migration source) | `src/lib/storage-legacy.ts` |
| Validation, uploads, media records | `src/lib/media.ts` |
| Delivery (`/media/{id}/{name}`) | `src/app/media/[id]/[name]/route.ts` |
| S3 → R2 migration | `src/lib/media-migration.ts`, Admin → Settings → Media & storage → Move media to R2, `GET /api/admin/media-migration` (manifest) |
| AI generation | `src/lib/media-gen/` ([MEDIA_GENERATION.md](MEDIA_GENERATION.md)) |
| Editor UI | `src/components/admin/{CoverImagePicker,GenerateImageDialog,MediaPicker,Dialog}.tsx`, `src/app/admin/media/MediaUploader.tsx` |
| Schema | `src/db/migrations/0004_r2_media.sql` (`media` columns, `image_generation` table) |

A site's own files under `/images/…` (diagrams and covers kept in the site's repository) are not media library
uploads. They can be stored in R2 as well, under `jithendar/www/site-images/`, and are described in
[SITE_IMAGES.md](SITE_IMAGES.md).

## Object keys

`jithendar/www/media/{type}/{yyyy}/{mm}/{unique-id}.{extension}` — a key prefix inside the bucket.
`{type}` is `images`, `videos`, `audio` or `documents`; `{unique-id}` is the media row's random UUID;
the extension comes from the detected content type. User-supplied names never reach the key (they only
become the readable `{name}` in `/media/{id}/{name}`). Unaccepted AI images live under
`jithendar/www/tmp/generated/{yyyy}/{mm}/{id}.{ext}`. Content exports with media files (Tools → Export & import, [CONTENT_EXPORT.md](CONTENT_EXPORT.md))
are written to `jithendar/www/tmp/exports/{random}/{name}.zip` and deleted by the app after 24 hours (the tmp/
lifecycle rule is the backstop).

## Upload rules

| Type | Formats (checked by magic bytes, not name) | Max | Path |
|---|---|---|---|
| images | JPEG, PNG, WebP, AVIF, GIF (no SVG: scripts) | 10 MB, ≤12 000 px a side | server action → `PutObject` with `Content-MD5` |
| videos | MP4, WebM | 200 MB | presigned `PUT` (10 min, `Content-Type` + `Content-Length` signed) → server verifies |
| audio | MP3, M4A, Ogg, WAV | 50 MB | presigned |
| documents | PDF | 20 MB | presigned |

Presigned flow: the browser computes SHA-256 → `requestUpload` validates type/size/alt, creates a
`pending` row (invisible everywhere) and signs a PUT for exactly that key/type/size → browser PUTs to R2
→ `finishUpload` HEADs the object (size), streams it to recompute SHA-256, sniffs the real type and,
for images, decodes dimensions. Any mismatch deletes the object and row. Pending rows older than an hour
are purged (before each new upload, and by Admin → Database → "Delete abandoned uploads…").

Objects get `Cache-Control: public, max-age=31536000, immutable` (names are unique). Private files
(`visibility = private`) are only reachable by signed-in staff via a 5-minute presigned GET.

## Transformation (resizing) and its limits

R2 does not resize. `next/image` does, inside the site pods, from `/images/**` and `/media/**` only:

- widths: `deviceSizes` 640, 750, 828, 1080, 1200, 1920 and `imageSizes` 96, 128, 256, 384 — any other `w` is a 400;
- one quality (75), formats AVIF then WebP (original as fallback for old browsers);
- sources over 12 MB refused (`maximumResponseBody`), redirects not followed;
- results cached on disk for 30 days, LRU-capped at 200 MB (`maximumDiskCacheSize`) inside the 256 MiB `next-cache` emptyDir;
- verified locally against `next start`: `w=640`/`w=1920` → 200 `image/avif`; `w=1000`, `w=3840`, `q=100`, remote URL, `/api/health` → 400.

Components: `CoverImage` (cards, 16:9 crop around the author's focal point, `sizes` per layout, eager +
`fetchPriority="high"` only for the homepage lead card), the article hero (eager LCP image), and
`ContentImage` (Markdown images, lazy, intrinsic size, alt text placeholder when missing).

## Content shortcodes

```
::video{src="/media/<id>/clip.mp4" poster="/media/<id>/still.jpg" caption="…" ratio="16:9|4:3|1:1|9:16"}
::audio{src="/media/<id>/episode.mp3" caption="…"}
::embed{src="https://www.youtube.com/watch?v=…" title="…"}      # YouTube (youtube-nocookie) or Vimeo (dnt=1) only
```

Fixed aspect-ratio frames (no layout shift), lazy iframes, sandboxed embeds, download fallbacks. Tables
are wrapped in a focusable horizontal scroll region; code blocks scroll inside themselves.

**Video search (D-133).** `::video` and `::embed` also take `title="…"`, `description="…"` and
`duration="PT1M30S"` (ISO 8601, whole seconds, up to 8 hours; anything else is refused on save), and `::embed` a
`poster="/media/<id>/still.jpg"`. They are not shown on the page: `src/lib/seo/video.ts` reads them for the article's
`VideoObject` JSON-LD and `/video-sitemap.xml`. A video needs a thumbnail: the poster (a public image upload), or for
YouTube, Cloudflare Stream and Mux the provider's own still at its documented address. Uploads without a poster,
Vimeo and Bunny Stream without one are left out and listed by the content audit. Duration: the directive's, else
`image_generation.duration_seconds` for a generated clip kept in the library (the length it was requested at); the
media library stores no duration for uploaded files, and no provider API is called. The editor's video dialogs ask
for these fields; a generated clip is inserted with its description and length.

## Generate image and video

Background jobs through LiteLLM, by the SEO agent's Visual crew (D-112): see [MEDIA_GENERATION.md](MEDIA_GENERATION.md).
The direct Gemini and Veo integrations are gone.

## Video destinations

- **Destinations** (`src/lib/video-destinations.ts`; Admin → Settings → Media & storage → Video destinations). An admin switches
  each one on or off; the video dialog's "Play it from" list shows only those that are on and fully filled in (with only the media
  library, there is nothing to choose). **Requires manual configuration**, and none of
  the three services has been exercised with real credentials: the tests use canned responses.

  | Destination | Needs | What happens on Insert | In the article |
  |---|---|---|---|
  | This site (R2), on unless `VIDEO_DEST_R2_DISABLED` | media storage | copied to `media/videos/…`, media row created | `::video` (native player) |
  | Cloudflare Stream | `CF_STREAM_ENABLED`, account id, API token (Stream: Edit), customer code | multipart upload to `…/accounts/{id}/stream` | `::embed` of `customer-{code}.cloudflarestream.com/{uid}/iframe` |
  | Mux | `MUX_ENABLED`, token id + secret | asset created from a one-hour signed link to the private copy (Mux downloads it) | `::embed` of `player.mux.com/{playbackId}` |
  | Bunny Stream | `BUNNY_STREAM_ENABLED`, library id, library API key | video created, then bytes `PUT` | `::embed` of `iframe.mediadelivery.net/embed/{library}/{guid}` |

  **Uploads** (Admin → Media): when at least one streaming service is on, each video in the upload list gets a "Save
  the video to" choice. The file always lands in the media library first (verified as usual); choosing a service
  then sends it on from there (`lib/video-publish.ts`: Cloudflare Stream and Mux download it through a one-hour signed
  link, Bunny Stream is streamed the bytes) and the list shows the player address to paste into the editor's "Video
  embed" block. The library copy stays (delete it later if you do not want both) with the player address noted in its
  description. Private files are not sent anywhere.

  A generated clip is in the media library first; choosing a service on Insert sends it on from there
  (`lib/video-publish.ts`), as for an upload.

## Media library (Admin → Media)

WordPress-style: grid or list view; filters by type, month and “missing alt text”; search over file name, alt
text, title and caption; drag-and-drop upload of up to 20 files at once (alt text pre-filled from the file name
and required for images before upload); **Attachment details** (preview, file facts, uploader, alt text, title,
caption, description, where the file is used with edit links, copy URL/Markdown, previous/next); bulk select
and delete (files still used by a post, page or the site settings are always kept). Pages have featured images
like posts (shown under the page title and used as the share image).

### AI alt text (D-132)

- **One image**: Attachment details → **✨ Suggest alt text**. A vision model gets a 1024 px JPEG copy of the image
  (never its file name, title or caption) and suggests alt text; it is shown under the Alt text field for review,
  editable, and saved only with **Accept and save** (through `updateMediaDetails`, so the title, caption, description
  and tags are kept; audit `media.details` and `media.alt_suggestion.accept`). **Reject** leaves the image as it was.
- **Every image missing alt text** (admins): the library page's **✨ Suggest alt text for N images**. A run
  (`media_alt_run`) is worked through by the job queue (kind `media_alt_text`) in batches of 10, with progress on the
  page and a Stop button; its suggestions go to the review queue, **Media → Alt text suggestions**
  (`/admin/media/alt-text`), never straight to the images. Public, ready images with empty alt text and no suggestion
  waiting; private images are suggested one by one. A run stops when the LiteLLM budget is used up, the key or model is
  refused, or the model does not answer for 3 images in a row; a run with no progress for 30 minutes is marked failed.
- **Rules** (`src/lib/media-gen/alt-text-rules.ts`): what is visible, at most 125 characters cut at a word, no leading
  "Image of" / "Picture of" / "Photo of" (screenshot, diagram, chart and illustration stay), no names. Names cannot be
  detected reliably: the prompt forbids them, the suggestion is flagged when people are visible or it looks like a name
  (a title such as "Dr." or two capitalised words with people in the picture), and the person reviewing it is the guard.
- **Model**: the LiteLLM alias in Settings → AI & models → AI alt text (`MEDIA_ALT_TEXT_MODEL`; empty: `LITELLM_MODEL`),
  through the web app's LLM client with `LITELLM_API_KEY`. It is used only when LiteLLM's `GET /model/info` says
  `supports_vision: true` for it (the reader image generation uses); otherwise the feature says so and sends nothing.
- **Cost**: each call is a LiteLLM call on this site's key, so its budget applies; the key's and team's budget is checked
  first (`/key/info`). Every call writes a `seo_llm_usage` row (purpose `media_alt_text`, prompt version `media-alt-1`)
  with what LiteLLM charged, a log line and the `seo_llm` metric; suggestions and runs keep their cost too.
- Tables (migration 0051): `media_alt_suggestion` (image, suggestion, flags, pending/accepted/rejected, model, cost,
  the alt text saved, created and decided by and at; one pending per image) and `media_alt_run`.

## Backups (Admin → Backups)

Since D-108 (2026-11-28) a backup holds the media too: every file under `jithendar/` in this bucket (except the backups
and the expiring AI images), next to every database table, in one zip with a manifest and checksums. Backups are
written to `jithendar/backups/` in the media bucket or, recommended, a separate private bucket (the storage token needs
Object Read & Write there, and List for retention). A restore puts back the files the bucket no longer has and never
deletes or replaces one. Everything else (format, encryption, verification, restore rules, schedules, retention,
recovery on a fresh deployment): [BACKUPS.md](BACKUPS.md).

Backups of format 1 (2026-11-14 → 2026-11-28, `jithendar-backup-{yyyymmdd-hhmmss}.zip`: `backup.json` of 12 content
tables and `README.txt`, no files) are still listed, downloaded and restored with their own rules
(`restoreLegacyBackup` in `src/lib/backups.ts`): posts and categories updated in place (`KEEP_ROWS`), so the SEO data
that hangs off them and is not in such a backup stays; recreated accounts are always readers.

## IndexNow (Admin → Settings → Content & publishing → IndexNow)

**Turn on IndexNow** generates a 32-character key (stored in `setting.integrations`, not secret) that the proxy
serves at `/{key}.txt`; publishing, updating or trashing a post then queues its URL for `api.indexnow.org` (job
queue, retries, production only). **Submit all pages now** queues every sitemap URL once. `INDEXNOW_KEY` in the
deployment still overrides the admin setting.

## Setup (in order) — requires manual configuration

1. **Bucket**: Cloudflare dashboard → R2 → Create bucket (e.g. `jithendar-media`, private).
2. **API token**: R2 → Manage API tokens → Object Read & Write, scoped to that bucket. Note the access key ID,
   secret and account ID.
3. **CORS** (needed for direct video/audio/PDF uploads): R2 → bucket → Settings → CORS policy → paste the
   rules from `deploy/r2/cors.json` (dashboard format: the array inside `CORSRules`), or:
   ```bash
   AWS_ACCESS_KEY_ID=… AWS_SECRET_ACCESS_KEY=… aws s3api put-bucket-cors --bucket jithendar-media \
     --cors-configuration file://www/deploy/r2/cors.json \
     --endpoint-url https://<ACCOUNT_ID>.r2.cloudflarestorage.com --region auto
   ```
4. **Lifecycle**: R2 → bucket → Settings → Object lifecycle rules: delete `jithendar/www/tmp/` after 1 day; abort
   incomplete multipart uploads after 1 day — or `aws s3api put-bucket-lifecycle-configuration … --lifecycle-configuration file://www/deploy/r2/lifecycle.json` (same endpoint flags).
5. **Public domain** (optional, recommended for video): bucket → Settings → Custom domains → e.g. `media.jithendar.com`.
6. **Secret**: `scripts/set-media-config.sh mk4` (prompts; values never echoed), then
   `kubectl -n jithendar rollout restart deployment/jithendar-com` — or deploy normally.
7. **Verify**: Admin → System status shows "Media storage (Cloudflare R2): ok" and "Image generation (LiteLLM)".
   Upload an image and a short MP4 in Admin → Media; generate a cover in a draft post.

## Migrating existing S3 media

Public URLs are `/media/{id}/{name}` and never contain a storage key, so **no stored reference changes**.
Rows created before R2 are marked `s3-legacy` by migration 0004 and keep being served from the old bucket
(Admin → Settings → Media & storage keeps its sealed S3 settings as the read-only source) until copied.

1. Admin → Settings → Media & storage → Move media to R2 → **Dry run**: lists the next 25 files with old key → new key. Nothing changes.
2. **Copy next 25** (repeat until 0 remain): copies with `Content-MD5`, checks the size, switches the row,
   records `legacy_key`. Interrupted runs resume; objects already in R2 are reused. S3 objects are never deleted.
3. **Download manifest**: JSON of `{ id, oldKey, newKey, url, publicUrl, bytes, status }` for every migrated file.
4. Spot-check pages with images. Keep the S3 bucket untouched until you are satisfied.

**Rollback**: Admin → Settings → Media & storage → Move media to R2 → **Roll back to S3** points every migrated row at its S3 object again (R2 copies
stay and are reused if you migrate again). Code rollback: revert the commit and push (CI redeploys `:latest`); migration 0004 only
adds columns and a table, so the previous image starts and serves S3 rows (uploads it makes are labelled
`s3-legacy` by the column default). Files uploaded to R2 after the upgrade are not readable by the old image
until you roll forward again.

## Live checks still required (not run here: no R2 bucket in this environment)

- Real R2 upload/HEAD/GET/copy/delete, presigned PUT from a browser with the CORS policy, Range playback of a video.
- A real generation through the LiteLLM aliases (MEDIA_GENERATION.md).
- `/_next/image` for an uploaded `/media/…` image in the cluster.
