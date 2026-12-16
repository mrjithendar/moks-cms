import { sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { log } from "../log";
import { CallbackError } from "../seo-agent/callbacks";
import { recordResearchCheckpoint } from "./checkpoints";
import { docsHosts } from "../seo-agent/docs-hosts";
import { inMarketSql, keywordMetricsSql } from "../seo-intel/keyword-metrics-sql";
import { siteOrigin } from "../seo-intel/urls";
import { isTimeSensitive } from "./pipeline";
import { getResearchSettings, type ResearchSettings } from "./research";
import { countsAsIndependent, hostOf, runWebFindings } from "./web-research";
import { serpFeatures } from "../seo-intel/serp-features";

/**
 * Research briefs (D-179): what content_research_agent_flow found for a calendar item, stored per run in
 * seo_editorial_research. draft_topic_flow writes only from the latest brief of its item, and the brief stays with the
 * draft (seo_drafts.research_id) so a person can see what each claim rests on.
 *
 * The agent proposes; this module decides what is kept (source attribution, never fabrication):
 * - a source needs an http(s) URL or the path of a published article on this site; anything else is dropped;
 * - a claim or finding may only point at sources of the same brief; a claim left with no source is not verified;
 * - an internal link must be a published article;
 * - "complete" needs the owner's source minimum (Research checks, D-152): distinct sites behind the verified claims
 *   (hosts, as since D-152: an official documentation page and the vendor's announcement on another host are two;
 *   this site's own pages, by path or full URL, are one). When the run searched the
 *   web (D-191), a page found that way counts only when it is official (web-research.ts countsAsIndependent).
 *   Short of it, the brief is stored as "insufficient" and nothing is written from it.
 */

export const RESEARCH_STATUSES = ["complete", "insufficient", "failed"] as const;
export type ResearchStatus = (typeof RESEARCH_STATUSES)[number];
export const RELIABILITY = ["high", "medium", "low"] as const;
export const SOURCE_KINDS = ["site", "official_docs", "topic_source", "search_result", "other"] as const;

// Phase 07 (D-347): source priority and claim support live in research-vocabulary.ts, which client code can import.
import { CLAIM_SUPPORT, SOURCE_TIERS, type ClaimSupport, type SourceTier } from "./research-vocabulary";
export { CLAIM_SUPPORT, SOURCE_TIERS, type ClaimSupport, type SourceTier };
/** Phase 07 fields (tier … stale) are absent on briefs stored before D-347. */
export type ResearchSource = {
  id: string;
  url: string;
  title: string;
  publisher: string;
  publishedAt: string | null;
  accessedAt: string;
  reliability: (typeof RELIABILITY)[number];
  kind: (typeof SOURCE_KINDS)[number];
  note: string;
  tier?: SourceTier;
  tierRank?: number;
  version?: string;
  retrieved?: boolean;
  stale?: boolean;
  /** KAN-172 (D-379): the source's credibility score (0–100) and the points each factor gave it. Absent before KAN-172. */
  credibility?: SourceCredibility;
};
export type SourceCredibility = { score: number; factors: Record<string, number>; corroboratingHosts?: string[]; contradictingHosts?: string[] };
/**
 * A claim of the brief. Since D-347 `support` says whether the retrieved text of a source supports it; only
 * "supported" may be verified. `citedSourceIds` are the sources the research cited; `sourceIds` of a verified claim are
 * the ones whose text supports it. Absent on briefs stored before D-347.
 */
export type ResearchClaim = { id: string; claim: string; evidence: string; sourceIds: string[]; verified: boolean; confidence: number | null; note: string; support?: ClaimSupport; citedSourceIds?: string[]; evidenceIds?: string[] };
/** One retrieved excerpt checked against one claim (Phase 07). */
export type EvidenceRecord = {
  id: string;
  claimId: string;
  sourceId: string | null;
  url: string;
  status: ClaimSupport;
  excerpt: string;
  score: number | null;
  method: string;
  retrievedAt: string | null;
  version: string;
  versionMismatch?: string;
  duplicateOf?: string;
};
/** The parts of a structured research brief beyond the D-179 columns (seo_editorial_research.details, D-347). */
export type ResearchDetails = {
  version?: number;
  audience?: string;
  researchQuestions?: string[];
  sourcePriority?: string[];
  evidence?: EvidenceRecord[];
  evidenceSummary?: Record<string, unknown>;
  freshness?: { staleSources?: { sourceId: string; url: string; publishedAt: string | null }[]; versionMismatches?: { claimId: string; sourceId: string | null; note: string }[]; mixedVersions?: unknown[]; staleAfterMonths?: number | null };
  assessedAt?: string | null;
};
export type ResearchFinding = { statement: string; sourceIds: string[]; confidence: number | null };
/**
 * A point the sources disagree on. KAN-175 (D-380): origin "deterministic" when the research run's evidence check found
 * two retrieved sources stating it differently (kind: the polarity kind, "quantity" or "version"; claimId and
 * evidenceIds point at the brief's claim and evidence records); "model_reported" when only the researcher model said so,
 * which never resolves anything. Older briefs carry no origin.
 */
export type ResearchConflict = {
  topic: string;
  positions: { claim: string; sourceIds: string[] }[];
  note: string;
  origin?: "deterministic" | "model_reported";
  kind?: string;
  claimId?: string;
  evidenceIds?: string[];
};
export type ResearchLink = { path: string; title: string; anchor: string; reason: string };

export type ResearchBrief = {
  id: string;
  calendarId: string;
  topicId: string | null;
  runId: string;
  status: ResearchStatus;
  topic: string;
  scope: string;
  searchIntent: string;
  summary: string;
  findings: ResearchFinding[];
  claims: ResearchClaim[];
  sources: ResearchSource[];
  conflicts: ResearchConflict[];
  gaps: string[];
  outline: string[];
  internalLinks: ResearchLink[];
  searchData: Record<string, unknown>;
  model: Record<string, unknown>;
  /** Research questions, audience, evidence records and freshness warnings (D-347); {} on older briefs. */
  details: ResearchDetails;
  error: string | null;
  researchedAt: string;
  createdAt: string;
};

const textArray = (xs: string[]) => `{${xs.map((x) => `"${x.replace(/["\\]/g, "\\$&")}"`).join(",")}}`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const text = (max: number) => z.string().max(max * 4).transform((s) => s.replace(/\s+/g, " ").trim().slice(0, max));
const ids = z.array(z.string().max(40)).max(30).default([]);
const unit = z.number().min(0).max(1).nullable().default(null);

export const saveResearchSchema = z.object({
  calendarId: z.string().regex(UUID),
  topicId: z.string().regex(UUID).nullable().default(null),
  runId: z.string().min(1).max(80),
  status: z.enum(RESEARCH_STATUSES),
  topic: text(300).default(""),
  scope: text(1000).default(""),
  searchIntent: text(40).default(""),
  summary: text(3000).default(""),
  findings: z.array(z.object({ statement: text(1000), sourceIds: ids, confidence: unit })).max(60).default([]),
  claims: z
    .array(
      z.object({
        id: z.string().min(1).max(40),
        claim: text(1000),
        evidence: text(1500).default(""),
        sourceIds: ids,
        verified: z.boolean().default(false),
        confidence: unit,
        note: text(500).default(""),
        // Phase 07 (D-347). KAN-172 (D-379): a claim without it is never verified (fail closed), whatever `verified` says.
        support: z.enum(CLAIM_SUPPORT).optional(),
        citedSourceIds: ids.optional(),
        evidenceIds: z.array(z.string().max(40)).max(10).optional(),
      }),
    )
    .max(80)
    .default([]),
  sources: z
    .array(
      z.object({
        id: z.string().min(1).max(40),
        url: z.string().max(2000),
        title: text(300).default(""),
        publisher: text(200).default(""),
        publishedAt: z.string().max(40).nullable().default(null),
        accessedAt: z.string().max(40).nullable().default(null),
        reliability: z.enum(RELIABILITY).default("low"),
        kind: z.enum(SOURCE_KINDS).default("other"),
        note: text(500).default(""),
        tier: z.enum(SOURCE_TIERS).optional(),
        tierRank: z.number().int().min(0).max(SOURCE_TIERS.length).optional(),
        version: z.string().max(40).optional(),
        retrieved: z.boolean().optional(),
        stale: z.boolean().optional(),
        credibility: z
          .object({
            score: z.number().int().min(0).max(100),
            factors: z.record(z.string().max(20), z.number().min(0).max(100)).refine((f) => Object.keys(f).length <= 10),
            corroboratingHosts: z.array(z.string().max(200)).max(5).optional(),
            contradictingHosts: z.array(z.string().max(200)).max(5).optional(),
          })
          .optional(),
      }),
    )
    .max(60)
    .default([]),
  conflicts: z
    .array(
      z.object({
        topic: text(300),
        positions: z.array(z.object({ claim: text(600), sourceIds: ids })).max(6).default([]),
        note: text(500).default(""),
        // KAN-175 (D-380): absent from older callers.
        origin: z.enum(["deterministic", "model_reported"]).optional(),
        kind: z.string().max(40).optional(),
        claimId: z.string().max(40).optional(),
        evidenceIds: z.array(z.string().max(40)).max(6).optional(),
      }),
    )
    .max(20)
    .default([]),
  gaps: z.array(text(500)).max(30).default([]),
  outline: z.array(text(200)).max(30).default([]),
  internalLinks: z.array(z.object({ path: z.string().max(300), title: text(300).default(""), anchor: text(120).default(""), reason: text(300).default("") })).max(20).default([]),
  searchData: z.record(z.string(), z.unknown()).default({}),
  model: z.record(z.string(), z.unknown()).default({}),
  details: z
    .record(z.string(), z.unknown())
    .refine((d) => JSON.stringify(d).length <= 400_000, "is over 400,000 characters")
    .default({}),
  error: z.string().max(1000).nullable().default(null),
  researchedAt: z.string().max(40).nullable().default(null),
  // D-391 (KAN-177): the hash of what the research read; with a complete brief it becomes the stage's checkpoint.
  checkpoint: z.object({ inputsHash: z.string().regex(/^[0-9a-f]{64}$/) }).optional(),
});
export type SaveResearchInput = z.input<typeof saveResearchSchema>;

/** A source's URL as stored: an https/http URL without its fragment, or a site path without a trailing slash. */
export function sourceUrl(raw: string): string | null {
  const t = raw.trim();
  if (t.startsWith("/") && !t.startsWith("//")) {
    const p = t.split(/[?#]/, 1)[0]!.replace(/\/+$/, "");
    return p && /^\/[A-Za-z0-9/_.-]+$/.test(p) ? p : null;
  }
  try {
    const u = new URL(t);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    u.hash = "";
    return u.toString();
  } catch {
    return null;
  }
}

const isoOrNull = (v: string | null | undefined): string | null => {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

const host = (url: string) => {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
};

/**
 * How many independent sources a brief must rest on before anything is written from it: the owner's Research checks.
 * Time-sensitive news is never written from nothing (at least one, the article minimum when the news one is empty).
 */
export function requiredSources(rules: Pick<ResearchSettings, "minSources" | "minSourcesNews">, timeSensitive: boolean): number {
  if (timeSensitive) return Math.max(1, rules.minSourcesNews ?? rules.minSources ?? 1);
  return rules.minSources ?? 0;
}

/**
 * Distinct sites (hosts) behind the verified claims; this site's own articles count as one. D-191 briefly counted a
 * site's subdomains as one, which left vendor-only news (docs.aws.amazon.com + aws.amazon.com) one source short (D-193).
 * `counts` leaves out external sources that may not count (D-191: a non-official page found through web search).
 */
export function independentSources(claims: ResearchClaim[], sources: ResearchSource[], counts: (url: string) => boolean = () => true): number {
  const byId = new Map(sources.map((s) => [s.id, s]));
  const sites = new Set<string>();
  for (const c of claims) {
    if (!c.verified) continue;
    for (const id of c.sourceIds) {
      const s = byId.get(id);
      if (!s) continue;
      if (s.url.startsWith("/")) sites.add("(this site)");
      else if (counts(s.url)) sites.add(host(s.url) ?? s.url);
    }
  }
  return sites.size;
}

export type Attribution = { dropped: { sources: { url: string; why: string }[]; links: string[]; sourceRefs: number }; unverified: string[] };

/**
 * The attribution rules on a brief (pure, so it is tested without a database): `published` is the set of this site's
 * published article paths. Returns what is kept and what was dropped, and why.
 */
export function attribute(b: z.output<typeof saveResearchSchema>, published: ReadonlySet<string>, now: Date, siteHost?: string): { brief: z.output<typeof saveResearchSchema>; sources: ResearchSource[]; attribution: Attribution } {
  const dropped: Attribution["dropped"] = { sources: [], links: [], sourceRefs: 0 };
  const accessed = isoOrNull(b.researchedAt) ?? now.toISOString();
  const seen = new Map<string, string>(); // url → kept source id (a source listed twice is one source)
  const alias = new Map<string, string>(); // any listed id → the kept id
  const sources: ResearchSource[] = [];
  for (const s of b.sources) {
    // This site's own page given as a full URL is the same source as its path (it once counted as a second site).
    const url = ownPath(sourceUrl(s.url), siteHost);
    if (!url) {
      dropped.sources.push({ url: s.url.slice(0, 200), why: "not an http(s) URL or a site path" });
      continue;
    }
    if (url.startsWith("/") && !published.has(url)) {
      dropped.sources.push({ url, why: "no published article on this site has that path" });
      continue;
    }
    const kept = seen.get(url);
    if (kept) {
      alias.set(s.id, kept);
      continue;
    }
    seen.set(url, s.id);
    alias.set(s.id, s.id);
    const kind = url.startsWith("/") ? "site" : s.kind === "site" ? "other" : s.kind;
    const phase07 = { ...(s.tier ? { tier: s.tier, tierRank: s.tierRank ?? SOURCE_TIERS.indexOf(s.tier) } : {}), ...(s.version !== undefined ? { version: s.version } : {}), ...(s.retrieved !== undefined ? { retrieved: s.retrieved } : {}), ...(s.stale !== undefined ? { stale: s.stale } : {}), ...(s.credibility ? { credibility: s.credibility } : {}) };
    sources.push({ id: s.id, url, title: s.title || (url.startsWith("/") ? url : (host(url) ?? url)), publisher: s.publisher || (url.startsWith("/") ? "This site" : (host(url) ?? "")), publishedAt: isoOrNull(s.publishedAt), accessedAt: isoOrNull(s.accessedAt) ?? accessed, reliability: s.reliability, kind, note: s.note, ...phase07 });
  }
  const refs = (list: string[]) => {
    const out = [...new Set(list.map((id) => alias.get(id)).filter((id): id is string => Boolean(id)))];
    dropped.sourceRefs += list.length - list.filter((id) => alias.has(id)).length;
    return out;
  };
  const unverified: string[] = [];
  const claims = b.claims.map((c) => {
    const sourceIds = refs(c.sourceIds);
    const citedSourceIds = c.citedSourceIds ? refs(c.citedSourceIds) : undefined;
    // D-347: a known URL alone is not evidence. A claim is verified only when the retrieved text of one of its sources
    // supports it, whatever the caller's verified flag says. KAN-172 (D-379): a claim with no support record is not
    // verified either (it used to count as verified when it had a source); the agent always sends one.
    const verified = c.verified && sourceIds.length > 0 && c.support === "supported";
    if (c.verified && !verified) unverified.push(c.claim.slice(0, 160));
    return { ...c, sourceIds, verified, ...(citedSourceIds ? { citedSourceIds } : {}) };
  });
  const findings = b.findings.map((f) => ({ ...f, sourceIds: refs(f.sourceIds) }));
  const conflicts = b.conflicts.map((c) => ({ ...c, positions: c.positions.map((p) => ({ ...p, sourceIds: refs(p.sourceIds) })) }));
  const internalLinks = b.internalLinks
    .map((l) => ({ ...l, path: sourceUrl(l.path) ?? "" }))
    .filter((l) => {
      const ok = l.path.startsWith("/") && published.has(l.path);
      if (!ok) dropped.links.push(l.path || "(empty)");
      return ok;
    });
  return { brief: { ...b, claims, findings, conflicts, internalLinks }, sources, attribution: { dropped, unverified } };
}

/** A full URL on this site's host as its path (`https://site/blog/x` → `/blog/x`); anything else unchanged. */
export function ownPath(url: string | null, siteHost: string | undefined): string | null {
  if (!url || !siteHost || url.startsWith("/")) return url;
  const h = host(url);
  if (h !== siteHost.toLowerCase().replace(/^www\./, "")) return url;
  return sourceUrl(new URL(url).pathname) ?? url;
}

async function publishedPaths(db: Db): Promise<Set<string>> {
  const rows = rowsOf<{ path: string }>(await db.execute(sql`select '/' || collection || '/' || slug as path from post where status = 'published' and deleted_at is null`));
  return new Set(rows.map((r) => r.path));
}

/**
 * Store one brief (a retried run writes its own row again, never a second one). The status the agent sent is kept,
 * except that "complete" without the owner's source minimum becomes "insufficient".
 */
export async function saveResearch(raw: unknown, opts: { db?: Db; now?: Date } = {}) {
  const parsed = saveResearchSchema.safeParse(raw ?? {});
  if (!parsed.success) throw new CallbackError(`Invalid request: ${parsed.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).slice(0, 5).join("; ")}`, 400, "invalid");
  const db = opts.db ?? (await getDb());
  const now = opts.now ?? new Date();
  const [item] = rowsOf<{ id: string; brief: Record<string, unknown> | null }>(await db.execute(sql`select id, brief from seo_editorial_calendar where id = ${parsed.data.calendarId}`));
  if (!item) throw new CallbackError("Calendar item not found.", 404, "not_found");
  const { brief, sources, attribution } = attribute(parsed.data, await publishedPaths(db), now, siteOrigin().hostname);
  const rules = await getResearchSettings();
  const required = requiredSources(rules, isTimeSensitive(item.brief));
  // D-191: when this run searched the web, a page it found that way counts only when it is official.
  let counts: (url: string) => boolean = () => true;
  const notCounted: string[] = [];
  if (rules.webSearch) {
    const web = await runWebFindings(brief.runId, db);
    if (web.hosts.length) {
      const docs = await docsHosts();
      const given = ((item.brief?.sources as { url?: unknown }[] | undefined) ?? []).map((x) => (typeof x?.url === "string" ? hostOf(x.url) : null)).filter((h): h is string => Boolean(h));
      counts = (url) => countsAsIndependent(url, web, docs, given);
      for (const s of sources) if (!s.url.startsWith("/") && !counts(s.url)) notCounted.push(s.url);
    }
  }
  const independent = independentSources(brief.claims, sources, counts);
  let status: ResearchStatus = brief.status;
  let error = brief.error;
  if (status === "complete" && independent < required) {
    status = "insufficient";
    error = `Research insufficient: ${independent} independent source(s) behind the verified claims; your minimum is ${required}.` + (notCounted.length ? ` Found through web search but not official, so not counted: ${notCounted.map((u) => hostOf(u)).filter((h, i, a) => h && a.indexOf(h) === i).slice(0, 5).join(", ")}.` : "");
  }
  const researchedAt = isoOrNull(brief.researchedAt) ?? now.toISOString();
  const j = (v: unknown) => JSON.stringify(v);
  const [row] = rowsOf<{ id: string }>(
    await db.execute(sql`
      insert into seo_editorial_research (calendar_id, topic_id, run_id, status, topic, scope, search_intent, summary, findings, claims, sources, conflicts, gaps, outline, internal_links, search_data, model, details, error, researched_at)
      values (${brief.calendarId}, ${brief.topicId}, ${brief.runId}, ${status}, ${brief.topic}, ${brief.scope}, ${brief.searchIntent}, ${brief.summary}, ${j(brief.findings)}::jsonb, ${j(brief.claims)}::jsonb, ${j(sources)}::jsonb,
        ${j(brief.conflicts)}::jsonb, ${j(brief.gaps)}::jsonb, ${j(brief.outline)}::jsonb, ${j(brief.internalLinks)}::jsonb, ${j({ ...brief.searchData, attribution: { ...attribution, notOfficial: notCounted } })}::jsonb, ${j(brief.model)}::jsonb,
        ${j(brief.details)}::jsonb, ${error}, ${researchedAt})
      on conflict (run_id) do update set calendar_id = excluded.calendar_id, topic_id = excluded.topic_id, status = excluded.status, topic = excluded.topic, scope = excluded.scope,
        search_intent = excluded.search_intent, summary = excluded.summary, findings = excluded.findings, claims = excluded.claims, sources = excluded.sources, conflicts = excluded.conflicts,
        gaps = excluded.gaps, outline = excluded.outline, internal_links = excluded.internal_links, search_data = excluded.search_data, model = excluded.model, details = excluded.details, error = excluded.error,
        researched_at = excluded.researched_at
      returning id`),
  );
  log.info("research brief stored", { operation: "editorial_research", outcome: status });
  const checkpoint =
    status === "complete" && parsed.data.checkpoint
      ? await recordResearchCheckpoint(db, { calendarId: brief.calendarId, inputsHash: parsed.data.checkpoint.inputsHash, researchId: row!.id, runId: brief.runId })
      : false;
  return { researchId: row!.id, status, error, checkpoint, required, independent, sources: sources.length, claims: brief.claims.length, verified: brief.claims.filter((c) => c.verified).length, attribution: { ...attribution, notOfficial: notCounted } };
}

type Row = Record<string, unknown>;
const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : typeof v === "string" ? (JSON.parse(v) as T[]) : []);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : typeof v === "string" ? (JSON.parse(v) as Record<string, unknown>) : {});
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v ?? ""));

function toBrief(r: Row): ResearchBrief {
  return {
    id: String(r.id),
    calendarId: String(r.calendar_id),
    topicId: r.topic_id ? String(r.topic_id) : null,
    runId: String(r.run_id),
    status: r.status as ResearchStatus,
    topic: String(r.topic ?? ""),
    scope: String(r.scope ?? ""),
    searchIntent: String(r.search_intent ?? ""),
    summary: String(r.summary ?? ""),
    findings: arr(r.findings),
    claims: arr(r.claims),
    sources: arr(r.sources),
    conflicts: arr(r.conflicts),
    gaps: arr(r.gaps),
    outline: arr(r.outline),
    internalLinks: arr(r.internal_links),
    searchData: obj(r.search_data),
    model: obj(r.model),
    details: obj(r.details) as ResearchDetails,
    error: r.error ? String(r.error) : null,
    researchedAt: iso(r.researched_at),
    createdAt: iso(r.created_at),
  };
}

/** The brief a draft is written from: the given one, else the item's latest. */
export async function getLatestResearch(calendarId: string, id?: string | null, db?: Db): Promise<ResearchBrief | null> {
  db ??= await getDb();
  const rows = rowsOf<Row>(
    id
      ? await db.execute(sql`select * from seo_editorial_research where id = ${id} and calendar_id = ${calendarId}`)
      : await db.execute(sql`select * from seo_editorial_research where calendar_id = ${calendarId} order by researched_at desc, created_at desc limit 1`),
  );
  return rows[0] ? toBrief(rows[0]) : null;
}

/**
 * Every brief of an item, newest first (the admin's history). The history leaves out each brief's `details` (D-347: up
 * to 200 evidence records each), so twenty briefs stay a small answer; the latest brief carries them.
 */
export async function listResearch(calendarId: string, limit = 20, db?: Db): Promise<ResearchBrief[]> {
  db ??= await getDb();
  return rowsOf<Row>(await db.execute(sql`select * from seo_editorial_research where calendar_id = ${calendarId} order by researched_at desc, created_at desc limit ${limit}`)).map((r) => ({ ...toBrief(r), details: {} }));
}

// --- callbacks (internal-server.ts) ---------------------------------------------------------------------------------

/** POST /editorial/research — content_research_agent_flow stores its brief. */
export async function researchSaveCallback(body: unknown) {
  return saveResearch(body);
}

/** GET /editorial/research/{calendarId}/latest?id= — the brief draft_topic_flow writes from. */
export async function researchLatestCallback(calendarId: string, q: URLSearchParams) {
  if (!UUID.test(calendarId)) throw new CallbackError("Invalid calendar id.", 400, "invalid");
  const id = q.get("id");
  if (id && !UUID.test(id)) throw new CallbackError("Invalid research id.", 400, "invalid");
  const brief = await getLatestResearch(calendarId, id);
  if (!brief) throw new CallbackError("No research brief for this calendar item yet.", 404, "not_found");
  return brief;
}

const searchSchema = z.object({ calendarId: z.string().regex(UUID), keyword: z.string().trim().max(200).default(""), queries: z.array(z.string().trim().min(1).max(200)).max(20).default([]) });

/**
 * POST /editorial/research/search — what the site already knows about how people search for the topic: Search Console
 * queries, and what the DataForSEO jobs already bought (keyword volume/difficulty/intent, the latest stored Google
 * results). No live DataForSEO request is made here: those are paid and capped by the monthly budget the DataForSEO
 * jobs keep, so a research run never spends outside it. Each missing piece says why.
 */
export async function researchSearchCallback(body: unknown) {
  const p = searchSchema.safeParse(body ?? {});
  if (!p.success) throw new CallbackError(`Invalid request: ${p.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).slice(0, 5).join("; ")}`, 400, "invalid");
  const db = await getDb();
  const keyword = p.data.keyword.toLowerCase();
  const wanted = [...new Set([keyword, ...p.data.queries.map((q) => q.toLowerCase())].filter(Boolean))];
  const notes: string[] = [];
  const { gscQueries } = await import("../seo-agent/callbacks");
  const gsc = keyword ? (await gscQueries(new URLSearchParams({ topic: keyword, limit: "20" }))).queries : [];
  if (!gsc.length) notes.push("Search Console has no queries with these words in the last 28 days.");
  const metrics = wanted.length
    ? rowsOf<{ query: string; search_volume: number | null; keyword_difficulty: number | null; cpc: number | null; main_intent: string | null; fetched_at: string }>(
        await db.execute(sql`select query, search_volume, keyword_difficulty, cpc, main_intent, fetched_at::text from ${keywordMetricsSql()} km where lower(query) = any(${textArray(wanted)}::text[])`),
      ).map((r) => ({ query: r.query, searchVolume: r.search_volume, keywordDifficulty: r.keyword_difficulty, cpc: r.cpc === null ? null : Number(r.cpc), intent: r.main_intent, fetchedAt: r.fetched_at, source: "DataForSEO (stored)" }))
    : [];
  if (!metrics.length) notes.push("DataForSEO has no stored keyword metrics for these queries (the Keyword volume and difficulty job buys them for Search Console queries and tracked keywords).");
  const [serpRow] = keyword
    ? rowsOf<{ checked_on: string; ai_overview: boolean; top_results: unknown; item_types: unknown; owned_features: unknown }>(await db.execute(sql`select checked_on::text, ai_overview, top_results, item_types, owned_features from seo_serp_ranks r where lower(r.query) = ${keyword} and r.device = 'desktop' and ${inMarketSql("r")} order by checked_on desc limit 1`))
    : [];
  // D-358: the other results-page features (featured snippet, people also ask, videos, ...), and which link here.
  const serp = serpRow ? { keyword, checkedOn: serpRow.checked_on, aiOverview: Boolean(serpRow.ai_overview), features: serpFeatures(arr<string>(serpRow.item_types)), ownedFeatures: serpFeatures(arr<string>(serpRow.owned_features)), top: arr<{ position: number; domain: string; url?: string; title?: string }>(serpRow.top_results).slice(0, 10), source: "DataForSEO SERP (stored)" } : null;
  if (!serp && keyword) notes.push("No stored Google results for this keyword: track it under SEO → Tracked keywords for the Live Google ranks job to check it.");
  notes.push("No live DataForSEO request is made during research: it uses what the DataForSEO jobs already bought within their monthly cap.");
  return { keyword, gsc, keywordMetrics: metrics, serp, notes };
}
