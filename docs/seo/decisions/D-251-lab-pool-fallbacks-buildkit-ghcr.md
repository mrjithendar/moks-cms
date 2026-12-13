## D-251 Lab pool fallbacks (Redpanda → Kafka, OpenSearch → Elasticsearch), sidecar → pool hand-over, BuildKit image in GHCR (KAN-98, KAN-100, 2026-12-14)

- **Why.** Gaps in the lab plan (KAN-90) that needed no owner decision: the plan's pool fallbacks were not built,
  a sidecar that did not start was not covered by the pool emulator for the same service (D-238: the sidecar's env
  only wins), and the BuildKit image of D-239 was not in GHCR (owner rule 2026-12-14: emulator and lab images only
  from GHCR).
- **Pool fallbacks.** `lab_pool.FALLBACKS`: redpanda → kafka (Apache Kafka 4.3.2, KRaft, `lab-pool-kafka:9092`),
  opensearch → elasticsearch (Elasticsearch 9.5.7, security off, `lab-pool-elasticsearch:9200`). Same env keys as the
  primary, so the command does not change. The agent first waits for the primary as before; only when it has no Ready
  pod within `SEO_LAB_POOL_WAKE_SECONDS` does it wake the fallback (its own demand key, KEDA ScaledObject) and wait
  for it, at most the same wake time. If the fallback is Ready the run uses it: `LAB_POOL` names it (so the result and
  the "Verified on emulator" flag say `kafka` / `elasticsearch`), the result carries `pool_fallbacks`, and the primary's
  wake time-out is not an emulator error. If both fail, the run uses the primary's address and both time-outs are
  named. Per-run spaces as the primary: topics `lab-<run>-…` listed with Kafka Metadata v4 and deleted with
  DeleteTopics v1 (Kafka 4 dropped v0, KIP-896; standard library only); indices `lab-<run>-…` listed with
  `_cat/indices` and deleted by name.
- **Sizes (owner delegated emulator resources, 2026-12-14).** As their primaries: Kafka 500m / 1Gi with a 512 MB heap
  (Redpanda 500m / 1Gi), Elasticsearch 1 CPU / 1536Mi with a 512 MB heap (OpenSearch the same).
- **Sidecar → pool.** When a run has a sidecar and a pool emulator that set the same env (today only moto and
  LocalStack: `AWS_ENDPOINT_URL` and the AWS keys), the Job also gets `LAB_POOL_FALLBACK`, the pool values the sidecar
  hid. If that sidecar does not answer within its wait, the runner puts them back before the command, drops the
  sidecar's error and reports `emulator_fallbacks`. The pool emulator was already woken by the agent (the command
  needs it), so nothing else changes. LocalStack is off (D-245, needs the owner's auth token), so this hand-over is
  inert until the owner turns it on.
- **BuildKit image.** `moby/buildkit:v0.35.2-rootless` (the version tested in D-239) is in
  `.github/lab-emulator-images.txt`, copied to `ghcr.io/mrjithendar/lab-emulators:buildkit-v0.35.2-rootless` by digest.
  `SEO_LAB_BUILD_IMAGE` now defaults to that copy. The sidecar stays off: it still needs the owner's memory limit,
  state size and the seccomp/AppArmor `Unconfined` decision (D-239).
- **Wait.** With a fallback, a run can wait up to twice `SEO_LAB_POOL_WAKE_SECONDS` before its Job. The flow's HTTP
  timeout for `/internal/lab/run` does not count the pool wake (as before this change).
