## Indexing protection: approval-gated submissions and an indexing audit with fixes (D-426, KAN-221, Phase 42, 2026-12-17)

- New migration 0135 (`seo_indexing_submission`, `seo_indexing_receipt`, `seo_indexing_status`; rollback
  `src/db/rollback/0135_seo_indexing_protection.down.sql` drops the queue and the indexing state, keeps receipts),
  Drizzle definitions at the end of `src/db/schema.ts`.
- `src/lib/indexing/`: `config.ts` (providers, quotas, backoff, pause env), `settings.ts` (pause and routing switches),
  `eligibility.ts` (public, published, canonical, own-origin URLs only; reasons for the rest), `providers.ts`
  (IndexNow reused, Bing Webmaster URL Submission off unless `BING_WEBMASTER_API_KEY`), `queue.ts` (request, approve,
  cancel, process with dedupe, quotas, backoff and receipts; inspection-only indexing state), `audit.ts` (canonical
  loops, chains and redirects, malformed JSON-LD, report rows with page and fix), `view.ts`.
- Changed: `seo-intel/submission.ts` (automatic IndexNow and sitemap submissions go to the approval queue only when
  the new setting is on, default off; URL Inspection records the indexing state; `seo_submit` payload kind
  `indexing`), `seo-intel/technical.ts` (JSON-LD block errors, broken link targets, indexing audit findings stored
  with the scan), `metrics.ts`, `docs/seo/prometheus-alerts.yml` (+ regenerated `alerts-for-minikube-repo.yaml`),
  `.env.example`, user guide.
- Admin: Settings → AI & SEO → IndexNow gains Indexing protection, Receipts and indexing state, and Indexing audit:
  pages and fixes; API `/api/admin/seo/indexing` and `/api/admin/seo/indexing/submissions` (admins only, audited).
- Tests: `tests/indexing-protection.test.ts`.
- Requires manual configuration: `BING_WEBMASTER_API_KEY` (and `BING_WEBMASTER_DAILY_QUOTA`) for Bing; the owner's
  choice whether automatic submissions should require approval (setting off keeps today's behaviour).
- Checks run: `npm run site` (ok); `npx vitest run --maxWorkers=2` on `tests/indexing-protection.test.ts`,
  `tests/user-guide.test.ts`, `tests/seo-v2-submission.test.ts`, `tests/seo-intel-technical.test.ts`,
  `tests/seo-ai-crawlers.test.ts` (5 files, 114 tests passed) and `tests/observability.test.ts`,
  `tests/alertmanager-webhook.test.ts`, `tests/editorial-metrics.test.ts`, `tests/publishing-approval-integrity.test.ts`,
  `tests/seo-intel-sync.test.ts`, `tests/error-handling.test.ts` (6 files, 77 passed); `npx next typegen && npx tsc
  --noEmit` (clean); `npx eslint` on changed files (clean); `node scripts/check-doc-ids.mjs` (ok);
  `python3 scripts/build-alerts.py` (38 rules; promtool not installed, structural checks only). Not deployed.
