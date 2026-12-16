## Signed Lab evidence v3, countersigned by the CMS (D-408, KAN-195 with KAN-182, Phase 22, 2026-12-16)

- The Lab Manager signs each run's evidence with a per-run key derived from `SEO_LAB_EVIDENCE_KEY` (seo-agent only)
  after checking the run against what it saw (Job UID and attempt, node in the Lab target, image digest, times, output
  and capture limits, no secret left in the output). The envelope binds article, revision, block items, target, mode,
  kind, Job, image and recipe digests, OS, architecture, emulation, tools, times, exit codes, output digests, captures
  and cleanup. `seo-agent/app/execution/lab_evidence.py` (new); small hooks in `lab.py` (`_attempt_job` records the
  Job's UID and node), `kube.py`, `main.py` (`/internal/lab/run` attaches it; `POST /internal/lab/evidence/verify`),
  `metrics.py`, `webapp.py`, `verification_record.py` (`lab_evidence_id` only when present).
- The CMS checks the subject, freshness, expiry, captures (R2 upload with the same sha256) and replay, asks the Lab
  Manager to confirm the signature and countersigns with its own key (`LAB_EVIDENCE_COUNTERSIGN_KEY`):
  `src/lib/lab/signed-evidence.ts`, `src/lib/lab/evidence-ingest.ts` (new), route `POST /lab/evidence` in
  `internal-server.ts`, `moks_lab_evidence_total` in `metrics.ts`. Readers get the `signed` level only for a
  countersigned, unchanged, unexpired row that matches the record's command, block and output
  (`verification-summary.ts`); anything else falls back to v2/v1 as before. Emulation is always named as emulation.
- Migration 0120 (`lab_signed_evidence`) with rollback `src/db/rollback/0120_lab_signed_evidence.down.sql`;
  `LAB_EVIDENCE_INGEST=off` stops new writes.
- Tests: `seo-agent/tests/test_lab_evidence.py` (37), `tests/lab-signed-evidence.test.ts` (32, including a pinned
  Python envelope so both languages hash it the same), `tests/migration-0120.test.ts` (1).
- Manual steps (owner): create both keys as Secrets (seo-agent and web, never the Lab namespace), set
  `SEO_LAB_TARGET_NODES` to the Lab worker's node name, deploy, run migration 0120. Captures stay staff-only until a
  redaction check exists. Not merged or deployed.
