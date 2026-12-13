## D-241 Lab runs and the tool cache are Prometheus metrics, shown on one Grafana dashboard (KAN-95, 2026-12-14)

- **Why.** The lab plan asks for panels KAN-95 left out: installs per tool, cache hit rate, fallbacks by layer,
  skipped downloads, cache wake time, and lab runs by outcome. Only the wake time (`seo_lab_service_wake_seconds`,
  D-237) was a metric; the rest were JSON log lines (`res["installed"]`, `fallbacks`, `failover`, the cache's
  `tool_cache_served` lines).
- **Decision: agent side.** `app/metrics.py` gains `seo_lab_commands_total{outcome}`,
  `seo_lab_verified_with_total{kind}`, `seo_lab_tool_installs_total{tool,outcome}` and
  `seo_lab_fallbacks_total{layer,to}`. Only `app/flows/lab_verify.py` counts them, from the result each lab command
  returns. `app.metrics` (prometheus_client) stays out of every file `Dockerfile.lab` copies; a tool name that is not
  on the tool list counts as `other`, so labels stay a fixed set.
- **Decision: tool cache.** `app/tool_cache.py` counts each event it already logs and serves `GET /metrics` in the
  Prometheus text format using only the standard library: `lab_tool_cache_events_total{event,tool,source}`,
  `lab_tool_cache_served_bytes_total{source}`, `lab_tool_cache_skipped_files`. Prometheus finds it through the
  headless Service `lab-tool-cache-metrics` (jithendar.com), job `lab-tool-cache` (k8s-deployments). While KEDA holds
  the cache at zero pods there is no target, and its counters restart with each pod (the panels use `increase`).
- **Dashboard.** `dashboards/private/Jithendar.com/jithendar-com-lab.json` in mrjithendar/monitoring (/grafana/d/jithendar-com-lab).
