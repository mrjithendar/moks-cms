## D-241 Seven more emulators in the lab's shared pool (KAN-98, 2026-12-14)

- **Why.** D-238 shipped the cloud emulators of step 7; the plan also listed message brokers, an analytics
  database, identity providers and an observability set.
- **Decision.** `lab_pool.py` adds, with one space per run made and deleted by the lab runner:
  - rabbitmq: vhost `lab-<run>` (management API: created with permissions, deleted after).
  - nats: subjects `lab.<run>.…` (core NATS keeps no data; JetStream is off).
  - clickhouse: database `lab_<run>` (CREATE / DROP … SYNC over HTTP).
  - dex: OIDC issuer with a static client `lab` and a static user `lab@example.com`; in-memory storage, nothing per run.
  - openldap: OU `ou=lab-<run>,dc=lab,dc=local`, its whole subtree deleted (leaves first) after the run. The runner
    speaks LDAP itself (a small BER client in the standard library), because the lab image has no LDAP library.
  - prometheus: series labelled `lab_run="<run>"` (remote write or OTLP), deleted with the admin API's
    delete_series, then clean_tombstones.
  - otel-collector: OTLP endpoint with `lab.run=<run>` as a resource attribute; it only forwards to its debug log.
- **Off until the owner decides.** Same setting as D-238 (`SEO_LAB_POOL_EMULATORS`); jithendar.com Deployments
  at 0 replicas with no memory or CPU set; images pinned by digest and checked for amd64 and arm64.
- **Left out.** Loki, Tempo and Jaeger: no per-run delete API that works on a single-binary install (Loki's
  deletes need the compactor and retention settings, an owner decision). NATS JetStream: streams would need a
  per-run cleanup and storage. The ldap-utils CLI is not in the lab image, so `ldapsearch` lines are found but
  only run if the image gets it.
