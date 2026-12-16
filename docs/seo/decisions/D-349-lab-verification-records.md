## D-349 Lab verification records and "How we tested this" (Phase 10, 2026-12-16)

- **Why.** The owner's Phase 10 asked for evidence per tested code example (article, revision, block, command,
  environment, tool versions, image digest, exit status, sanitized output, expected and actual result, duration, time,
  checksum, outcome), seven outcomes where a skipped or unavailable test never becomes a pass, the trusted collector
  deciding the result, a reader-facing "How we tested this" section with no article-wide badge when only some examples
  were tested, and a reproducible PostgreSQL backup and recovery flagship with regression tests.
- **Already in place (not new here).** The lab and its isolation: sandbox and read-only Kubernetes Jobs with a one-time
  callback token, deny-all egress, CPU, memory and time limits, output caps, the tool cache, emulators, the warm pool and
  vclusters (D-202 onward); shared sessions and exports (KAN-126); fence markers and expected output (KAN-125); the
  per-command transcript (KAN-127, `document.lab_transcript`); secret redaction of lab output; weekly re-verification of
  published posts (D-291) with golden output (D-299) and recipes (D-301).
- **What changed.**
  1. *Verification records* (`seo-agent/app/execution/verification_record.py`). One record per marked block, built by
     the lab flow (`lab_verify.verification_records`) and kept on the draft as `document.verification_records` (Git
     articles: through `git_lab_report`, `records`, at most 50). Fields: schema, article and revision ids, block and a
     stable block id (`b{n}-{sha256[:8]}`), category (shell, Python, Kubernetes, Helm, Terraform, Docker, PostgreSQL,
     API, browser, configuration), mode, command, environment (name, image digest, arch, emulation, emulators, the
     conditions the transcript already names), tool versions from the lab catalogue, exit status, expected and actual
     result, expected and actual output (sanitized, 4000 characters), duration, time, outcome, reason, collector,
     cleanup and a sha256 checksum of the canonical record.
  2. *Outcomes decided by the collector.* `passed`, `failed`, `skipped`, `unsupported`, `environment_unavailable`,
     `evidence_expired`, `needs_human_verification`. A record is `passed` only when the transcript passed, nothing else
     classed the block, the collector is a trusted one (`lab-manager`, `local-demo`), an exit status was recorded and
     the block's markers accept it. Output mismatch is `failed`; syntax checked only is `needs_human_verification`; a
     block that never ran is `environment_unavailable`. A pass older than 30 days, or undated, becomes
     `evidence_expired`. Nothing in the article's text can make a block pass.
  3. *Cleanup evidence.* The lab manager's result now says whether the run's Job delete was accepted
     (`cleanup.job_deleted`) and the image digest, arch and emulation it ran with (`environment`).
  4. *Second sanitization at the page.* Besides the lab's redaction, records and the reader section remove cluster
     service names, run names, scratch paths, image digests, private addresses, bearer tokens, credentials in URLs and
     key-like strings.
  5. *"How we tested this"* (`src/lib/editorial/verification-summary.ts`, `src/components/HowWeTested.tsx`, on the
     article page). An expandable section with the verification date, environment, software versions, examples tested
     and passed out of the article's runnable examples, known limitations and each example's sanitized command and
     output. Only records whose command is still in the live text count; a newer weekly re-verification turns a broken
     command into Failed and refreshes a pass's date; "All N code examples passed" only when every runnable example has
     a current pass. Not on previews or members-gated pages. Collector, checksum, digests and cleanup stay internal.
  6. *Flagship.* `seo-agent/tests/fixtures/lab/postgresql-backup-recovery.mdx` (eight marked blocks covering the ten
     steps: isolated database, deterministic seed, backup, archive check, remove disposable rows, restore into a second
     server, compare counts and md5 checksums, record evidence, report, clean up), run by
     `seo-agent/app/execution/lab_demo.py` (`scripts/lab_flagship_demo.py`) with the lab's own session engine in a
     temporary folder: two private servers on Unix sockets only, a scrubbed environment, a time limit, the collector
     deciding outcomes, and cleanup verified (no process from the run left, folder removed). CI runs it
     (`tests/test_lab_flagship.py`, `LAB_FLAGSHIP_REQUIRED=1`, PostgreSQL programs installed only if the runner lacks
     them, no cluster created) and checks that a wrong expected output or a restore that loses a row never passes.
- **Not changed.** No migration (records live in the draft document, as `lab_transcript` does). No model call. The lab
  image, its limits and the production lab are unchanged; the flagship does not run in the production lab because the
  lab image has no PostgreSQL client or server (an owner decision: add them to the image, or keep the flagship in CI).
- **Rollback.** Revert the commit: older drafts never had `verification_records`, the page shows the section only when
  records exist, and the new `records` field of `git_lab_report` defaults to empty.

## Addendum: re-verify only when a post is due (G-PERF-3)

- **Decision.** The schedule dispatcher asks `/editorial/reverify/next` with `peek: true` before starting
  `reverify_published_flow`. With no post due and no Re-verify pressed, the slot is recorded `skipped` (migration
  `0103_schedule_skipped.sql`) and no run pod starts. The peek claims nothing and releases nothing. Any doubt (the peek
  fails, or an older web app answers without `due`) starts the flow as before, so a due post is never missed.
- **Rollback.** `src/db/rollback/0103_schedule_skipped.down.sql` after deploying the earlier code; the earlier code
  never sends `peek` and never writes `skipped`.
