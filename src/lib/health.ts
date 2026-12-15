import { connect as tlsConnect } from "node:tls";
import { and, desc, eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { rowsOf } from "@/db/rows";
import { emailSummary } from "./mail";
import { getRedis } from "./redis";
import { cacheBusStatus, type BusStatus } from "./cache-bus";
import { pageCacheStats } from "./page-cache";
import { indexNowKey } from "./indexnow-key";
import { generationUsage } from "./media-gen/usage";
import { checkStorage } from "./storage";
import { turnstileKeys } from "./turnstile";

/** What each check belongs to, in the order System status shows the groups. */
export const CHECK_GROUPS = ["Core", "Publishing", "SEO & AI", "Integrations", "Operations"] as const;
export type CheckGroup = (typeof CHECK_GROUPS)[number];

/**
 * One check. `href` is the settings page where it is configured (System status opens it in a new tab); `env` names
 * the deployment setting when it is configured there instead (the Kubernetes Secret or ConfigMap), not in the admin.
 */
export type Check = { name: string; status: "ok" | "degraded" | "down" | "not configured"; ms: number | null; detail: string; group: CheckGroup; href?: string; env?: string };
type Probe = Omit<Check, "name" | "ms" | "group" | "href" | "env">;

const TIMEOUT = 5000;

async function timed(name: string, where: { group: CheckGroup; href?: string; env?: string }, fn: () => Promise<Probe>): Promise<Check> {
  const started = performance.now();
  try {
    const r = await Promise.race([fn(), new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`timed out after ${TIMEOUT / 1000}s`)), TIMEOUT))]);
    return { name, ...where, ms: r.status === "not configured" ? null : Math.round(performance.now() - started), ...r };
  } catch (error) {
    return { name, ...where, status: "down", ms: Math.round(performance.now() - started), detail: (error as Error).message.slice(0, 200) };
  }
}

/**
 * Redis is optional. The site has run without it since 2026-11-09 (no REDIS_URL): Better Auth sessions and rate
 * limits live in Postgres and caches are per pod. An unset REDIS_URL is therefore the normal, healthy setup, not a
 * missing setting. Only a Redis that is configured but unreachable is a problem (the site still falls back to Postgres).
 */
export async function redisCheck(env: Record<string, string | undefined> = process.env, connect: typeof getRedis = getRedis): Promise<Probe> {
  if (!env.REDIS_URL?.trim()) return { status: "ok", detail: "Not used (by design): sessions and rate limits are in Postgres, caches are per pod. Cross-pod cache invalidation uses its own pub/sub-only connection (CACHE_BUS_REDIS_URL), not REDIS_URL." };
  const redis = await connect();
  if (!redis) return { status: "degraded", detail: "REDIS_URL is set but Redis is unreachable; falling back to Postgres and per-pod caches" };
  await redis.ping();
  const used = (await redis.info("memory")).match(/used_memory_human:(\S+)/)?.[1];
  return { status: "ok", detail: `PONG · ${used ?? "?"} used` };
}

/**
 * The shared page cache (cache-handler.mjs, D-329): this pod's connection state and counters, no Valkey command.
 * Never "down": without it each pod renders into its own memory, as before.
 */
export function sharedPageCacheCheck(stats = pageCacheStats().shared): Probe {
  const counts = `${stats.hits} hits · ${stats.misses} misses · ${stats.writes} writes · ${stats.errors} errors`;
  switch (stats.state) {
    case "not configured":
      return { status: "not configured", detail: "shared page cache: not configured (PAGE_CACHE_REDIS_URL unset): each pod renders the site into its own memory" };
    case "connected":
      return { status: "ok", detail: `shared page cache: connected · build ${stats.buildId.slice(0, 12)} · ${counts}` };
    default:
      return { status: "degraded", detail: `shared page cache: ${stats.state}; this pod serves from its own memory meanwhile · ${counts}` };
  }
}

/**
 * Cross-replica cache invalidation (src/lib/cache-bus.ts). Reads the bus's in-memory connection state only: no Redis
 * command, so this check is instant and cannot hang. Never "down": without the bus the site works and each pod's
 * caches converge within their TTL. Readiness (/api/health) does not look at it at all.
 */
export function cacheBusCheck(s: BusStatus = cacheBusStatus()): Probe {
  const via = s.source === "REDIS_URL" ? " (via REDIS_URL)" : "";
  switch (s.state) {
    case "not configured":
      return { status: "not configured", detail: "cache bus: not configured (CACHE_BUS_REDIS_URL unset): an edit shows on the other pod after the cache TTL" };
    case "connected":
      return { status: "ok", detail: `cache bus: connected${via} · publisher and subscriber on Valkey pub/sub: edits reach every pod within about a second` };
    case "connecting":
      return { status: "degraded", detail: `cache bus: connecting${via}` };
    default:
      return {
        status: "degraded",
        detail: `cache bus: disconnected${via} (publisher ${s.publisher ? "up" : "down"}, subscriber ${s.subscriber ? "up" : "down"}); reconnecting with backoff, caches fall back to their TTL`,
      };
  }
}

async function reachable(url: string): Promise<Probe> {
  const res = await fetch(url, { method: "GET", signal: AbortSignal.timeout(TIMEOUT), redirect: "manual" });
  return { status: res.status < 500 ? "ok" : "degraded", detail: `HTTP ${res.status}` };
}

function certificateDays(host: string): Promise<Probe> {
  return new Promise((resolve, reject) => {
    const socket = tlsConnect({ host, port: 443, servername: host, timeout: TIMEOUT }, () => {
      const cert = socket.getPeerCertificate();
      socket.end();
      const days = Math.floor((new Date(cert.valid_to).getTime() - Date.now()) / 86_400_000);
      resolve({ status: days > 14 ? "ok" : days > 0 ? "degraded" : "down", detail: `expires ${cert.valid_to} (${days} days)` });
    });
    socket.on("error", reject);
    socket.on("timeout", () => socket.destroy(new Error("TLS timeout")));
  });
}

/** Live status of everything the site depends on (admin only; makes real outbound requests). */
export async function systemChecks(): Promise<{ app: Record<string, string>; checks: Check[] }> {
  const mem = process.memoryUsage();
  const app = {
    Version: process.env.GIT_SHA?.slice(0, 12) ?? "dev",
    "Node.js": process.version,
    Uptime: `${Math.floor(process.uptime() / 3600)}h ${Math.floor((process.uptime() % 3600) / 60)}m`,
    Memory: `${Math.round(mem.rss / 1024 / 1024)} MB RSS · ${Math.round(mem.heapUsed / 1024 / 1024)} MB heap`,
    Environment: process.env.APP_ENV ?? "development",
  };

  const checks = await Promise.all([
    timed("PostgreSQL", { group: "Core", href: "/admin/database" }, async () => {
      const db = await getDb();
      const [r] = rowsOf<{ version: string; size: string; conns: number }>(
        await db.execute(sql`select split_part(version(), ' ', 2) as version, pg_size_pretty(pg_database_size(current_database())) as size, (select count(*)::int from pg_stat_activity where datname = current_database()) as conns`),
      );
      const [m] = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from schema_migrations`));
      return { status: "ok", detail: `v${r?.version} · ${r?.size} · ${r?.conns} connections · ${m?.n} migrations` };
    }),
    timed("Redis (optional)", { group: "Core", env: "REDIS_URL" }, () => redisCheck()),
    timed("Cache bus (Valkey pub/sub)", { group: "Core", env: "CACHE_BUS_REDIS_URL or REDIS_URL" }, async () => cacheBusCheck()),
    timed("Page cache (shared)", { group: "Core", env: "PAGE_CACHE_REDIS_URL" }, async () => sharedPageCacheCheck()),
    timed("Media storage", { group: "Core", href: "/admin/settings/integrations?section=media-storage" }, checkStorage),
    timed("Scheduled publishing & IndexNow", { group: "Publishing", href: "/admin/posts?status=scheduled" }, async () => {
      const db = await getDb();
      const [r] = rowsOf<{ scheduled: number; overdue: number }>(
        await db.execute(sql`select count(*)::int as scheduled, count(*) filter (where published_at < now() - interval '5 minutes')::int as overdue from post where status = 'scheduled' and deleted_at is null`),
      );
      const { jobSummary } = await import("./jobs");
      const jobs = await jobSummary();
      const overdue = Number(r?.overdue ?? 0);
      return {
        status: overdue > 0 || (jobs.failed ?? 0) > 0 ? "degraded" : "ok",
        detail: `${r?.scheduled ?? 0} scheduled${overdue ? `, ${overdue} overdue (worker not running?)` : ""} · IndexNow ${(await indexNowKey()) ? "on" : "off"}: last 7 days ${jobs.done ?? 0} sent, ${jobs.queued ?? 0} queued, ${jobs.failed ?? 0} failed`,
      };
    }),
    timed("Image generation (LiteLLM)", { group: "Integrations", href: "/admin/settings/editorial?section=media-generation" }, async () => {
      const { mediaCapabilities } = await import("./media-gen/capabilities");
      const caps = await mediaCapabilities();
      if (!caps.image.alias) return { status: "not configured", detail: caps.image.reason ?? "LiteLLM is not configured" };
      if (!caps.image.enabled) return { status: "degraded", detail: caps.image.reason ?? "the image model is not available" };
      // No live generation: every image costs money. Failed jobs of the last day show here instead.
      const usage = await generationUsage();
      const total = Object.values(usage).reduce((a, b) => a + b, 0);
      const failed = usage.failed ?? 0;
      return { status: total > 2 && failed / total > 0.5 ? "degraded" : "ok", detail: `${caps.image.alias}${caps.image.model ? ` → ${caps.image.model}` : ""} · video ${caps.video.enabled ? "on" : "off"} · last 24 h: ${total} job(s), ${usage.completed ?? 0} completed, ${failed} failed` };
    }),
    timed("Email", { group: "Integrations", href: "/admin/settings/integrations?section=email" }, async () => {
      // Status from saved settings only: a live check would send an email.
      const e = await emailSummary();
      if (e.envFallback) return { status: "ok", detail: "SMTP from the deployment (SMTP_URL)" };
      if (e.active === "disabled") return { status: "not configured", detail: "disabled: verification, reset and contact emails are skipped" };
      const p = e.providers[e.active];
      const label = { smtp: "SMTP", mailgun: "Mailgun", ses: "Amazon SES" }[e.active];
      if (p.lastError) return { status: "degraded", detail: `${label} · ${String(p.fields.fromEmail)} · last test failed` };
      return { status: "ok", detail: `${label} · ${String(p.fields.fromEmail)} · ${p.testedAt ? "test email succeeded" : "not tested yet"}` };
    }),
    timed("Cloudflare Turnstile", { group: "Integrations", href: "/admin/settings/integrations?section=turnstile" }, async () => {
      const t = await turnstileKeys();
      if (!t.siteKey || !t.secret) return { status: "down", detail: "keys missing (Admin → Integrations → Turnstile): sign-in, comments and contact are blocked" };
      const r = await reachable("https://challenges.cloudflare.com/turnstile/v0/api.js");
      return { ...r, detail: `${t.production ? "production keys" : "test keys"} · ${r.detail}` };
    }),
    timed("Breached-password check", { group: "Integrations" }, () => reachable("https://api.pwnedpasswords.com/range/21BD1")),
    timed("Trace collector", { group: "Operations", env: "OTEL_EXPORTER_OTLP_ENDPOINT" }, async () => {
      const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
      if (!endpoint) return { status: "not configured", detail: "tracing off" };
      const r = await reachable(`${endpoint.replace(/\/$/, "")}/v1/traces`);
      return { status: "ok", detail: `${endpoint} · ${r.detail}` };
    }),
    timed("TLS certificate", { group: "Operations" }, () => certificateDays("jithendar.com")),
    timed("Backups", { group: "Operations", href: "/admin/backups" }, async () => {
      const db = await getDb();
      // Backups only (not verifications or restores); a full or database backup made by any trigger counts.
      const [last] = await db.select().from(schema.backupRun).where(eq(schema.backupRun.operation, "backup")).orderBy(desc(schema.backupRun.startedAt)).limit(1);
      if (!last) return { status: "not configured", detail: "no backup has run yet" };
      const [ok] = await db.select().from(schema.backupRun).where(and(eq(schema.backupRun.operation, "backup"), eq(schema.backupRun.status, "completed"))).orderBy(desc(schema.backupRun.startedAt)).limit(1);
      const ageH = ok ? Math.round((Date.now() - ok.startedAt.getTime()) / 3_600_000) : null;
      const detail = `last ${last.status}${last.backupType ? ` (${last.backupType})` : ""}; last completed ${ageH === null ? "never" : `${ageH}h ago`}`;
      if (last.status === "pending" || last.status === "running") return { status: ok && ageH! < 8 * 24 ? "ok" : "degraded", detail };
      return { status: last.status === "completed" ? (ageH! < 8 * 24 ? "ok" : "degraded") : ok && ageH! < 8 * 24 ? "degraded" : "down", detail };
    }),
    ...extraChecks(),
  ]);
  return { app, checks };
}

/** Flows whose latest run in the last 24 hours failed, with the error (the agent is "degraded" only for these). */
export async function failingFlows(): Promise<{ flow: string; at: string; error: string }[]> {
  const db = await getDb();
  return rowsOf<{ flow: string; at: string; error: string | null }>(
    await db.execute(sql`
      select distinct on (flow_name) flow_name as flow, finished_at::text as at, error, status from seo_flow_runs
      where finished_at > now() - interval '24 hours' order by flow_name, finished_at desc`),
  )
    .filter((r) => ["failed", "timed_out"].includes((r as unknown as { status: string }).status))
    .map((r) => ({ flow: r.flow, at: r.at.slice(0, 16).replace("T", " "), error: (r.error ?? "no error recorded").slice(0, 160) }));
}

/**
 * Content flows (news_runs): failures in the last 24 hours, and whether the runs of the last 72 hours wrote anything.
 * A content flow whose runs all succeed but select nothing from the stories they scored is not healthy: from 2026-11-21
 * to 11-24 every story was rejected as off-topic (no topic labels) and nothing said so. Until 2026-11-24 this check read
 * news_runs.created_at, a column the table does not have, so it always answered "down".
 */
export async function contentFlowsProbe(): Promise<Probe> {
  const db = await getDb();
  const [day] = rowsOf<{ total: number; failed: number }>(
    await db.execute(sql`select count(*)::int as total, count(*) filter (where status = 'failed')::int as failed from news_runs where started_at > now() - interval '24 hours'`),
  );
  const [wrote] = rowsOf<{ runs: number; scored: number; selected: number; drafted: number }>(
    await db.execute(sql`
      select count(*)::int as runs, coalesce(sum((counters->>'scored')::int), 0)::int as scored,
        coalesce(sum((counters->>'selected')::int), 0)::int as selected, coalesce(sum((counters->>'drafted')::int), 0)::int as drafted
      from news_runs where kind = 'job' and not dry_run and status = 'succeeded' and started_at > now() - interval '72 hours'`),
  );
  const total = Number(day?.total ?? 0);
  const failed = Number(day?.failed ?? 0);
  const runs = Number(wrote?.runs ?? 0);
  const scored = Number(wrote?.scored ?? 0);
  const selected = Number(wrote?.selected ?? 0);
  const last72 = `last 72 h: ${runs} content flow run(s), ${Number(wrote?.drafted ?? 0)} draft(s) from ${selected} selected of ${scored} scored stories`;
  const detail = `on · last 24 h: ${total} run(s), ${failed} failed · ${last72}`;
  if (total > 0 && failed / total > 0.5) return { status: "degraded", detail };
  if (runs >= 2 && scored > 0 && selected === 0) return { status: "degraded", detail: `${detail} · every run selected nothing: open the latest run in AI & automation → Runs for the reasons` };
  return { status: "ok", detail };
}

/** Today in the editorial time zone (Asia/Kolkata, no daylight saving), as YYYY-MM-DD. */
const istDay = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

/**
 * Editorial calendar: dated items whose post is not scheduled yet, and those whose date has passed, by what they need
 * (no draft, an outline, a failed draft, or a draft that is ready but not scheduled), so the detail says what to do.
 */
export async function calendarProbe(): Promise<Probe> {
  const db = await getDb();
  const rows = rowsOf<{ target_date: string; post_status: string | null; post_head: string | null; agent: string | null }>(
    await db.execute(sql`
      select c.target_date::text as target_date, p.status as post_status, left(p.body, 200) as post_head,
        (select d.status from seo_drafts d where d.calendar_id = c.id and d.kind = 'new_article' order by d.created_at desc limit 1) as agent
      from seo_editorial_calendar c left join post p on p.id = c.post_id and p.deleted_at is null
      where c.target_date is not null and c.status not in ('published', 'dropped') and p.status is distinct from 'scheduled' and p.status is distinct from 'published'`),
  );
  const { isOutline } = await import("./seo-intel/calendar");
  const today = istDay();
  const past = rows.filter((r) => String(r.target_date).slice(0, 10) < today);
  const need = { "no draft": 0, outline: 0, "draft failed": 0, "being written": 0, "ready, not scheduled": 0 };
  for (const r of past) {
    if (r.agent === "generating") need["being written"]++;
    else if (!r.post_status) need["no draft"]++;
    else if (isOutline(r.post_head)) need[r.agent === "generation_failed" ? "draft failed" : "outline"]++;
    else need["ready, not scheduled"]++;
  }
  const why = Object.entries(need).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${k}`).join(", ");
  const detail = `${rows.length} dated item(s) not scheduled yet${past.length ? ` · ${past.length} past their date (${why}): reschedule, generate or schedule them, or delete the idea` : ""}`;
  return { status: past.length ? "degraded" : "ok", detail };
}

/** The checks added on 2026-11-18 (owner request: "add all the required checks", each with its settings page). */
function extraChecks(): Promise<Check>[] {
  return [
    timed("SEO agent (CrewAI flows)", { group: "SEO & AI", href: "/admin/settings/integrations?section=seo-agent" }, async () => {
      const { agentStatus } = await import("./seo-agent/endpoint");
      const { agentToken } = await import("./seo-agent/config");
      const s = await agentStatus();
      if (!s.enabled) return { status: "not configured", detail: `${s.reason} The web worker runs the SEO jobs itself.` };
      if (!agentToken()) return { status: "down", detail: s.reason };
      const { agentReady } = await import("./seo-agent/client");
      const ready = await agentReady().catch((e: Error) => ({ status: `unreachable: ${e.message}` }));
      if (ready.status !== "ready") return { status: "down", detail: `agent ${ready.status}` };
      const failing = await failingFlows().catch(() => []);
      if (failing.length) return { status: "degraded", detail: `ready · latest run failed in the last 24 h: ${failing.map((f) => `${f.flow} (${f.at} UTC: ${f.error})`).join("; ")}` };
      return { status: "ok", detail: "ready · no flow's latest run failed in the last 24 h" };
    }),
    timed("LiteLLM (LLM gateway)", { group: "SEO & AI", href: "/admin/settings/integrations?section=llm" }, async () => {
      // D-110: every model call goes through LiteLLM; without it drafting, Improve and reviews use rules only.
      const { checkLlm } = await import("./llm/client");
      const h = await checkLlm();
      if (!h.configured) return { status: "not configured", detail: "LITELLM_BASE_URL and LITELLM_API_KEY are not set: no model calls (drafting, Improve and reviews use rules only)" };
      if (!h.ok) return { status: "down", detail: (h.error ?? "LiteLLM did not answer").slice(0, 160) };
      if (h.missing.length) return { status: "degraded", detail: `reachable in ${h.latencyMs} ms, but LiteLLM does not list ${h.missing.join(", ")} for the key` };
      return { status: "ok", detail: `reachable in ${h.latencyMs} ms · ${h.aliases.length} alias(es) for the key` };
    }),
    ...(["gsc", "ga4"] as const).map((p) =>
      timed(p === "gsc" ? "Search Console sync" : "Google Analytics 4 sync", { group: "SEO & AI", href: "/admin/settings/integrations?section=search-console" }, async () => {
        const { integrationsView } = await import("./seo-intel/queries");
        const st = (await integrationsView()).status[p];
        const status = st.state === "ok" ? "ok" : st.state === "disconnected" ? "not configured" : st.state === "stale" || st.state === "never_synced" || st.state === "no_data" ? "degraded" : "down";
        return { status, detail: st.message };
      }),
    ),
    timed("ML models", { group: "SEO & AI", href: "/admin/models" }, async () => {
      const db = await getDb();
      const rows = rowsOf<{ kind: string; trained_at: string }>(await db.execute(sql`select kind, trained_at::text from seo_ml_models where active order by kind`));
      if (!rows.length) return { status: "not configured", detail: "no model is active: rules are used everywhere" };
      const oldest = rows.reduce((a, b) => (a.trained_at < b.trained_at ? a : b));
      const days = Math.round((Date.now() - Date.parse(oldest.trained_at)) / 86_400_000);
      return { status: days > 45 ? "degraded" : "ok", detail: `${rows.length} active (${rows.map((r) => r.kind).join(", ")}) · oldest trained ${days} day(s) ago` };
    }),
    timed("Content flows", { group: "Publishing", href: "/admin/crewai/flows#content-switch" }, async () => {
      const { newsDeskState } = await import("./news/schema");
      const { getNewsSettings } = await import("./news/service");
      const desk = newsDeskState(await getNewsSettings().catch(() => null));
      if (!desk.on) return { status: "not configured", detail: desk.by === "deployment_off" ? "switched off by the deployment (NEWS_DESK_ENABLED=false)" : "switched off (AI & automation → Flows)" };
      return contentFlowsProbe();
    }),
    timed("Editorial calendar", { group: "Publishing", href: "/admin/calendar?due=past" }, () => calendarProbe()),
    timed("Background jobs", { group: "Operations", href: "/admin/sync" }, async () => {
      const db = await getDb();
      const [r] = rowsOf<{ queued: number; failed: number; oldest: number | null }>(
        await db.execute(sql`select count(*) filter (where status = 'queued')::int as queued, count(*) filter (where status = 'failed' and created_at > now() - interval '24 hours')::int as failed, (extract(epoch from now() - min(created_at) filter (where status = 'queued')) / 60)::int as oldest from job`),
      );
      const oldest = Number(r?.oldest ?? 0);
      return { status: oldest > 60 || Number(r?.failed ?? 0) > 0 ? "degraded" : "ok", detail: `${r?.queued ?? 0} queued${oldest ? ` (oldest ${oldest} min)` : ""} · ${r?.failed ?? 0} failed in 24 h` };
    }),
    timed("Social sign-in", { group: "Integrations", href: "/admin/settings/integrations?section=social" }, async () => {
      const { activeProviders } = await import("./integrations");
      const p = await activeProviders();
      return p.length ? { status: "ok", detail: p.map((x) => (x === "github" ? "GitHub" : "Google")).join(", ") } : { status: "not configured", detail: "email and password only" };
    }),
    timed("Payments (Razorpay)", { group: "Integrations", href: "/admin/payments" }, async () => {
      const { razorpayKeys } = await import("./razorpay");
      const k = razorpayKeys(process.env);
      if (!k.keyId && !k.keySecret) return { status: "not configured", detail: "paid bookings and invoice payment links are off" };
      if (!k.keyId || !k.keySecret || !k.webhookSecret) return { status: "degraded", detail: "only some keys are set: payments may fail or go unconfirmed" };
      return { status: "ok", detail: `keys set (${k.keyId.startsWith("rzp_live_") ? "live" : "test"} mode) · webhook secret set` };
    }),
  ];
}
