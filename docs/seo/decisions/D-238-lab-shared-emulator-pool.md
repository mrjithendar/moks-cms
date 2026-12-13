## D-238 The lab's shared emulator pool (KAN-98, 2026-12-14)

- **Why.** Step 7 of the lab plan: heavy emulators (LocalStack, Redpanda, OpenSearch, Keycloak, the Google Cloud
  emulators) are too big to start in every lab run's pod, so they run once in namespace jithendar and every sandbox
  run uses them. The light ones are per-run sidecars (KAN-96).
- **Decision.** `seo-agent/app/execution/lab_pool.py` lists the pool: localstack (AWS), redpanda (Kafka API),
  opensearch, keycloak, gcp-pubsub and gcp-firestore. A sandbox run uses one when its command needs it (the same
  command scan as tools, plus text such as `gcloud pubsub` or `import boto3`) or names it with
  `lab:emulators=a,b`. The run's Job gets the emulator's address and test credentials as env (never replacing a
  value already set, so a KAN-96 sidecar's `AWS_ENDPOINT_URL` wins over the pool's). The run gets `emulators` (and
  `emulator_errors`) in its result, so the fact check can say "Verified on emulator".
  A cloud CLI call that an enabled pool emulator serves (e.g. `aws s3 ls` with localstack on) is run there instead
  of being marked "can't verify in the lab" (D-230); other cloud calls keep that warning.
- **One space per run, deleted at the end.** The lab runner makes and deletes it in the run's own pod, before and
  after the command, whatever the command did: LocalStack = its own AWS account (the access key is a 12-digit
  account id), S3 buckets with their objects and SQS queues deleted; Redpanda = topics named `lab-<run>-…`, deleted
  with one Kafka DeleteTopics request; OpenSearch = indices `lab-<run>-*`, deleted; Keycloak = realm `lab-<run>`,
  created and deleted; Pub/Sub and Firestore = project `lab-<run>`, its topics, subscriptions and documents deleted.
  A failed cleanup is reported, never fatal. Other LocalStack services keep the run's account until the pool
  restarts.
- **Off until the owner decides.** `SEO_LAB_POOL_EMULATORS` (empty = off) lists the emulators runs may use; the
  pool's Deployments in jithendar.com (`kubernetes/seo-agent-55-lab-pool.yaml`) start at 0 replicas with no memory
  or CPU set. Owner decisions (plan, step 7): pool memory and CPU, moto (sidecar) or LocalStack as the AWS
  default, which emulators to run. LocalStack's free image covers core services; some services need a
  `LOCALSTACK_AUTH_TOKEN` (an account with LocalStack).
- **Images.** Pinned by digest; each checked through its registry's API to have linux/amd64 and linux/arm64.
- **Network.** Only sandbox lab pods reach the pool (NetworkPolicy lab-pool); the pool reaches only DNS.
- **Left out.** vcluster (needs its own control plane and RBAC in the namespace: an owner decision), the Azure
  Service Bus emulator (needs a SQL Server container), the Event Hubs emulator (needs fixed entities in a config
  file, so no per-run space), Cosmos DB (amd64 only), Datastore/Bigtable/Spanner emulators (no per-project reset).
