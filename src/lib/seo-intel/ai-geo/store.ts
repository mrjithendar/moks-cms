import { sql } from "drizzle-orm";
import { z } from "zod";
import { site } from "@/config/site";
import type { Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { checkEligibility, loadSnapshot } from "../../indexing/eligibility";
import { AI_PROVIDERS, type AiProvider } from "../ai-visibility";
import { loadRedirects } from "../attention/store";
import { storeCandidate } from "../recommendations";
import type { SeoSettings } from "../settings";
import { addDays } from "../sqlutil";
import { siteOrigin } from "../urls";
import { checkManualObservation, MENTION_TYPES, type BrandConfig, type Classification, type MentionType } from "./classify";
import { geoCandidates, type GeoEvaluation, type GeoObservation, type SdIssue } from "./recommend";
import { getGeoSettings, type GeoSettings } from "./settings";
import { computeVisibility, type ObservationRow, type RunRow } from "./visibility";

/**
 * KAN-223 (D-428): measured AI search visibility, stored. Reuses AI visibility (ai-visibility.ts: prompts, answers,
 * LiteLLM aliases, DataForSEO AI Overview) and adds:
 * - versioned query sets (intent, locale, market, target page); activating a draft is its editorial review, and an
 *   earlier version can be restored (never deleted once reviewed);
 * - budget approvals for paid queries: an estimate from billed history (or a stated assumption), a cap and a validity,
 *   approved by an admin; the weekly job asks nothing without one (runAiVisibility);
 * - dated observations (API answers classified by classify.ts, and manual entries that count only once reviewed);
 * - the visibility recompute (visibility.ts) and evidence-backed suggestions (recommend.ts) for editorial review.
 * Nothing here calls a provider, edits a post or publishes. Every change is audited by the admin route.
 */
export class GeoError extends Error {
  readonly status: number;
  constructor(message: string, status = 400, readonly issues: string[] = []) {
    super(message);
    this.status = status;
  }
}

export const INTENTS = ["informational", "how_to", "comparison", "troubleshooting", "navigational", "commercial"] as const;
export type Intent = (typeof INTENTS)[number];

const toPath = (v: string) => {
  const t = v.trim();
  if (!t) return null;
  try {
    return new URL(t).pathname.replace(/(.)\/+$/, "$1");
  } catch {
    return t.startsWith("/") ? t.split(/[?#]/)[0]!.replace(/(.)\/+$/, "$1") : null;
  }
};

export const itemSchema = z.object({
  query: z.string().trim().min(5).max(200),
  intent: z.enum(INTENTS),
  locale: z.string().trim().regex(/^[a-z]{2}(-[A-Za-z]{2})?$/, "locale like en or en-IN").default("en"),
  market: z.string().trim().toLowerCase().regex(/^(global|[a-z]{2})$/, "market: global or a two-letter country code").default("global"),
  targetPath: z
    .string()
    .trim()
    .max(300)
    .nullish()
    .transform((v, ctx) => {
      if (!v) return null;
      const p = toPath(v);
      if (!p) ctx.addIssue({ code: "custom", message: `Target page "${v}" is not a site path or URL.` });
      return p;
    }),
});
export type QueryItem = z.infer<typeof itemSchema>;

/** Deterministic intent of a prompt that has none yet (a draft's starting point; the reviewer can change it). */
export function guessIntent(q: string): Intent {
  if (/\b(vs|versus|compare|compared|comparison|difference|alternatives?)\b/i.test(q)) return "comparison";
  if (/\b(error|fails?|failing|fix|not working|troubleshoot\w*|crash\w*)\b/i.test(q)) return "troubleshooting";
  if (/^\s*how (to|do|does|can|should)\b/i.test(q)) return "how_to";
  if (/\b(price|pricing|cost|buy|hire|plans?)\b/i.test(q)) return "commercial";
  return "informational";
}

/** "query | intent | locale | market | /target-page" per line (only the query is required). */
export function parseQueryLines(text: string): { items: QueryItem[]; errors: string[] } {
  const items: QueryItem[] = [];
  const errors: string[] = [];
  text.split("\n").forEach((line, i) => {
    if (!line.trim() || line.trim().startsWith("#")) return;
    const [query = "", intent = "", locale = "", market = "", target = ""] = line.split("|").map((x) => x.trim());
    const r = itemSchema.safeParse({ query, intent: intent || guessIntent(query), locale: locale || undefined, market: market || undefined, targetPath: target || null });
    if (r.success) items.push(r.data);
    else errors.push(`Line ${i + 1}: ${r.error.issues.map((x) => x.message).join("; ")}`);
  });
  return { items, errors };
}

// --- Query sets ---------------------------------------------------------------------------------------------------

export type QuerySetRow = { id: string; version: number; label: string; note: string | null; status: "draft" | "active" | "retired"; created_by: string | null; created_at: string; reviewed_by: string | null; reviewed_at: string | null; activated_at: string | null; retired_at: string | null; restored_from: number | null; items: number };
export type ItemRow = { id: string; set_id: string; position: number; query: string; intent: Intent; locale: string; market: string; target_path: string | null; prompt_id: string | null };

export async function createQuerySet(db: Db, input: { label: string; note?: string | null; items: QueryItem[] }, by: string): Promise<{ id: string; version: number }> {
  const items = input.items.map((x) => itemSchema.parse(x));
  if (!items.length) throw new GeoError("A query set needs at least one query.");
  if (items.length > 200) throw new GeoError("A query set holds at most 200 queries.");
  const seen = new Map<string, number>();
  const dupes = items.filter((x) => {
    const k = x.query.toLowerCase();
    seen.set(k, (seen.get(k) ?? 0) + 1);
    return seen.get(k) === 2;
  });
  if (dupes.length) throw new GeoError("Each query appears once in a set.", 400, dupes.map((d) => `Duplicate: ${d.query}`));
  const [{ v }] = rowsOf<{ v: number }>(await db.execute(sql`select coalesce(max(version), 0)::int + 1 as v from seo_ai_query_set`)) as [{ v: number }];
  const [row] = rowsOf<{ id: string }>(await db.execute(sql`insert into seo_ai_query_set (version, label, note, created_by) values (${v}, ${input.label.trim().slice(0, 120) || `Version ${v}`}, ${input.note?.trim().slice(0, 1000) || null}, ${by}) returning id`));
  for (const [i, x] of items.entries()) {
    await db.execute(sql`insert into seo_ai_query_set_item (set_id, position, query, intent, locale, market, target_path) values (${row!.id}, ${i}, ${x.query}, ${x.intent}, ${x.locale}, ${x.market}, ${x.targetPath})`);
  }
  return { id: row!.id, version: v };
}

/** A draft from the tracked prompts that are not paused (intent guessed, market global, no target page yet). */
export async function createQuerySetFromPrompts(db: Db, by: string, label?: string): Promise<{ id: string; version: number; items: number }> {
  const prompts = rowsOf<{ prompt: string }>(await db.execute(sql`select prompt from seo_ai_prompts where active order by added_at, prompt limit 200`));
  if (!prompts.length) throw new GeoError("There are no active prompts to start a query set from.");
  const r = await createQuerySet(db, { label: label ?? "From the tracked prompts", items: prompts.map((p) => ({ query: p.prompt, intent: guessIntent(p.prompt), locale: "en", market: "global", targetPath: null })) }, by);
  return { ...r, items: prompts.length };
}

export async function listQuerySets(db: Db): Promise<QuerySetRow[]> {
  return rowsOf<QuerySetRow>(
    await db.execute(sql`
      select s.id, s.version, s.label, s.note, s.status, s.created_by, s.created_at::text, s.reviewed_by, s.reviewed_at::text, s.activated_at::text, s.retired_at::text, s.restored_from,
        (select count(*)::int from seo_ai_query_set_item i where i.set_id = s.id) as items
      from seo_ai_query_set s order by s.version desc`),
  );
}

export async function setItems(db: Db, setId: string): Promise<ItemRow[]> {
  return rowsOf<ItemRow>(await db.execute(sql`select id, set_id, position, query, intent, locale, market, target_path, prompt_id from seo_ai_query_set_item where set_id = ${setId} order by position, query`));
}

export async function activeQuerySet(db: Db): Promise<{ set: QuerySetRow; items: (ItemRow & { prompt_active: boolean })[] } | null> {
  const [set] = (await listQuerySets(db)).filter((s) => s.status === "active");
  if (!set) return null;
  const items = rowsOf<ItemRow & { prompt_active: boolean | null }>(
    await db.execute(sql`select i.id, i.set_id, i.position, i.query, i.intent, i.locale, i.market, i.target_path, i.prompt_id, p.active as prompt_active from seo_ai_query_set_item i left join seo_ai_prompts p on p.id = i.prompt_id where i.set_id = ${set.id} order by i.position, i.query`),
  );
  return { set, items: items.map((i) => ({ ...i, prompt_active: i.prompt_active !== false })) };
}

/**
 * The editorial review of a draft (or the restore of a retired version): it becomes the active version, the active one
 * is retired (kept, restorable), and each query gets its tracked prompt (created when missing) so the weekly job can
 * ask it. A budget approval belongs to one version, so a new active version needs its own approval before paid queries.
 */
export async function activateQuerySet(db: Db, id: string, by: string, now = new Date()): Promise<{ version: number; restored: boolean; retired: number | null }> {
  const [target] = rowsOf<{ id: string; version: number; status: string }>(await db.execute(sql`select id, version, status from seo_ai_query_set where id = ${id}`));
  if (!target) throw new GeoError("No such query set.", 404);
  if (target.status === "active") throw new GeoError("This version is already active.", 409);
  const restored = target.status === "retired";
  const [cur] = rowsOf<{ id: string; version: number }>(await db.execute(sql`select id, version from seo_ai_query_set where status = 'active'`));
  for (const it of await setItems(db, id)) {
    await db.execute(sql`insert into seo_ai_prompts (prompt, source, added_by) values (${it.query}, 'manual', ${by}) on conflict do nothing`);
    await db.execute(sql`update seo_ai_query_set_item set prompt_id = (select p.id from seo_ai_prompts p where lower(p.prompt) = lower(${it.query}) limit 1) where id = ${it.id}`);
  }
  if (cur) await db.execute(sql`update seo_ai_query_set set status = 'retired', retired_at = ${now} where id = ${cur.id}`);
  await db.execute(sql`
    update seo_ai_query_set set status = 'active', activated_at = ${now}, retired_at = null,
      reviewed_by = case when status = 'draft' then ${by} else reviewed_by end,
      reviewed_at = case when status = 'draft' then ${now}::timestamptz else reviewed_at end,
      restored_from = ${restored ? (cur?.version ?? null) : null}
    where id = ${id}`);
  return { version: target.version, restored, retired: cur?.version ?? null };
}

/** Only a draft (never reviewed) can be discarded; reviewed versions are history. */
export async function discardDraft(db: Db, id: string): Promise<boolean> {
  return rowsOf(await db.execute(sql`delete from seo_ai_query_set where id = ${id} and status = 'draft' returning id`)).length > 0;
}

// --- Budget approvals ---------------------------------------------------------------------------------------------

export type UnitCost = { usd: number | null; basis: "history" | "assumed" | "unknown"; historyAnswers: number };
export type ApprovalRow = { id: string; query_set_id: string; query_version: number; providers: AiProvider[]; unit_costs: Record<string, UnitCost & { answersPerRun: number }>; runs: number; estimate_usd: number; max_usd: number; spent_usd: number; valid_from: string; valid_until: string; status: string; note: string | null; requested_by: string | null; requested_at: string; decided_by: string | null; decided_at: string | null; decision_note: string | null };

/** The highest billed cost of one answer per assistant over the last 90 days (a cautious unit for the estimate). */
export async function unitCostsFromHistory(db: Db, now = new Date()): Promise<Record<AiProvider, UnitCost>> {
  const rows = rowsOf<{ provider: AiProvider; usd: number | null; n: number }>(
    await db.execute(sql`select provider, max(cost_usd)::float8 as usd, count(*)::int as n from seo_ai_answers where cost_usd > 0 and run_on > ${addDays(now.toISOString().slice(0, 10), -90)}::date group by provider`),
  );
  return Object.fromEntries(AI_PROVIDERS.map((p) => {
    const r = rows.find((x) => x.provider === p);
    return [p, r && r.usd ? { usd: Number(r.usd), basis: "history", historyAnswers: Number(r.n) } : { usd: null, basis: "unknown", historyAnswers: 0 }];
  })) as Record<AiProvider, UnitCost>;
}

export const budgetRequestSchema = z.object({
  querySetId: z.string().uuid(),
  providers: z.array(z.enum(AI_PROVIDERS)).min(1).max(AI_PROVIDERS.length),
  runs: z.coerce.number().int().min(1).max(52),
  validDays: z.coerce.number().int().min(1).max(92),
  maxUsd: z.coerce.number().positive().max(10_000),
  /** Cost per answer to assume for an assistant with no billed answer in the last 90 days (stated, never invented). */
  assumedUnitUsd: z.record(z.string(), z.coerce.number().positive().max(100)).default({}),
  note: z.string().trim().max(1000).nullish(),
});

export async function estimateBudget(db: Db, input: { querySetId: string; providers: AiProvider[]; runs: number; assumedUnitUsd?: Record<string, number> }, maxPrompts: number, now = new Date()) {
  const items = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from seo_ai_query_set_item where set_id = ${input.querySetId}`))[0]?.n ?? 0;
  const answersPerRun = Math.min(items, maxPrompts);
  const history = await unitCostsFromHistory(db, now);
  const unit: Record<string, UnitCost & { answersPerRun: number }> = {};
  const missing: AiProvider[] = [];
  for (const p of input.providers) {
    const h = history[p];
    const assumed = input.assumedUnitUsd?.[p];
    const u: UnitCost = h.basis === "history" ? h : assumed ? { usd: assumed, basis: "assumed", historyAnswers: 0 } : h;
    if (u.usd === null) missing.push(p);
    unit[p] = { ...u, answersPerRun };
  }
  const perRun = Object.values(unit).reduce((n, u) => n + (u.usd ?? 0) * u.answersPerRun, 0);
  return { answersPerRun, unit, missing, perRunUsd: round(perRun), totalUsd: missing.length ? null : round(perRun * input.runs) };
}
const round = (v: number) => Math.round(v * 1e5) / 1e5;

export async function requestBudget(db: Db, raw: z.input<typeof budgetRequestSchema>, by: string, maxPrompts: number, now = new Date()): Promise<{ id: string; estimateUsd: number }> {
  const b = budgetRequestSchema.parse(raw);
  const [set] = rowsOf<{ version: number; status: string }>(await db.execute(sql`select version, status from seo_ai_query_set where id = ${b.querySetId}`));
  if (!set) throw new GeoError("No such query set.", 404);
  if (set.status !== "active") throw new GeoError("Paid queries need the reviewed (active) query set version. Approve the draft first.", 409);
  const est = await estimateBudget(db, { ...b, assumedUnitUsd: b.assumedUnitUsd }, maxPrompts, now);
  if (est.totalUsd === null) throw new GeoError("No billed answer in the last 90 days to estimate from.", 400, est.missing.map((p) => `Enter an assumed cost per answer for ${p}.`));
  const until = new Date(now.getTime() + b.validDays * 86_400_000);
  const [row] = rowsOf<{ id: string }>(
    await db.execute(sql`
      insert into seo_ai_budget_approval (query_set_id, query_version, providers, unit_costs, runs, estimate_usd, max_usd, valid_from, valid_until, note, requested_by, requested_at)
      values (${b.querySetId}, ${set.version}, ${JSON.stringify(b.providers)}::jsonb, ${JSON.stringify(est.unit)}::jsonb, ${b.runs}, ${est.totalUsd}, ${b.maxUsd}, ${now}, ${until}, ${b.note ?? null}, ${by}, ${now})
      returning id`),
  );
  return { id: row!.id, estimateUsd: est.totalUsd };
}

export async function decideBudget(db: Db, id: string, decision: "approve" | "reject" | "revoke", by: string, note: string | null, now = new Date()): Promise<ApprovalRow> {
  const [a] = rowsOf<ApprovalRow & { set_status: string }>(await db.execute(sql`select a.*, a.valid_until::text, s.status as set_status from seo_ai_budget_approval a join seo_ai_query_set s on s.id = a.query_set_id where a.id = ${id}`));
  if (!a) throw new GeoError("No such budget request.", 404);
  if (decision === "revoke") {
    if (a.status !== "approved") throw new GeoError("Only an approved budget can be revoked.", 409);
  } else {
    if (a.status !== "pending") throw new GeoError(`This request is already ${a.status}.`, 409);
    if (decision === "approve" && a.set_status !== "active") throw new GeoError("Its query set version is no longer active; request a budget for the active version.", 409);
    if (decision === "approve" && new Date(a.valid_until) <= now) throw new GeoError("This request has expired; make a new one.", 409);
  }
  const status = decision === "approve" ? "approved" : decision === "reject" ? "rejected" : "revoked";
  await db.execute(sql`update seo_ai_budget_approval set status = ${status}, decided_by = ${by}, decided_at = ${now}, decision_note = ${note?.slice(0, 1000) ?? null} where id = ${id}`);
  return (await approvalById(db, id))!;
}

export async function approvalById(db: Db, id: string): Promise<ApprovalRow | null> {
  return rowsOf<ApprovalRow>(await db.execute(sql`select id, query_set_id, query_version, providers, unit_costs, runs, estimate_usd, max_usd, spent_usd, valid_from::text, valid_until::text, status, note, requested_by, requested_at::text, decided_by, decided_at::text, decision_note from seo_ai_budget_approval where id = ${id}`))[0] ?? null;
}

/** The approved budget a paid run of this version may spend from now (latest first), or null. */
export async function activeApproval(db: Db, setId: string, now = new Date()): Promise<ApprovalRow | null> {
  const [r] = rowsOf<{ id: string }>(
    await db.execute(sql`select id from seo_ai_budget_approval where query_set_id = ${setId} and status = 'approved' and valid_from <= ${now} and valid_until > ${now} and spent_usd < max_usd order by decided_at desc limit 1`),
  );
  return r ? approvalById(db, r.id) : null;
}

export async function addSpend(db: Db, approvalId: string, runId: string, usd: number) {
  if (!usd) return;
  await db.execute(sql`update seo_ai_budget_approval set spent_usd = spent_usd + ${usd} where id = ${approvalId}`);
  await db.execute(sql`update seo_ai_collection_run set spent_usd = spent_usd + ${usd} where id = ${runId}`);
}

// --- Observations -------------------------------------------------------------------------------------------------

export function brandConfig(seo: SeoSettings, geo: Pick<GeoSettings, "ambiguousNames">, env: Record<string, string | undefined> = process.env): BrandConfig {
  const origin = siteOrigin(env);
  return { host: origin.hostname, origin: origin.origin, names: [site.name, ...seo.aiVisibility.brandNames], ambiguous: geo.ambiguousNames };
}

export type ObservationContext = { set: { id: string; version: number } | null; item: { id: string; query: string; intent: string; locale: string; market: string } | null; promptId: string | null; runId: string | null };

/** One API answer's observation (the answer row is the source; a re-ask of the same day updates it). */
export async function recordApiObservation(db: Db, o: ObservationContext & { answerId: string; provider: AiProvider; model: string; day: string; query: string; c: Classification; sources: { url: string; domain: string }[]; text: string }) {
  const excerpt = o.text.slice(0, 600) || null;
  await db.execute(sql`
    insert into seo_ai_observation (observed_on, method, provider, model, query_set_id, query_version, item_id, prompt_id, query, intent, locale, market, run_id, answer_id, mention_type, canonical_cited_urls, cited_urls_raw, rejected_citations, sources, mention, unavailable_reason, answer_excerpt, review_state)
    values (${o.day}, 'api', ${o.provider}, ${o.model.slice(0, 120)}, ${o.set?.id ?? null}, ${o.set?.version ?? null}, ${o.item?.id ?? null}, ${o.promptId}, ${o.item?.query ?? o.query}, ${o.item?.intent ?? null}, ${o.item?.locale ?? null}, ${o.item?.market ?? null}, ${o.runId}, ${o.answerId},
      ${o.c.mentionType}, ${JSON.stringify(o.c.canonicalCitedUrls)}::jsonb, ${JSON.stringify(o.c.citedUrlsRaw)}::jsonb, ${JSON.stringify(o.c.rejected)}::jsonb, ${JSON.stringify(o.sources.slice(0, 50).map((s) => ({ url: s.url, domain: s.domain })))}::jsonb,
      ${JSON.stringify({ ...o.c.mention, noAnswer: o.c.noAnswer, unresolvedSiteSources: o.c.unresolvedSiteSources })}::jsonb, ${o.c.unavailableReason}, ${excerpt}, 'accepted')
    on conflict (answer_id) where answer_id is not null do update set mention_type = excluded.mention_type, model = excluded.model, canonical_cited_urls = excluded.canonical_cited_urls, cited_urls_raw = excluded.cited_urls_raw,
      rejected_citations = excluded.rejected_citations, sources = excluded.sources, mention = excluded.mention, unavailable_reason = excluded.unavailable_reason, answer_excerpt = excluded.answer_excerpt, run_id = excluded.run_id`);
}

export const manualSchema = z.object({
  itemId: z.string().uuid(),
  provider: z.enum(AI_PROVIDERS),
  model: z.string().trim().max(120).nullish(),
  observedOn: z.string().trim(),
  mentionType: z.enum(MENTION_TYPES),
  sources: z.array(z.string().trim().max(2000)).max(50).default([]),
  citedUrls: z.array(z.string().trim().max(2000)).max(20).default([]),
  answerExcerpt: z.string().trim().max(2000).nullish(),
  unavailableReason: z.string().trim().max(300).nullish(),
  evidence: z.string().trim().max(1000),
});

/** A reviewed manual observation path: stored as pending_review and counted only once someone accepts it. */
export async function addManualObservation(db: Db, raw: z.input<typeof manualSchema>, by: string, brand: BrandConfig, now = new Date()): Promise<{ id: string }> {
  const m = manualSchema.parse(raw);
  const [item] = rowsOf<ItemRow & { version: number }>(await db.execute(sql`select i.*, s.version from seo_ai_query_set_item i join seo_ai_query_set s on s.id = i.set_id where i.id = ${m.itemId}`));
  if (!item) throw new GeoError("No such query in a query set.", 404);
  const redirects = await loadRedirects(db);
  const check = checkManualObservation({ ...m, model: m.model ?? null }, brand, redirects, now.toISOString().slice(0, 10));
  if (!check.ok) throw new GeoError("The observation was not recorded.", 400, check.errors);
  const sources = m.sources.map((u) => ({ url: u, domain: (() => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } })() }));
  const [row] = rowsOf<{ id: string }>(
    await db.execute(sql`
      insert into seo_ai_observation (observed_on, method, provider, model, query_set_id, query_version, item_id, prompt_id, query, intent, locale, market, mention_type, canonical_cited_urls, cited_urls_raw, sources, mention, unavailable_reason, answer_excerpt, evidence, review_state, entered_by)
      values (${m.observedOn}, 'manual', ${m.provider}, ${m.model ?? null}, ${item.set_id}, ${item.version}, ${item.id}, ${item.prompt_id}, ${item.query}, ${item.intent}, ${item.locale}, ${item.market}, ${m.mentionType},
        ${JSON.stringify(check.canonicalCitedUrls)}::jsonb, ${JSON.stringify(m.citedUrls)}::jsonb, ${JSON.stringify(sources)}::jsonb, ${JSON.stringify(check.mention)}::jsonb, ${m.mentionType === "unavailable" ? m.unavailableReason! : null},
        ${m.answerExcerpt ?? null}, ${m.evidence}, 'pending_review', ${by})
      returning id`),
  );
  return { id: row!.id };
}

export async function reviewObservation(db: Db, id: string, decision: "accept" | "reject", by: string, note: string | null, now = new Date()) {
  const [r] = rowsOf<{ id: string }>(
    await db.execute(sql`update seo_ai_observation set review_state = ${decision === "accept" ? "accepted" : "rejected"}, reviewed_by = ${by}, reviewed_at = ${now}, review_note = ${note?.slice(0, 1000) ?? null} where id = ${id} and method = 'manual' and review_state = 'pending_review' returning id`),
  );
  if (!r) throw new GeoError("Only a manual observation waiting for review can be accepted or rejected.", 409);
}

export async function observationRows(db: Db, from: string, to: string): Promise<ObservationRow[]> {
  return rowsOf<{ observed_on: string; provider: string; mention_type: MentionType; method: "api" | "manual"; review_state: ObservationRow["reviewState"]; query_version: number | null; item_id: string | null; no_answer: boolean | null }>(
    await db.execute(sql`select observed_on::text, provider, mention_type, method, review_state, query_version, item_id, (mention->>'noAnswer')::boolean as no_answer from seo_ai_observation where observed_on between ${from} and ${to}`),
  ).map((r) => ({ observedOn: r.observed_on, provider: r.provider, mentionType: r.mention_type, method: r.method, reviewState: r.review_state, queryVersion: r.query_version, itemId: r.item_id, noAnswer: r.no_answer === true }));
}

export async function runRows(db: Db, from: string, to: string): Promise<RunRow[]> {
  return rowsOf<{ run_on: string; planned: number; collected: number; unavailable: number; status: string }>(await db.execute(sql`select run_on::text, planned, collected, unavailable, status from seo_ai_collection_run where run_on between ${from} and ${to}`)).map((r) => ({
    runOn: r.run_on,
    planned: Number(r.planned),
    collected: Number(r.collected),
    unavailable: Number(r.unavailable),
    status: r.status,
  }));
}

/** Visibility over the `days` days to `now` (optionally one query set version), recomputed from the observations. */
export async function visibilityReport(db: Db, opts: { days?: number; now?: Date; queryVersion?: number | null } = {}) {
  const to = (opts.now ?? new Date()).toISOString().slice(0, 10);
  const from = addDays(to, -((opts.days ?? 56) - 1));
  return computeVisibility(await observationRows(db, from, to), await runRows(db, from, to), { from, to, queryVersion: opts.queryVersion });
}

// --- Suggestions --------------------------------------------------------------------------------------------------

export type GeoRunResult = { paused: true } | { paused: false; created: number; refreshed: number; reviewed: number; evaluations: (GeoEvaluation | { itemId: string; query: string; targetPath: string | null; verdict: "no_target" | "not_verified" | "no_body"; detail?: string })[] };

/**
 * Suggestions for the active version's queries that name a target page: the page must be verified (published,
 * indexable, canonical, not redirected: Phase 42's eligibility check), the observations must show a gap and the page
 * the matching shortcoming (recommend.ts). Each goes to the review queue; a decided one is left as decided.
 */
export async function generateGeoRecommendations(db: Db, seo: SeoSettings, opts: { now?: Date; geo?: GeoSettings } = {}): Promise<GeoRunResult> {
  const geo = opts.geo ?? (await getGeoSettings(db));
  if (geo.recommendationsPaused) return { paused: true };
  const now = opts.now ?? new Date();
  const active = await activeQuerySet(db);
  const evaluations: Extract<GeoRunResult, { paused: false }>["evaluations"] = [];
  let created = 0;
  let refreshed = 0;
  let reviewed = 0;
  if (!active) return { paused: false, created, refreshed, reviewed, evaluations };
  const origin = siteOrigin();
  const snap = await loadSnapshot(db, { origin, listedPaths: new Set() });
  const to = now.toISOString().slice(0, 10);
  const from = addDays(to, -(geo.windowDays - 1));
  const [scan] = rowsOf<{ id: string; day: string }>(await db.execute(sql`select id, coalesce(finished_at, started_at)::date::text as day from seo_technical_scans where status = 'succeeded' order by started_at desc limit 1`));
  let made = 0;
  for (const it of active.items) {
    if (!it.target_path) {
      evaluations.push({ itemId: it.id, query: it.query, targetPath: null, verdict: "no_target" });
      continue;
    }
    const url = `${origin.origin}${it.target_path}`;
    const elig = checkEligibility([url], snap, now);
    if (!elig.eligible.length) {
      evaluations.push({ itemId: it.id, query: it.query, targetPath: it.target_path, verdict: "not_verified", detail: elig.excluded[0]?.detail });
      continue;
    }
    const [post] = rowsOf<{ id: string; title: string; body: string | null; updated_at: string | null }>(
      await db.execute(sql`select id, title, body, updated_at::text from post where lower('/' || collection || '/' || slug) = lower(${it.target_path}) and deleted_at is null limit 1`),
    );
    if (!post?.body) {
      evaluations.push({ itemId: it.id, query: it.query, targetPath: it.target_path, verdict: "no_body" });
      continue;
    }
    const obs = rowsOf<{ observed_on: string; provider: string; mention_type: MentionType; canonical_cited_urls: string[]; sources: { domain?: string }[] }>(
      await db.execute(sql`select observed_on::text, provider, mention_type, canonical_cited_urls, sources from seo_ai_observation where lower(query) = lower(${it.query}) and review_state = 'accepted' and observed_on between ${from} and ${to}`),
    );
    const observations: GeoObservation[] = obs.map((o) => ({ observedOn: o.observed_on, provider: o.provider, mentionType: o.mention_type, canonicalCitedUrls: o.canonical_cited_urls ?? [], sourceDomains: (o.sources ?? []).map((s) => String(s.domain ?? "")) }));
    const sdIssues: SdIssue[] = scan
      ? rowsOf<{ check_key: string; severity: string; message: string }>(await db.execute(sql`select check_key, severity, message from seo_technical_issues where scan_id = ${scan.id} and rtrim(url, '/') = ${url.replace(/\/+$/, "")}`)).map((i) => ({ check: i.check_key, severity: i.severity, message: i.message, scannedOn: scan.day }))
      : [];
    const r = geoCandidates({
      item: { id: it.id, query: it.query, intent: it.intent, locale: it.locale, market: it.market, targetPath: it.target_path },
      page: { path: it.target_path, url, articleId: post.id, title: post.title, body: post.body, updatedAt: post.updated_at },
      observations,
      sdIssues,
      window: { from, to },
      minSamples: geo.minSamples,
      siteHost: origin.hostname.replace(/^www\./, ""),
    });
    evaluations.push(r.evaluation);
    for (const c of r.candidates) {
      if (made >= geo.maxSuggestions) break;
      const s = await storeCandidate(db, c, seo, to);
      made++;
      if (s.status === "created") created++;
      else if (s.status === "refreshed") refreshed++;
      else reviewed++;
    }
  }
  return { paused: false, created, refreshed, reviewed, evaluations };
}

// --- Read side ----------------------------------------------------------------------------------------------------

export async function geoOverview(db: Db, opts: { now?: Date; maxPrompts?: number } = {}) {
  const now = opts.now ?? new Date();
  const settings = await getGeoSettings(db);
  const sets = await listQuerySets(db);
  const active = await activeQuerySet(db);
  const drafts = sets.filter((s) => s.status === "draft");
  const draftItems = Object.fromEntries(await Promise.all(drafts.map(async (d) => [d.id, await setItems(db, d.id)] as const)));
  const approvals = rowsOf<ApprovalRow>(
    await db.execute(sql`select id, query_set_id, query_version, providers, unit_costs, runs, estimate_usd, max_usd, spent_usd, valid_from::text, valid_until::text, status, note, requested_by, requested_at::text, decided_by, decided_at::text, decision_note from seo_ai_budget_approval order by requested_at desc limit 10`),
  );
  const runs = rowsOf<Record<string, unknown>>(await db.execute(sql`select id, query_version, run_on::text, providers, not_collected, planned, collected, unavailable, estimate_usd, spent_usd, status, note from seo_ai_collection_run order by started_at desc limit 10`));
  const pending = rowsOf<Record<string, unknown>>(
    await db.execute(sql`select id, observed_on::text, provider, model, query, mention_type, canonical_cited_urls, answer_excerpt, evidence, entered_by, unavailable_reason from seo_ai_observation where review_state = 'pending_review' order by created_at desc limit 50`),
  );
  const recent = rowsOf<Record<string, unknown>>(
    await db.execute(sql`select id, observed_on::text, method, provider, model, query, query_version, mention_type, canonical_cited_urls, rejected_citations, unavailable_reason from seo_ai_observation where review_state = 'accepted' order by observed_on desc, created_at desc limit 20`),
  );
  const [recs] = rowsOf<{ pending: number; decided: number }>(await db.execute(sql`select count(*) filter (where review_status = 'pending')::int as pending, count(*) filter (where review_status <> 'pending')::int as decided from seo_recommendations where category = 'ai_answer'`));
  const unit = await unitCostsFromHistory(db, now);
  return { settings, sets, active, draftItems, approvals, runs, pending, recent, recommendations: recs ?? { pending: 0, decided: 0 }, report: await visibilityReport(db, { days: settings.windowDays, now }), unitCosts: unit, maxPrompts: opts.maxPrompts ?? null };
}
