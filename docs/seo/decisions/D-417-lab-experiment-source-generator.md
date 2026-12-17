## D-417 Experiment source generator: Terraform, Python and Go handlers, fixtures and harness from an approved specification (KAN-212, Phase 33, 2026-12-17)

- **Why.** Phase 33 of the Lab plan (KAN-188): once an experiment specification is approved (Phase 32, D-416), the Lab
  needs reviewable source to provision and test it: infrastructure, the two functions being compared, fixtures and a
  harness. The source has to be the same every time it is generated from the same inputs, and it must never carry a
  secret, a state file or a provider the infra policy does not allow.
- **What existed.** Phase 32 queues one `generate` stage job (`lab_experiment_stage`) for the approved digest. Phase 30
  (D-414) has the infra policy `lab-infra/v1` and `sourceDigest`/`labInfraApproval`, whose apply gate refuses a plan
  whose source changed. Phase 21 (D-407) pins Terraform 1.17.3 for the Lab image.
- **Decision.**
  1. **Generator** `src/lib/lab-experiments/generator/` (`lab-gen/v1`, module `lambda-pair/v1`). From the stored
     specification it writes, in a fixed order:
     - `handlers/python/handler.py` (standard library) and `handlers/go/main.go` (standard library, its own Lambda
       runtime loop on `provided.al2023`, arm64). Both run the same workload (parse the JSON event, SHA-256 the payload
       1000 times, return the digest and byte count) and return the same errors for invalid input. Both also read an
       event on standard input, so they can be compared off the cloud.
     - `terraform/modules/lambda-pair/v1` (one execution role with the specification's permissions boundary, the basic
       execution policy, one log group and one function per runtime, tags, reserved concurrency) and one root per
       memory size under `terraform/cells/<memory>`. Terraform is pinned to `= 1.17.3` and the AWS provider to
       `= 6.0.0`. There is no backend (the Lab gives the remote state at init, Phase 34) and no account number (given
       at plan time).
     - `build.sh`: reproducible packages (`dist/python.zip`, `dist/go.zip`; fixed timestamps, `-trimpath`, no build
       id, `zip -X -D`) and `dist/build-manifest.json` with the Go toolchain and package hashes.
     - `fixtures/payloads` (1 KiB and 64 KiB, generated deterministically), `fixtures/errors` (five invalid events) and
       `fixtures/expected`, computed by a TypeScript reference implementation of the workload.
     - `harness/run.py`: `plan` prints the seeded, interleaved schedule (every request is a Python/Go pair in a seeded
       order, so one runtime never runs after the other's batch); `parse-report` turns Lambda REPORT lines into records;
       `run` refuses outside the experiment's Lab Job, checks each output against the expected fixture before any timing
       is kept, and only invokes with `--execute`.
     - `README.md`, `.gitignore`, `harness/matrix.json` and `manifest.json` (every file with its SHA-256, the pins, the
       cells, the excluded cells and the **source digest** over all files).
  2. **Cells the policy refuses are excluded, with the reason.** `lab-infra/v1` allows at most 512 MB per function, so
     the recipe's 1024 MB cell is not generated; the manifest and README say why. Raising it is a reviewed policy change.
  3. **Validation** (`validate.ts`) before anything is stored as succeeded: forbidden files (state, plans, variable
     files, packages, `.terraform`, keys), a secret scan (access keys, private keys, tokens, credential settings),
     Terraform structure (balanced blocks, known top-level blocks), providers only from the policy and each pinned to one
     version, Terraform pinned, resource types in the policy, no provisioners, no backend, local modules only, no
     account literals, function names within 64 characters. Where the tools exist it also runs `gofmt -l`,
     `python3 -m py_compile` and `terraform fmt -check`; a missing tool is recorded as an unrun check, not a pass.
     `terraform validate` needs `terraform init` with the provider, which only the Lab can download, so it is recorded
     as unrun here and runs in the Lab Job (Phase 34).
  4. **Generate stage** (`stage.ts`): claims the queued (or failed) `generate` job of the approved digest after a drift
     check, records an attempt (generator and module versions, source digest, manifest digest, files, cells, excluded
     cells, findings, checks run and unrun) and keeps every earlier attempt, so failed validation evidence stays. In the
     same transaction, open plan approvals for the experiment that were made for another source digest are invalidated
     with the reason. Audit `lab.experiment.generate.succeeded|failed`.
  5. **Admin API** (admins only): `POST /api/admin/lab/experiments/:id/generate` runs the stage;
     `GET /api/admin/lab/experiments/:id/source` returns the regenerated files, manifest and validation (read only).
- **Pins.** The AWS provider version could not be checked against the registry from this workspace (the registry is
  not reachable here), so `6.0.0` is pinned as the first 6.x release and the lock file with provider hashes is made in
  the Lab (`terraform providers lock`). Changing a pin is a new generator version in a reviewed pull request.
- **Tests.** `tests/lab-experiments-generate.test.ts`: same inputs give the same files and source digest, another
  specification gives another; one root per allowed memory size, 1024 MB excluded with the reason; exact pins, the
  specification's boundary, no backend or account number; invalid Terraform, an unexpected provider, an unpinned
  provider, a provisioner, a remote module, secrets, state and package files and over-long names are rejected; gofmt
  and the Python compile check pass; the Python and Go handlers built from a clean checkout give the same output as
  the reference on every normal and error fixture; two clean `build.sh` runs give byte-identical packages; the harness
  schedule is deterministic and interleaved, REPORT lines parse, and `run` invokes nothing without `--execute` and
  refuses outside its Lab Job; the stage records attempts, keeps failed evidence, invalidates stale approvals, runs
  once; routes and admin-only access. The Go, zip and Python checks run where those tools are installed and are
  skipped otherwise. No cloud API is called and nothing is provisioned.
- **Rollback.** Revert the generator or module version and regenerate: the new source digest differs, so the stage
  invalidates every open approval made for the old source, and the Phase 30 apply gate refuses a plan whose source
  changed. Failed and earlier attempts stay on the stage row as evidence. No migration in this phase; nothing was
  provisioned, so nothing needs tearing down.
