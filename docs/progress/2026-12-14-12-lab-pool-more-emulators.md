## Lab: seven more shared-pool emulators (D-241, KAN-98, 2026-12-14)

- `seo-agent/app/execution/lab_pool.py`: rabbitmq, nats, clickhouse, dex, openldap, prometheus, otel-collector;
  per-run setup/cleanup for rabbitmq, clickhouse, openldap and prometheus; a minimal LDAP v3 client.
- Tests: `seo-agent/tests/test_lab_pool.py` (command detection, env, HTTP cleanups, a fake LDAP server).
- jithendar.com: `kubernetes/seo-agent-55-lab-pool.yaml` Deployments and Services at 0 replicas.
