## News tables pruned again; style-review button removed (D-194, KAN-29/KAN-30, 2026-12-13)

- `src/lib/news/retention.ts` (new) `pruneNews`; called from `runRetention` in `src/lib/seo-intel/jobs.ts`.
- `src/components/news/StyleReviewButton.tsx` deleted; `src/app/admin/(growth)/content/profiles/page.tsx` no longer
  renders it; `docs/news/JOBS.md` updated.
- Tests: `tests/news-retention.test.ts` (prunes past retention, keeps items with an article or a label, keeps recent rows).
- Manual steps: none. The first daily retention run after release deletes the backlog since 0054; its counts are in the
  job's detail (`news`).
