## D-421 Lab experiment code publication: a checked, owner-approved bundle on a review branch, never a rerun (KAN-216, Phase 37, 2026-12-17)

- **Why.** Phase 37 of the Lab plan (KAN-188): a reader of an experiment's article must be able to reproduce it. The
  code, the results and how the infrastructure was torn down have to be published together, from the run that was
  actually measured, without the owner's account, state or credentials, and only after the owner has looked at
  exactly what will be published.
- **What existed.** Phase 33 (D-417) generates the experiment's source deterministically and records its digest on
  the run; Phase 34 (D-418) records a run's teardown and verifies an empty inventory; Phase 35 (D-419) keeps immutable
  raw records and versioned summaries; Phase 36 (D-420) keeps approved media in R2. Nothing assembled or published a
  bundle.
- **Decision.**
  1. **A bundle is a pure function of stored data** (`publish/bundle.ts`, `lab-publish/v1`): `README.md`,
     `TEARDOWN.md`, `spec.json` (teardown owner and account withheld; digest of the stored spec), `locks.json` (the
     generator's pinned versions), `evidence.json` (approved media links with sha256 and size), `reproduce.sh`,
     `results/summary.json`, `results/cost.json` (measured and projected, labelled), `results/raw.jsonl` (request
     ids dropped) and the generated `source/` exactly as the run used it. No clock, network or environment is read,
     so the same run gives the same digest.
  2. **Only a verified run.** Prepare needs a completed, succeeded run whose teardown verified an empty inventory, a
     `valid` current summary of that run's raw records, and a generator that still produces the run's source digest.
     Anything else is refused (409).
  3. **Checks block, never edit.** Every path must be on an allowlist; Terraform state, plans, provider caches,
     tfvars, credential files, keys, built packages and media files are refused by name. Every file is scanned with the
     media secret scan plus the account's reference, the run's state bucket and key, account ids and ARNs, and the
     withheld owner. Size limits: 512 KiB a file, 6 MiB for `raw.jsonl`, 10 MiB and 400 files in all. Each evidence
     link is checked in R2 (present, same size). Any finding stores the bundle as `blocked`.
  4. **The owner approves the digest they saw.** `approve` takes the bundle digest; a different digest, or a blocked
     bundle, is refused. The same bundle prepared again is the same row, and its evidence links are checked again, so
     a bundle blocked by storage becomes ready once storage is fixed. A new bundle supersedes earlier unmerged ones.
  5. **Scoped Git integration** (`publish/git.ts`): one repository (`LAB_PUBLISH_REPO`, default
     `mrjithendar/moks-lab`), a token for that repository only (`LAB_PUBLISH_GITHUB_TOKEN`), one review branch per
     experiment (`lab/<experimentId>`), the bundle under `experiments/<experimentId>/`, one commit per submission and
     one pull request per branch, reused on retry. Nothing is merged, force-pushed or deleted from the CMS. If the
     repository or access is missing the publication waits and the owner is alerted once; a rejected push is
     `failed` and can be retried. Submitting reads stored data only; it never reruns infrastructure.
  6. **Pull request state.** Events (`action: event`) apply once per delivery id; `sync` reads the pull request
     instead. A merge records the immutable merge commit, which later events cannot change. An article revision of a
     post can be linked only after the merge.
- **Storage.** Migration `0131_lab_publication.sql` (`lab_publication`): experiment, run, summary, digest, publish
  version, files, findings, status (`blocked | ready | approved | submitted | failed | merged | closed |
  superseded`), repository, branch, directory, commit, pull request, merge commit, deliveries, article link,
  attempts, last error, approver and times. The rollback refuses while any publication exists ("export them before
  dropping the table").
- **API** (admin): `GET /api/admin/lab/experiments/:id/publication` (rows without file bodies; `?publication=<id>`
  lists the files); `POST` with `action` `prepare`, `approve`, `submit`, `event`, `sync` or `link`.
- **Rollback.** `LAB_PUBLISH=off` pauses submissions (503); prepared and approved bundles stay for a later retry, and
  what is already in Git and the experiment's cleanup are left as they are.
- **Tests.** `tests/lab-publication.test.ts`: the real generated source of the Phase 33 fixture passes every check and
  withholds owner and account; `reproduce.sh` passes from a clean checkout with fixtures and refuses a paid apply;
  unverified runs and invalidated summaries; broken and resized evidence; digest approval; kill switch; missing
  repository (waiting, alerted once); rejected push and retry; event replay and immutable merge; sync; article link;
  routes; migration rollback.
- **Open.**
  - The real push needs the owner's yes: the repository `mrjithendar/moks-lab` has not been confirmed to exist, and no
    token is configured. Nothing has been pushed.
  - `locks.json` records the generator's pinned versions; the generated source has no lock files of its own.
  - There is no webhook receiver; pull request state comes from `event` (posted by an operator or a later receiver)
    or `sync`.
  - A merged row is never superseded; preparing a new bundle after a merge starts a new review branch commit on the
    same branch.
