## D-426 Indexing protection: approval-gated submissions, receipts apart from indexing, and an indexing audit with fixes (KAN-221, Phase 42, 2026-12-17)

- **Why.** Phase 42 of the MOKS-CMS plan (KAN-221): detect indexing regressions and give editors a safe path to
  resolve them. Check only authorised origins at bounded crawl rates; submit only eligible published URLs, deduplicated,
  within provider quotas, backing off on throttling; record receipts separately from confirmed indexing; add Bing
  Webmaster and IndexNow where configured; require approval for external submission and live changes.
- **What existed.**
  - Sitemaps and robots: `src/lib/seo/sitemap.ts` (one list for /sitemap.xml and /sitemap: published, self-canonical,
    not noindex, not redirected or gone), `robots.ts`, `robots-rules.ts`, `news-sitemap.ts`; canonicals
    (`canonical.ts`), JSON-LD (`jsonld.ts`, `structured-data-checks.ts` for FAQPage and custom JSON-LD, D-130).
  - Redirects: the site folder's `config/redirects.json` / `config/gone.json` (proxy, win over live content) and Admin
    → Redirects (`redirect` table, `redirect-manager.ts`, only where nothing is live).
  - Weekly technical SEO audit (`seo-intel/technical.ts`): own origin only through `safeFetcher` (host allowlist,
    guarded DNS), robots.txt and private paths respected, rate and page limit from the crawler settings (0.1–5
    requests a second, default 1; at most 5,000 pages, default 500); checks status codes, redirect chains, canonicals
    (missing, elsewhere, target not 200), noindex conflicts, JSON-LD validity, broken internal links, orphans. History
    in `seo_technical_scans` / `seo_technical_issues`. Broken links in content: `seo-intel/broken-links.ts`.
  - Submission (`seo-intel/submission.ts`, v2 Phase 3, migration 0013): **automatic** on publish, rollback and visible
    edits (`posts.ts` → `queueIndexNow`, `publish.ts` / `seo-agent/callbacks.ts` / `news/corrections.ts` →
    `submitAfterPublish`): IndexNow batched per minute, Search Console sitemap resubmission (at most hourly), a URL
    Inspection check 2–3 days later. Kill switch `SEO_SUBMISSION_ENABLED` (production only by default). Search Console
    connector: `seo-intel/google/*`, `integrations.ts`.
- **Gaps.** No approval before an external submission; no eligibility check that names why a URL may not be submitted
  (and private paths were only kept out by callers); dedupe only while a URL is queued, not per content revision; no
  provider quota; backoff only through the job queue's retry of the whole batch; a provider's "accepted" was the only
  state next to the inspection (no separate indexing state); no Bing Webmaster URL Submission; no canonical loop or
  chain detection, JSON-LD errors without the block and the fix, broken links without a fix.
- **Decision.**
  1. **Eligibility** (`src/lib/indexing/eligibility.ts`): a candidate is submitted only when it is an https URL of this
     site's own origin (SITE_URL, apex or www: the authorised origin) and a public, published (not future-dated),
     self-canonical, indexable page: a live post, or a non-article page the sitemap lists. Every other candidate is
     excluded with a reason: `invalid`, `foreign_origin`, `private` (admin, API, account, login, setup, preview, Next
     internals, agent callbacks), `duplicate` (same normalised URL twice), `redirected`, `deleted` (trashed or 410),
     `draft` (draft, review, scheduled, archived or future), `noindex`, `non_canonical`, `not_found`. A private or
     foreign URL is named by its reason only in API answers and never in the audit log. The check runs at request
     time **and again right before sending**; a row that is no longer eligible is cancelled ("No longer eligible: …").
     A final outbound guard refuses anything not https on the site's hosts or on a private path.
  2. **Approval queue** (`seo_indexing_submission`, migration 0135): one row per URL, provider (`indexnow`, `bing`)
     and content revision (an article's `version`, or the day for other pages); a partial unique index deduplicates
     them. Rows start `pending_approval`. Only an admin can approve (`approved_by`, `approved_at`; a CHECK refuses
     any sendable status without them), audit-logged `seo.indexing.approved` (notice). Cancel is audit-logged too.
  3. **Sending** (`processIndexingQueue`, run by the existing `seo_submit` job with payload kind `indexing`, queued
     on approval and for each retry): per provider, due approved rows, re-checked, within the provider's **rolling
     24-hour quota** (`INDEXNOW_DAILY_QUOTA`, default 1000; `BING_WEBMASTER_DAILY_QUOTA`, default 10), one batch per
     provider. HTTP 200/202 → `submitted`; 429 and 5xx or a network error → `retry` with exponential backoff (1 min ×
     2^(attempt − 1), at most 6 h, never sooner than Retry-After) until `INDEXING_MAX_ATTEMPTS` (default 6) →
     `failed`; other 4xx → `rejected` (final). URLs that do not fit the quota wait until the window frees up.
  4. **Receipts apart from indexing.** Every provider answer is a row in `seo_indexing_receipt` (outcome `accepted`,
     `rejected`, `throttled`, `error`), never an indexing state. `seo_indexing_status` holds what an inspection
     observed; a CHECK allows only `search_console` and `bing_url_inspection` as sources, and
     `recordIndexingObservation` refuses any other. The existing URL Inspection check (`runInspection`) now records
     its verdict there (PASS → indexed; FAIL / NEUTRAL / PARTIAL → not indexed). A successful submission therefore
     cannot mark a page indexed.
  5. **Providers** (`src/lib/indexing/providers.ts`): IndexNow reuses the existing key and payload
     (`indexNowPayload`); Bing Webmaster URL Submission (`SubmitUrlBatch`, JSON `{siteUrl, urlList}`, `apikey` query
     parameter) is **off unless `BING_WEBMASTER_API_KEY` is set**; the key is never shown, logged or kept in a receipt.
  6. **Today's automatic submissions are kept.** "Require approval for external submission" conflicts with the
     automatic IndexNow and sitemap submissions on publish and edit. They are not removed: a setting, **Require
     approval for automatic submissions** (`routeAutoSubmissions`, default **off** = today's behaviour), sends the
     IndexNow URLs to the approval queue instead and holds the Search Console sitemap resubmission (logged as skipped
     with the reason). URL Inspection is a read, not a submission, and keeps running. Which default the site should
     have is **the owner's choice** (recorded as a gap below).
  7. **Indexing audit** (`src/lib/indexing/audit.ts`): added to the weekly technical scan (same crawl, same limits,
     stored with it, so crawl history is kept per scan): `canonical_loop` (A → B → A), `canonical_chain` (A → B → C),
     `canonical_redirect` (canonical at a URL that redirects) and `structured_data` (per JSON-LD block: invalid JSON
     with the parser's message, no schema.org `@context`, items without `@type`). Broken links now carry their target.
     The report (`auditReport`, `latestIndexingAudit`) lists, for each finding that bears on indexing, the exact page,
     the problem and the fix in words, with a link to Admin → Redirects where a redirect is the fix.
     `authorisedFetcher` refuses any host but the site's own for any fetcher the audit is given.
  8. **Admin.** Settings → AI & SEO → IndexNow gains three expandable sections (no new page): Indexing protection
     (switches, providers and quotas, the queue with Approve / Cancel / Approve all, recent outcomes, Request a
     submission), Receipts and indexing state, and Indexing audit: pages and fixes. API (admins only, same-origin
     mutations, rate-limited): `GET`/`PUT /api/admin/seo/indexing`, `POST`/`PATCH /api/admin/seo/indexing/submissions`.
  9. **Metrics and alerts.** `moks_seo_indexing_submissions{status}` (from the database),
     `moks_seo_indexing_receipts_total{provider,outcome}`, `moks_seo_indexing_quota_deferred_total{provider}`. Alerts
     in group `jithendar-com-seo`: `SeoIndexingSubmissionsFailing` (≥ 5 rejected, throttled or failed URLs in 6 h for a
     provider) and `SeoIndexingQuotaExhausted` (info).
- **Not wired (requires manual configuration).** Bing Webmaster URL Submission needs `BING_WEBMASTER_API_KEY` (and its
  quota in `BING_WEBMASTER_DAILY_QUOTA`); it is implemented over plain `fetch`, tested against a fake, and has not been
  called against Bing from this repository. Bing URL inspection is only a permitted source of the indexing state: no
  adapter reads it yet. Sending at all still needs `SEO_SUBMISSION_ENABLED` (production) and, for IndexNow, a key.
  Nothing is submitted until an admin approves rows.
- **Gaps for the owner.** (a) Whether automatic submissions on publish should require approval by default (setting
  off keeps today's behaviour). (b) With routing on, IndexNow's notice of a removed URL is not sent (a deleted page is
  not eligible) and the Google sitemap resubmission is held, not queued. (c) "Revert affected metadata or routing
  through reviewed revisions": fixes go through the existing post editor (versioned saves) and Admin → Redirects; no
  new revert tool was added. (d) A row left in `sending` by a crash is not picked up again automatically.
- **Rollback.** Pause submissions (the switch, or `INDEXING_SUBMISSIONS_PAUSED=true`): nothing is sent, nothing is lost;
  turn routing off to restore exactly today's automatic behaviour. Fixes to metadata or routing are reverted through
  the post editor's versions and Admin → Redirects. The schema rollback
  (`src/db/rollback/0135_seo_indexing_protection.down.sql`) drops the queue and the indexing state but **keeps
  `seo_indexing_receipt`**, and does not touch crawl history (`seo_technical_scans` / `seo_technical_issues`).
- **Tests.** `tests/indexing-protection.test.ts`: migration CHECKs, rollback keeping receipts; eligibility of public,
  draft, scheduled, private, noindex, redirected, deleted, duplicate, non-canonical, foreign and unknown URLs; approval
  required and admin-only; a private URL never reaches the fake provider (also a hand-inserted approved row); dedupe
  per revision; re-check before sending; outage, 503, 429 with Retry-After, retry and the attempt limit; quota
  deferral and metrics; a successful submission leaves the page's indexing state unknown; pause; API access and the
  Bing adapter; today's automatic submissions with routing off and on; seeded broken links, canonical loop, chain and
  redirect and malformed JSON-LD reported with exact pages and fixes on the authorised origin at a bounded rate; the
  scan storing them; the admin section; the alerts.

### Runbook: submissions failing

`SeoIndexingSubmissionsFailing` fires when a provider rejected, throttled or failed five or more URLs in six hours. Open
Settings → AI & SEO → IndexNow → Indexing protection: each row shows the provider's answer and the next try. HTTP 403
from IndexNow means the key file is not served or the key changed (check `https://<site>/<key>.txt`); 422 means URLs
not on the key's host; Bing 400/401 usually means a wrong or revoked `BING_WEBMASTER_API_KEY` or a site not verified
in Bing Webmaster Tools. 429 and 5xx are retried by themselves with growing waits; if they persist, pause submissions
and try later. Rejected rows are not retried: fix the cause, then request the URLs again.

### Runbook: quota exhausted

`SeoIndexingQuotaExhausted` (info) means approved URLs wait because a provider's rolling 24-hour quota is used up. They
are sent when the window frees up; nothing is lost. If the quota set here is lower than the provider allows, raise
`INDEXNOW_DAILY_QUOTA` or `BING_WEBMASTER_DAILY_QUOTA` (the latter to the quota Bing Webmaster Tools shows); otherwise
approve fewer, more important URLs.
