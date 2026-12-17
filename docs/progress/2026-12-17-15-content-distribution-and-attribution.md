## Content distribution across channels, per-channel approval and attribution (D-429, KAN-224, Phase 45, 2026-12-17)

- New tables `content_distribution`, `content_distribution_receipt` and `content_distribution_suppression` (migration
  0138, rollback `src/db/rollback/0138_content_distribution.down.sql`, which keeps receipts), Drizzle definitions at
  the end of `src/db/schema.ts`.
- `src/lib/distribution/`: `config.ts` (availability per channel, off unless `DISTRIBUTION_LIVE_ADAPTERS=true` and the
  channel's credentials are set; RSS always available), `channels.ts` (previews from the approved revision: canonical
  link with campaign parameters, channel limits, channel-safe media and alt text, digest, idempotency key),
  `adapters.ts` (LinkedIn, X, newsletter via Mailchimp, RSS record, GitHub issue comment; injected `fetch`),
  `store.ts` (previews, edits, stale invalidation, admin approval of the exact digest, consent and suppression,
  atomic claim, retry/backoff, ambiguous → reconcile, park on expired credentials, resume per channel, rate limits,
  pause, rollback, follow-up), `attribution.ts` (receipts, GA4 referrals and key events, controlled visits, limits),
  `view.ts`.
- `src/lib/follow/mailchimp.ts`: `createCampaign` takes an optional saved segment; new `listMembers`,
  `createStaticSegment`, `findCampaigns` (additive; the D-187 announcement is unchanged).
- Queue job `content_distribution` registered in `src/lib/queue-flows.ts`. Resuming dispatch queues one run.
- Admin API `/api/admin/seo/distribution` (GET, PUT pause, POST rollback), `/deliveries` (POST preview; PATCH edit,
  approve, cancel, reconcile, resume, follow-up done, suppress), `/attribution` (GET report, POST controlled visits);
  admin only, same origin, rate limited, audited `distribution.*`.
- Editorial → Editorial Settings → Promotion: new "Distribution" part (`distribution.tsx`, `DistributionActions.tsx`).
  User guide entry `content-distribution` and settings reference group `promotion-distribution`.
- `.env.example`: `DISTRIBUTION_*`, `LINKEDIN_*`, `X_USER_ACCESS_TOKEN`, `X_ACCOUNT_HANDLE`, `GITHUB_CROSSLINK_*`
  (requires manual configuration).
- Tests: `tests/content-distribution.test.ts` (24, passing); `tests/user-guide.test.ts`, `tests/queue-flows.test.ts`,
  `tests/newsletter.test.ts`, `tests/media-alt-text.test.ts`, `tests/seo-intel-sync.test.ts`,
  `tests/seo-v2-drafts.test.ts`, `tests/seo-intel-cms.test.ts` passing. `npx tsc --noEmit`, eslint on the changed
  files, `node scripts/check-doc-ids.mjs` clean.
- Manual steps: nothing is sent until the owner configures a channel's credentials, sets
  `DISTRIBUTION_LIVE_ADAPTERS=true` on the deployment and an admin approves each delivery. No provider was called in
  this work; the adapters' payloads need checking against the live APIs (D-429 "Not wired").
