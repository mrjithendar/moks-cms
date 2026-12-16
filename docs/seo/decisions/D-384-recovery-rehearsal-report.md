## D-384 Recovery rehearsal report: read-only evidence for a real-archive restore (KAN-185, 2026-12-16)

- **Why.** A backup nobody restored is not a recovery plan. The code rehearsal (`tests/backup-recovery-rehearsal.test.ts`,
  Phase 15) restores a small site into an empty database and bucket, but the production archive
  (`jithendar-com-backup-2026-12-16-054642-full.zip`) is encrypted with a key derived from `SETTINGS_ENCRYPTION_KEY`,
  which only the cluster holds, so its restore is an owner step in the throwaway namespace `restore-rehearsal`
  (docs/BACKUPS.md, "Recovery rehearsal"). The checks after that restore were shell one-liners that a person had to
  read; nothing produced a single pass or fail, the recovery time or the archive's age.
- **What changed.**
  1. `src/lib/backup/rehearsal-report.ts`: `compareRehearsal()` (pure) compares the rehearsal with the archive:
     every table's row count against `manifest.json`, every restored file's SHA-256 against its `uploads/` line in
     `checksums/SHA256SUMS`, and the restore job's own `backup_run` row (completed, signed, verified). Rules:
     `audit_log`, `backup_run` and `job` may only grow (the restore writes to them), `user` by one (the setup admin);
     fewer rows always fail; any other growth fails unless the owner declares it with a reason; a table the restore
     reported it does not restore is listed, not failed; files the archive does not list are noted, not failed. A
     restore refused for another `SETTINGS_ENCRYPTION_KEY`, or one that ran unsigned, fails with that reason. RTO is
     the restore job's duration (and from the start of the rehearsal when given), RPO the age of the archive's
     database snapshot when the restore started. `readPlainArchive()` re-hashes every entry of the downloaded plain
     copy against SHA256SUMS first, so a damaged download is reported rather than compared.
  2. `scripts/restore-rehearsal-report.ts` (`npm run rehearsal:report`): runs it from the owner's workstation against
     the rehearsal's PostgreSQL and MinIO through port-forwards, writes `report.json` and `report.md`, exits 0 / 1 / 2.
- **Read only by construction.** The database is read in one `REPEATABLE READ, READ ONLY` transaction with a
  statement timeout; the bucket goes through a store type that has only `list` and `read`; the archive is a local
  file. Cloudflare R2 and Amazon S3 endpoints are refused, so the report can never be produced from production's
  bucket by mistake. Bucket credentials come from the environment, not the command line; a connection string is
  masked in errors.
- **Not changed.** No migration, no setting, no admin page, no Kubernetes manifest. The restore itself stays the
  owner's step, from Admin → Backups in the rehearsal namespace, with production's key copied there and never written
  to disk. Rollback: revert the PR; the rehearsal's own rollback is deleting the namespace.
- **Files.** `src/lib/backup/rehearsal-report.ts`, `scripts/restore-rehearsal-report.ts`, `package.json`,
  `docs/BACKUPS.md` (steps 1, 5, 6, 7), `tests/backup-rehearsal-report.test.ts` (each rule on fixtures),
  `tests/backup-recovery-rehearsal.test.ts` (the report on a real restore: passes, then names a deleted file, a
  changed file, a lost row and undeclared growth).
