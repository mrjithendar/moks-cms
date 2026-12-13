## Lab: pool fallbacks, sidecar → pool hand-over, BuildKit image in GHCR (D-251, KAN-98, KAN-100, 2026-12-14)

- `.github/lab-emulator-images.txt`: `kafka-4.3.2`, `elasticsearch-9.5.7`, `buildkit-v0.35.2-rootless` (by digest,
  amd64 + arm64).
- `seo-agent/app/execution/lab_pool.py`: `FALLBACKS` (redpanda → kafka, opensearch → elasticsearch); `pool_env(…,
  fallbacks)`; Kafka Metadata v4 / DeleteTopics v1 helpers; `kafka` and `elasticsearch` cleanups.
- `seo-agent/app/execution/lab.py`: demand keys for the fallback Deployments; a primary that does not wake hands the
  run to its fallback (`pool_fallbacks`); `LAB_POOL_FALLBACK` in a Job whose sidecar hides pool env.
- `seo-agent/app/lab_runner.py`: `pool_takes_over()` puts the pool env back when a sidecar does not answer
  (`emulator_fallbacks`); sidecar and pool `emulators` / `emulator_errors` are merged, not overwritten.
- `seo-agent/app/execution/lab_build.py`, `seo-agent/app/config.py`: `LAB_BUILD_IMAGE` (GHCR copy) is the default of
  `SEO_LAB_BUILD_IMAGE`; the sidecar stays off.
- `seo-agent/app/flows/lab_verify.py`: `seo_lab_fallbacks_total{layer="emulator", to="pool_fallback"|"sidecar_to_pool"}`.
- Tests: `test_lab_pool_fallbacks.py` (new), `test_lab_build.py` (GHCR default, still off).
- jithendar.com: `lab-pool-kafka` and `lab-pool-elasticsearch` Deployments, Services and ScaledObjects in
  `kubernetes/seo-agent-55-lab-pool.yaml`.
