## Lab experiment code publication (D-421, KAN-216, Phase 37, 2026-12-17)

- `publish/bundle.ts`: deterministic bundle of spec (owner and account withheld), locks, generated source, sanitised
  results, cost, evidence links, teardown report and `reproduce.sh` (fixtures only; refuses a paid apply).
- Checks block the bundle: path allowlist, state/plan/credential/package/media files, secret and account scan, size
  limits, evidence present in R2 with the recorded size.
- Migration 0131 `lab_publication` with rollback that refuses while rows exist.
- Owner approves the exact digest; submit pushes one commit to `lab/<experiment>` and opens or reuses one pull
  request; missing repository waits and alerts once; rejected push retries; `LAB_PUBLISH=off` pauses.
- Pull request events apply once per delivery; merge commit immutable; article revision linked only after merge.
- KAN-215 follow-up: FFmpeg pinned in the GUI image with a CI render from a real recording; the Lab Manager posts
  captures and renders to `POST /internal/seo-agent/lab/experiments/:id/media` (`LabManager.send_media`,
  `python -m app.execution.lab_media upload`).
- Tests: `tests/lab-publication.test.ts`, `seo-agent/tests/test_lab_media.py`.
- Open: moks-lab repository and token not confirmed (no push made); no webhook receiver; nothing runs on linux-lab.
