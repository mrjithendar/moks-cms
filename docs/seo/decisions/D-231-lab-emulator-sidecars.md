## D-231 Emulators run beside a lab command, in its own pod (KAN-96, 2026-12-14)

- **Why.** Step 5 of the lab plan: cloud and service commands should run against something instead of stopping at
  `--help`. Light emulators belong to one run: they start clean, answer only inside that run's pod and go with it.
- **Decision.** `seo-agent/app/data/lab_emulators.toml` lists nine emulators: moto (AWS APIs), SeaweedFS (S3-compatible
  storage), Azurite (Azure Storage), fake-gcs-server (Google Cloud Storage), PostgreSQL 17, Valkey, Mailpit (SMTP),
  WireMock (HTTP mocks) and Toxiproxy (network faults). Each image is pinned by digest, and both linux/amd64 and
  linux/arm64 were checked to exist in its manifest list. A sandbox run gets the emulators its command needs, found
  by the command scan (`aws` or `boto3` → moto, `gsutil` → fake-gcs, `az storage` → azurite, `psql` → postgres,
  `redis-cli` → valkey, …) or named by the writer with the fence attribute `emulators="postgres,valkey"` (removed from
  the article like `verify`). LabManager adds each as a **native sidecar** (init container with `restartPolicy:
  Always`) of that run's lab pod, with the same limits as the lab container (user 10001, read-only root, no
  capabilities; only its `writable` folders, each an emptyDir). The lab container gets the wiring env
  (`AWS_ENDPOINT_URL`, `STORAGE_EMULATOR_HOST`, the Azurite development connection string, `PGHOST`, `REDIS_URL`, …)
  with fake credentials only, and `LAB_EMULATORS`; the runner waits until each answers on 127.0.0.1 (at most the pod
  start time, `SEO_LAB_START_TIMEOUT_SECONDS`) before the command's own time starts.
- **Network.** Emulators are in the run's pod, so the pod's NetworkPolicy (`seo-lab-sandbox`: no ingress; egress
  DNS, the agent and the tool cache only) covers them: they are offline and only the lab container reaches them.
- **Owner settings (off until set).** `SEO_LAB_EMULATORS` (the emulators runs may get; empty = none ever start),
  `SEO_LAB_EMULATOR_CPU` / `SEO_LAB_EMULATOR_MEMORY` (per emulator, requests = limits; empty = not set) and
  `SEO_LAB_EMULATOR_MAX_RUNS` (runs with emulators at once; 0 = no limit of its own; a run that cannot get a slot
  within the pod start time is "did not start").
- **Fact-check.** A command that passes on an emulator gets D-230's warning "Verified on emulator, not the real
  service: moto". A command that fails while an emulator it needs is off or did not start is "Not verified: the
  emulator it needs is not available (…)", a warning, never an error. The writer is told which emulators are on.
- **CI.** The PR lab image job runs `lab_emulators.py ci-check` on amd64 and arm64: every emulator starts from its
  pinned image the way the pod runs it (`--user 10001`, `--read-only`, tmpfs for its writable folders, no
  capabilities) and its `check` runs from the built lab image in the emulator's network namespace (as in the pod).
- **Left out.** MinIO: its official images left Docker Hub and quay.io in 2025 (only third-party rebuilds remain), so
  SeaweedFS stands in for S3-compatible storage. Cosmos DB emulator: amd64 only. Images come from their upstream
  registries, pinned by digest; a GHCR mirror needs each new package set public by hand (owner).
- **Not yet.** The lab image has no `aws`, `psql`, `redis-cli` or `boto3`, so today the emulators serve `curl`,
  Python's standard library and httpx/requests; adding those clients is a lab tool list change. The fallback between
  a sidecar and the shared pool comes with step 7 (KAN-98).
- **Checked live (2026-12-14).** One lab Job with all nine emulators as native sidecars, in namespace jithendar with
  the live sandbox template (Istio native sidecar, STRICT mTLS, user 10001, read-only root, NetworkPolicy
  `seo-lab-sandbox`): every emulator answered on 127.0.0.1 within 1 s of the lab container starting and passed its
  `check` (9 of 9), and the pod finished `Succeeded`, so a Job with native sidecars still completes.
