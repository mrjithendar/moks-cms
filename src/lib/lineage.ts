import { createHash } from "node:crypto";
import type { Attributes } from "@opentelemetry/api";
import { findSecrets } from "./crewai/bundle/model";

/**
 * KAN-205 / D-410: article lineage on the web side. The same five stable ids as the SEO agent (seo-agent/app/lineage.py):
 * article (the post), revision (the draft), run, stage and attempt, plus the Calendar item. They travel as W3C baggage
 * members `moks.lineage.<field>=<id>` next to the traceparent the services already pass (D-147), and go on spans as
 * `moks.lineage.*` attributes. Ids only: anything that is not id-shaped (text, a URL, a credential) is dropped, so a
 * forged header can at most name ids. They never become metric labels (high cardinality; tests/lineage.test.ts).
 *
 * Switches (environment), both safe by default:
 * - LINEAGE_EXPORT_ENABLED (default off): kickoffs send the lineage as baggage, callbacks put it on their span, and the
 *   redacting span processor runs before the exporter. Off: nothing new leaves the process.
 * - EDITORIAL_TIMELINE_STAGE_DETAILS (default on; "false" turns it off): the Calendar timeline reads the stage records
 *   (migration 0121) and shows their details. Off, or the table rolled back: the timeline is as before.
 * No `server-only` import: instrumentation.ts loads the span processor outside the React server layer.
 */

export const LINEAGE_PREFIX = "moks.lineage.";
export const LINEAGE_FIELDS = ["article_id", "revision_id", "calendar_id", "run_id", "stage", "attempt"] as const;
export type Lineage = { article_id?: string | null; revision_id?: string | null; calendar_id?: string | null; run_id?: string | null; stage?: string | null; attempt?: number };

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/;

const flag = (raw: string | undefined, dflt: boolean) => (raw === undefined || raw.trim() === "" ? dflt : /^(1|true|yes|on)$/i.test(raw.trim()));
export const lineageExportEnabled = (env: Record<string, string | undefined> = process.env) => flag(env.LINEAGE_EXPORT_ENABLED, false);
export const timelineStageDetailsEnabled = (env: Record<string, string | undefined> = process.env) => flag(env.EDITORIAL_TIMELINE_STAGE_DETAILS, true);

/** `v` as a carried id, or null when it is empty or not id-shaped. */
export function cleanId(v: unknown): string | null {
  if (v === null || v === undefined || typeof v === "boolean" || typeof v === "object") return null;
  const s = String(v).trim();
  return ID.test(s) && findSecrets(s).length === 0 ? s : null;
}

function normalized(l: Lineage): Required<Lineage> {
  const attempt = Number(l.attempt ?? 1);
  return {
    article_id: cleanId(l.article_id),
    revision_id: cleanId(l.revision_id),
    calendar_id: cleanId(l.calendar_id),
    run_id: cleanId(l.run_id),
    stage: cleanId(l.stage),
    attempt: Number.isInteger(attempt) && attempt >= 1 ? attempt : 1,
  };
}

function members(l: Lineage): [string, string][] {
  const n = normalized(l);
  const out: [string, string][] = [];
  for (const k of LINEAGE_FIELDS) if (k !== "attempt" && n[k]) out.push([k, n[k] as string]);
  out.push(["attempt", String(n.attempt)]);
  return out;
}

/** The W3C baggage value for a lineage (the same text the agent writes). */
export function lineageBaggage(l: Lineage): string {
  return members(l)
    .map(([k, v]) => `${LINEAGE_PREFIX}${k}=${encodeURIComponent(v)}`)
    .join(",");
}

/** The lineage in a baggage header, or null. Other members are ignored; values that are not id-shaped are dropped. */
export function parseLineageBaggage(header: string | null | undefined): Required<Lineage> | null {
  if (!header) return null;
  const got: Record<string, string> = {};
  for (const member of String(header).slice(0, 8192).split(",")) {
    const eq = member.indexOf("=");
    if (eq < 0) continue;
    const key = member.slice(0, eq).trim();
    if (!key.startsWith(LINEAGE_PREFIX)) continue;
    const name = key.slice(LINEAGE_PREFIX.length);
    if (!(LINEAGE_FIELDS as readonly string[]).includes(name)) continue;
    try {
      got[name] = decodeURIComponent((member.slice(eq + 1).split(";")[0] ?? "").trim());
    } catch {
      /* malformed escape: dropped */
    }
  }
  if (!Object.keys(got).length) return null;
  return normalized({ ...got, attempt: got.attempt === undefined ? 1 : Number(got.attempt) });
}

/** Span attributes for a lineage. */
export function lineageAttributes(l: Lineage): Attributes {
  return Object.fromEntries(members(l).map(([k, v]) => [`${LINEAGE_PREFIX}${k}`, k === "attempt" ? Number(v) : v]));
}

/** A kickoff's lineage from its inputs (the Calendar item, the draft, the post), for the baggage header. */
export function lineageOfInputs(inputs: Record<string, unknown>): Lineage | null {
  const l = normalized({ calendar_id: inputs.calendar_id as string, revision_id: (inputs.draft_id ?? inputs.revision_id) as string, article_id: (inputs.article_id ?? inputs.post_id) as string });
  return l.calendar_id || l.revision_id || l.article_id ? l : null;
}

/** `headers` with the lineage of `inputs` added to any baggage already there, when export is on. */
export function withLineageBaggage(headers: Record<string, string>, inputs: Record<string, unknown>, env: Record<string, string | undefined> = process.env): Record<string, string> {
  const l = lineageExportEnabled(env) ? lineageOfInputs(inputs) : null;
  if (!l) return headers;
  const other = (headers.baggage ?? "")
    .split(",")
    .map((m) => m.trim())
    .filter((m) => m && !m.startsWith(LINEAGE_PREFIX));
  return { ...headers, baggage: [...other, lineageBaggage(l)].join(",") };
}

// --- Digests (the same canonical JSON as the agent's config_digest) ---------------------------------------------------

/** Sorted keys, no whitespace. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const o = value as Record<string, unknown>;
  return `{${Object.keys(o)
    .sort()
    .filter((k) => o[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
    .join(",")}}`;
}

export const sha256Hex = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

// --- Redaction before export -------------------------------------------------------------------------------------------

/** Keys whose values are prompt or model text, or secrets: dropped before a span leaves the process. */
const CONTENT_KEY = /(^|[._])(prompt|prompts|completion|completions|response|answer|messages|system_?prompt|instructions?|body|content|input\.value|output\.value|transcript|markdown|html|mdx)($|[._])/i;
const SECRET_KEY = /(^|[._-])(pass(word|wd|phrase)?|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|client[_-]?secret|authorization|auth[_-]?header|cookie|set[_-]?cookie|session[_-]?id|credentials?|signature|dsn)($|[._-])/i;
const COUNT_KEY = /(^|[._])(input|output|total|cache_read|cache_write|cache_creation|max)?_?tokens$/i;
export const MASK = "[redacted]";

const dropKey = (k: string) => CONTENT_KEY.test(k) || (SECRET_KEY.test(k) && !COUNT_KEY.test(k));
const maskValue = (v: unknown) => (typeof v === "string" && findSecrets(v).length > 0 ? MASK : v);

/** Attributes fit to export: content and secret keys dropped, credential-shaped strings masked. */
export function redactSpanAttributes(attrs: Attributes | undefined): Attributes {
  const out: Attributes = {};
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === undefined || dropKey(k)) continue;
    out[k] = Array.isArray(v) ? (v.map(maskValue) as typeof v) : (maskValue(v) as typeof v);
  }
  return out;
}

type EndedSpan = { attributes: Attributes; events?: { name: string; attributes?: Attributes }[] };

/**
 * A span processor that redacts each span as it ends, before the exporting processor after it sees it. The SDK hands
 * processors the same span object, in order, so this one is listed before "auto" (src/instrumentation.ts). Only when
 * LINEAGE_EXPORT_ENABLED is on. Never throws: a span it cannot clean loses all its attributes instead.
 */
export const redactingSpanProcessor = {
  onStart() {},
  onEnd(span: EndedSpan) {
    try {
      const clean = redactSpanAttributes(span.attributes);
      for (const k of Object.keys(span.attributes)) delete (span.attributes as Record<string, unknown>)[k];
      Object.assign(span.attributes, clean);
      for (const e of span.events ?? []) {
        if (!e.attributes) continue;
        const ce = redactSpanAttributes(e.attributes);
        for (const k of Object.keys(e.attributes)) delete (e.attributes as Record<string, unknown>)[k];
        Object.assign(e.attributes, ce);
      }
    } catch {
      try {
        for (const k of Object.keys(span.attributes ?? {})) delete (span.attributes as Record<string, unknown>)[k];
      } catch {
        /* frozen: nothing more can be done here */
      }
    }
  },
  async shutdown() {},
  async forceFlush() {},
};
