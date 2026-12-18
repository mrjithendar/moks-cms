# Observability: traces, logs, metrics and Grafana dashboards

jithendar.com uses the cluster's shared monitoring stack (configured in the `tools` repo, synced by Argo CD from
`roboshop-ai/argocd`): OpenTelemetry collector + Jaeger (traces), Alloy + Loki (logs), Prometheus (metrics) and
Grafana at `https://jithendar.com/grafana/` (folder **Jithendar.com**). The dashboards are kept in this repository,
`grafana/` in `moks-tech/jithendar.com` (its README); start with **Jithendar.com · Observability**, which puts all three signals on
one page.

| Signal | From the site | Collected by | Where to look |
|---|---|---|---|
| Traces | Next.js spans via `@vercel/otel` (`src/instrumentation.ts`), OTLP/HTTP to `otel-collector.observability:4318` | collector → Jaeger (privacy filter drops URLs, queries, SQL, exception text, health checks) | Dashboard **Jithendar.com · Observability** (Grafana's Jaeger data source, by trace id); Jaeger's own UI is not public: `kubectl -n observability port-forward svc/jaeger 16686`, then http://localhost:16686, service `jithendar-com` |
| Logs | JSON lines on stdout (`src/lib/log.ts`, access log in `src/proxy.ts`) | Alloy reads namespace `jithendar` (Role `alloy-logs`, `kubernetes/70-observability.yaml`) → Loki | Dashboards **Jithendar.com · Logs** and **· Observability** |
| Metrics | `src/lib/metrics.ts` on port **9464** `/metrics` (cluster-internal) | Prometheus job `jithendar-com` (headless Service `jithendar-com-metrics`) | Dashboards **Jithendar.com · Overview** and **· Observability**; alerts `JithendarCom*` |

## Metrics

- `http_server_requests_total{method, route, status}` and `http_server_request_duration_seconds{method, route}` —
  derived from the `BaseServer.handleRequest` span Next.js creates for every request; `route` is the route
  *pattern* (`/blog/[slug]`), `status` the class (`2xx`…`5xx`), so series stay bounded. Requests without a route
  (static files, internals) are `route="other"`.
- `process_*`, `nodejs_heap_*`, `nodejs_eventloop_delay_{p99,max}_seconds`, `jithendar_build_info{version}`.
- `jithendar_mail_sent_total{provider, outcome}`, `jithendar_comments_submitted_total{status}`.
- AI media generation (D-147, docs/MEDIA_GENERATION.md "Logs, metrics and traces"): `moks_media_jobs_total`,
  `…_jobs_completed_total`, `…_jobs_failed_total`, `…_jobs_cancelled_total`, `moks_media_job_duration_seconds`,
  `moks_media_queue_wait_seconds`, `moks_media_litellm_requests_total`, `moks_media_litellm_errors_total`,
  `moks_media_generation_duration_seconds`, `moks_media_generation_retries_total`, `moks_media_assets_stored_total`,
  `moks_media_infographic_render_duration_seconds` per pod; from the database `moks_media_jobs_active`,
  `moks_media_oldest_active_job_seconds`, `moks_media_worker_pods_active`, `moks_media_ai_generated_files` and `_bytes`.
  Dashboard *MOKS-CMS – AI Media Generation*; alerts group `moks-cms-media` (k8s-deployments).
- Editorial automation (D-157, docs/seo/EDITORIAL_AUTOMATION.md "Metrics, logs and traces"): per pod
  `moks_editorial_transitions_total{state}`, `moks_editorial_tick_duration_seconds{outcome}`,
  `moks_editorial_tick_items_total{action}`, `moks_editorial_publish_held_total`,
  `moks_editorial_pipeline_images_total{kind,status}`, `moks_editorial_x_requests_total{endpoint,outcome}`,
  `moks_editorial_outcome_windows_total{window}`, `moks_editorial_topic_validation_total{outcome}`,
  `moks_editorial_publications_total{outcome}`, `moks_editorial_lifecycle_out_of_order_total{field}`,
  `moks_editorial_publication_refused_total{path,reason}`. From the database: `moks_editorial_items{state}`,
  `moks_editorial_oldest_item_seconds{state}`, `moks_editorial_topics{status}`, `moks_editorial_automation_paused`,
  `moks_editorial_publishing_policy{policy}`, `moks_editorial_discovery_last_success_timestamp_seconds`,
  `moks_editorial_discovery_consecutive_failures`, `moks_editorial_x_endpoint_state{endpoint,state}`,
  `moks_editorial_x_requests_month`, `moks_editorial_topic_model_{active,version}`,
  `moks_editorial_topic_model_auc{scorer}`, `moks_editorial_outcome_{articles,measured}`,
  `moks_editorial_outcome_clicks_28d_avg{source}`. Dashboard *MOKS-CMS – Editorial AI Automation*.
- Editorial inventory (KAN-170, D-398, docs/seo/EDITORIAL_AUTOMATION.md "Editorial inventory"), from the database in a
  read-only transaction, cached 10 minutes: `moks_editorial_inventory_findings{category,resolution}`,
  `moks_editorial_inventory_truncated`, `moks_editorial_inventory_timestamp_seconds`.
- From the database at scrape time (cached 30 s): `jithendar_posts_published`, `jithendar_users`,
  `jithendar_comments_pending`, `jithendar_comments_reported`, `jithendar_jobs{status}`, `jithendar_database_up`.
- Cache bus (`src/lib/cache-bus.ts`, see "Cache bus and shared Valkey" below): `cache_bus_published_total{kind}`,
  `cache_bus_received_total{kind}`, `cache_bus_errors_total{role}`, `cache_bus_connected{role}`.

Port 9464 is not in the public Service or ingress; the NetworkPolicy admits only the Prometheus pod
(`monitoring`, `app=roboshop-prometheus`). `METRICS_PORT=0` turns the listener off. Counters are per pod and reset
on restart (Prometheus `rate()`/`increase()` handle that).

## Cache bus and shared Valkey

The cache bus clears the per-process caches on every site pod over Valkey pub/sub (`docs/redis-site-cachebus.md`).
Labels are fixed: `kind` is one of `content`, `categories`, `settings`, `integrations`, `practice`, `redirects`; `role` is
`publisher` or `subscriber`.

| Metric | Read it as |
|---|---|
| `cache_bus_connected{role}` | 1 while that connection is up. **Absent** when `CACHE_BUS_REDIS_URL` is not set, so "no data" means not configured, 0 means configured but down |
| `cache_bus_published_total{kind}` | Invalidations this pod sent (an edit on this pod) |
| `cache_bus_received_total{kind}` | Invalidations from another pod that this pod applied. Summed over pods it should be about published × (pods − 1); much less means a subscriber missed messages while disconnected (those caches waited for their TTL) |
| `cache_bus_errors_total{role}` | Connection errors and failed publishes. Logged at most once a minute per role (`event` `cache_bus_publisher` / `cache_bus_subscriber`) |

Valkey itself, from the miniKube repo's `redis_exporter` (Prometheus job `redis`, one series per Valkey pod; only the
primary has client traffic):

| Question | PromQL | Healthy |
|---|---|---|
| Memory vs `maxmemory` (512 MB) | `max(redis_memory_used_bytes{job="redis"} / redis_memory_max_bytes{job="redis"})` | Well below 0.85 (`ValkeyMemoryHigh` fires there). 19 MB used on 2026-11-10 |
| Evicted keys | `sum(redis_evicted_keys_total{job="redis"})` | **0**. With `volatile-lru`, any eviction means memory was full |
| Keyspace hits / misses | `sum(rate(redis_keyspace_hits_total{job="redis"}[1h]))`, same for `_misses_` | Other tenants only: the cache bus reads no keys |
| Connected clients | `redis_connected_clients{job="redis"}` | Per pod, all tenants. The exporter has no per-ACL-user split; use `CLIENT LIST` (`docs/redis-site-cachebus.md` section 2) or enable its client list (section 6 there) |
| Pub/sub channels | `max(redis_pubsub_channels{job="redis"})` | `jithendar:invalidate` counts once however many pods subscribe |

All of these are on *Jithendar.com · Overview*, row **Cache bus & shared Valkey**.

## Logs

The collector stores only allowlisted fields with strict formats and drops everything else, **including `msg`**
(privacy by design). Fields that reach Loki: `event`, `level`, `route`, `method`, `status`, `durationMs`,
`dependency`, `operation`, `errorType`, `errorCode`, `outcome`, `traceId`. So:

- every line gets `event`, a stable slug of the message (`comment submitted` → `comment_submitted`), unless the
  caller passes its own;
- errors get `errorType` (class name) and `errorCode` (when the error has a short `code`);
- the proxy's access log is `event=http_request` with `route` (the path) and `method`;
- full JSON (with `msg`, stack traces) is still in `kubectl -n jithendar logs deploy/jithendar-com`.

Log lines in Grafana show `trace_id`; in the line details, **TraceID** opens the trace in Grafana and **TraceID
(Jaeger UI)** opens Jaeger's own UI (needs the port-forward above). Jaeger 2.x serves only its `/api/v3` query API,
so Grafana's Jaeger data source runs with feature toggle `jaegerEnableGrpcEndpoint` (tools, grafana `values.yaml`).
That covers trace-by-id, services and operations. Jaeger **Search** and the dependency graph in Grafana still call
the removed API and fail. To find traces, use the requests table on the Observability dashboard: it lists completion
lines from Loki with their `trace_id`.

## Errors, request lines and traces (2026-11-04)

**One trace id per request ties everything together.** The proxy runs inside Next's request span, so the access
line (`event=http_request`), the app's own lines, the completion line and the Jaeger trace share `traceId`.

| Line | `event` | Carries |
|---|---|---|
| Access (proxy) | `http_request` | `requestId`, `traceId`, path, IP, user agent; `status` only when the proxy answered (redirect, 410, 503) |
| Completion (span processor, `src/lib/request-log.ts`) | `http_request_completed` | `method`, `route` (pattern), `status`, `durationMs`, `outcome` (`success`/`redirect`/`client_error`/`server_error`), `traceId`; level `error` for 5xx. Health probes skipped; `REQUEST_LOG=false` turns it off |
| Unhandled render/route error (`onRequestError`) | `request_failed` | `digest` (also as `errorCode`, so Loki can find it), `route`, `requestId`, stack |
| Handled unexpected error (`reportError`, `src/lib/http-errors.ts`) | `<name>_failed` | `status`, `outcome=error`, `errorType`, stack, `requestId` |
| Plain console output from Next and libraries | `console_error`, `console_warn`, `console_info` | rewritten as JSON in production (`jsonConsole()` in `log.ts`; `LOG_FORMAT=text` keeps plain output) |
| Uncaught exception | `uncaught_exception` | stack (observed only; Node/Next behaviour unchanged) |

Next.js runs the proxy in a `handleRequest` pass of its own (`next.bubble`) that always reports 200. That pass is
not a request line and not a request metric; answers decided by the proxy are counted as `route="proxy"` with
their real status. (Before this change every rendered request was counted twice, once as a ~1 ms 200.)

**Error responses.** Expected failures (`PostError`, `PracticeError`, any error with a 4xx `status`) answer with
their own message. Unexpected ones are logged once and answer without internals:

- `/api/*` JSON: `{ "error": "Something went wrong…", "code": "internal", "reference": "<trace id>" }`
  (`/api/v1` keeps its envelope: `{ "error": { "message", "code", "reference" } }`). Routes without their own
  handling are wrapped in `handleErrors(name, handler)`.
- Server actions (admin `flash`, account, comments, contact): the message ends with `Reference: <trace id>`.
- Pages: `error.tsx` / `global-error.tsx` show the digest; search Loki for `errorCode="<digest>"`.

The reference is the trace id (kept by the collector); without tracing it falls back to the request id. The
proxy forwards `x-request-id` to the app (an upstream value is kept only if it matches `[A-Za-z0-9._:-]{8,128}`).
Errors logged at level `error` also mark the active span failed.

**Custom spans** (`src/lib/trace.ts`): `r2.*`, `s3.*` (legacy), `ses.*` per AWS SDK call;
`mail.send`; `job <kind>` per queued job; `backup backup`, `backup verify`, `backup restore` (one per backup operation, docs/BACKUPS.md); `startup.migrate`. `fetch` (LiteLLM, Gemini, Turnstile, IndexNow)
is traced by `@vercel/otel`. (`bedrock.*` spans went with the Bedrock SDK in D-110: model calls go to LiteLLM.)
Database queries are not traced: Drizzle's built-in tracing would put SQL and parameters on spans, and postgres.js has
no safe hook.

## Alerts (Prometheus, `tools/deploy/minikube/observability/prometheus/files/alerts.yml`)

Site: `JithendarComDown` (no pod scraped for 5 min), `JithendarComHighErrorRatio` (> 5 % 5xx for 5 min **and** at
least 3 failures), `JithendarComSlow` (p95 > 2 s for 10 min). `/api/health` is excluded from both ratios.
Pipeline: `ObservabilityTargetDown` (Loki, Alloy, collector or Jaeger not scraped), `LogShippingDropped` (Alloy gave
up on log lines), `TraceSpansLost` (collector or Jaeger refusing/failing spans), `JaegerMemoryNearLimit` (> 90 %).
Cache bus: `CacheBusDisconnected` (warning): no site pod has a connected subscriber for 15 minutes, while the bus is
configured (`docs/cache-bus/prometheus-alerts.yml`; the site still works, edits converge only after the cache TTL).
They show in Prometheus → Alerts. Each has a `runbook_url` pointing at a section below. Until Alertmanager is applied in
the cluster (below), nothing delivers them.

Alertmanager webhook (D-374): Alertmanager, added in the cluster repository (k8s-deployments, the prometheus chart),
delivers its notifications to the web app at `POST /api/alerts/alertmanager` (`src/app/api/alerts/alertmanager/route.ts`,
`src/lib/alerts/alertmanager.ts`), and each notification goes out as **one email** through the same path as the
worker's own alerts (`sendSeoAlert`: the editorial alert recipients, Settings → Email & notifications → Sender &
notifications, through the email provider set up in the admin).

- **Off until configured.** `ALERTMANAGER_WEBHOOK_TOKEN` (server-side env var, a long random value) turns it on; unset
  or empty, the route answers 404. Alertmanager sends `Authorization: Bearer <token>` (webhook `http_config.authorization`,
  the token from the same secret); a missing or wrong token is 401. The token is compared in constant time and never
  logged. Requires manual configuration: the same value in the site's secret and in Alertmanager's.
- **Body.** Webhook payload version 4, validated (zod); at most 256 KiB (413 above) and 1000 alerts; anything else is
  400. The email lists up to 20 alerts (name, severity, status, summary, description, a few labels, start, end when
  resolved, `runbook_url`, the Prometheus link) and says how many more there were, plus Alertmanager's `externalURL`.
  Subject: `[FIRING:N] AlertName (severity)` or `[RESOLVED] AlertName (severity)`. Plain text.
- **Duplicates.** Alertmanager retries on any non-2xx answer, and with two web replicas or an HA Alertmanager pair the
  same notification can arrive twice. The key is a hash of the group key, the status and each alert's fingerprint with
  its start and end; it is claimed on a `setting` row (`alertmanager_notification:<hash>`, `claimRound`: one
  conditional insert, safe across replicas). A copy within 10 minutes answers 200 without an email; `repeat_interval`
  reminders (hours later) are sent again. A failed send gives the claim back so the retry can send. Rows older than a
  day are deleted. No migration.
- **Answers.** 200 when sent or a duplicate; 200 with a warning log when there is no recipient or no mail provider
  (retrying cannot help); 503 when every send failed, so Alertmanager retries (its retries are bounded).
- **Signals.** One log line per notification (`event` `alertmanager_notification`, `operation` `alertmanager_webhook`,
  `outcome`, `status`, the alert name and counts; never the token or a recipient address) and the counter
  `moks_alertmanager_notifications_total{outcome}` (`sent`, `duplicate`, `no_recipients`, `failed`, `unauthorized`,
  `invalid`).
- **Rollback.** Unset `ALERTMANAGER_WEBHOOK_TOKEN` (the route answers 404 again), or revert the pull request. The
  worker's own email alerts below do not depend on it and stay on.

Delivered alerts (Phase 15, D-357): because no Alertmanager delivered any rule when they were written, the alerts that
must reach someone are also sent by the web worker itself (they stay, with or without Alertmanager), through the site's email to the editorial alert recipients (`sendSeoAlert`), one
replica per round and once per event: LiteLLM spend at 80/90/95/100 % (D-345), the SEO agent unreachable (Phase 02),
a calendar item entering a failed step (G-OBS-3), a failed or overdue backup and a backup run lost mid-way
(`docs/BACKUPS.md#alerts`), and flow schedules that miss their start time or fail to start
(`docs/seo/FLOWS.md#scheduling`). Each also exports gauges with a matching rule in `docs/seo/prometheus-alerts.yml`.
`SeoLlmBudget80` and `SeoLlmBudgetReached` were removed: nothing emits `seo_llm_budget_used_ratio` since D-110.
Those seven rules carry the label `delivered_by: web-worker`, and Alertmanager routes that label to its `discard`
receiver (D-396), so one event sends one email. They still show in Prometheus → Alerts.

Until the 2026-11-04 fix in tools, `TraceSpansLost` never evaluated: Jaeger's refused and failed counters have
identical labels, so one `rate()` over both failed with "vector cannot contain metrics with the same labelset"
(Prometheus → Rules showed it as `err`). It now takes one rate per counter, labelled `reason`.

## Testing alert delivery

Two halves, tested separately (D-396):

1. **Site to inbox.** Settings → Email & notifications → Send a test → **Send test alert** (admins only). It builds a
   synthetic Alertmanager notification (`MoksCmsTestAlert`, severity `test`) and runs it through the same code as
   `POST /api/alerts/alertmanager`, with the configured token. The answer says what happened: sent (check the
   editorial alert recipients' inboxes for `[FIRING:1] MoksCmsTestAlert (test)`), the webhook is off
   (`ALERTMANAGER_WEBHOOK_TOKEN` unset), the token was refused, no mail provider is set up, no recipients are set,
   or the send failed. Three tests per ten minutes across all admins. Each attempt is audited as `alerts.test`
   (outcome and status; never the token or an address) and counted in
   `moks_alertmanager_notifications_total{outcome}` like a real notification.
2. **Cluster to site.** From the Alertmanager pod: `kubectl -n monitoring exec deploy/alertmanager -- amtool alert add
   MoksCmsDeliveryTest severity=warning --annotation=summary="Delivery test" --alertmanager.url=http://localhost:9093`.
   An email arrives after Alertmanager's group wait. If not, the site's log line `alertmanager_notification` shows
   the outcome: none means Alertmanager never reached the site (Service, network policy), `unauthorized` means the two
   Secrets hold different tokens, a 404 means the site has no token. Full steps: k8s-deployments,
   `deploy/minikube/observability/prometheus/README.md`, "Test delivery end to end".

Both need the owner's setup first (the token in both Secrets, `terraform apply`, a site restart). Until then the
button reports that the webhook is off.

## Runbooks

### Site down

1. `kubectl -n jithendar get pods -l app=jithendar-com` — `ImagePullBackOff` with 401 or 403 from
   ghcr.io means the package is no longer public (see `docs/DEPLOYMENT.md`); `OOMKilled` means memory (limit 1Gi).
2. `curl -s https://jithendar.com/api/health` — answers `{status, version}`; `version` is the running commit.
3. If pods are up but the alert fires, the metrics port is the problem: Prometheus → Status → Targets, job
   `jithendar-com`; the NetworkPolicy admits only `monitoring/app=roboshop-prometheus` on 9464.

### 5xx errors

1. Dashboard **Jithendar.com · Observability** → *5xx by route* shows which route pattern fails. Set **Route** to it
   and **Status** to `5xx`: the requests table lists the failing requests; click a trace id for the trace and its log
   lines.
2. Loki: `{namespace="jithendar", container="web", level="error"} | logfmt` — `error_type`, `error_code` (the
   digest a visitor sees) and `trace_id`. A visitor's "Reference: <id>" is the trace id:
   `{namespace="jithendar"} |= "trace_id=<id>"`.
3. The full line with `msg` and the stack is only in the pod: `kubectl -n jithendar logs
   deploy/jithendar-com | grep <trace id>` (try both pods: `-l app=jithendar-com --max-log-requests=4`).
4. The trace: paste the id into **Trace id** on the Observability dashboard (or, in Jaeger's own UI,
   `kubectl -n observability port-forward svc/jaeger 16686`, then http://localhost:16686/trace/<id>).
   Exception text is removed by the collector; the failing span has
   `error.type` and status ERROR. Jaeger keeps the newest 5000 traces in memory, so look soon.

### Slow responses

1. Observability → *Slowest routes (p95)*, then **Min duration (ms)** `2000`: the requests table lists the slow
   requests with their trace ids (Logs → *Failed or slow requests* shows the same lines raw).
2. Open the trace: the long child spans say where the time went (`r2.*`, `fetch POST <host>`, `job …`,
   `render route (app) …`). Database queries have no spans, so time inside a render span with no children is often
   SQL; compare with `jithendar_database_up` and the Postgres pod's CPU.
3. Check the pod: *Event-loop delay (p99)* and *CPU throttling* panels.

## Rolling it out

1. Deploy the site: merge the pull request (CI builds the image; the `deploy to kubernetes` workflow applies `kubernetes/`, including the `strip-trace-headers` middleware on the
   `jithendar-com` Ingress).
2. Push `moks-tech/jithendar.com` (dashboards in `grafana/`) and the `tools` repo, then sync `loki`, `prometheus` and
   `grafana` in Argo CD (Alloy patterns, scrape jobs, alerts, the Jaeger data source and the dashboards; the
   `grafana` app reads `grafana/` from that repository's `master`).
3. The collector and Jaeger have no Argo CD Application: `kubectl apply -k
   deploy/minikube/observability/otel-collector` and `… -k deploy/minikube/observability/jaeger` from `tools`.
   Jaeger restarts with an empty store (it is in memory).
4. Check: Prometheus → Targets shows `jithendar-com` (2 up), `otel-collector` and `jaeger` up; Jaeger has no new
   `GET /api/health` traces; `{namespace="jithendar"} |= "route=/api/health"` returns nothing new; completion lines
   for `/blog/[slug]` carry `route=`.

## Review fixes (2026-11-04, second round)

Found on mk4 and fixed in code (the site fixes need a deploy; the `tools` ones a push/sync, see "Rolling it out"):

- **Health probes were most of the telemetry.** About 1,080 of ~2,300 requests an hour were kubelet probes: one
  8-span trace each in Jaeger, one access line each in Loki, and half of every request-rate and p95 figure. Now
  `requestSampler` (`src/lib/tracing-config.ts`) does not trace `/api/health`, so it has no spans, metrics or
  completion line, and the proxy writes no access line for it.
- **Visitors could steer tracing.** Next.js continues any incoming `traceparent`: a request with
  `traceparent: 00-<id>-…-01` got that trace id (and it became the visitor's error reference); `…-00` would have
  turned off the trace, the request metric and the completion line. The ingress now strips
  `traceparent`/`tracestate`/`baggage` (`kubernetes/60-istio-routing.yaml`, VirtualService route `site`), and the sampler ignores
  remote sampling flags.
- **Outgoing span names held full URLs:** `http GET https://<account>.r2.cloudflarestorage.com/<bucket>/<key>?…`,
  and a ~95 kB `fetch GET data:…base64` name from the OG image renderer. Names are now `<kind> <METHOD> <host>`
  (`outboundSpanNames`), `resource.name` is the host, `data:` URLs are not traced.
- **Trace context to the practice executor.** Only `PRACTICE_EXECUTOR_URL` receives `traceparent`; the executor
  writes its `trace_id` on `job.submitted`/`job.cancel_requested` audit lines, so one Loki search covers both.
- **Password-reset tokens in logs.** `/api/auth/reset-password/<token>` was logged as the access line's `route`
  (which reaches Loki) and as `path` in `request_failed`. Both, and draft preview tokens, are now `…/:token`
  (`loggedPath`). None were found in the last 72 h of pod logs.
- **Collector side (`tools`):** Alloy dropped `route` for every pattern with brackets (`/blog/[slug]`) and every
  `outcome` except `success`; Jaeger was OOMKilled 11 times at 256Mi with no trace cap (now `max_traces: 5000`,
  384Mi); the collector's own metrics were unreachable; Alloy dropped 541,189 log lines on 2026-11-02 (Loki: "Ingester
  is shutting down") with no alert. See the alerts above.

`route="other"` is mostly static files and the image optimizer: `/_next/image` fetches `/media/[id]/[name]` inside
the same process, so one image is one `other` request plus one `/media/[id]/[name]` request in the same trace.
