## Recovery rehearsal report for the real-archive restore (KAN-185, D-384, 2026-12-16)

- New `scripts/restore-rehearsal-report.ts` (`npm run rehearsal:report`) and `src/lib/backup/rehearsal-report.ts`:
  after the owner restores a real archive into namespace `restore-rehearsal`, the report compares row counts with
  `manifest.json`, restored files' SHA-256 with `checksums/SHA256SUMS`, and the restore job's record (signed,
  verified), and records RTO and RPO. Read only: one READ ONLY transaction, list and read on the bucket, R2 and S3
  endpoints refused. Writes `report.json` and `report.md`; exit 0 pass, 1 problem, 2 could not run.
- docs/BACKUPS.md "Recovery rehearsal": step 5 runs the report, step 6 records the evidence (the shell checks kept as
  a fallback), the RTO start is noted in step 1.
- Tests: `tests/backup-rehearsal-report.test.ts` (13 tests, each rule on fixtures, a wrong key included) and a second
  test in `tests/backup-recovery-rehearsal.test.ts` (the report on a real restore through the job handler).
- Also run by hand against a real PostgreSQL 16 and an S3-compatible test server (moto, not MinIO) with a
  hand-made plain archive: PASSED with exit 0; after deleting a file, changing a file and deleting a row, FAILED with
  exit 1, naming each.
- No migration, no setting, no admin page. Owner step still open: the real-archive restore (needs the cluster key).
