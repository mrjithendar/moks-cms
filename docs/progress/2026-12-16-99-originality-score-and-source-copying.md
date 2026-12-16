## Originality score and source copying (D-389, KAN-171, 2026-12-16)

- New: `src/lib/editorial/quality/shingles.ts`, `originality.ts`, `originality-baseline.ts`,
  `seo-agent/app/flows/shingles.py`, `scripts/originality-baseline.ts`, shared fixture
  `seo-agent/tests/fixtures/shingles.json`.
- Changed: `src/lib/editorial/quality/checks.ts` (checks `source_copying` and `originality_score`, `quality-v3`,
  `source_copying` critical), `facts.ts` (closest published post by shingles from the same corpus read), `settings.ts`
  and `QualitySettingsCard.tsx` (Originality card), `settings-summaries.ts`, the user guide (`user-guide.ts`,
  `user-guide-settings.ts`), `seo-agent/app/flows/writing.py` (`copied` issue) and `draft_topic.py` (passes the
  research sources).
- Tests: `tests/originality.test.ts` (fixture parity with Python, the writer's phrase lists, scoring, the checks,
  settings, the baseline and a quality run on PGlite storing the score); `seo-agent/tests/test_shingles.py`. The new
  test file fails on master (modules missing).
- No migration. No model calls. Browser tests not run locally: the sandbox cannot download Playwright browsers.
- Manual step (owner, optional): run the baseline against a copy or with a read-only role and pick the minimum from it.

## Update: Generic wording in the editor (writing-quality-10)

- New editor-scope article rule `generic_content` ("Generic wording", a warning): a stock introduction, or two or more
  filler phrases at one or more per 100 words of prose. Editor only, so stored audit scores do not change.
- Regression case writing-quality-10 keeps its original input and assertion (the finding is reported) and its
  known-failure marker is off. A warning is the intended outcome under KAN-171's acceptance criteria; the case and
  D-400 say so (`note`). New cases: -14 (filler through the quality run: Originality score warns) and -15 (specific
  writing: no Generic wording finding).
- Tests: tests/originality.test.ts 43; regression, live SEO analysis and user guide suites pass.
