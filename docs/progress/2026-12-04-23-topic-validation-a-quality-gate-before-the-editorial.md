## Topic validation: a quality gate before the editorial calendar (D-161, 2026-12-04)

- **Why.** The owner asked for a check on each topic before it reaches the calendar, and for a suggestion to update an
  existing article (Content audit or Technical SEO) when one already covers it. "Next.js vs Traefik" was planned and
  drafted although Search Console already showed "next.js vs traefik" on /projects/nextjs-site-on-kubernetes
  (position 10.5).
- **What changed.**
  - Settings → Editorial calendar → Topic validation (`editorial_validation`): switch (off by default), minimum Search
    Console impressions and minimum search volume (empty), what to do without demand data (let through).
  - `shortlist` validates each topic it would select (a person's Select too): an article in the top 20 for its query →
    `content_update` recommendation on it (Content audit, Recommendations); two or more → `cannibalization`
    (Technical SEO → From topic validation); below a demand minimum → rejected. News is only checked for repeats.
  - Topics → "Update instead" lists routed topics with where their suggestion is; **Add anyway** skips the checks for
    one topic (audited) and starts selection.
  - Migration 0072: `validation`, `validated_at`, `recommendation_id` on `seo_topic_candidates`, status `routed`.
  - `storeCandidate` is the one writer of recommendations (daily rules and the gate). `TOP_POSITIONS` (20) is shared
    with the content-gap rule.
  - editorial_selection_flow's score step logs what validation decided. Metric
    `moks_editorial_topic_validation_total{outcome}`.
- **Files.** `src/lib/editorial/validation.ts` (new), `src/lib/editorial/ranking.ts`, `src/lib/editorial/discovery.ts`,
  `src/lib/seo-intel/recommendations.ts`, `src/lib/seo-intel/rules.ts`, `src/lib/seo-intel/drafts.ts`,
  `src/lib/metrics.ts`, `src/app/api/admin/editorial/validation/route.ts` (new),
  `src/app/api/admin/editorial/topics/[id]/route.ts`, `src/app/admin/settings/sections/topic-validation.tsx` (new),
  `src/components/editorial/TopicValidationCard.tsx` (new), `src/app/admin/(growth)/calendar/topics/page.tsx`,
  `src/app/admin/(growth)/technical/page.tsx`, `src/app/admin/(growth)/recommendations/page.tsx`,
  `src/lib/settings-areas.ts`, `src/lib/user-guide*.ts`, `src/lib/seo-agent/skills.ts`,
  `src/db/migrations/0072_topic_validation.sql`, `src/db/rollback/0072_topic_validation.down.sql`,
  `seo-agent/app/flows/editorial_selection.py`, tests, `docs/seo/EDITORIAL_AUTOMATION.md`, `docs/SETTINGS.md`,
  `docs/seo/DECISIONS.md`.
- **Commands run.** `vitest run tests/editorial-validation.test.ts` (15 new) and 20 related suites: 206 passed. `tsc
  --noEmit`, `eslint` on the changed files: clean. seo-agent `pytest` test_editorial_selection, test_contract,
  test_editorial_discovery, test_skills, test_editorial_feedback: 36 passed; `ruff check`: clean.
- **Manual steps.** After release: switch it on in Settings → Editorial calendar → Topic validation and set the demand
  minimums if wanted. Nothing changes until then.
