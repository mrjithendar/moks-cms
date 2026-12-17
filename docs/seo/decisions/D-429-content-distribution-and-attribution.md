## D-429 Content distribution across channels, per-channel approval and attribution (KAN-224, Phase 45, 2026-12-17)

- **Why.** Phase 45 (KAN-224): distribute approved content to LinkedIn, X, the newsletter, RSS and GitHub cross-links
  and measure attribution. Detect which integrations are available and leave the others disabled; build previews from
  the approved revision with canonical links, channel-safe media, campaign parameters and accessibility text; tie each
  channel's approval to the exact content, audience, account and schedule; respect consent, suppression, unsubscribe
  and rate limits; reconcile ambiguous sends before any retry; report receipts, referrals and conversions with the
  limits of attribution.
- **What existed.**
  - Promotion (`src/lib/promotion/`): strategies and drafted posts per channel (`CHANNELS` with `maxChars`,
    `checkDraft`, `promoLink` with utm tags). Draft only: a person posts by hand; nothing calls a provider.
  - `src/lib/x-api.ts`: an app-only `X_BEARER_TOKEN` for topic discovery (D-150). It cannot post.
  - Follow/announce (D-187): the new-post email through Mailchimp (`src/lib/follow/mailchimp.ts`), once per post
    (`post_announcement.email_status`), double opt-in, addresses never stored; web push.
  - The site's RSS feed (`/feed.xml`, `src/lib/feed.ts`): canonical links, no campaign tags.
  - Publishing governance (Phase 12): `editorial_content_hash(post_id)`, `seo_editorial_calendar.approved_content_hash`,
    `seo_publication_audit` (approved / published / rolled_back with the content hash).
  - GA4 sync (`seo_ga4_page_daily`: landing page, day, default channel group, sessions, engaged sessions, key events).
    `src/lib/analytics.ts` `cleanLocation` sends GA4 the path only (keeps `?page=`), so utm parameters never reach GA4.
  - `src/lib/audit.ts`, the job queue (`src/lib/jobs.ts`, `queue-flows.ts`), `seoRoute` (admin, same origin, rate limit).
- **Gaps.** No automated posting at all, no per-channel approval, no idempotent dispatch or receipts, no suppression
  list for a channel send, no reconciliation of unknown outcomes, no per-delivery attribution (GA4 never sees the tags).
- **Decision.**
  1. **Availability** (`src/lib/distribution/config.ts`). Every external channel is off unless the deployment sets
     `DISTRIBUTION_LIVE_ADAPTERS=true` and the channel's own credentials are set (LinkedIn `LINKEDIN_ACCESS_TOKEN`,
     `LINKEDIN_AUTHOR_URN`, `LINKEDIN_API_VERSION`; X `X_USER_ACCESS_TOKEN`, `X_ACCOUNT_HANDLE`; newsletter the
     existing Mailchimp key and audience; GitHub `GITHUB_CROSSLINK_TOKEN`, `GITHUB_CROSSLINK_REPO`). A disabled channel
     shows why and the setting names it needs (never a value). RSS needs nothing: the feed already lists a published
     article; its delivery only records that, nothing is sent anywhere.
  2. **Previews from the approved revision** (`channels.ts`, `store.ts` `loadSource`). Only a published article whose
     publication date has passed, not deleted or redirected, whose canonical address is on this site, and, when it is
     under publishing governance, whose current content hash is the approved or published one. Previews carry the
     canonical link with `utm_source`, `utm_medium`, `utm_campaign=dist-<slug>`, `utm_id` (the delivery's id prefix),
     text cut to the channel limit (Promotion's limits), the cover only from the site's own origin (or configured media
     hosts) in an allowed type, and its alternative text (missing alt text blocks approval). noindex and members-only
     articles are allowed with a note.
  3. **Per-channel approval tied to the exact content** (`approveDelivery`). A digest (sha256 of post id, version and
     content hash, channel, audience, account, schedule, title, text, link, media) is stored; the admin approves the
     digest they saw, a check in the database requires `approved_digest = digest` for anything sendable, and an edit of
     the preview or of the article makes the delivery draft again or stale. Only a signed-in admin (not "system", not
     an API key without a person) can approve; each approval is audited (`distribution.approved`, notice) and queues
     the job at the schedule. One live delivery per article, channel, audience and account (unique index).
  4. **Dispatch** (`processDistribution`, queue job `content_distribution`). Idempotency key sha256(delivery id,
     approved digest), sent to providers where they accept a marker (GitHub comment marker, Mailchimp campaign title).
     Each delivery is claimed atomically (`approved|retry → sending`), so a duplicate event or second worker sends
     nothing more. Channels are independent: an error, a throttle or an expired credential in one leaves the others
     going. 429 → retry with backoff (Retry-After respected) up to `DISTRIBUTION_MAX_ATTEMPTS`; 401 → parked until the
     credential is renewed and an admin presses Resume <channel>; 5xx, timeout (`DISTRIBUTION_TIMEOUT_MS`) or a thrown
     adapter → `ambiguous`, never retried by itself; other 4xx → failed. Hourly per-channel limits
     (`DISTRIBUTION_RATE_*`). A changed configured account parks the delivery.
  5. **Reconcile before retry.** An ambiguous delivery is settled by a provider lookup (GitHub: comment with the
     marker; newsletter: campaign with the key in its title) or by an admin ("It was sent" / "It was not sent"); only
     "not sent" allows a retry. Audited (`distribution.reconciled`).
  6. **Consent, suppression, unsubscribe.** The newsletter goes only to `subscribed` members of the Mailchimp audience
     who are not on `content_distribution_suppression` (MD5 member hashes only, never addresses); unsubscribed,
     cleaned and pending members never. The send uses a static segment of exactly those members. Receipts keep counts
     (audience, eligible, no consent, suppressed), never an address. An article the D-187 announcement already emailed
     is not sent again.
  7. **Attribution** (`attribution.ts`). Receipts per channel; GA4 sessions, engaged sessions and key events by
     channel group for the article's landing page in the 28 days from the first send, with the 28 days before as a
     baseline; channels sharing a GA4 group are reported together. `classifyVisit` / `checkControlledVisits` check, for
     controlled visits with known URL, referrer and consent, which delivery or channel a visit belongs to and whether
     GA4 can see it. The limits are shown with every report (`ATTRIBUTION_LIMITS`): GA4 never receives the tags, shared
     groups, dark social unmeasurable, no-consent visitors uncounted, GA4 thresholds and lag, conversions are only GA4
     key events, newsletter and RSS receipts are not reads.
  8. **Admin.** Editorial → Editorial Settings → Promotion → Distribution (channels, Prepare preview, Edit, Approve
     this exact post, Cancel, reconcile buttons, Resume <channel>, Suppress newsletter recipients, Pause dispatch,
     Pause and cancel unsent, Mark followed up, receipts). API: `GET/PUT/POST /api/admin/seo/distribution`,
     `POST/PATCH /api/admin/seo/distribution/deliveries`, `GET/POST /api/admin/seo/distribution/attribution` (admin
     only, same origin, rate limited, audited `distribution.*`).
- **Rollback.** Pause dispatch (switch or `DISTRIBUTION_PAUSED=true`); "Pause and cancel unsent" also cancels every
  unsent delivery, keeps every receipt and flags sent, ambiguous and sending deliveries for a person's follow-up
  (audited as a warning). Nothing is deleted at a provider and nothing is reposted. Schema:
  `src/db/rollback/0138_content_distribution.down.sql` drops deliveries and the suppression list and keeps
  `content_distribution_receipt`.
- **Not wired / gaps.**
  - No provider has been called. The real adapters (`adapters.ts`) are tested only against fake `fetch`; their
    payloads follow the providers' public API shapes and must be checked once credentials exist. Requires manual
    configuration: `DISTRIBUTION_LIVE_ADAPTERS` and each channel's credentials (`.env.example`).
  - X posts text with the link (link card); media upload and X alt text are not implemented. LinkedIn posts an article
    link card; the cover is not uploaded. The preview's alt text is used where the channel shows it (newsletter HTML,
    GitHub comment).
  - X and LinkedIn have no lookup: an ambiguous send there needs a person to check and answer.
  - A delivery left in `sending` by a crashed worker is not picked up again automatically; it is shown, and rollback
    flags it for follow-up.
  - Per-delivery attribution is not possible with GA4 as configured (tags stripped). Keeping utm parameters in GA4
    page views is an owner decision (privacy notice, cleanLocation) and was not changed. Mailchimp opens and clicks are
    not imported.
  - No WebSub ping for RSS; RSS "delivery" is a record only.
  - The D-187 announcement and the newsletter channel are separate: only an announcement whose email was sent blocks
    the channel; a draft announcement campaign is not considered.
- **Final acceptance evidence.** `tests/content-distribution.test.ts` (24 tests, all passing on 2026-12-17): migration
  up/down with receipts kept; availability detection (all off by default, RSS on, X bearer token not enough); previews
  and exclusions (draft, future, deleted, redirected, edited after approval, canonical elsewhere); digest binding and
  stale approvals after an edit of the preview or the article; approval rules (admin only, digest seen, account,
  blocking checks); dispatch with mocks for every channel: duplicate events send once, consent and suppression, partial
  failure across channels, timeout → ambiguous, expired credentials → parked and resumed, lookup and human
  reconciliation, rate limit, pause, resume, schedule; rollback; controlled visits and the GA4 report; the real adapters
  against fake `fetch`; API and section render.
- **Outstanding approvals.** Before anything is sent, the owner must (a) configure credentials and set
  `DISTRIBUTION_LIVE_ADAPTERS=true` on the deployment, and (b) approve each delivery in the admin. Whether to keep utm
  parameters in GA4 is the owner's choice.
