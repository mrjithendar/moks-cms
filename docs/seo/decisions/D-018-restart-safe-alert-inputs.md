## D-18 Restart-safe alert inputs
Process counters reset on restart and are per replica, so "N consecutive failures" cannot be computed from them.
`seo_sync_consecutive_failures` and `seo_sync_last_success_timestamp_seconds` are gauges computed from
`seo_sync_jobs` at scrape time (cached 30 s with the other database gauges); alerts use them.
