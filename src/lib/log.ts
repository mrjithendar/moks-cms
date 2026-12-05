/**
 * Structured JSON logs, one object per line, for Loki/Grafana:
 *   {"time":"…","level":"info","msg":"post published","event":"post_published","service":"jithendar-com","traceId":"…", …fields}
 * Never pass secrets, passwords, tokens or full request bodies in fields.
 *
 * The cluster's log collector (Alloy) keeps only an allowlist of fields with strict formats and drops the rest,
 * including `msg`: `event`, `level`, `route`, `method`, `status`, `durationMs`, `dependency`, `operation`,
 * `errorType`, `errorCode`, `outcome`, `traceId`. So every line carries `event` (a stable slug of `msg` unless
 * given) and errors carry `errorType`/`errorCode`; use those field names for anything that should reach Loki.
 */
type Level = "debug" | "info" | "warn" | "error";
const order: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const threshold = order[(process.env.LOG_LEVEL as Level) ?? "info"] ?? order.info;

type Fields = Record<string, unknown>;

type OtelApi = typeof import("@opentelemetry/api");
function otel(): OtelApi | null {
  try {
    // Loaded lazily so the logger works in any runtime and in tests.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require("@opentelemetry/api") as OtelApi;
  } catch {
    return null;
  }
}

/** Current OpenTelemetry trace/span ids, if a span is active (no-op when tracing is off). */
function traceFields(): Fields {
  const api = otel();
  const ctx = api?.trace.getActiveSpan()?.spanContext();
  return ctx && api!.isSpanContextValid(ctx) ? { traceId: ctx.traceId, spanId: ctx.spanId } : {};
}

/** An error logged at level error also fails the active span, so Jaeger shows where it happened. */
function markActiveSpan(err: unknown) {
  const api = otel();
  const span = api?.trace.getActiveSpan();
  if (!span) return;
  span.recordException(err instanceof Error ? err : new Error(String(err)));
  span.setStatus({ code: api!.SpanStatusCode.ERROR });
}

/** "comment submitted" → "comment_submitted" (Alloy accepts [A-Za-z][A-Za-z0-9_.:/-]{0,119}). */
export function eventOf(msg: string): string {
  const slug = msg.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80);
  return /^[a-z]/.test(slug) ? slug : `log_${slug}`.replace(/_+$/, "");
}

function serializeError(error: unknown): Fields {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    return {
      errorType: error.constructor?.name && error.constructor.name !== "Object" ? error.constructor.name : error.name,
      ...(typeof code === "string" && /^[A-Za-z0-9_.]{1,80}$/.test(code) ? { errorCode: code } : {}),
      error: { name: error.name, message: error.message, stack: error.stack?.split("\n").slice(0, 6).join("\n") },
    };
  }
  return { errorType: "NonError", error: String(error) };
}

// --- Capture (D-170) ------------------------------------------------------------------------------------------------
//
// A job the SEO agent runs through a CrewAI flow (POST /internal/seo-agent/jobs/run) is done in this process, so its
// log lines would only reach stdout. captureLogs() also keeps the lines written inside one async call, and the
// callback returns them: the flow writes each into its run log, so the CrewAI run page shows what the job did, in
// order. Per call (AsyncLocalStorage), so concurrent jobs never see each other's lines.

/** One captured line: what the stdout line says, minus the service fields; only short, flat values. */
export type CapturedLine = { time: string; level: Level; msg: string; fields: Record<string, string | number | boolean> };
type Capture = { lines: CapturedLine[]; max: number; dropped: number };
type Als = { getStore(): Capture | undefined; run<T>(store: Capture, fn: () => T): T };
let captureStore: Als | null | undefined;
function captures(): Als | null {
  if (captureStore === undefined) {
    // Node's built-in, fetched at run time so no bundle (client, edge) ever has to resolve it; null where it is missing.
    const hooks = (globalThis.process as { getBuiltinModule?: (id: string) => unknown } | undefined)?.getBuiltinModule?.("node:async_hooks") as typeof import("node:async_hooks") | undefined;
    captureStore = hooks?.AsyncLocalStorage ? new hooks.AsyncLocalStorage<Capture>() : null;
  }
  return captureStore;
}

const SKIP_FIELDS = new Set(["event", "service", "version", "traceId", "spanId", "err", "error"]);
function flatFields(fields: Fields): CapturedLine["fields"] {
  const out: CapturedLine["fields"] = {};
  for (const [k, v] of Object.entries(fields)) {
    if (SKIP_FIELDS.has(k) || v === undefined || v === null) continue;
    if (typeof v === "number" || typeof v === "boolean") out[k] = v;
    else if (typeof v === "string") out[k] = v.slice(0, 300);
    if (Object.keys(out).length >= 20) break;
  }
  return out;
}

/** Run `fn` and return, with its result, the log lines it wrote (at most `max`; the count of the rest). */
export async function captureLogs<T>(fn: () => Promise<T>, max = 200): Promise<{ result: T; lines: CapturedLine[]; dropped: number }> {
  const als = captures();
  const cap: Capture = { lines: [], max, dropped: 0 };
  const result = als ? await als.run(cap, fn) : await fn();
  return { result, lines: cap.lines, dropped: cap.dropped };
}

function capture(level: Level, msg: string, fields: Fields) {
  const cap = captureStore?.getStore();
  if (!cap) return;
  if (cap.lines.length >= cap.max) {
    cap.dropped++;
    return;
  }
  const err = fields.err;
  const errText = err instanceof Error ? `${err.name}: ${err.message}` : err !== undefined ? String(err) : "";
  cap.lines.push({ time: new Date().toISOString(), level, msg: (errText ? `${msg} (${errText})` : msg).slice(0, 1000), fields: flatFields(fields) });
}

function write(level: Level, msg: string, fields: Fields = {}) {
  if (order[level] < threshold) return;
  capture(level, msg, fields);
  const { err, ...rest } = fields;
  if (level === "error" && err !== undefined) markActiveSpan(err);
  const line = JSON.stringify({
    time: new Date().toISOString(),
    level,
    msg,
    event: eventOf(msg),
    service: "jithendar-com",
    version: process.env.GIT_SHA ?? "dev",
    ...traceFields(),
    ...rest,
    ...(err !== undefined ? serializeError(err) : {}),
  });
  // console.* writes one line to stdout/stderr in Node and works in every Next.js runtime.
  if (level === "error" || level === "warn") (original?.error ?? console.error)(line);
  else (original?.log ?? console.log)(line);
}

// The real console methods, kept when jsonConsole() replaces them (until then, console is called as it is now).
let original: { log: (line: string) => void; error: (line: string) => void } | undefined;

/**
 * Production: route console.* from Next.js and libraries through this logger, so every stdout/stderr line is JSON
 * (Next prints unhandled errors as "⨯ Error: …" with a multi-line stack, which the log collector cannot parse).
 * Lines that are already JSON objects (the proxy's access log) pass through unchanged. Called once from
 * instrumentation.ts; LOG_FORMAT=text keeps the plain console.
 */
export function jsonConsole() {
  const c = console as Console & { __json?: boolean };
  if (c.__json || process.env.LOG_FORMAT === "text") return;
  c.__json = true;
  const real = (original = { log: console.log.bind(console), error: console.error.bind(console) });
  const wrap = (level: Level, passthrough: (line: string) => void) => (...args: unknown[]) => {
    if (args.length === 1 && typeof args[0] === "string" && args[0].startsWith("{") && args[0].endsWith("}")) return passthrough(args[0]);
    const err = args.find((a) => a instanceof Error);
    const text = args
      .filter((a) => a !== err)
      .map((a) => (typeof a === "string" ? a : a instanceof Error ? a.message : safeJson(a)))
      .join(" ")
      // Strip ANSI colours and Next's "⨯"/"⚠" prefixes.
      .replace(/\u001b\[[0-9;]*m/g, "")
      .replace(/^[\s⨯⚠○✓]+/, "")
      .trim();
    write(level, (text || (err instanceof Error ? err.message : "console output")).slice(0, 2000), { event: `console_${level}`, ...(err ? { err } : {}) });
  };
  console.log = wrap("info", real.log);
  console.info = wrap("info", real.log);
  console.debug = wrap("debug", real.log);
  console.warn = wrap("warn", real.error);
  console.error = wrap("error", real.error);
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v) ?? String(v);
  } catch {
    return String(v);
  }
}

export const log = {
  debug: (msg: string, fields?: Fields) => write("debug", msg, fields),
  info: (msg: string, fields?: Fields) => write("info", msg, fields),
  warn: (msg: string, fields?: Fields) => write("warn", msg, fields),
  error: (msg: string, fields?: Fields) => write("error", msg, fields),
};
