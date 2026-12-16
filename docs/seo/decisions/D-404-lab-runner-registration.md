## D-404 The Linux Lab runner registers with the site and sends heartbeats over HTTPS (KAN-190, 2026-12-16)

- **Why.** Phase 17 of epic KAN-188 (D-403). The runner on `linux-lab` connects outbound only, so it needs a public
  HTTPS address to register with and report to. The site is the only public front door; the Lab Manager in seo-agent
  is reachable only inside the cluster. The owner asked for exactly one registered runner, credentials that are never
  shown in the CMS, and no new broker, service or cluster.
- **Decision.**
  1. The runner registry is a table, `lab_runner`, in the existing PostgreSQL. The site writes it; the Lab Manager reads
     it from Phase 18, so scheduling stays in one place.
  2. Registration uses an enrolment key: an ordinary API key with the new scope `lab:runner-enroll`, which only an
     admin can create. The workflow sends it to the runner on standard input, once. The site answers with a runner
     credential (`lr_…`), stores only its SHA-256 hash, and never shows it again.
  3. Only one runner can be registered at a time (a partial unique index). Registering again with the same name rotates
     the credential; another name is refused with 409 until the first is unregistered.
  4. The runner credential can only send heartbeats (version, active or paused, detected capabilities, host facts),
     read its own record and unregister. It cannot read or change anything else. Bodies are limited to 64 KiB and each
     runner to 30 requests a minute. Register, pause, resume and unregister are written to the audit log.
  5. The runner program (`lab-runner/`) uses only the Python standard library, calls only its configured https site,
     follows no redirects and runs no shell. Its contract is `docs/engineering/lab-runner-protocol.md`. It is installed
     by the role `moks_lab_runner` and the workflow "Linux Lab - Runner Management" in `k8s-deployments`.
- **What changed.** Migration `0118_lab_runner.sql` (table `lab_runner`) and its rollback; `src/lib/lab-runner/`;
  routes under `/api/v1/lab/runners/register` and `/api/v1/lab/runner/{heartbeat,self,unregister}`; scope
  `lab:runner-enroll` (admin only) in `src/lib/api-keys.ts` and the API key form; `lab-runner/` with its tests; a step
  in the `seo-agent` CI job; `lab-runner/` is part of no image (`scripts/changed-images.mjs`, `.dockerignore`); backups leave `lab_runner` out
  (`src/lib/backup/catalog.ts`, credential hashes). No job
  runs on the runner yet (Phase 18).
- **Rollback.** Unregister the runner (workflow action `unregister`), then revert the pull request and apply
  `src/db/rollback/0118_lab_runner.down.sql`. Nothing else reads the table yet.
- **Superseded** by D-405 on 2026-12-16: the registration and heartbeat API is retired (410); the code and migration
  0118 stay as history.
