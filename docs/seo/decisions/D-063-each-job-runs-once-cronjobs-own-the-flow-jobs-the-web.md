## D-63 Each job runs once: CronJobs own the flow jobs, the web scheduler skips them
With `SEO_ORCHESTRATOR=crewai`, `seoTick` skips gsc_sync, ga4_sync, technical_scan, recommendations, drafts_weekly,
drafts_poll, report_weekly and report_monthly; one `seo-flow-*` CronJob per flow triggers them. A scheduled job flow
passes a dated slot, and the web runner skips a type whose scheduled run for that slot already exists, so even an overlap
during the switch can't run a job twice. Keywords refresh, retention, outcomes and the digest stay in the web worker
(not AI workflows; no flow in the brief). Schedules live in the CronJob manifests (the brief's "Helm values"; there is
no Helm chart here, v1 D-08). The v3 `seo-agent-reindex` CronJob is replaced by `seo-flow-reindex`.
