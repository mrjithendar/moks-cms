## Lab: Prometheus metrics and Grafana dashboard for runs and the tool cache (D-241, KAN-95, 2026-12-14)

- `seo-agent/app/metrics.py`: `LAB_COMMANDS`, `LAB_VERIFIED_WITH`, `LAB_TOOL_INSTALLS`, `LAB_FALLBACKS`,
  `lab_tool_label`, `lab_failover_layer`.
- `seo-agent/app/flows/lab_verify.py`: `_count_run` and one count per command outcome.
- `seo-agent/app/tool_cache.py`: event counters and `GET /metrics`.
- Tests: `seo-agent/tests/test_lab_flags.py`, `seo-agent/tests/test_lab_tool_cache.py`.
- Elsewhere: jithendar.com #83 (Service + NetworkPolicy), k8s-deployments #99 (scrape job), monitoring dashboard.
