## D-237 The lab tool cache can scale to zero; the agent wakes it before a lab Job (KAN-105, 2026-12-14)

- **Why.** KAN-105: nothing in the lab should run when no lab run needs it. Lab pods and their sidecars are already
  one Job per run; the tool cache (D-225) is the one service that runs all the time.
- **Decision.** KEDA (installed on the cluster since 11-26) scales the cache with its **metrics-api** scaler, not the
  HTTP add-on (not installed; one more component and proxy in the path). The agent serves
  `GET /internal/lab/demand` → `{"tool_cache": n, "emulator_pool": m}`: lab runs that need each service right now
  (no token: counts only; reachable from the keda namespace only). A sandbox run with the cache on counts from before
  its wake until it ends. KEDA keeps one pod while the count is above zero and scales to zero after `cooldownPeriod`.
- **Wake.** With `SEO_LAB_TOOL_CACHE_WAKE_SECONDS` > 0 the agent polls the cache's `/healthz` every second, at most
  that long, **before** it creates the Job (the command's clock starts with its pod, D-226). Ready or not, the run
  goes on: a cache that is still down shows as install errors and fallbacks (D-225/D-229). The result carries
  `tool_cache_wake` (`ready`, `waited_s`), and `seo_lab_service_wake_seconds{service,outcome}` records each wait.
- **Owner settings (no preset values).** The idle time (ScaledObject `cooldownPeriod`, SET-ME in jithendar.com
  `kubernetes/seo-agent-45-lab-tool-cache.yaml`) and the wake time (`SEO_LAB_TOOL_CACHE_WAKE_SECONDS`, unset = 0 = no
  wait). Until the idle time is set the deploy leaves the ScaledObject out and the cache stays at one pod. A test
  there checks the two are set together.
- **Shared emulator pool (KAN-98).** `LabManager.demand()` already has `emulator_pool`; KAN-98 counts its runs there
  and adds a ScaledObject the same way. A setting to turn the pool off belongs to KAN-98.
- **Not done.** Grafana panels (cold starts, wake time, time at zero): the metric above and KEDA's own metrics are
  there to chart. KEDA polls every 30 s (its default), so a wake takes up to 30 s plus the pod's start.
