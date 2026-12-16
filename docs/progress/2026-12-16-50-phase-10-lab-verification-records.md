## Phase 10: Engineering Lab verification records (D-349, 2026-12-16)

- **What changed.** Every marked code block the lab checks now gets a verification record (article, revision, block,
  command, environment, tool versions, image digest, exit status, sanitized output, expected and actual result,
  duration, time, checksum) with one of seven outcomes, decided by the trusted collector; a skipped, unsupported or
  unavailable test is never a pass, and a pass older than 30 days is Evidence expired. Live posts with records show
  readers an expandable "How we tested this" section, with no article-wide claim unless every runnable example passed
  and nothing internal shown. A PostgreSQL backup and recovery fixture runs end to end in two private local servers
  (Unix sockets only) in CI, with verified cleanup, and broken variants of it never pass.
- **Not new.** The lab's isolation, limits, sessions, markers, transcript, redaction and weekly re-verification (see
  D-349 "Already in place").
- **Files.** `seo-agent/app/execution/{verification_record,lab_demo,lab}.py`, `seo-agent/app/flows/{lab_verify,draft_images}.py`,
  `seo-agent/scripts/lab_flagship_demo.py`, `seo-agent/tests/{test_verification_records,test_lab_flagship}.py`,
  `seo-agent/tests/fixtures/lab/postgresql-backup-recovery.mdx`, `src/lib/editorial/{verification-summary,git-import}.ts`,
  `src/components/HowWeTested.tsx`, `src/lib/pages/article.tsx`, `src/lib/user-guide.ts`,
  `tests/verification-summary.test.tsx`, `.github/workflows/ci-moks-cms.yml`, `docs/seo/decisions/D-349-lab-verification-records.md`,
  `docs/engineering/implementation-progress.md`.
- **No migration, no model call, no production change.** The production lab image has no PostgreSQL programs, so the
  flagship runs in CI and locally, not in the production lab (owner decision).
