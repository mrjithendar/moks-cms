import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { audit } from "../audit";
import { recordEditorialTopicValidation, recordSeoRecommendations } from "../metrics";
import { fingerprint, TOP_POSITIONS, type Candidate, type Evidence } from "../seo-intel/rules";
import { clamp01, logNorm } from "../seo-intel/scoring";
import { addDays } from "../seo-intel/sqlutil";
import { siteOrigin } from "../seo-intel/urls";
import { CallbackError } from "../seo-agent/callbacks";

/**
 * Topic validation (D-161): a quality gate between topic selection and the editorial calendar. A topic the owner's
 * rules would select (or a person picked) is checked before it is planned:
 *
 * - Search Console: when one of the site's articles already ranks in the top 20 for the topic's query (or the same
 *   words in another order), a new article would compete with it. The topic becomes a Content audit recommendation on
 *   that article (`content_update`) instead of a calendar entry. When two or more articles rank for it, they already
 *   compete: a Technical SEO recommendation (`cannibalization`) to decide which one should rank.
 * - Demand: when the owner set a minimum (Search Console impressions in 28 days, or monthly search volume), a topic
 *   below it is rejected; one without any demand data passes or is rejected as the owner chose.
 *
 * Time-sensitive news is not held to either (a new event has no search history yet). Add anyway (a person, with a
 * reason) skips the gate for that topic. Off by default: with the switch off nothing changes.
 */
export const VALIDATION_SETTINGS_KEY = "editorial_validation";

const optionalInt = (max: number) => z.union([z.number().int().min(1).max(max), z.null()]);
export const validationSettingsSchema = z.object({
  enabled: z.boolean(),
  demand: z.object({
    minImpressions: optionalInt(100_000_000),
    minSearchVolume: optionalInt(100_000_000),
    whenNoData: z.enum(["pass", "reject"]),
  }),
});
export type ValidationSettings = z.infer<typeof validationSettingsSchema>;
export const DEFAULT_VALIDATION_SETTINGS: ValidationSettings = { enabled: false, demand: { minImpressions: null, minSearchVolume: null, whenNoData: "pass" } };

function merge(raw: unknown): ValidationSettings {
  const v = (raw && typeof raw === "object" ? raw : {}) as Partial<ValidationSettings>;
  const parsed = validationSettingsSchema.safeParse({ ...DEFAULT_VALIDATION_SETTINGS, ...v, demand: { ...DEFAULT_VALIDATION_SETTINGS.demand, ...(v.demand ?? {}) } });
  return parsed.success ? parsed.data : DEFAULT_VALIDATION_SETTINGS;
}

export async function getValidationSettings(db?: Db): Promise<ValidationSettings> {
  db ??= await getDb();
  const [row] = await db.select().from(schema.setting).where(eq(schema.setting.key, VALIDATION_SETTINGS_KEY));
  return merge(row?.value);
}

export class ValidationSettingsError extends Error {
  readonly status = 400;
  constructor(
    message: string,
    readonly issues: string[] = [],
  ) {
    super(message);
  }
}

export async function saveValidationSettings(raw: unknown, actorId: string | null) {
  const parsed = validationSettingsSchema.safeParse(raw ?? {});
  if (!parsed.success) throw new ValidationSettingsError("The settings are not valid.", parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`));
  const before = await getValidationSettings();
  const db = await getDb();
  await db
    .insert(schema.setting)
    .values({ key: VALIDATION_SETTINGS_KEY, value: parsed.data, updatedBy: actorId })
    .onConflictDoUpdate({ target: schema.setting.key, set: { value: parsed.data, updatedBy: actorId, updatedAt: new Date() } });
  return { before, after: parsed.data };
}

// --- The verdict (pure) ----------------------------------------------------------------------------------------------

/** Words that do not change what a query asks ("next.js vs traefik" = "traefik and next.js"). */
const STOP = new Set(["a", "an", "and", "are", "at", "by", "do", "does", "for", "how", "i", "in", "is", "my", "of", "on", "or", "the", "to", "use", "using", "versus", "vs", "what", "when", "which", "why", "with", "you", "your"]);

/** A query's words without stop words, dots inside words ("next.js" = "nextjs") and a plural s, sorted: equal keys ask the same. */
export function queryKey(q: string): string {
  const words = q
    .toLowerCase()
    .replace(/([a-z0-9])\.(?=[a-z0-9])/g, "$1")
    .split(/[^a-z0-9+#]+/)
    .filter((w) => w && !STOP.has(w))
    .map((w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w));
  return [...new Set(words)].sort().join(" ");
}

/** The queries a topic answers: its title, keywords, a content idea's target query and a Search Console gap's queries. */
export function topicQueries(t: { title: string; keywords: string[]; signals: Record<string, unknown> }): string[] {
  const s = t.signals;
  const extra = [s.idea_target_query, ...(Array.isArray(s.gsc_queries) ? s.gsc_queries : [])].filter((x): x is string => typeof x === "string");
  const all = [t.title.replace(/#/g, " "), ...t.keywords, ...extra].map((q) => q.replace(/\s+/g, " ").trim().toLowerCase()).filter((q) => q.length > 1 && q.length <= 120);
  return [...new Set(all)];
}

export type QueryRow = { page: string; query: string; impressions: number; clicks: number; position: number | null };
export type ArticleRef = { id: string; title: string; path: string };
export type PageHit = { url: string; path: string; articleId: string | null; title: string | null; query: string; impressions: number; clicks: number; position: number | null };
export type ValidationCheck = { key: "override" | "search_console" | "demand"; result: "pass" | "fail" | "skipped"; detail: string };
export type Override = { by: string; at: string; reason: string };
export type Outcome = "valid" | "update_existing" | "technical" | "rejected";
export type Verdict = {
  outcome: Outcome;
  /** One sentence: what was decided and why. */
  reason: string;
  checks: ValidationCheck[];
  queries: string[];
  /** The article to update (update_existing), or the best of the competing ones (technical). */
  target: PageHit | null;
  /** technical: every article of the site in the running for the query, best first. */
  competing: PageHit[];
  demand: { impressions: number | null; searchVolume: number | null };
  /** The Search Console window used (28 days to the latest synced day); null before the first sync. */
  window: [string, string] | null;
  override?: Override;
};

export const OUTCOMES: Outcome[] = ["valid", "update_existing", "technical", "rejected"];

const fmt = (n: number) => Intl.NumberFormat("en").format(Math.round(n));
const pos = (p: number | null) => (p === null ? "n/a" : p.toFixed(1));
const pathOf = (url: string) => {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
};

/** The site's pages that got impressions for the topic's queries, one per page: totals and the impression-weighted position. */
export function pageHits(rows: QueryRow[], articles: Map<string, ArticleRef>): PageHit[] {
  const byPage = new Map<string, QueryRow[]>();
  for (const r of rows) byPage.set(r.page, [...(byPage.get(r.page) ?? []), r]);
  return [...byPage].map(([url, rs]) => {
    const ranked = rs.filter((r) => r.position !== null && r.impressions > 0);
    const weight = ranked.reduce((n, r) => n + r.impressions, 0);
    const position = weight > 0 ? Math.round((ranked.reduce((n, r) => n + r.position! * r.impressions, 0) / weight) * 10) / 10 : null;
    const top = [...rs].sort((a, b) => b.impressions - a.impressions)[0]!;
    const a = articles.get(url);
    return { url, path: a?.path ?? pathOf(url), articleId: a?.id ?? null, title: a?.title ?? null, query: top.query, impressions: rs.reduce((n, r) => n + r.impressions, 0), clicks: rs.reduce((n, r) => n + r.clicks, 0), position };
  });
}

export type JudgeInput = {
  timeSensitive: boolean;
  queries: string[];
  rows: QueryRow[];
  articles: Map<string, ArticleRef>;
  searchVolume: number | null;
  window: [string, string] | null;
  override?: Override | null;
};

/** Decide one topic (pure). */
export function judge(input: JudgeInput, s: ValidationSettings): Verdict {
  const base = { queries: input.queries, window: input.window, target: null, competing: [] as PageHit[] };
  if (input.override) {
    const o = input.override;
    return { ...base, outcome: "valid", reason: `Added anyway by ${o.by}${o.reason ? `: ${o.reason}` : "."}`, checks: [{ key: "override", result: "pass", detail: `${o.by} chose to add it without the checks.` }], demand: { impressions: null, searchVolume: input.searchVolume }, override: o };
  }
  if (input.timeSensitive) {
    const detail = "News: a new event has no search history yet.";
    return { ...base, outcome: "valid", reason: "Validated: time-sensitive news is only checked for repeats.", checks: [{ key: "search_console", result: "skipped", detail }, { key: "demand", result: "skipped", detail }], demand: { impressions: null, searchVolume: input.searchVolume } };
  }
  const hits = pageHits(input.rows, input.articles);
  const impressions = input.window ? hits.reduce((n, h) => n + h.impressions, 0) : null;
  const volume = input.searchVolume;
  const owners = hits.filter((h) => h.articleId && h.position !== null && h.position <= TOP_POSITIONS).sort((a, b) => a.position! - b.position! || b.impressions - a.impressions);

  // Demand: only when the owner set a minimum.
  const minI = s.demand.minImpressions;
  const minV = s.demand.minSearchVolume;
  let demand: ValidationCheck;
  if (minI === null && minV === null) demand = { key: "demand", result: "skipped", detail: "No minimum demand is set." };
  else {
    const haveI = impressions !== null && impressions > 0;
    const haveV = volume !== null;
    const wanted = [minI !== null ? `${fmt(minI)} impressions in 28 days` : null, minV !== null ? `${fmt(minV)} searches a month` : null].filter(Boolean).join(" or ");
    if (!haveI && !haveV) {
      const reject = s.demand.whenNoData === "reject";
      demand = { key: "demand", result: reject ? "fail" : "pass", detail: `No demand data: no Search Console impressions for its queries in the last 28 days and no search volume; ${reject ? "you reject topics without it" : "you let such topics through"}.` };
    } else {
      const meets = (minI !== null && haveI && impressions! >= minI) || (minV !== null && haveV && volume! >= minV);
      const measured = `${fmt(impressions ?? 0)} impressions in 28 days, ${volume === null ? "no search volume" : `${fmt(volume)} searches a month`}`;
      demand = { key: "demand", result: meets ? "pass" : "fail", detail: meets ? `${measured}: meets your minimum (${wanted}).` : `Too little demand: ${measured}, below your minimum (${wanted}).` };
    }
  }

  let search: ValidationCheck;
  if (!input.window) search = { key: "search_console", result: "skipped", detail: "Search Console has not synced yet." };
  else if (owners.length >= 2) search = { key: "search_console", result: "fail", detail: `${owners.length} of your articles rank in the top ${TOP_POSITIONS} for its queries: ${owners.slice(0, 4).map((h) => `${h.path} (position ${pos(h.position)}, ${fmt(h.impressions)} impressions)`).join(", ")}.` };
  else if (owners.length === 1) {
    const h = owners[0]!;
    search = { key: "search_console", result: "fail", detail: `Your article “${h.title}” (${h.path}) already ranks for “${h.query}”: position ${pos(h.position)}, ${fmt(h.impressions)} impressions and ${fmt(h.clicks)} clicks in 28 days.` };
  } else {
    const best = [...hits].filter((h) => h.position !== null).sort((a, b) => a.position! - b.position!)[0];
    search = { key: "search_console", result: "pass", detail: best ? `No article of yours ranks in the top ${TOP_POSITIONS} for its queries (best: ${best.path}, position ${pos(best.position)}).` : "None of its queries brought your site impressions in the last 28 days." };
  }

  const checks = [search, demand];
  const d = { impressions, searchVolume: volume };
  if (demand.result === "fail") return { ...base, outcome: "rejected", reason: `Rejected: ${demand.detail.charAt(0).toLowerCase()}${demand.detail.slice(1)}`, checks, demand: d };
  if (owners.length >= 2) {
    const q = owners[0]!.query;
    return { ...base, outcome: "technical", reason: `Not planned: ${owners.length} of your articles already rank for “${q}” (${owners.slice(0, 3).map((h) => h.path).join(", ")}) and compete with each other. Decide which one should rank (Technical SEO).`, checks, demand: d, target: owners[0]!, competing: owners.slice(0, 8) };
  }
  if (owners.length === 1) {
    const h = owners[0]!;
    return { ...base, outcome: "update_existing", reason: `Not planned: your article “${h.title}” (${h.path}) already ranks for “${h.query}” (position ${pos(h.position)}, ${fmt(h.impressions)} impressions in 28 days). Update it instead (Content audit).`, checks, demand: d, target: h, competing: [] };
  }
  return { ...base, outcome: "valid", reason: `Validated: ${search.detail.charAt(0).toLowerCase()}${search.detail.slice(1)}`, checks, demand: d };
}

// --- Recommendations (pure) ------------------------------------------------------------------------------------------

export type GateTopic = {
  id: string;
  title: string;
  summary: string;
  keywords: string[];
  timeSensitive: boolean;
  signals: Record<string, unknown>;
  sources: unknown[];
  score: { score: number | null };
  metrics: { searchVolume: number | null }[];
  validation: { override?: Override } | null;
};

/** The recommendation a routed topic becomes: content_update on the article that ranks, or cannibalization (Technical SEO). */
export function recommendationFor(t: Pick<GateTopic, "id" | "title" | "summary">, v: Verdict, maxImpressions: number): Candidate {
  const h = v.target!;
  const period = v.window ? `${v.window[0]}..${v.window[1]}` : "28d";
  const evidence: Evidence[] = [
    { metric: "impressions", period, value: h.impressions, source: "gsc", detail: { query: h.query, page: h.url } },
    { metric: "best_position", period, value: h.position, source: "gsc", detail: { page: h.url } },
    { metric: "clicks", period, value: h.clicks, source: "gsc", detail: { query: h.query } },
    { metric: "topic", period: "current", value: null, valueText: t.title, source: "rule", detail: { candidateId: t.id } },
  ];
  const opportunity = logNorm(h.impressions, Math.max(maxImpressions, h.impressions));
  const about = t.summary.trim() ? ` What the topic was about: ${t.summary.trim().slice(0, 400)}` : "";
  if (v.outcome === "technical") {
    const list = v.competing.map((c) => `${c.path} (position ${pos(c.position)}, ${fmt(c.impressions)} impressions)`).join(", ");
    return {
      fingerprint: fingerprint("cannibalization", queryKey(h.query)),
      category: "cannibalization",
      ruleKey: "cannibalization.topic_validation",
      articleId: h.articleId,
      url: h.url,
      query: h.query,
      problem: `${v.competing.length} of your articles rank for “${h.query}”: ${list}. They compete with each other, so the topic “${t.title}” was not added to the editorial calendar.`,
      proposedAction: "Decide which article should rank for this query. Make that one answer it fully; in the others, trim the overlapping part and link to it with the query's words, or merge them and redirect the one you retire (308).",
      evidence: [...evidence, ...v.competing.slice(1).map((c): Evidence => ({ metric: "competing_position", period, value: c.position, source: "gsc", detail: { page: c.url, impressions: c.impressions } }))],
      inputs: { searchOpportunity: opportunity, rankingOpportunity: clamp01(((h.position ?? TOP_POSITIONS) - 1) / (TOP_POSITIONS - 1)), relevance: 1, effort: 0.5 },
      confidence: "medium",
      expectedImpact: "One clear article per query usually ranks better than several that split it; not a forecast.",
    };
  }
  return {
    fingerprint: fingerprint("content_update", h.url, queryKey(h.query)),
    category: "content_update",
    ruleKey: "content_update.topic_validation",
    articleId: h.articleId,
    url: h.url,
    query: h.query,
    problem: `The topic “${t.title}” was not added to the editorial calendar: this article already ranks for “${h.query}” (position ${pos(h.position)}, ${fmt(h.impressions)} impressions and ${fmt(h.clicks)} clicks in 28 days). A new article would compete with it.`,
    proposedAction: `Answer “${h.query}” on this article instead: a clearly headed section that answers it directly, and an update of any part that is out of date.${about}`,
    evidence,
    inputs: { searchOpportunity: opportunity, rankingOpportunity: clamp01(((h.position ?? TOP_POSITIONS) - 1) / (TOP_POSITIONS - 1)), relevance: 1, effort: 0.3 },
    confidence: h.position !== null && h.position <= 10 ? "high" : "medium",
    expectedImpact: "Answering the query on the article that already ranks for it can lift its position and clicks; a second article would split them. Not a forecast.",
  };
}

/** What is stored on the topic (seo_topic_candidates.validation). */
export const storedVerdict = (v: Verdict) => ({ ...v, competing: v.competing.slice(0, 8), at: new Date().toISOString() });

// --- Loaders and the gate --------------------------------------------------------------------------------------------

export type SearchConsoleIndex = { window: [string, string] | null; byKey: Map<string, QueryRow[]>; maxImpressions: number };

/** Search Console queries per page over the last 28 synced days (the window the SEO rules use), by query key. */
export async function loadSearchConsole(db: Db): Promise<SearchConsoleIndex> {
  const [latest] = rowsOf<{ d: string | null }>(await db.execute(sql`select max(date)::text as d from seo_gsc_daily_totals where search_type = 'web'`));
  if (!latest?.d) return { window: null, byKey: new Map(), maxImpressions: 0 };
  const window: [string, string] = [addDays(latest.d, -27), latest.d];
  const rows = rowsOf<{ page: string; query: string; impressions: number; clicks: number; position: number | null }>(
    await db.execute(sql`
      select page, query, sum(impressions)::float8 as impressions, sum(clicks)::float8 as clicks,
        sum(position * impressions) filter (where position is not null) / nullif(sum(impressions) filter (where position is not null), 0) as position
      from seo_gsc_query_daily where search_type = 'web' and date between ${window[0]} and ${window[1]} group by page, query`),
  );
  const byKey = new Map<string, QueryRow[]>();
  const perQuery = new Map<string, number>();
  for (const r of rows) {
    const row = { page: String(r.page), query: String(r.query), impressions: Number(r.impressions), clicks: Number(r.clicks), position: r.position === null ? null : Number(r.position) };
    const k = queryKey(row.query);
    if (!k) continue;
    byKey.set(k, [...(byKey.get(k) ?? []), row]);
    perQuery.set(row.query, (perQuery.get(row.query) ?? 0) + row.impressions);
  }
  return { window, byKey, maxImpressions: Math.max(0, ...perQuery.values()) };
}

/** Published articles by their public URL (as Search Console reports pages). */
export async function loadArticleUrls(db: Db): Promise<Map<string, ArticleRef>> {
  const origin = siteOrigin();
  const rows = rowsOf<{ id: string; collection: string; slug: string; title: string }>(await db.execute(sql`select id, collection, slug, title from post where deleted_at is null and status = 'published'`));
  return new Map(rows.map((r) => [`${origin.protocol}//${origin.host}/${r.collection}/${r.slug}`, { id: String(r.id), title: String(r.title), path: `/${r.collection}/${r.slug}` }]));
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Gate = {
  settings: ValidationSettings;
  check(t: GateTopic): Promise<Verdict>;
  /** A topic that is not valid: its recommendation (routed) or rejected; its content idea dismissed. */
  apply(t: GateTopic, v: Verdict, explanation: string): Promise<{ status: "routed" | "rejected"; recommendationId: string | null }>;
};

/** The gate for one selection run, or null when topic validation is off. Search Console is read once, on first use. */
export async function validationGate(db: Db): Promise<Gate | null> {
  const settings = await getValidationSettings(db);
  if (!settings.enabled) return null;
  let index: Promise<[SearchConsoleIndex, Map<string, ArticleRef>]> | null = null;
  const data = () => (index ??= Promise.all([loadSearchConsole(db), loadArticleUrls(db)]));
  return {
    settings,
    async check(t) {
      const queries = topicQueries(t);
      const volumes = t.metrics.map((m) => m.searchVolume).filter((x): x is number => typeof x === "number");
      const searchVolume = volumes.length ? Math.max(...volumes) : null;
      const override = t.validation?.override ?? null;
      let v: Verdict;
      if (override || t.timeSensitive) v = judge({ timeSensitive: t.timeSensitive, queries, rows: [], articles: new Map(), searchVolume, window: null, override }, settings);
      else {
        const [sc, articles] = await data();
        const keys = [...new Set(queries.map(queryKey).filter(Boolean))];
        v = judge({ timeSensitive: false, queries, rows: keys.flatMap((k) => sc.byKey.get(k) ?? []), articles, searchVolume, window: sc.window }, settings);
      }
      recordEditorialTopicValidation(v.outcome);
      return v;
    },
    async apply(t, v, explanation) {
      let recommendationId: string | null = null;
      if ((v.outcome === "update_existing" || v.outcome === "technical") && v.target) {
        const [[sc], { getSeoSettings }, { storeCandidate }] = await Promise.all([data(), import("../seo-intel/settings"), import("../seo-intel/recommendations")]);
        const c = recommendationFor(t, v, sc.maxImpressions);
        const r = await storeCandidate(db, c, await getSeoSettings(), v.window?.[1] ?? new Date().toISOString().slice(0, 10));
        recommendationId = r.id;
        if (r.status === "created") recordSeoRecommendations(c.category, 1);
      }
      const status = recommendationId ? "routed" : "rejected";
      await db.execute(sql`
        update seo_topic_candidates set status = ${status}, decided_at = now(), validation = ${JSON.stringify(storedVerdict(v))}::jsonb, validated_at = now(),
          recommendation_id = ${recommendationId}, explanation = ${explanation}, updated_at = now()
        where id = ${t.id} and status in ('discovered', 'selected')`);
      // The content idea it came from is handled: it is not suggested again.
      const ideas = (t.sources as { kind?: string; ref?: string }[]).filter((s) => s?.kind === "content_idea" && typeof s.ref === "string" && UUID_RE.test(s.ref)).map((s) => s.ref!);
      if (ideas.length) await db.execute(sql`update seo_content_ideas set status = 'dismissed', updated_at = now() where id = any(${`{${ideas.join(",")}}`}::uuid[]) and status in ('new', 'saved')`);
      if (recommendationId) await audit({ label: "editorial-automation" }, "editorial.topic.routed", t.id, { outcome: v.outcome, recommendationId, article: v.target?.path ?? null, query: v.target?.query ?? null });
      return { status, recommendationId };
    },
  };
}

/**
 * Add anyway (a person): the topic skips the validation gate, back to discovered with the override recorded; the
 * caller then starts selection for it. The repeat check still applies.
 */
export async function overrideTopic(id: string, reason: string, actor: { id: string | null; label: string }, db?: Db): Promise<void> {
  db ??= await getDb();
  const override: Override = { by: actor.label, at: new Date().toISOString(), reason };
  const done = rowsOf<{ id: string }>(
    await db.execute(sql`
      update seo_topic_candidates set status = 'discovered', decided_at = null,
        validation = jsonb_set(coalesce(validation, '{}'::jsonb), '{override}', ${JSON.stringify(override)}::jsonb), updated_at = now()
      where id = ${id} and status in ('discovered', 'selected', 'rejected', 'routed') returning id`),
  );
  if (!done.length) throw new CallbackError("That topic cannot be added now.", 409, "conflict");
  await audit({ id: actor.id, label: actor.label }, "editorial.topic.override", id, { reason: reason || null });
}

/** Technical SEO → From topic validation: pending suggestions the gate made because the site's own articles compete. */
export async function technicalSuggestions(limit = 50, db?: Db) {
  db ??= await getDb();
  return rowsOf<{ id: string; query: string | null; url: string | null; problem: string; proposed_action: string; created_at: string }>(
    await db.execute(sql`select id, query, url, problem, proposed_action, created_at from seo_recommendations where rule_key = 'cannibalization.topic_validation' and review_status = 'pending' order by priority_score desc, created_at desc limit ${limit}`),
  ).map((r) => ({ id: String(r.id), query: r.query, url: r.url, problem: r.problem, proposedAction: r.proposed_action, createdAt: new Date(String(r.created_at)).toISOString() }));
}
