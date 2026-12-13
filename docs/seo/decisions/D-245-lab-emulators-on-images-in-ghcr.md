## D-245 Lab emulators on, their images only in GHCR, the pool scales from zero (KAN-96, KAN-98, 2026-12-14)

- **Why.** Owner, 2026-12-14: "should come up as required, SEO_LAB_EMULATORS all, resource you decide, keep emulator
  images in github repo only". The numbers below were chosen under that delegation (**owner delegated 2026-12-14**);
  the owner may change any of them.
- **Images.** `.github/lab-emulator-images.txt` lists every emulator image (9 sidecars, 12 pool images). Workflow
  `mirror-lab-emulators.yml` copies each with `skopeo copy --all --preserve-digests` to
  `ghcr.io/mrjithendar/lab-emulators:<tag>`: one package, every CPU type, the same digest as the source. It then checks
  each copy: digest unchanged, linux/amd64 and linux/arm64 both there. `lab_emulators.toml` and jithendar.com
  `seo-agent-55-lab-pool.yaml` name only those copies (`source` keeps where each came from; a test checks the toml
  against the list). The emulator ci-check on both CPU types pulls the GHCR copies.
- **Sidecars on.** `SEO_LAB_EMULATORS=all` (`all` = every emulator in the list). Each still starts only in a run whose
  command needs it. Sizes per emulator in the toml, requests = limits (the global `SEO_LAB_EMULATOR_CPU` / `_MEMORY`
  still override all when set):

  | emulator | CPU | memory | why |
  |---|---|---|---|
  | moto | 250m | 256Mi | Python server, all AWS models loaded lazily |
  | seaweedfs | 250m | 256Mi | `mini` runs master, volume, filer and S3 in one process |
  | azurite | 200m | 256Mi | Node.js, in-memory blobs of a test |
  | postgres | 250m | 256Mi | default shared_buffers 128 MB plus backends |
  | wiremock | 500m | 384Mi | JVM: the heap is a quarter of the limit; startup is CPU-bound |
  | fake-gcs | 100m | 128Mi | small Go server |
  | valkey | 100m | 64Mi | empty in-memory store |
  | mailpit | 50m | 64Mi | small Go server |
  | toxiproxy | 50m | 64Mi | small Go proxy |

  All nine in one run: 1.75 CPU, 1.8Gi. `SEO_LAB_EMULATOR_MAX_RUNS=4`: the three workers had about 3.9 CPU and 6.2Gi
  of unrequested allocatable each on 2026-12-14 (11.7 CPU, 18.6Gi); four worst-case runs (7 CPU, 7.3Gi with their lab
  containers) leave room for the pool and rollouts. Master-1 takes no lab pods.
- **Pool from zero.** Each pool Deployment has a KEDA ScaledObject (metrics-api, as D-237) on its own key of
  `/internal/lab/demand` (`lab-pool-opensearch`, …; `emulator_pool` stays the total), so a run wakes only the
  Deployments it needs. `SEO_LAB_POOL_WAKE_SECONDS` > 0: the agent waits, at most that long, for a Ready pod of each
  (listing pods: LDAP and Kafka speak no HTTP, and through the mesh a TCP connect succeeds with no pod behind it)
  before it creates the Job; the result carries `pool_wake`. Chosen: wake 240 s (KEDA polls every 30 s; OpenSearch
  and Keycloak take 60–90 s to start, a first pull more), idle time (`cooldownPeriod`) 600 s so the commands of one
  draft check share a warm pool.
- **Pool emulators on:** redpanda, opensearch, keycloak, gcp-pubsub, gcp-firestore, rabbitmq, nats, clickhouse, dex,
  openldap, prometheus, otel-collector. **Off: localstack**: its image needs `LOCALSTACK_AUTH_TOKEN` (owner-only);
  `aws` commands use the moto sidecar. Pool sizes (requests = limits) are in the pool manifest, e.g. OpenSearch
  1 CPU / 1536Mi with a 512 MB heap.
