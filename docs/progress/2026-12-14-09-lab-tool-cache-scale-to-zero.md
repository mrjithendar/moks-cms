## Lab: tool cache scale to zero (D-237, KAN-105, 2026-12-14)

- `seo-agent/app/execution/lab.py`: `LabManager.demand()`, wake of the cache before the Job (`tool_cache_wake_s`).
- `seo-agent/app/main.py`: `GET /internal/lab/demand`; `seo-agent/app/config.py`: `SEO_LAB_TOOL_CACHE_WAKE_SECONDS`.
- `seo-agent/app/metrics.py`: `seo_lab_service_wake_seconds`.
- Tests: `seo-agent/tests/test_lab_scale_to_zero.py`. Cluster side: jithendar.com (ScaledObject, NetworkPolicy).
