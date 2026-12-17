import type { Instrumentation } from "next";

/** Runs once per server start, before requests are served. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { jsonConsole, log } = await import("./lib/log");
  // Every stdout/stderr line as JSON in production (Next's own "⨯ Error" output included).
  if (process.env.NODE_ENV === "production") jsonConsole();
  const { logUncaughtExceptions } = await import("./lib/request-log");
  logUncaughtExceptions();

  // Spans are always recorded: request metrics are derived from them. They are exported to the
  // OpenTelemetry collector (OTLP/HTTP, e.g. http://otel-collector.observability:4318) when configured.
  const { registerOTel } = await import("@vercel/otel");
  const { metricsSpanProcessor, startMetricsServer } = await import("./lib/metrics");
  const { requestLogSpanProcessor } = await import("./lib/request-log");
  const { requestStatsSpanProcessor } = await import("./lib/request-stats");
  const { fetchInstrumentationConfig, outboundSpanNames, requestSampler } = await import("./lib/tracing-config");
  // KAN-205 (D-410): with lineage export on, prompts, answers and credentials are dropped from every span before the
  // exporter ("auto") sees it (lib/lineage.ts). Off: the processors are exactly as before.
  const { lineageExportEnabled, redactingSpanProcessor } = await import("./lib/lineage");
  const redacting = lineageExportEnabled() ? [redactingSpanProcessor] : [];
  registerOTel({
    serviceName: process.env.OTEL_SERVICE_NAME ?? "jithendar-com",
    attributes: { "service.version": process.env.GIT_SHA ?? "dev", "deployment.environment": process.env.APP_ENV ?? process.env.NODE_ENV ?? "development" },
    // Health probes are not traced; a visitor's traceparent cannot switch tracing off (lib/tracing-config.ts).
    traceSampler: requestSampler,
    instrumentationConfig: { fetch: fetchInstrumentationConfig() },
    spanProcessors: [outboundSpanNames, ...redacting, "auto", metricsSpanProcessor, requestLogSpanProcessor, requestStatsSpanProcessor],
  });
  if (process.env.OTEL_EXPORTER_OTLP_ENDPOINT) log.info("tracing enabled", { event: "tracing_enabled", endpoint: process.env.OTEL_EXPORTER_OTLP_ENDPOINT });

  // Prometheus metrics on a separate, cluster-internal port (METRICS_PORT, default 9464; 0 = off).
  const metricsPort = await startMetricsServer().catch((err) => {
    log.warn("metrics listener unavailable", { err });
    return null;
  });
  if (metricsPort) log.info("metrics listening", { event: "metrics_listening", port: metricsPort });

  // ISR page cache: clears on content/settings invalidations from this replica and (via the bus) the others.
  await import("./lib/page-cache");
  const { listenForInvalidations } = await import("./lib/cache-bus");
  await listenForInvalidations().catch((err) => log.warn("cache invalidation listener unavailable", { err }));

  // Local E2E only (docs/seo/OPERATIONS.md "E2E"): PGlite has no DATABASE_URL, but the review-flow specs need the
  // worker (draft, audit, verify and submission jobs). E2E_WORKER=1 opts in; it is ignored when APP_ENV=production.
  const localWorker = !process.env.DATABASE_URL && process.env.E2E_WORKER === "1" && process.env.APP_ENV !== "production";
  if (!process.env.DATABASE_URL && !localWorker) return;
  const { getDb } = await import("./db");
  const { migrateDb, changesAppearance } = await import("./db/migrate");
  const { withSpan } = await import("./lib/trace");
  const started = Date.now();
  const applied = await withSpan("startup.migrate", {}, async () => migrateDb(await getDb()));
  log.info("database ready", { migrationsApplied: applied, ms: Date.now() - started });

  // A migration that changes the published appearance (0098: system fonts, D-324) counts as a publish: every replica
  // drops its cached settings and pages, and Cloudflare's copies go too, as Admin → Appearance → Publish does.
  if (changesAppearance(applied)) {
    const [{ broadcastInvalidate }, { queueCdnPurge }] = await Promise.all([import("./lib/cache-bus"), import("./lib/cdn-purge")]);
    broadcastInvalidate("settings");
    queueCdnPurge({ everything: true });
    log.info("appearance changed by a migration: caches cleared", { event: "appearance_migration_purge", migrations: applied });
  }

  // Python practice catalog (content/python-practice/catalog.generated.json): new and changed problems.
  const { ensurePracticeSeeded } = await import("./lib/practice/seed");
  await ensurePracticeSeeded().catch((err) => log.warn("practice catalog seed failed", { err }));

  // Post files added to content/ since the last start become drafts (never published; lib/bundled-posts.ts).
  const { syncBundledPosts } = await import("./lib/bundled-posts");
  await syncBundledPosts().catch((err) => log.warn("bundled post import failed", { err }));

  // What this process does (WEB_ROLE, lib/web-role.ts): pages, the background work, or (the default) both.
  const { webRole, runsBackgroundWork, servesReaders } = await import("./lib/web-role");
  const role = webRole();
  if (role !== "all") log.info("web role", { event: "web_role", role });

  // A release stops this pod with SIGTERM. With NEXT_MANUAL_SIG_HANDLE set, the work already running (a backup of
  // many minutes) finishes before the process exits, and nothing new is claimed (lib/drain.ts, D-375).
  const { installShutdown } = await import("./lib/drain");
  if (installShutdown()) log.info("graceful stop on", { event: "worker_drain_ready", role });

  if (runsBackgroundWork(role)) {
    // Site backups (D-108) run on the worker's own backup loop (lib/scheduler.ts), schedule included.

    // Scheduled publishing and the job queue (IndexNow submissions with retries).
    const { startWorker } = await import("./lib/scheduler");
    startWorker();

    // SEO v4: cluster-internal callback API for the seo-agent's CrewAI Flows (when SEO_AGENT_CALLBACK_TOKEN is set; off with SEO_ORCHESTRATOR=legacy).
    const { startCallbackServer } = await import("./lib/seo-agent/internal-server");
    const cbPort = await startCallbackServer().catch((err) => {
      log.warn("seo agent callback listener unavailable", { err });
      return null;
    });
    if (cbPort) log.info("seo agent callbacks listening", { event: "seo_agent_callbacks_listening", port: cbPort });
  }

  if (servesReaders(role)) {
    // Warm the caches so the first visitor gets a fast page, not a cold one.
    const { warmCaches } = await import("./lib/warm");
    void warmCaches().catch((err) => log.warn("cache warm-up failed", { err }));
    // …and render every public page into the ISR page cache once this pod is serving (lib/warm.ts).
    const { startPageWarmup } = await import("./lib/warm");
    void startPageWarmup().catch((err) => log.warn("page warm-up failed", { err }));
  }
}

/**
 * Every unhandled server error (pages, layouts, route handlers, server actions), as one structured log line.
 * `digest` is the reference error.tsx/global-error.tsx show the visitor; the line also carries the request id
 * (set by the proxy) and the trace id, and the active span is marked failed.
 */
export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  const { log } = await import("./lib/log");
  const { loggedPath } = await import("./lib/request-log");
  const digest = (error as { digest?: string }).digest;
  const requestId = request.headers["x-request-id"];
  log.error("request failed", {
    err: error,
    errorCode: digest && /^[A-Za-z0-9_.]{1,80}$/.test(digest) ? digest : undefined,
    digest,
    method: request.method,
    path: loggedPath(request.path.split("?")[0] ?? ""),
    route: context.routePath,
    status: 500,
    outcome: "error",
    requestId: typeof requestId === "string" ? requestId : undefined,
    routeType: context.routeType,
    renderSource: context.renderSource,
    revalidateReason: context.revalidateReason,
  });
};
