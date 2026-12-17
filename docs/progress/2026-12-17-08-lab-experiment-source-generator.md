## Experiment source generator: Terraform, Python and Go handlers, fixtures and harness (D-417, KAN-212, Phase 33, 2026-12-17)

- Generator `src/lib/lab-experiments/generator/` (`lab-gen/v1`, module `lambda-pair/v1`): Python and Go handlers with
  the same workload and errors, a Terraform module and one root per allowed memory size (Terraform `= 1.17.3`, AWS
  provider `= 6.0.0`, no backend, no account number), reproducible `build.sh`, deterministic fixtures with expected
  outputs, the benchmark harness and a manifest with the source digest.
- 1024 MB is excluded with the reason (`lab-infra/v1` allows up to 512 MB).
- Validation: forbidden files, secret scan, Terraform structure, providers and pins, resource types, provisioners,
  backends, remote modules, account literals, name lengths; gofmt, Python compile and `terraform fmt` where installed.
  `terraform validate` is recorded as unrun (it runs in the Lab Job, Phase 34).
- Generate stage takes Phase 32's queued job, records every attempt (failed evidence kept) and invalidates open plan
  approvals made for another source digest.
- Admin API `POST /api/admin/lab/experiments/:id/generate`, `GET /api/admin/lab/experiments/:id/source`.
- Tests: `tests/lab-experiments-generate.test.ts` (handlers compared on normal and error fixtures from a clean
  checkout, reproducible packages, invalid Terraform, providers and secrets rejected, digests stable). No cloud calls.
- Open: provider lock file and `terraform validate` happen in the Lab; nothing is provisioned until Phase 34.
