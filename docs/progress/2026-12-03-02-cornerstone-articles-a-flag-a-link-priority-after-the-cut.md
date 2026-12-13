## Cornerstone articles: a flag, a link priority after the cut-off, a stale reminder (2026-12-03, owner plan item 10, D-127)

- **What changed.** (1) Posts have a **Cornerstone article** flag (migration `0050_cornerstone_posts.sql`,
  `post.cornerstone`), ticked in the editor under Search appearance and saved through the normal save path (version
  check, revision, audit; the REST API reads and writes `cornerstone`). It is not frontmatter and not a visible
  change (no purge, IndexNow or RAG sync on its own). Posts → **Cornerstone only** filters the list, which marks such
  posts. (2) Internal linking adds **`links.cornerstoneBonus`** (Settings → Search & SEO → Content & links; empty =
  no bonus, the owner sets it) to a cornerstone target's score after the relevance cut-off: it reorders targets that
  already qualify and never admits one below the cut-off; every limit still applies. The link graph lists cornerstone
  articles first. (3) A published cornerstone article whose last **substantive** update (`updated_at`, else
  `published_at`: moved only by "Substantive update" or a substantive SEO draft, never by autosaves or ordinary saves)
  is **`thresholds.cornerstoneStaleDays`** (180; 0 = off) or more days old becomes a `cornerstone_stale`
  recommendation (AI draft category freshness) and is listed in the weekly and monthly briefings (admin page, email
  text, CSV; the agent's PDF and narrative facts). A pending, unreviewed reminder that no longer applies is removed by
  the next recommendations run unless an SEO draft names it. (4) The SEO settings form saves an emptied optional
  number as null (`OPTIONAL_NUMBERS`).
- **Files.** `src/db/migrations/0050_cornerstone_posts.sql`, `src/db/rollback/0050_cornerstone_posts.down.sql`,
  `src/db/schema.ts`, `src/lib/posts.ts`, `src/lib/post-form.ts`, `src/app/admin/posts/{PostEditor,BulkPosts,page}.tsx`,
  `src/app/api/v1/_lib.ts`, `src/lib/seo-intel/{settings,settings-meta,internal-links,rules,data,recommendations,reports,drafts}.ts`,
  `src/components/seo/SettingsForm.tsx`, `src/app/admin/(growth)/{links,recommendations,reports/[id]}/page.tsx`,
  `src/lib/seo-agent/skills.ts` (tag help), `src/lib/user-guide.ts` (Cornerstone articles); agent
  `seo-agent/app/reports_pdf.py`, `seo-agent/app/crews/report.py`, `seo-agent/tests/conftest.py`,
  `seo-agent/tests/test_report_cornerstones.py` (new); `tests/cornerstone.test.tsx` (new). Docs:
  `docs/seo/INTERNAL_LINKING.md`, `docs/seo/DECISIONS.md` (D-127), `docs/seo/SCORING.md`, `docs/seo/REPORTS.md`,
  `docs/EDITOR.md`.
- **Commands.** `vitest run --maxWorkers=3` (whole suite, Node 26, PGlite): 153 files passed, 1 skipped; 1,690 tests
  passed. `npm run lint`: 0 errors (6 old warnings in `src/lib/reports/`). `npm run typecheck`: clean. Agent
  (`seo-agent/`, uv, Python 3.13): `ruff check app tests` clean, `mypy app` clean, `pytest` with a local pgvector
  PostgreSQL 17: 822 passed, 3 skipped, 7 failed (the LightGBM tests, missing `libomp` on this Mac; local only, as on
  master).
- **Not covered.** The v1 related-article candidates of the recommendation rules and the ML priority model's category
  features are unchanged (D-127). MDX files cannot set the flag.
- **After release (owner).** Tick Cornerstone article on your key posts. Set Cornerstone Bonus in Settings → Search &
  SEO → Content & links if you want internal linking to prefer them (empty = no bonus). Reminders start at 180 days
  (Scoring & rules → Cornerstone Stale Days).
