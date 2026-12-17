import { monitorEventLoopDelay } from "node:perf_hooks";
import { isProxyPass } from "./request-log";

/**
 * Prometheus metrics for the site, without extra dependencies.
 *
 * - HTTP request rate, errors and latency per route come from the server spans Next.js already creates
 *   (one `BaseServer.handleRequest` span per request, with method, status code and the route *pattern*,
 *   e.g. `/blog/[slug]`, so label values stay bounded). See `metricsSpanProcessor`.
 * - Process health (memory, CPU, event-loop delay) and a few counters (emails, comments).
 * - Site gauges read from the database at scrape time (cached 30 s).
 *
 * Served on a separate port (METRICS_PORT, default 9464; 0 = off) that is reachable only inside the
 * cluster (NetworkPolicy), never through the public ingress.
 * No `server-only` import: instrumentation.ts loads this outside the React server layer. The registry lives on
 * globalThis, so the instrumentation bundle and the app bundles share one set of counters.
 */

type Labels = Record<string, string>;
const DURATION_BUCKETS = [0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

const key = (labels: Labels) => JSON.stringify(Object.entries(labels).sort(([a], [b]) => a.localeCompare(b)));
const escape = (v: string) => v.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/"/g, '\\"');
const fmt = (labels: Labels) => {
  const parts = Object.entries(labels).map(([k, v]) => `${k}="${escape(v)}"`);
  return parts.length ? `{${parts.join(",")}}` : "";
};

class Counter {
  private values = new Map<string, { labels: Labels; value: number }>();
  constructor(
    readonly name: string,
    readonly help: string,
  ) {}
  inc(labels: Labels = {}, by = 1) {
    const k = key(labels);
    const v = this.values.get(k) ?? { labels, value: 0 };
    v.value += by;
    this.values.set(k, v);
  }
  render(): string {
    const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} counter`];
    for (const { labels, value } of this.values.values()) lines.push(`${this.name}${fmt(labels)} ${value}`);
    return lines.join("\n");
  }
}

class Histogram {
  private values = new Map<string, { labels: Labels; buckets: number[]; sum: number; count: number }>();
  constructor(
    readonly name: string,
    readonly help: string,
    readonly bounds: number[],
  ) {}
  observe(labels: Labels, value: number) {
    const k = key(labels);
    const v = this.values.get(k) ?? { labels, buckets: this.bounds.map(() => 0), sum: 0, count: 0 };
    this.bounds.forEach((b, i) => {
      if (value <= b) v.buckets[i]! += 1;
    });
    v.sum += value;
    v.count += 1;
    this.values.set(k, v);
  }
  render(): string {
    const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} histogram`];
    for (const { labels, buckets, sum, count } of this.values.values()) {
      this.bounds.forEach((b, i) => lines.push(`${this.name}_bucket${fmt({ ...labels, le: String(b) })} ${buckets[i]}`));
      lines.push(`${this.name}_bucket${fmt({ ...labels, le: "+Inf" })} ${count}`);
      lines.push(`${this.name}_sum${fmt(labels)} ${sum}`);
      lines.push(`${this.name}_count${fmt(labels)} ${count}`);
    }
    return lines.join("\n");
  }
}

const gauge = (name: string, help: string, samples: { labels?: Labels; value: number }[]) =>
  [`# HELP ${name} ${help}`, `# TYPE ${name} gauge`, ...samples.map((s) => `${name}${fmt(s.labels ?? {})} ${s.value}`)].join("\n");

// One registry per process (survives hot reloads in development).
type Registry = {
  requests: Counter;
  duration: Histogram;
  mail: Counter;
  comments: Counter;
  loop: ReturnType<typeof monitorEventLoopDelay>;
};
const g = globalThis as unknown as { __metrics?: Registry };
function registry(): Registry {
  if (!g.__metrics) {
    const loop = monitorEventLoopDelay({ resolution: 20 });
    loop.enable();
    g.__metrics = {
      requests: new Counter("http_server_requests_total", "HTTP requests handled by Next.js, by method, route pattern and status code."),
      duration: new Histogram("http_server_request_duration_seconds", "Time to handle an HTTP request, by method and route pattern.", DURATION_BUCKETS),
      mail: new Counter("jithendar_mail_sent_total", "Transactional emails by provider and outcome."),
      comments: new Counter("jithendar_comments_submitted_total", "Comments and replies submitted, by resulting status."),
      loop,
    };
  }
  return g.__metrics;
}

/** Status code → class label ("2xx"…"5xx") keeps one series per class instead of per code. */
const statusClass = (code: unknown) => (typeof code === "number" && code >= 100 && code < 600 ? `${Math.floor(code / 100)}xx` : "unknown");

/** Route patterns only; anything else (e.g. static files without a route) is grouped. */
function routeLabel(route: unknown): string {
  if (route === "proxy") return route; // answered by src/proxy.ts (redirects, 410, maintenance 503)
  if (typeof route !== "string" || !route.startsWith("/") || route.length > 120) return "other";
  return route;
}

export function recordRequest(method: string, route: unknown, status: unknown, seconds: number) {
  const r = registry();
  const m = /^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(method) ? method : "OTHER";
  const labels = { method: m, route: routeLabel(route) };
  r.requests.inc({ ...labels, status: statusClass(status) });
  r.duration.observe(labels, seconds);
}

export function recordMail(provider: string, outcome: "sent" | "failed" | "skipped") {
  registry().mail.inc({ provider, outcome });
}

export function recordComment(status: "approved" | "pending") {
  registry().comments.inc({ status });
}

// --- SEO intelligence platform (docs/seo) ---------------------------------------------------------------
// Labels are low-cardinality only: job type, provider, outcome, category. Never URLs, queries or property ids.

type SeoRegistry = {
  syncSuccess: Counter;
  syncFailure: Counter;
  syncDuration: Histogram;
  apiRequests: Counter;
  apiErrors: Counter;
  recommendations: Counter;
  llmRequests: Counter;
  llmErrors: Counter;
  contentAudits: Counter;
};
const gs = globalThis as unknown as { __seoMetrics?: SeoRegistry };
function seoRegistry(): SeoRegistry {
  gs.__seoMetrics ??= {
    syncSuccess: new Counter("seo_sync_success_total", "SEO sync/analysis runs that succeeded, by job type."),
    syncFailure: new Counter("seo_sync_failure_total", "SEO sync/analysis runs that failed, by job type and error code."),
    syncDuration: new Histogram("seo_sync_duration_seconds", "Duration of SEO sync/analysis runs, by job type.", [1, 5, 15, 30, 60, 120, 300, 600, 1200]),
    apiRequests: new Counter("seo_api_requests_total", "Requests to Google APIs, by provider and outcome."),
    apiErrors: new Counter("seo_api_errors_total", "Failed requests to Google APIs, by provider and outcome."),
    recommendations: new Counter("seo_recommendations_generated_total", "SEO recommendations created or refreshed, by category."),
    llmRequests: new Counter("seo_llm_requests_total", "LLM enrichment requests, by provider and outcome."),
    llmErrors: new Counter("seo_llm_errors_total", "Failed LLM enrichment requests, by provider and error code."),
    contentAudits: new Counter("seo_content_audits_total", "Article content audits run."),
  };
  return gs.__seoMetrics;
}

const SAFE_LABEL = /^[a-z0-9_]{1,40}$/;
const safe = (v: string) => (SAFE_LABEL.test(v) ? v : "other");

export function recordSeoSync(jobType: string, outcome: "success" | "failure" | "skipped", seconds: number, errorCode?: string) {
  const r = seoRegistry();
  if (outcome === "success") r.syncSuccess.inc({ job_type: safe(jobType) });
  if (outcome === "failure") r.syncFailure.inc({ job_type: safe(jobType), error_code: safe(errorCode ?? "unknown") });
  if (outcome !== "skipped") r.syncDuration.observe({ job_type: safe(jobType) }, seconds);
}

export function recordSeoApiRequest(provider: string, outcome: string) {
  const r = seoRegistry();
  r.apiRequests.inc({ provider: safe(provider), outcome: safe(outcome) });
  if (outcome !== "ok") r.apiErrors.inc({ provider: safe(provider), outcome: safe(outcome) });
}

export function recordSeoRecommendations(category: string, n = 1) {
  if (n > 0) seoRegistry().recommendations.inc({ category: safe(category) }, n);
}

export function recordSeoLlm(provider: string, outcome: "ok" | "invalid" | "error" | "cached", errorCode?: string) {
  const r = seoRegistry();
  r.llmRequests.inc({ provider: safe(provider), outcome });
  if (outcome === "invalid" || outcome === "error") r.llmErrors.inc({ provider: safe(provider), error_code: safe(errorCode ?? outcome) });
}

export function recordSeoContentAudit() {
  seoRegistry().contentAudits.inc();
}

function renderSeo(): string[] {
  const r = seoRegistry();
  return [r.syncSuccess, r.syncFailure, r.syncDuration, r.apiRequests, r.apiErrors, r.recommendations, r.llmRequests, r.llmErrors, r.contentAudits].map((m) => m.render());
}

// --- AI media generation (lib/media-gen, D-112 / D-143 / D-147) -----------------------------------------------------
// Per-pod counters and histograms, from the web app (every job's state change passes through it: the agent's flow
// reports by callback), and gauges read from the database at scrape time. Labels are bounded only: job_type (4),
// status, model_alias (the LiteLLM alias), endpoint, error_category, reason. Never a job, article or user id, or a prompt.

type MediaRegistry = {
  jobs: Counter;
  completed: Counter;
  failed: Counter;
  cancelled: Counter;
  jobDuration: Histogram;
  queueWait: Histogram;
  litellmRequests: Counter;
  litellmErrors: Counter;
  generationDuration: Histogram;
  retries: Counter;
  assets: Counter;
  renderDuration: Histogram;
  fakeEvidence: Counter;
};
const JOB_BUCKETS = [5, 10, 20, 30, 45, 60, 90, 120, 180, 300, 600, 1200];
const gm = globalThis as unknown as { __mediaMetrics?: MediaRegistry };
function mediaRegistry(): MediaRegistry {
  gm.__mediaMetrics ??= {
    jobs: new Counter("moks_media_jobs_total", "Generation jobs submitted, by job type."),
    completed: new Counter("moks_media_jobs_completed_total", "Generation jobs completed, by job type."),
    failed: new Counter("moks_media_jobs_failed_total", "Generation jobs failed, by job type and error category."),
    cancelled: new Counter("moks_media_jobs_cancelled_total", "Generation jobs cancelled, by job type."),
    jobDuration: new Histogram("moks_media_job_duration_seconds", "From request to the job's end, by job type and status.", JOB_BUCKETS),
    queueWait: new Histogram("moks_media_queue_wait_seconds", "From request to the runner's start (pod start included), by job type.", JOB_BUCKETS),
    litellmRequests: new Counter("moks_media_litellm_requests_total", "Requests to LiteLLM's image and video API, by model alias, endpoint and status (ok or error)."),
    litellmErrors: new Counter("moks_media_litellm_errors_total", "Failed requests to LiteLLM's image and video API, by model alias, endpoint and error category."),
    generationDuration: new Histogram("moks_media_generation_duration_seconds", "Time LiteLLM took to answer an image or video request, by model alias and endpoint.", [0.5, 1, 2.5, 5, 10, 20, 30, 60, 90, 180]),
    retries: new Counter("moks_media_generation_retries_total", "Retries: a job handed to a runner again (reason restart) or generated again after a review (reason attempt), by job type."),
    assets: new Counter("moks_media_assets_stored_total", "Files kept in the media library from generation, by job type."),
    renderDuration: new Histogram("moks_media_infographic_render_duration_seconds", "Time to draw an infographic (Satori + Resvg), by shape and outcome.", [0.05, 0.1, 0.25, 0.5, 1, 2, 5]),
    fakeEvidence: new Counter("moks_media_fake_evidence_refusals_total", "Image and video requests refused because the model would invent evidence (a screenshot, terminal output, a CI badge, a test count), by rule and source (request or site_prompt). KAN-179."),
  };
  return gm.__mediaMetrics;
}

const MEDIA_ENDPOINTS = new Set(["images", "edits", "videos", "video_status", "video_content", "model_info"]);
const ALIAS = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,79}$/;
const alias = (v: string | null | undefined) => (v && ALIAS.test(v) ? v : "unknown");
const jobType = (t: string) => (/^(featured_image|article_image|infographic|video)_generation$/.test(t) ? t : "other");

/** One call to LiteLLM's media API (lib/media-gen/litellm.ts). */
export function recordMediaBackend(endpoint: string, outcome: string, seconds: number, modelAlias?: string | null) {
  const r = mediaRegistry();
  const e = MEDIA_ENDPOINTS.has(endpoint) ? endpoint : "other";
  const a = alias(modelAlias);
  r.litellmRequests.inc({ model_alias: a, endpoint: e, status: outcome === "ok" ? "ok" : "error" });
  if (outcome !== "ok") r.litellmErrors.inc({ model_alias: a, endpoint: e, error_category: safe(outcome) });
  if (e !== "model_info") r.generationDuration.observe({ model_alias: a, endpoint: e }, seconds);
}

const FAKE_EVIDENCE_RULES = ["screenshot", "command", "surface_output", "chart", "artefact_badge", "artefact_tests", "artefact_coverage", "artefact_status", "artefact_benchmark", "artefact_metric", "artefact_verification"];

/** KAN-179: a request refused by the fake-evidence check (lib/media-gen/jobs.ts validate), by rule and source. */
export function recordFakeEvidenceRefusal(rule: string, source: "request" | "site_prompt") {
  mediaRegistry().fakeEvidence.inc({ rule: FAKE_EVIDENCE_RULES.includes(rule) ? rule : "other", source });
}

/** A job was recorded (lib/media-gen/jobs.ts createJob, lib/infographics/jobs.ts). */
export function recordMediaJobSubmitted(type: string) {
  mediaRegistry().jobs.inc({ job_type: jobType(type) });
}

/** A job's runner started: the wait since the request. */
export function recordMediaQueueWait(type: string, seconds: number) {
  mediaRegistry().queueWait.observe({ job_type: jobType(type) }, Math.max(0, seconds));
}

/** A job ended (lib/media-gen/jobs.ts finish). */
export function recordMediaJobFinished(type: string, status: "completed" | "failed" | "cancelled", seconds: number, errorCategory?: string) {
  const r = mediaRegistry();
  const t = jobType(type);
  if (status === "completed") r.completed.inc({ job_type: t });
  else if (status === "cancelled") r.cancelled.inc({ job_type: t });
  else r.failed.inc({ job_type: t, error_category: safe(errorCategory ?? "unknown") });
  r.jobDuration.observe({ job_type: t, status }, Math.max(0, seconds));
}

export function recordMediaRetry(type: string, reason: "restart" | "attempt") {
  mediaRegistry().retries.inc({ job_type: jobType(type), reason });
}

export function recordMediaAssetStored(type: string, n = 1) {
  if (n > 0) mediaRegistry().assets.inc({ job_type: jobType(type) }, n);
}

export function recordInfographicRender(shape: string, outcome: "ok" | "error", seconds: number) {
  mediaRegistry().renderDuration.observe({ shape: safe(shape), outcome }, seconds);
}

function renderMedia(): string[] {
  const r = mediaRegistry();
  return [r.jobs, r.completed, r.failed, r.cancelled, r.jobDuration, r.queueWait, r.litellmRequests, r.litellmErrors, r.generationDuration, r.retries, r.assets, r.renderDuration].map((m) => m.render());
}

/**
 * From the database, the same on every replica: jobs waiting for or with a runner now, by job type; the flow-run pods
 * of the generation flow that exist now (queued for or running in their own pod); and the AI-generated files kept.
 * Separate try, so a database without these tables does not mark the database as down.
 */
async function mediaGauges(db: Awaited<ReturnType<typeof import("@/db").getDb>>, sql: typeof import("drizzle-orm").sql, rowsOf: typeof import("@/db/rows").rowsOf): Promise<string> {
  const out: string[] = [];
  try {
    const active = rowsOf<{ job_type: string; n: number; oldest: number }>(
      await db.execute(sql`
        select case when kind = 'infographic' then 'infographic_generation' when kind = 'video' then 'video_generation'
                    when purpose = 'featured' then 'featured_image_generation' else 'article_image_generation' end as job_type,
               count(*)::int as n, coalesce(extract(epoch from now() - min(created_at)), 0)::float8 as oldest
        from media_generation_job where status in ('pending', 'queued', 'running', 'reviewing') group by 1`),
    );
    const types = ["featured_image_generation", "article_image_generation", "infographic_generation", "video_generation"];
    out.push(gauge("moks_media_jobs_active", "Generation jobs waiting for or with a runner now, by job type (from the database).", types.map((t) => ({ labels: { job_type: t }, value: Number(active.find((a) => a.job_type === t)?.n ?? 0) }))));
    out.push(
      gauge("moks_media_oldest_active_job_seconds", "Age of the oldest job still waiting or running, by job type (0 = none): a long-running or stuck job.", types.map((t) => ({ labels: { job_type: t }, value: Number(active.find((a) => a.job_type === t)?.oldest ?? 0) }))),
    );
  } catch {
    return "";
  }
  try {
    const pods = rowsOf<{ flow: string; status: string; n: number }>(
      await db.execute(sql`select flow_name as flow, status, count(*)::int as n from seo_flow_runs where executor = 'kubernetes' and flow_name in ('image_generation_flow', 'video_generation_flow') and status in ('queued', 'running') group by 1, 2`),
    );
    const samples = ["image_generation_flow", "video_generation_flow"].flatMap((flow) => ["queued", "running"].map((status) => ({ labels: { flow, status }, value: Number(pods.find((p) => p.flow === flow && p.status === status)?.n ?? 0) })));
    out.push(gauge("moks_media_worker_pods_active", "Flow-run pods of the generation flows now, by flow and status (queued = waiting for its pod).", samples));
  } catch {
    /* no run table (agent never installed) */
  }
  try {
    const [m] = rowsOf<{ n: number; bytes: number }>(await db.execute(sql`select count(*)::int as n, coalesce(sum(size_bytes), 0)::float8 as bytes from media where ai_generated`));
    out.push(
      gauge("moks_media_ai_generated_files", "Images and videos in the media library made by an image or video model.", [{ value: Number(m?.n ?? 0) }]),
      gauge("moks_media_ai_generated_bytes", "Storage those files use in the media library (originals; variants are made when served).", [{ value: Number(m?.bytes ?? 0) }]),
    );
  } catch {
    /* before migration 0067 */
  }
  return out.join("\n");
}

// --- Editorial automation (D-148 to D-157) ----------------------------------------------------------------------------
// Counters from the replica that did the work (the worker runs the editorial tick; X requests are sent from the discovery
// callbacks); gauges from the database at scrape time, the same on every replica. Fixed label sets only.

/** lib/editorial/pipeline.ts PIPELINE_STATES (tests/editorial-metrics.test.ts keeps the two equal). */
export const EDITORIAL_STATES = ["topic_selected", "calendar_created", "article_research", "article_drafted", "images_generated", "ready_for_review", "content_validated", "scheduled", "published", "research_failed", "generation_failed", "image_generation_failed", "validation_failed", "publish_failed", "cancelled"] as const;
const EDITORIAL_FAILED = ["research_failed", "generation_failed", "image_generation_failed", "validation_failed", "publish_failed"];
const EDITORIAL_OPEN = ["topic_selected", "calendar_created", "article_research", "article_drafted", "images_generated", "ready_for_review", "content_validated", ...EDITORIAL_FAILED];
// G-EV-3: every status seo_topic_candidates allows (migrations 0089, 0090), so removed topics are counted too.
const TOPIC_STATUSES = ["new", "scheduled", "rejected", "routed", "expired", "deleted", "archived", "trashed"];
const TOPIC_VALIDATION_STATUSES = ["new", "valid", "invalid", "held", "failed"];
const X_ENDPOINT_IDS = ["counts_recent", "search_recent", "trends_by_woeid", "personalized_trends"];
const X_STATES = ["available", "rate_limited", "not_permitted", "needs_user_context", "no_credits", "unauthorized", "error"];
// Topic kinds, then the calendar sources an article without topic kinds counts under (D-283).
const TOPIC_SOURCES = new Set(["x_trend", "x_search", "news", "gsc_gap", "content_idea", "manual", "discovery", "calendar", "dataforseo", "git", "ml", "analytics", "x", "ai", "measured", "editorial"]);
const oneOf = (v: string, allowed: readonly string[] | Set<string>) => ((Array.isArray(allowed) ? allowed.includes(v) : (allowed as Set<string>).has(v)) ? v : "other");

type EditorialRegistry = { transitions: Counter; tick: Histogram; tickItems: Counter; held: Counter; images: Counter; xRequests: Counter; outcomes: Counter; validation: Counter; publications: Counter; outOfOrder: Counter; refused: Counter; intentOverlap?: Counter; imagePlan?: Counter };
/** D-181: what one publication attempt of a calendar post ended as (lib/editorial/publication.ts). */
export const PUBLICATION_OUTCOMES = ["published", "verified", "verification_failed", "waiting", "held", "ineligible", "duplicate", "failed", "retrying", "lost", "cancelled", "rolled_back"] as const;
const LIFECYCLE_FIELDS = ["topic", "validation", "draft", "asset", "publication"];
/** KAN-184 (D-383): where a publication or an approval was refused, and why (eligibility.ts ReasonCode, plus the approval's own refusals). */
export const REFUSAL_PATHS = ["approve", "quality", "save", "request", "tick", "draft"] as const;
const REFUSAL_REASONS = [
  "critical_blocker", "quality_check", "state", "forbidden", "audit_failed",
  "not_found", "cancelled", "already_published", "publication_in_progress", "topic_not_validated", "no_post", "article_incomplete", "images_pending",
  "quality_failed", "quality_pending", "visual_audit_failed", "visual_audit_pending", "approval_missing", "approval_stale", "lab_evidence", "claim_pilot", "not_scheduled", "not_due", "paused", "backoff",
  "request_text_changed",
];
const ged = globalThis as unknown as { __editorialMetrics?: EditorialRegistry };
function editorialRegistry(): EditorialRegistry {
  ged.__editorialMetrics ??= {
    transitions: new Counter("moks_editorial_transitions_total", "Calendar items that entered a pipeline state, by state."),
    tick: new Histogram("moks_editorial_tick_duration_seconds", "One editorial tick (start due drafts, images, checks, publishing policy), by outcome.", [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30]),
    tickItems: new Counter("moks_editorial_tick_items_total", "What editorial ticks did, by action (drafted = writing started, advanced = moved a step, scheduled = given a publication time)."),
    held: new Counter("moks_editorial_publish_held_total", "Calendar posts not published at their time because a publishing check failed."),
    images: new Counter("moks_editorial_pipeline_images_total", "Article images and infographics of calendar drafts, by kind and status (requested, inserted, failed)."),
    xRequests: new Counter("moks_editorial_x_requests_total", "Requests to the X API for topic discovery and the capability check, by endpoint and outcome."),
    outcomes: new Counter("moks_editorial_outcome_windows_total", "Outcome windows of calendar articles measured, by window (d7, d28, d56, d90)."),
    validation: new Counter("moks_editorial_topic_validation_total", "Topics the validation gate decided before planning, by outcome (valid, update_existing, technical, rejected)."),
    publications: new Counter("moks_editorial_publications_total", "Publication attempts of calendar posts and their checks, by outcome (published, verified, verification_failed, waiting, held, ineligible, duplicate, failed, retrying, lost, cancelled)."),
    outOfOrder: new Counter("moks_editorial_lifecycle_out_of_order_total", "Lifecycle changes of calendar items that did not follow the allowed transitions, by field (a publication outside publish_flow shows here)."),
    refused: new Counter("moks_editorial_publication_refused_total", "Approvals and publications refused, by path (approve, quality, save, request, tick, draft) and reason (critical_blocker, approval_stale, an eligibility reason…)."),
  };
  // KAN-160 (D-385): added after the registry; a registry made before this code (a hot reload) gains it here.
  ged.__editorialMetrics.intentOverlap ??= new Counter(
    "moks_editorial_topic_intent_overlap_total",
    "Topics validation found asking the same as an existing item, by outcome (update_existing = routed to update a published article, merge = merged into an open topic or calendar entry, kept = a person's own topic, only flagged).",
  );
  // KAN-174 (D-390): added after the registry, like intentOverlap.
  ged.__editorialMetrics.imagePlan ??= new Counter(
    "moks_editorial_image_plan_total",
    "Entries of draft image plans, by source (requirement: the writer's image requirements, heading: chosen from the headings, body: already in the article) and outcome (planned, reused, unmet).",
  );
  return ged.__editorialMetrics;
}

export function recordEditorialTransition(state: string) {
  editorialRegistry().transitions.inc({ state: oneOf(state, EDITORIAL_STATES) });
}

export function recordEditorialTick(outcome: "ok" | "error", seconds: number, done?: { drafted: number; advanced: number; scheduled: number }) {
  const r = editorialRegistry();
  r.tick.observe({ outcome }, seconds);
  for (const action of ["drafted", "advanced", "scheduled"] as const) if (done?.[action]) r.tickItems.inc({ action }, done[action]);
}

/** D-161/D-178: one topic decided by validate_calendar_topic_flow (valid, invalid, held, failed) or by the Search Console check. */
export function recordEditorialTopicValidation(outcome: string) {
  editorialRegistry().validation.inc({ outcome: oneOf(outcome, ["valid", "invalid", "held", "failed", "update_existing", "technical", "rejected"]) });
}

/** KAN-160 (D-385): a topic validation found asking the same as a published article, an open topic or a calendar entry. */
export function recordEditorialIntentOverlap(outcome: string) {
  editorialRegistry().intentOverlap!.inc({ outcome: oneOf(outcome, ["update_existing", "merge", "kept"]) });
}

export function recordEditorialPublishHeld() {
  editorialRegistry().held.inc();
}

export function recordEditorialPublication(outcome: (typeof PUBLICATION_OUTCOMES)[number]) {
  editorialRegistry().publications.inc({ outcome: oneOf(outcome, PUBLICATION_OUTCOMES) });
}

export function recordPublicationRefused(path: (typeof REFUSAL_PATHS)[number], reason: string) {
  editorialRegistry().refused.inc({ path: oneOf(path, REFUSAL_PATHS), reason: oneOf(reason, REFUSAL_REASONS) });
}

export function recordLifecycleOutOfOrder(field: string) {
  editorialRegistry().outOfOrder.inc({ field: oneOf(field, LIFECYCLE_FIELDS) });
}

export function recordEditorialImage(kind: string, status: "requested" | "inserted" | "failed", n = 1) {
  if (n > 0) editorialRegistry().images.inc({ kind: oneOf(kind, ["article", "infographic"]), status }, n);
}

/** KAN-174 (D-390): images planned from the writer's requirements against the heading fallback, and the ones reused or not made. */
export function recordEditorialImagePlan(source: string, outcome: "planned" | "reused" | "unmet", n = 1) {
  if (n > 0) editorialRegistry().imagePlan!.inc({ source: oneOf(source, ["requirement", "heading", "body"]), outcome }, n);
}

/** outcome: ok, or the XApiError code (auth, quota, rate_limited, bad_query, api, network). */
export function recordXRequest(endpoint: string, outcome: string) {
  editorialRegistry().xRequests.inc({ endpoint: oneOf(endpoint, X_ENDPOINT_IDS), outcome: oneOf(outcome, ["ok", "auth", "quota", "rate_limited", "bad_query", "api", "network"]) });
}

export function recordEditorialOutcomeWindow(window: string, n = 1) {
  if (n > 0) editorialRegistry().outcomes.inc({ window: oneOf(window, ["d7", "d28", "d56", "d90"]) }, n);
}

function renderEditorial(): string[] {
  const r = editorialRegistry();
  // G-EV-3: validation was counted but never rendered.
  return [r.transitions, r.tick, r.tickItems, r.held, r.images, r.xRequests, r.outcomes, r.validation, r.publications, r.outOfOrder, r.refused, r.intentOverlap!, r.imagePlan!].map((m) => m.render());
}

/**
 * From the database: items per pipeline state and how long the oldest has waited in each open state; topics per status;
 * the pause switch and publishing policy; discovery health; X requests this month and what each endpoint answered at
 * the last check; the topic model; measured outcome windows and 28-day clicks by topic source. Separate try per group,
 * so a database before these migrations does not hide the rest.
 */
async function editorialGauges(db: Awaited<ReturnType<typeof import("@/db").getDb>>, sql: typeof import("drizzle-orm").sql, rowsOf: typeof import("@/db/rows").rowsOf): Promise<string> {
  const out: string[] = [];
  try {
    const items = rowsOf<{ state: string; n: number; oldest: number }>(
      await db.execute(sql`select pipeline_state as state, count(*)::int as n, coalesce(extract(epoch from now() - min(pipeline_at)), 0)::float8 as oldest from seo_editorial_calendar where status <> 'dropped' group by 1`),
    );
    const by = (s: string) => items.find((i) => i.state === s);
    out.push(
      gauge("moks_editorial_items", "Editorial calendar items now, by pipeline state (dropped items excluded).", EDITORIAL_STATES.map((s) => ({ labels: { state: s }, value: Number(by(s)?.n ?? 0) }))),
      gauge("moks_editorial_oldest_item_seconds", "How long the oldest item has been in each open or failed state (0 = none): a stuck step.", EDITORIAL_OPEN.map((s) => ({ labels: { state: s }, value: Number(by(s)?.oldest ?? 0) }))),
    );
  } catch {
    return "";
  }
  try {
    const topics = rowsOf<{ status: string; n: number }>(await db.execute(sql`select status, count(*)::int as n from seo_topic_candidates group by 1`));
    out.push(gauge("moks_editorial_topics", "Discovered topics now, by status.", TOPIC_STATUSES.map((s) => ({ labels: { status: s }, value: Number(topics.find((t) => t.status === s)?.n ?? 0) }))));
    const verdicts = rowsOf<{ v: string; n: number }>(await db.execute(sql`select validation_status as v, count(*)::int as n from seo_topic_candidates where status = 'new' group by 1`));
    out.push(gauge("moks_editorial_topics_open", "Open (new) topics now, by validation status (D-178).", TOPIC_VALIDATION_STATUSES.map((v) => ({ labels: { validation_status: v }, value: Number(verdicts.find((t) => t.v === v)?.n ?? 0) }))));
    const [d] = rowsOf<{ last: number | null; failures: number }>(
      await db.execute(sql`
        select (select extract(epoch from max(coalesce(finished_at, started_at)))::float8 from seo_sync_jobs where job_type = 'editorial_discovery' and status in ('succeeded', 'partial')) as last,
          (select count(*)::int from seo_sync_jobs j where j.job_type = 'editorial_discovery' and j.status = 'failed'
             and j.started_at > coalesce((select max(started_at) from seo_sync_jobs s where s.job_type = 'editorial_discovery' and s.status in ('succeeded', 'partial')), 'epoch'::timestamptz)) as failures`),
    );
    out.push(
      gauge("moks_editorial_discovery_last_success_timestamp_seconds", "Unix time of the last successful topic discovery run (0 = never).", [{ value: Number(d?.last ?? 0) }]),
      gauge("moks_editorial_discovery_consecutive_failures", "Failed topic discovery runs since the last successful one.", [{ value: Number(d?.failures ?? 0) }]),
    );
  } catch {
    /* before migration 0069 */
  }
  try {
    const settings = rowsOf<{ key: string; value: Record<string, unknown> }>(await db.execute(sql`select key, value from setting where key in ('editorial_automation', 'x_api_capabilities')`));
    const auto = settings.find((s) => s.key === "editorial_automation")?.value ?? {};
    const caps = (settings.find((s) => s.key === "x_api_capabilities")?.value ?? {}) as { endpoints?: Record<string, { state?: string } | undefined> };
    out.push(
      gauge("moks_editorial_automation_paused", "1 while the editorial automation is paused (emergency pause).", [{ value: auto.paused === true ? 1 : 0 }]),
      gauge("moks_editorial_publishing_policy", "1 for the publishing policy the admin chose (all 0: none chosen, nothing is published automatically).", ["auto", "approval", "drafts"].map((p) => ({ labels: { policy: p }, value: auto.policy === p ? 1 : 0 }))),
      gauge("moks_editorial_x_endpoint_state", "1 for what each X discovery endpoint answered at the last capability check (all 0: never checked).", X_ENDPOINT_IDS.flatMap((e) => X_STATES.map((s) => ({ labels: { endpoint: e, state: s }, value: caps.endpoints?.[e]?.state === s ? 1 : 0 })))),
    );
    const [x] = rowsOf<{ n: number }>(await db.execute(sql`select coalesce(sum(api_requests), 0)::int as n from seo_sync_jobs where job_type in ('x_topic_counts', 'x_discovery', 'x_capabilities') and started_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc'`));
    out.push(gauge("moks_editorial_x_requests_month", "Requests sent to X this calendar month (UTC) by topic discovery, topic spikes and the capability check.", [{ value: Number(x?.n ?? 0) }]));
  } catch {
    /* no settings */
  }
  try {
    const [m] = rowsOf<{ version: number; active: boolean; auc_model: number | null; auc_weights: number | null; n: number }>(
      await db.execute(sql`select version, active, (metrics->>'auc_model')::float8 as auc_model, (metrics->>'auc_weights')::float8 as auc_weights, n_samples as n from seo_topic_models order by version desc limit 1`),
    );
    out.push(
      gauge("moks_editorial_topic_model_active", "1 when a topic model is active (it beat the owner's weights on held-out articles).", [{ value: m?.active ? 1 : 0 }]),
      gauge("moks_editorial_topic_model_version", "Version of the latest topic model (0 = none).", [{ value: Number(m?.version ?? 0) }]),
    );
    if (m && m.auc_model !== null && m.auc_weights !== null)
      out.push(gauge("moks_editorial_topic_model_auc", "Held-out ROC AUC of the latest topic model and of the owner's weights on the same articles.", [{ labels: { scorer: "model" }, value: Number(m.auc_model) }, { labels: { scorer: "weights" }, value: Number(m.auc_weights) }]));
    // D-283: leave out deleted or trashed items and deleted posts, as Results does; D-295: and unpublished posts.
    const OUTCOME_LIVE = sql`exists (select 1 from seo_editorial_calendar c join post p on p.id = o.post_id and p.deleted_at is null and p.status = 'published' where c.id = o.calendar_id and c.status <> 'dropped')`;
    const [w] = rowsOf<{ articles: number; d7: number; d28: number; d56: number; d90: number }>(
      await db.execute(sql`select count(*)::int as articles, count(d7)::int as d7, count(d28)::int as d28, count(d56)::int as d56, count(d90)::int as d90 from seo_topic_outcomes o where ${OUTCOME_LIVE}`),
    );
    out.push(
      gauge("moks_editorial_outcome_articles", "Published calendar articles tracked by the SEO feedback loop.", [{ value: Number(w?.articles ?? 0) }]),
      gauge("moks_editorial_outcome_measured", "Calendar articles with a measured window, by window.", ["d7", "d28", "d56", "d90"].map((k) => ({ labels: { window: k }, value: Number(w?.[k as "d7"] ?? 0) }))),
    );
    const src = rowsOf<{ source: string; n: number; clicks: number }>(
      await db.execute(sql`
        select s as source, count(*)::int as n, avg((o.d28->>'clicks')::float8)::float8 as clicks
        from seo_topic_outcomes o cross join lateral unnest(case when cardinality(o.source_kinds) > 0 then o.source_kinds else array[coalesce(o.source, 'editorial')] end) s
        where o.d28 is not null and ${OUTCOME_LIVE} group by 1`),
    );
    if (src.length) out.push(gauge("moks_editorial_outcome_clicks_28d_avg", "Mean Search Console clicks in the first 28 days of calendar articles, by where the topic was found.", src.map((r) => ({ labels: { source: oneOf(r.source, TOPIC_SOURCES) }, value: Math.round(Number(r.clicks) * 100) / 100 }))));
  } catch {
    /* before migrations 0070 and 0071 */
  }
  try {
    // KAN-168 (D-388): what backs the first-person claims of each post's latest quality check.
    const { firstHandClaimSupport } = await import("@/lib/editorial/author-experience");
    const f = await firstHandClaimSupport(db);
    out.push(gauge("moks_editorial_first_hand_claims", "First-person claims in each post's latest quality check, by what supports them (experience = an approved author experience, none = unsupported).", (["experience", "notes", "lab", "none"] as const).map((k) => ({ labels: { support: k }, value: f[k] }))));
  } catch {
    /* before migration 0113 */
  }
  return out.join("\n");
}

/** The minimal SpanProcessor shape (avoids depending on @opentelemetry/sdk-trace-base directly). */
type EndedSpan = { attributes: Record<string, unknown>; duration: [number, number] };
export const metricsSpanProcessor = {
  onStart() {},
  onEnd(span: EndedSpan) {
    if (span.attributes["next.span_type"] !== "BaseServer.handleRequest" || isProxyPass(span.attributes)) return;
    const [s, ns] = span.duration;
    recordRequest(String(span.attributes["http.method"] ?? "OTHER"), span.attributes["next.route"] ?? span.attributes["http.route"], span.attributes["http.status_code"], s + ns / 1e9);
  },
  async shutdown() {},
  async forceFlush() {},
};

// --- Database gauges (cached) ---------------------------------------------------------------------

let dbCache: { at: number; text: string } | null = null;
async function databaseGauges(): Promise<string> {
  if (dbCache && Date.now() - dbCache.at < 30_000) return dbCache.text;
  try {
    const { sql } = await import("drizzle-orm");
    const { getDb } = await import("@/db");
    const { rowsOf } = await import("@/db/rows");
    const db = await getDb();
    const one = async (q: ReturnType<typeof sql>) => Number(rowsOf<{ n: number }>(await db.execute(q))[0]?.n ?? 0);
    const [published, users, pending, reported] = await Promise.all([
      one(sql`select count(*)::int as n from post where status = 'published' and deleted_at is null`),
      one(sql`select count(*)::int as n from "user"`),
      one(sql`select count(*)::int as n from comment where status = 'pending' and deleted_at is null`),
      one(sql`select count(distinct comment_id)::int as n from comment_report where resolved_at is null`),
    ]);
    const jobs = rowsOf<{ status: string; n: number }>(await db.execute(sql`select status, count(*)::int as n from job group by status`));
    const text = [
      gauge("jithendar_posts_published", "Published posts.", [{ value: published }]),
      gauge("jithendar_users", "Registered accounts.", [{ value: users }]),
      gauge("jithendar_comments_pending", "Comments waiting for moderation.", [{ value: pending }]),
      gauge("jithendar_comments_reported", "Comments with open reports.", [{ value: reported }]),
      gauge("jithendar_jobs", "Background jobs by status.", jobs.map((j) => ({ labels: { status: j.status }, value: Number(j.n) }))),
      gauge("jithendar_database_up", "1 when the database answered the last metrics query.", [{ value: 1 }]),
    ].join("\n");
    const full = [text, await seoGauges(db, sql, rowsOf), await mediaGauges(db, sql, rowsOf), await editorialGauges(db, sql, rowsOf), await llmSpendGauges(db), await costDriftGauges(db), await inventoryGauges(db), await agentHealthGauges(db), await backupHealthGauges(db), await dispatchHealthGauges(db), await labCloudGauges(db), await indexingGauges(db)].filter(Boolean).join("\n");
    dbCache = { at: Date.now(), text: full };
    return full;
  } catch {
    return gauge("jithendar_database_up", "1 when the database answered the last metrics query.", [{ value: 0 }]);
  }
}

/**
 * SEO sync health from the database (survives restarts and is the same on every replica, unlike the counters):
 * consecutive failed runs since the last success and the last success time, per data job type. Separate try, so a
 * database without the SEO tables does not mark the whole database as down.
 */
async function seoGauges(db: Awaited<ReturnType<typeof import("@/db").getDb>>, sql: typeof import("drizzle-orm").sql, rowsOf: typeof import("@/db/rows").rowsOf): Promise<string> {
  try {
    const rows = rowsOf<{ job_type: string; failures: number; last_success: number | null }>(
      await db.execute(sql`
        select t.job_type,
          (select count(*)::int from seo_sync_jobs j where j.job_type = t.job_type and j.status = 'failed'
             and j.started_at > coalesce((select max(started_at) from seo_sync_jobs s where s.job_type = t.job_type and s.status in ('succeeded', 'partial')), 'epoch'::timestamptz)) as failures,
          (select extract(epoch from max(finished_at))::float8 from seo_sync_jobs s where s.job_type = t.job_type and s.status in ('succeeded', 'partial')) as last_success
        from (values ('gsc_sync'), ('ga4_sync'), ('technical_scan'), ('recommendations')) as t(job_type)`),
    );
    return [
      gauge("seo_sync_consecutive_failures", "Failed SEO runs since the last successful one, by job type (from the database).", rows.map((r) => ({ labels: { job_type: r.job_type }, value: Number(r.failures) }))),
      gauge("seo_sync_last_success_timestamp_seconds", "Unix time of the last successful SEO run, by job type (0 = never).", rows.map((r) => ({ labels: { job_type: r.job_type }, value: Number(r.last_success ?? 0) }))),
    ].join("\n");
  } catch {
    return "";
  }
}

/**
 * D-345: LiteLLM budgets as last read by the spend check (lib/seo-agent/llm-spend-alert.ts), from the database, so every
 * replica exports the same values. Absent until the first check. Labels: scope (team, key:agent, key:ask).
 */
async function llmSpendGauges(db: Awaited<ReturnType<typeof import("@/db").getDb>>): Promise<string> {
  try {
    const { lastLlmSpendReading } = await import("./seo-agent/llm-spend-alert");
    const s = await lastLlmSpendReading(db);
    if (!s?.checkedAt) return "";
    const b = s.budgets ?? [];
    const by = (f: (x: (typeof b)[number]) => number) => b.map((x) => ({ labels: { scope: x.scope }, value: f(x) }));
    return [
      gauge("moks_llm_budget_used_ratio", "LiteLLM spend / maximum for each budget with a maximum, at the last spend check.", by((x) => Math.round(x.ratio * 10000) / 10000)),
      gauge("moks_llm_budget_spend_usd", "LiteLLM spend in USD for each budget with a maximum, at the last spend check.", by((x) => x.spendUsd)),
      gauge("moks_llm_budget_max_usd", "LiteLLM maximum in USD for each budget that has one.", by((x) => x.maxUsd)),
      gauge("moks_llm_spend_check_timestamp_seconds", "Unix time of the last LiteLLM spend check.", [{ value: Math.round(Date.parse(s.checkedAt) / 1000) }]),
    ].join("\n");
  } catch {
    return "";
  }
}

/**
 * KAN-159 (D-394): the last daily reconciliation of LiteLLM's spend against the per-call ledger (seo_llm_usage), from
 * the database. Absent until two daily readings exist. comparable 0: a budget reset or scope change came between the
 * readings, so drift is not meaningful for that day. Label scope: the LiteLLM budget compared (team, or the keys).
 */
/**
 * KAN-170 (D-398): the editorial inventory's findings per category (editorial/inventory.ts), read in a READ ONLY
 * transaction at most every 10 minutes (the scrape itself is cached 30 s), so a reconcile that stops working, or
 * records the owner has to decide on, show up in Grafana. Never fails the scrape.
 */
let inventoryCache: { at: number; text: string } | null = null;
async function inventoryGauges(db: Awaited<ReturnType<typeof import("@/db").getDb>>): Promise<string> {
  if (inventoryCache && Date.now() - inventoryCache.at < 600_000) return inventoryCache.text;
  try {
    const { readInventory, CATEGORIES, CATEGORY_KEYS } = await import("./editorial/inventory");
    const r = await readInventory(db);
    const text = [
      gauge("moks_editorial_inventory_findings", "Editorial records that disagree with each other, by category and by who resolves them (automatic = the reconcile tick, owner = a person, info = expected).", CATEGORY_KEYS.map((k) => ({ labels: { category: k, resolution: CATEGORIES[k].resolution }, value: r.counts[k] }))),
      gauge("moks_editorial_inventory_truncated", "1 when a table had more rows than the inventory reads (its counts cover the first rows only).", [{ value: r.truncated.length ? 1 : 0 }]),
      gauge("moks_editorial_inventory_timestamp_seconds", "Unix time of the last inventory read.", [{ value: Math.round(Date.parse(r.generatedAt) / 1000) }]),
    ].join("\n");
    inventoryCache = { at: Date.now(), text };
    return text;
  } catch {
    return "";
  }
}

async function costDriftGauges(db: Awaited<ReturnType<typeof import("@/db").getDb>>): Promise<string> {
  try {
    const { lastCostDrift } = await import("./editorial/costs");
    const p = (await lastCostDrift(db))?.points.at(-1);
    if (!p) return "";
    const labels = { scope: p.scope };
    return [
      gauge("moks_llm_cost_drift_usd", "LiteLLM spend minus the per-call ledger's booked cost over the last daily window (positive: spend no call booked).", [{ labels, value: p.driftUsd }]),
      gauge("moks_llm_cost_drift_litellm_usd", "LiteLLM spend over the last daily reconciliation window.", [{ labels, value: p.litellmUsd }]),
      gauge("moks_llm_cost_drift_ledger_usd", "Cost booked in seo_llm_usage over the last daily reconciliation window.", [{ labels, value: p.ledgerUsd }]),
      gauge("moks_llm_cost_drift_comparable", "1 when the last two LiteLLM readings could be compared (no budget reset or scope change between them).", [{ labels, value: p.comparable ? 1 : 0 }]),
      gauge("moks_llm_cost_drift_timestamp_seconds", "Unix time of the later reading in the last daily reconciliation.", [{ labels, value: Math.round(Date.parse(p.to) / 1000) }]),
    ].join("\n");
  } catch {
    return "";
  }
}

/**
 * Phase 02 (G-RUN-7): the SEO agent's state at the last health check (lib/seo-agent/agent-down-alert.ts), from the
 * database, so every replica exports the same values. Absent until the first check. Label mode: auto, forced on,
 * forced off (SEO_ORCHESTRATOR); only "auto" is an outage when it is 0.
 */
async function agentHealthGauges(db: Awaited<ReturnType<typeof import("@/db").getDb>>): Promise<string> {
  try {
    const { lastAgentHealth } = await import("./seo-agent/agent-down-alert");
    const s = await lastAgentHealth(db);
    if (!s?.checkedAt || s.up === undefined) return "";
    const mode = (s.mode ?? "auto").replace(/ /g, "_");
    const checked = Date.parse(s.checkedAt);
    const down = !s.up && s.since ? Math.max(0, Math.round((checked - Date.parse(s.since)) / 1000)) : 0;
    return [
      gauge("moks_seo_agent_up", "1 when the SEO agent was found and used at the last health check, 0 when the site was on the legacy path.", [{ labels: { mode }, value: s.up ? 1 : 0 }]),
      gauge("moks_seo_agent_down_seconds", "Seconds the SEO agent had been down at the last health check (0 while up).", [{ labels: { mode }, value: down }]),
      gauge("moks_seo_agent_check_timestamp_seconds", "Unix time of the last SEO agent health check.", [{ value: Math.round(checked / 1000) }]),
    ].join("\n");
  } catch {
    return "";
  }
}

/**
 * Phase 15 (D-357): backup health at the last round (lib/backup/health.ts), from the database, so every replica exports
 * the same values. Absent until the first round. The Prometheus rule BackupOverdue reads moks_backup_overdue.
 */
async function backupHealthGauges(db: Awaited<ReturnType<typeof import("@/db").getDb>>): Promise<string> {
  try {
    const { lastBackupHealth } = await import("./backup/health");
    const s = await lastBackupHealth(db);
    if (!s?.checkedAt) return "";
    const ts = (v?: string | null) => (v ? Math.round(Date.parse(v) / 1000) : 0);
    return [
      gauge("moks_backup_last_success_timestamp_seconds", "Unix time the last completed backup finished (0 = none).", [{ value: ts(s.lastSuccessAt) }]),
      gauge("moks_backup_last_failure_timestamp_seconds", "Unix time the last failed backup operation finished, within the last 48 hours of rounds (0 = none seen).", [{ value: ts(s.lastFailureAt) }]),
      gauge("moks_backup_overdue", "1 when backups are scheduled and the last completed backup is older than BACKUP_ALERT_MAX_AGE_HOURS.", [{ value: s.overdue ? 1 : 0 }]),
      gauge("moks_backup_check_timestamp_seconds", "Unix time of the last backup health round.", [{ value: ts(s.checkedAt) }]),
    ].join("\n");
  } catch {
    return "";
  }
}

/**
 * KAN-208 (D-413): Lab cloud sandbox accounts by connection status (revoked accounts left out), so "trust missing" or
 * an identity mismatch stays visible after a restart. Empty before migration 0124.
 */
const LAB_CLOUD_CONNECTION = ["unknown", "ok", "trust_missing", "identity_mismatch", "production_account", "unsupported", "error"];
async function labCloudGauges(db: Awaited<ReturnType<typeof import("@/db").getDb>>): Promise<string> {
  const out: string[] = [];
  try {
    const { sql } = await import("drizzle-orm");
    const { rowsOf } = await import("@/db/rows");
    const rows = rowsOf<{ s: string; n: number }>(await db.execute(sql`select connection_status as s, count(*)::int as n from lab_cloud_account where status <> 'revoked' group by 1`));
    out.push(gauge("moks_lab_cloud_accounts", "Lab cloud sandbox accounts (not revoked), by connection status.", LAB_CLOUD_CONNECTION.map((c) => ({ labels: { connection_status: c }, value: Number(rows.find((r) => r.s === c)?.n ?? 0) }))));
  } catch {
    return "";
  }
  // KAN-210 (D-415): quarantine, the inventory of Lab resources, overdue cleanup and spend waiting for review. Its own
  // try, so a database without migration 0126 still reports the accounts.
  try {
    const { sql } = await import("drizzle-orm");
    const { rowsOf } = await import("@/db/rows");
    const [q] = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from lab_cloud_account where quarantined_at is not null and status <> 'revoked'`));
    out.push(gauge("moks_lab_cloud_quarantined_accounts", "Lab cloud sandbox accounts in quarantine (cleanup refused or set by an admin): no new session or apply.", [{ value: Number(q?.n ?? 0) }]));
    const states = rowsOf<{ s: string; n: number }>(await db.execute(sql`select state as s, count(*)::int as n from lab_cloud_resource where state in ('active', 'quarantined', 'unknown', 'delete_failed') group by 1`));
    out.push(gauge("moks_lab_cloud_resources", "Lab cloud resources not cleaned up yet, by state (active, quarantined: incomplete tags, unknown: experiment not known, delete_failed).", LAB_CLOUD_RESOURCE_STATES.map((st) => ({ labels: { state: st }, value: Number(states.find((r) => r.s === st)?.n ?? 0) }))));
    const [o] = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from lab_cloud_resource where state in ('active', 'delete_failed') and expires_at < now() - interval '1 hour'`));
    out.push(gauge("moks_lab_cloud_overdue_resources", "Lab cloud resources more than an hour past their expiry and still present.", [{ value: Number(o?.n ?? 0) }]));
    const [r] = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from lab_cloud_reservation where status = 'needs_review'`));
    out.push(gauge("moks_lab_cloud_reservations_needing_review", "Lab cloud spend reservations without a cost estimate, waiting for an admin.", [{ value: Number(r?.n ?? 0) }]));
  } catch {
    // migration 0126 not applied yet
  }
  try {
    // KAN-211 / D-416: designed cloud experiments by status (waiting_for_prerequisites drives LabExperimentWaiting).
    const { sql } = await import("drizzle-orm");
    const { rowsOf } = await import("@/db/rows");
    const { EXPERIMENT_STATUSES } = await import("./lab-experiments/planner");
    const rows = rowsOf<{ s: string; n: number }>(await db.execute(sql`select status as s, count(*)::int as n from lab_experiment group by 1`));
    out.push(gauge("moks_lab_experiments", "Lab cloud experiments, by planner status.", EXPERIMENT_STATUSES.map((s) => ({ labels: { status: s }, value: Number(rows.find((r) => r.s === s)?.n ?? 0) }))));
  } catch {
    // table not migrated yet: the account gauge above still reports
  }
  try {
    // KAN-213 / D-418: experiment runs by lifecycle phase (cleanup_failed drives LabExperimentCleanupFailed).
    const { sql } = await import("drizzle-orm");
    const { rowsOf } = await import("@/db/rows");
    const { RUN_PHASES } = await import("./lab-experiments/lifecycle/lifecycle");
    const rows = rowsOf<{ s: string; n: number }>(await db.execute(sql`select phase as s, count(*)::int as n from lab_experiment_run group by 1`));
    out.push(gauge("moks_lab_experiment_runs", "Lab experiment runs, by lifecycle phase (completed means destroyed and verified clean).", RUN_PHASES.map((s) => ({ labels: { phase: s }, value: Number(rows.find((r) => r.s === s)?.n ?? 0) }))));
  } catch {
    // migration 0128 not applied yet
  }
  return out.join("\n");
}

/** KAN-221 (D-426): the approval-gated submission queue by status, from the database. Empty before migration 0135. */
const INDEXING_STATUSES = ["pending_approval", "approved", "sending", "retry", "submitted", "rejected", "failed", "cancelled"];
async function indexingGauges(db: Awaited<ReturnType<typeof import("@/db").getDb>>): Promise<string> {
  try {
    const { sql } = await import("drizzle-orm");
    const { rowsOf } = await import("@/db/rows");
    const rows = rowsOf<{ s: string; n: number }>(await db.execute(sql`select status as s, count(*)::int as n from seo_indexing_submission group by 1`));
    return gauge("moks_seo_indexing_submissions", "Search engine submissions in the approval queue, by status.", INDEXING_STATUSES.map((s) => ({ labels: { status: s }, value: Number(rows.find((r) => r.s === s)?.n ?? 0) })));
  } catch {
    return "";
  }
}

/** Phase 15 (D-357): schedules the dispatcher missed or could not start at the last round (lib/seo-agent/dispatcher-alert.ts). */
async function dispatchHealthGauges(db: Awaited<ReturnType<typeof import("@/db").getDb>>): Promise<string> {
  try {
    const { lastDispatchHealth } = await import("./seo-agent/dispatcher-alert");
    const s = await lastDispatchHealth(db);
    if (!s?.checkedAt) return "";
    return [
      gauge("moks_schedule_dispatch_missed", "Enabled schedules due more than 15 minutes ago that the dispatcher has not started, at the last check.", [{ value: s.missed?.length ?? 0 }]),
      gauge("moks_schedule_start_failed", "Schedules fired in the last 6 hours whose flow could not start, at the last check.", [{ value: s.failed?.length ?? 0 }]),
      gauge("moks_schedule_dispatch_check_timestamp_seconds", "Unix time of the last schedule dispatch check.", [{ value: Math.round(Date.parse(s.checkedAt) / 1000) }]),
    ].join("\n");
  } catch {
    return "";
  }
}

// --- Cache bus (src/lib/cache-bus.ts) -----------------------------------------------------------------
// Fixed labels only: kind (5 cache kinds, plus "page" for the admin's page purges) and role (publisher | subscriber). cache_bus_connected exists only once the
// bus is configured (CACHE_BUS_REDIS_URL) and has created a connection, so the CacheBusDisconnected alert
// (max(...{role="subscriber"}) == 0) cannot fire on a deployment that runs without it.

type CacheBusRegistry = { published: Counter; received: Counter; errors: Counter; connected: Map<string, number> };
const gc = globalThis as unknown as { __cacheBusMetrics?: CacheBusRegistry };
function cacheBusRegistry(): CacheBusRegistry {
  gc.__cacheBusMetrics ??= {
    published: new Counter("cache_bus_published_total", "Cache invalidations published to the other replicas, by cache kind."),
    received: new Counter("cache_bus_received_total", "Cache invalidations received from another replica and applied, by cache kind."),
    errors: new Counter("cache_bus_errors_total", "Cache bus connection or publish errors, by role (publisher | subscriber)."),
    connected: new Map(),
  };
  return gc.__cacheBusMetrics;
}

export function recordCacheBusPublished(kind: string) {
  cacheBusRegistry().published.inc({ kind });
}

export function recordCacheBusReceived(kind: string) {
  cacheBusRegistry().received.inc({ kind });
}

export function recordCacheBusError(role: "publisher" | "subscriber") {
  cacheBusRegistry().errors.inc({ role });
}

export function setCacheBusConnected(role: "publisher" | "subscriber", up: boolean) {
  cacheBusRegistry().connected.set(role, up ? 1 : 0);
}

export function renderCacheBus(): string[] {
  const r = cacheBusRegistry();
  const parts = [r.published.render(), r.received.render(), r.errors.render()];
  if (r.connected.size) {
    parts.push(gauge("cache_bus_connected", "1 while the cache bus connection to Valkey is up, by role.", [...r.connected].map(([role, value]) => ({ labels: { role }, value }))));
  }
  return parts;
}

// --- ISR page cache (cache-handler.mjs, src/lib/page-cache.ts, src/lib/warm.ts) ----------------------------------
// The handler's state lives on globalThis (one store per process); it is read at scrape time, so the handler itself
// stays free of imports. Labels are fixed: reason (startup | cleared), outcome (ok | failed).

type PageCacheState = { generation: number; entries: Map<string, unknown>; bytes: number; hits: number; misses: number };
type WarmupRegistry = { runs: Counter; duration: Histogram; lastPages: number; lastFailed: number };
const gw = globalThis as unknown as { __pageWarmupMetrics?: WarmupRegistry };
function warmupRegistry(): WarmupRegistry {
  gw.__pageWarmupMetrics ??= {
    runs: new Counter("jithendar_page_warmups_total", "Page cache warm-ups, by reason (startup | cleared) and outcome (ok | failed)."),
    duration: new Histogram("jithendar_page_warmup_duration_seconds", "Time to render every sitemap page into the page cache.", [1, 5, 15, 30, 60, 120, 300]),
    lastPages: 0,
    lastFailed: 0,
  };
  return gw.__pageWarmupMetrics;
}

export function recordPageWarmup(reason: string, outcome: "ok" | "failed", seconds: number, pages = 0, failed = 0) {
  const r = warmupRegistry();
  const why = reason === "startup" ? "startup" : "cleared";
  r.runs.inc({ reason: why, outcome });
  if (outcome === "ok") {
    r.duration.observe({ reason: why }, seconds);
    r.lastPages = pages;
    r.lastFailed = failed;
  }
}

export function renderPageCache(): string[] {
  const s = (globalThis as unknown as Record<symbol, PageCacheState | undefined>)[Symbol.for("jithendar.pageCache")];
  const w = warmupRegistry();
  const counter = (name: string, help: string, value: number) => `# HELP ${name} ${help}\n# TYPE ${name} counter\n${name} ${value}`;
  return [
    counter("jithendar_page_cache_hits_total", "ISR page cache lookups answered from memory.", s?.hits ?? 0),
    counter("jithendar_page_cache_misses_total", "ISR page cache lookups that rendered the page (first visit, expired or cleared).", s?.misses ?? 0),
    counter("jithendar_page_cache_clears_total", "Times the whole page cache was cleared (content or settings changed).", s?.generation ?? 0),
    gauge("jithendar_page_cache_entries", "Pages and route responses held in the ISR page cache.", [{ value: s?.entries.size ?? 0 }]),
    gauge("jithendar_page_cache_bytes", "Approximate memory used by the ISR page cache (PAGE_CACHE_MAX_MB caps it).", [{ value: s?.bytes ?? 0 }]),
    w.runs.render(),
    w.duration.render(),
    gauge("jithendar_page_warmup_pages", "Pages the last successful warm-up rendered.", [{ value: w.lastPages }]),
    gauge("jithendar_page_warmup_failed_pages", "Pages the last successful warm-up could not render (5xx or no answer).", [{ value: w.lastFailed }]),
  ];
}

// --- Alertmanager webhook (src/lib/alerts/alertmanager.ts, D-374) -----------------------------------------
// One fixed label: outcome (sent | duplicate | no_recipients | failed | unauthorized | invalid).

export const ALERTMANAGER_OUTCOMES = ["sent", "duplicate", "no_recipients", "failed", "unauthorized", "invalid"] as const;
export type AlertmanagerOutcome = (typeof ALERTMANAGER_OUTCOMES)[number];
const ga = globalThis as unknown as { __alertmanagerMetrics?: Counter };
function alertmanagerCounter(): Counter {
  ga.__alertmanagerMetrics ??= new Counter("moks_alertmanager_notifications_total", "Alertmanager webhook notifications received, by outcome (sent, duplicate, no_recipients, failed, unauthorized, invalid).");
  return ga.__alertmanagerMetrics;
}

export function recordAlertmanagerNotification(outcome: AlertmanagerOutcome) {
  alertmanagerCounter().inc({ outcome });
}

// --- Lab attestation checks (KAN-182, D-382) ----------------------------------------------------------
// Labels: reason (a fixed set from verification-summary.ts ATTESTATION_FAILURES) and where (page | import).

const gl = globalThis as unknown as { __labAttestationMetrics?: Counter; __labEvidenceMetrics?: Counter; __contentDecisionMetrics?: Counter; __contentDecisionProposalMetrics?: Counter };
function labAttestationCounter(): Counter {
  gl.__labAttestationMetrics ??= new Counter(
    "moks_lab_attestation_failures_total",
    "Lab verification records whose pass was not shown because the lab's attestation did not verify, by reason and where (page render or Git import).",
  );
  return gl.__labAttestationMetrics;
}

export function recordLabAttestationFailure(reason: string, where: "page" | "import") {
  labAttestationCounter().inc({ reason, where });
}

// KAN-195 (D-408): signed Lab evidence v3 the CMS checked at ingestion, by result (accepted, rejected) and reason (a
// fixed set from lab/signed-evidence.ts INGEST_REJECTIONS, "" when accepted). KAN-197 alerts on rejections.
function labEvidenceCounter(): Counter {
  gl.__labEvidenceMetrics ??= new Counter("moks_lab_evidence_total", "Signed Lab evidence (v3) the CMS checked before countersigning, by result (accepted, rejected) and reason.");
  return gl.__labEvidenceMetrics;
}

export function recordLabEvidence(result: "accepted" | "rejected", reason: string) {
  labEvidenceCounter().inc({ result, reason });
}

// KAN-208 (D-413): requests for Lab cloud credentials the broker refused, by reason (a fixed set from
// lab-cloud/broker.ts BROKER_REFUSALS). identity_mismatch and production_account page; trust_missing is also a gauge.
const glc = globalThis as unknown as { __labCloudRefusals?: Counter; __labCloudIssued?: Counter; __labCloudApply?: Counter };
export const LAB_CLOUD_REFUSAL_REASONS = [
  "disabled", "invalid_request", "experiment_revoked", "unknown_account", "unsupported", "account_not_enabled", "region_not_allowed", "wrong_tenant",
  "production_account", "not_in_registry", "trust_missing", "token_invalid", "identity_mismatch", "lifetime_too_long", "sts_error", "account_quarantined",
] as const;
function labCloudRefusalCounter(): Counter {
  glc.__labCloudRefusals ??= new Counter("moks_lab_cloud_credential_refusals_total", "Requests for Lab cloud sandbox credentials the broker refused, by reason.");
  return glc.__labCloudRefusals;
}
function labCloudIssuedCounter(): Counter {
  glc.__labCloudIssued ??= new Counter("moks_lab_cloud_sessions_issued_total", "Short-lived Lab cloud sandbox sessions the broker issued, by provider and purpose (experiment, connection_test).");
  return glc.__labCloudIssued;
}
export function recordLabCloudRefusal(reason: string) {
  labCloudRefusalCounter().inc({ reason: oneOf(reason, LAB_CLOUD_REFUSAL_REASONS) });
}
export function recordLabCloudIssued(provider: string, purpose: "experiment" | "cleanup" | "connection_test") {
  labCloudIssuedCounter().inc({ provider: oneOf(provider, ["aws", "azure", "gcp"]), purpose });
}

// KAN-209 (D-414): the apply gate's checks immediately before apply, by result (allowed, blocked) and the first reason.
const LAB_CLOUD_GATE_REASONS = ["", "provisioning_off", "no_approval", "not_approved", "approval_expired", "target_changed", "policy_changed", "source_changed", "plan_changed", "account_not_enabled", "account_quarantined", "no_reservation", "production_target", "not_in_registry", "wrong_tenant", "gate_error"];
function labCloudApplyCounter(): Counter {
  glc.__labCloudApply ??= new Counter("moks_lab_cloud_apply_checks_total", "Lab cloud apply gate checks immediately before apply, by result (allowed, blocked) and first reason (policy reasons count as policy_denied).");
  return glc.__labCloudApply;
}
// KAN-210 (D-415): spend reservations by outcome, and cleanup decisions by outcome.
const LAB_CLOUD_RESOURCE_STATES = ["active", "quarantined", "unknown", "delete_failed"];
const glc2 = globalThis as unknown as { __labCloudSpend?: Counter; __labCloudCleanup?: Counter };
function labCloudSpendCounter(): Counter {
  glc2.__labCloudSpend ??= new Counter("moks_lab_cloud_reservations_total", "Lab cloud spend reservations by outcome (reserved, needs_review, refused, stopped at a hard limit).");
  return glc2.__labCloudSpend;
}
function labCloudCleanupCounter(): Counter {
  glc2.__labCloudCleanup ??= new Counter("moks_lab_cloud_cleanup_total", "Lab cloud reconciler decisions by outcome (deleted, quarantined, unknown, permission_denied, error).");
  return glc2.__labCloudCleanup;
}
export function recordLabCloudSpend(outcome: string) {
  labCloudSpendCounter().inc({ outcome: oneOf(outcome, ["reserved", "needs_review", "refused", "stopped"]) });
}
export function recordLabCloudCleanup(outcome: string) {
  labCloudCleanupCounter().inc({ outcome: oneOf(outcome, ["deleted", "quarantined", "unknown", "permission_denied", "error"]) });
}
// KAN-213 (D-418): Lab experiment runs by event (claimed, waiting, completed, cleanup_failed).
const glc3 = globalThis as unknown as { __labExperimentRuns?: Counter };
function labExperimentRunCounter(): Counter {
  glc3.__labExperimentRuns ??= new Counter("moks_lab_experiment_run_events_total", "Lab experiment run lifecycle events: claimed, waiting (Lab or account not available), completed (verified clean), cleanup_failed (handed to recovery).");
  return glc3.__labExperimentRuns;
}
export function recordLabExperimentRun(event: string) {
  labExperimentRunCounter().inc({ event: oneOf(event, ["claimed", "waiting", "completed", "cleanup_failed"]) });
}
export function recordLabCloudApplyCheck(result: "allowed" | "blocked", reason: string) {
  labCloudApplyCounter().inc({ result, reason: LAB_CLOUD_GATE_REASONS.includes(reason) ? reason : "policy_denied" });
}

// KAN-221 (D-426): search engine submission receipts by provider (indexnow, bing) and outcome (accepted, rejected,
// throttled, error), and URLs held back because a provider's daily quota was used up. A receipt is never indexing.
const gix = globalThis as unknown as { __indexingReceipts?: Counter; __indexingQuota?: Counter };
export const INDEXING_OUTCOMES = ["accepted", "rejected", "throttled", "error"] as const;
function indexingReceiptCounter(): Counter {
  gix.__indexingReceipts ??= new Counter("moks_seo_indexing_receipts_total", "Search engine submission receipts (URLs), by provider and outcome. A receipt is not indexing.");
  return gix.__indexingReceipts;
}
function indexingQuotaCounter(): Counter {
  gix.__indexingQuota ??= new Counter("moks_seo_indexing_quota_deferred_total", "Approved URLs held back because the provider's daily submission quota was used up, by provider.");
  return gix.__indexingQuota;
}
export function recordIndexingReceipt(provider: string, outcome: string, count = 1) {
  indexingReceiptCounter().inc({ provider: oneOf(provider, ["indexnow", "bing"]), outcome: oneOf(outcome, INDEXING_OUTCOMES) }, count);
}
export function recordIndexingQuotaDeferred(provider: string, count = 1) {
  indexingQuotaCounter().inc({ provider: oneOf(provider, ["indexnow", "bing"]) }, count);
}

// KAN-163 (D-386): content decisions made (topics at validation, articles at the daily maintenance scan) and the
// proposals people made, confirmed or dismissed from the Calendar.
function contentDecisionCounter(): Counter {
  gl.__contentDecisionMetrics ??= new Counter("moks_editorial_content_decision_total", "Content decisions made or changed, by subject (topic, article) and decision (create, update, merge, expand, refresh, retire).");
  return gl.__contentDecisionMetrics;
}
function contentDecisionProposalCounter(): Counter {
  gl.__contentDecisionProposalMetrics ??= new Counter("moks_editorial_content_decision_proposals_total", "Content decision proposals from the Calendar, by decision and action (propose, confirm, dismiss).");
  return gl.__contentDecisionProposalMetrics;
}

export function recordContentDecision(subject: "topic" | "article", decision: string) {
  contentDecisionCounter().inc({ subject, decision });
}

export function recordContentDecisionProposal(decision: string, action: "propose" | "confirm" | "dismiss") {
  contentDecisionProposalCounter().inc({ decision, action });
}

// --- Exposition --------------------------------------------------------------------------------------

export async function renderMetrics(): Promise<string> {
  const r = registry();
  const mem = process.memoryUsage();
  const cpu = process.cpuUsage();
  const parts = [
    gauge("jithendar_build_info", "Running version (commit).", [{ labels: { version: process.env.GIT_SHA ?? "dev", node: process.version }, value: 1 }]),
    gauge("process_start_time_seconds", "Process start time (Unix seconds).", [{ value: Math.round(Date.now() / 1000 - process.uptime()) }]),
    `# HELP process_cpu_seconds_total CPU time used by the process.\n# TYPE process_cpu_seconds_total counter\nprocess_cpu_seconds_total ${(cpu.user + cpu.system) / 1e6}`,
    gauge("process_resident_memory_bytes", "Resident memory.", [{ value: mem.rss }]),
    gauge("nodejs_heap_used_bytes", "V8 heap in use.", [{ value: mem.heapUsed }]),
    gauge("nodejs_heap_total_bytes", "V8 heap allocated.", [{ value: mem.heapTotal }]),
    gauge("nodejs_eventloop_delay_p99_seconds", "Event-loop delay, 99th percentile since the last scrape.", [{ value: r.loop.percentile(99) / 1e9 }]),
    gauge("nodejs_eventloop_delay_max_seconds", "Event-loop delay, maximum since the last scrape.", [{ value: r.loop.max / 1e9 }]),
    r.requests.render(),
    r.duration.render(),
    r.mail.render(),
    r.comments.render(),
    ...renderSeo(),
    ...renderMedia(),
    ...renderEditorial(),
    ...renderCacheBus(),
    ...renderPageCache(),
    alertmanagerCounter().render(),
    labAttestationCounter().render(),
    labEvidenceCounter().render(),
    labCloudRefusalCounter().render(),
    labCloudIssuedCounter().render(),
    labCloudApplyCounter().render(),
    labCloudSpendCounter().render(),
    labCloudCleanupCounter().render(),
    labExperimentRunCounter().render(),
    indexingReceiptCounter().render(),
    indexingQuotaCounter().render(),
    contentDecisionCounter().render(),
    contentDecisionProposalCounter().render(),
    await databaseGauges(),
  ];
  r.loop.reset();
  return parts.join("\n") + "\n";
}

/** Start the in-cluster metrics listener once per process. */
export async function startMetricsServer(): Promise<number | null> {
  const port = Number(process.env.METRICS_PORT ?? 9464);
  if (!Number.isInteger(port) || port <= 0) return null;
  const http = await import("node:http");
  const server = http.createServer((req, res) => {
    if (req.method !== "GET" || req.url?.split("?")[0] !== "/metrics") {
      res.writeHead(404).end();
      return;
    }
    renderMetrics().then(
      (body) => res.writeHead(200, { "Content-Type": "text/plain; version=0.0.4; charset=utf-8", "Cache-Control": "no-store" }).end(body),
      () => res.writeHead(500).end(),
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "0.0.0.0", () => resolve());
  });
  server.unref();
  return port;
}
