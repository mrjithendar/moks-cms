import { monitorEventLoopDelay } from "node:perf_hooks";
import { hostname } from "node:os";
import { trace } from "@opentelemetry/api";
import { isHealthProbe, isProxyPass } from "./request-log";

/**
 * Request load on this server (Admin → System, 2026-12-15): what each recent request cost this pod, so "the admin is
 * slow" can be answered with numbers instead of guesses. For every finished request it keeps the route, whether it was
 * a page load or a client navigation/preload (RSC), the server time, how many database queries the request ran and
 * how long its calls to other services (LiteLLM, R2, the SEO agent) took. Also the pod's CPU and event-loop delay
 * per minute, which show when requests queue behind each other.
 *
 * Per process and in memory: each web pod keeps its own last REQUESTS requests and last MINUTES minutes.
 */

const REQUESTS = 5000;
const MINUTES = 60;
const PENDING_MAX = 5000;

export type RequestSample = { at: number; method: string; route: string; status: number; ms: number; rsc: boolean; queries: number; outbound: number; outboundMs: number };
type Pending = { queries: number; outbound: number; outboundMs: number };
export type MinuteSample = { at: number; cpuPct: number; loopP99Ms: number; loopMaxMs: number; rssMb: number };

type State = { ring: RequestSample[]; next: number; pending: Map<string, Pending>; minutes: MinuteSample[] };
const g = globalThis as unknown as { __requestStats?: State };

function state(): State {
  if (!g.__requestStats) {
    g.__requestStats = { ring: [], next: 0, pending: new Map(), minutes: [] };
    startMinuteSampler(g.__requestStats);
  }
  return g.__requestStats;
}

function startMinuteSampler(s: State) {
  if (process.env.VITEST) return;
  const loop = monitorEventLoopDelay({ resolution: 20 });
  loop.enable();
  let cpu = process.cpuUsage();
  let at = Date.now();
  const timer = setInterval(() => {
    const now = Date.now();
    const used = process.cpuUsage(cpu);
    const cpuPct = ((used.user + used.system) / 1000 / Math.max(1, now - at)) * 100;
    s.minutes.push({ at: now, cpuPct, loopP99Ms: loop.percentile(99) / 1e6, loopMaxMs: loop.max / 1e6, rssMb: process.memoryUsage().rss / 2 ** 20 });
    if (s.minutes.length > MINUTES) s.minutes.shift();
    loop.reset();
    cpu = process.cpuUsage();
    at = now;
  }, 60_000);
  timer.unref?.();
}

function pendingFor(s: State, traceId: string): Pending {
  let p = s.pending.get(traceId);
  if (!p) {
    if (s.pending.size >= PENDING_MAX) s.pending.delete(s.pending.keys().next().value!);
    p = { queries: 0, outbound: 0, outboundMs: 0 };
    s.pending.set(traceId, p);
  }
  return p;
}

/** Called by the database client for every query it sends: counted against the request it runs in. */
export function countQuery() {
  const ctx = trace.getActiveSpan()?.spanContext();
  if (ctx?.traceId) pendingFor(state(), ctx.traceId).queries += 1;
}

/** Test seam and the span processor's write: one finished request. */
export function recordRequestSample(sample: RequestSample) {
  const s = state();
  if (s.ring.length < REQUESTS) s.ring.push(sample);
  else s.ring[s.next] = sample;
  s.next = (s.next + 1) % REQUESTS;
}

type EndedSpan = { name: string; attributes: Record<string, unknown>; duration: [number, number]; spanContext(): { traceId: string } };

export const requestStatsSpanProcessor = {
  onStart() {},
  onEnd(span: EndedSpan) {
    const a = span.attributes;
    const [sec, ns] = span.duration;
    const ms = sec * 1000 + ns / 1e6;
    const { traceId } = span.spanContext();
    const s = state();
    if (a["next.span_type"] === "BaseServer.handleRequest") {
      if (isProxyPass(a) || isHealthProbe(a["http.target"])) return;
      const p = s.pending.get(traceId);
      s.pending.delete(traceId);
      const target = typeof a["http.target"] === "string" ? a["http.target"] : "";
      recordRequestSample({
        at: Date.now(),
        method: String(a["http.method"] ?? "OTHER"),
        route: String(a["next.route"] ?? a["http.route"] ?? (target.split("?")[0] || "unknown")).slice(0, 120),
        status: Number(a["http.status_code"] ?? 0),
        ms,
        rsc: a["next.rsc"] === true,
        queries: p?.queries ?? 0,
        outbound: p?.outbound ?? 0,
        outboundMs: p?.outboundMs ?? 0,
      });
    } else if (/^(fetch|http) /.test(span.name)) {
      const p = pendingFor(s, traceId);
      p.outbound += 1;
      p.outboundMs += ms;
    }
  },
  async shutdown() {},
  async forceFlush() {},
};

export type RouteLoad = { route: string; kind: "page" | "navigation" | "other"; count: number; totalMs: number; avgMs: number; p95Ms: number; maxMs: number; avgQueries: number; maxQueries: number; avgOutboundMs: number };

const p95 = (sorted: number[]) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0;

/** The last `minutes` of requests on this pod, grouped by route and kind, heaviest (total server time) first. */
export function requestLoad(minutes = 15, now = Date.now()) {
  const s = state();
  const since = now - minutes * 60_000;
  const recent = s.ring.filter((r) => r.at >= since);
  const groups = new Map<string, RequestSample[]>();
  for (const r of recent) {
    const kind = r.method !== "GET" ? "other" : r.rsc ? "navigation" : "page";
    const k = `${r.route}\u0000${kind}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const routes: RouteLoad[] = [...groups.entries()].map(([k, rs]) => {
    const [route, kind] = k.split("\u0000") as [string, RouteLoad["kind"]];
    const times = rs.map((r) => r.ms).sort((x, y) => x - y);
    const totalMs = times.reduce((x, y) => x + y, 0);
    return {
      route,
      kind,
      count: rs.length,
      totalMs,
      avgMs: totalMs / rs.length,
      p95Ms: p95(times),
      maxMs: times[times.length - 1] ?? 0,
      avgQueries: rs.reduce((x, r) => x + r.queries, 0) / rs.length,
      maxQueries: Math.max(...rs.map((r) => r.queries)),
      avgOutboundMs: rs.reduce((x, r) => x + r.outboundMs, 0) / rs.length,
    };
  });
  routes.sort((x, y) => y.totalMs - x.totalMs);
  const busyMs = recent.reduce((x, r) => x + r.ms, 0);
  return {
    pod: process.env.HOSTNAME || hostname(),
    minutes,
    requests: recent.length,
    queries: recent.reduce((x, r) => x + r.queries, 0),
    busyMs,
    routes,
    minuteSamples: s.minutes.filter((m) => m.at >= since),
    oldest: s.ring.reduce((x, r) => Math.min(x, r.at), now),
    /** True when this pod's records start inside the window (a pod started or restarted recently). */
    shortWindow: s.ring.length > 0 && s.ring.length < REQUESTS && s.ring.reduce((x, r) => Math.min(x, r.at), now) > since + 60_000,
  };
}

/** Tests only. */
export function resetRequestStats() {
  delete g.__requestStats;
}
