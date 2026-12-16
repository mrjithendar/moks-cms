/**
 * KAN-163 (D-386): where content decisions are stored and read, and the Calendar's proposal actions on them. The rules
 * themselves are in decision.ts (pure). Nothing here unpublishes, redirects, rewrites or deletes anything: a proposal
 * is a pending suggestion in the review queue (update, expand, refresh, merge) or a note on the Calendar item (retire),
 * and merge and retire wait for an admin to confirm, which records the confirmation and changes nothing else.
 */
import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { log } from "../log";
import { recordContentDecision, recordContentDecisionProposal } from "../metrics";
import { decideArticle, isContentDecision, NEEDS_CONFIRMATION, type ContentDecision, type Decision, type DecisionInputs } from "./decision";
import type { OutcomeWindow } from "./feedback";
import type { MaintenanceStatus } from "./maintenance";

/** The columns a topic's decision is written to, inside the validation update (topic-flows.ts). */
export function topicDecisionColumns(d: Decision | null) {
  return d
    ? sql`content_decision = ${d.decision}, content_decision_reason = ${d.reason}, content_decision_inputs = ${JSON.stringify({ rule: d.rule, version: d.version, ...d.inputs })}::jsonb, content_decision_at = now(),`
    : sql``;
}

// --- Articles: decided by the daily content maintenance scan ----------------------------------------------------------

/** At most this many published Calendar items are decided per scan (newest first), the same bound the Results page uses. */
export const MAX_ARTICLE_DECISIONS = 500;

type ArticleRow = { calendar_id: string; post_id: string; collection: string | null; published_at: string | Date; d28: OutcomeWindow | null; d56: OutcomeWindow | null; d90: OutcomeWindow | null; content_decision: string | null; content_decision_reason: string | null };

/**
 * Decide every published Calendar article again from its measured windows, overlap with other articles and maintenance
 * status, and store what changed. Idempotent: an unchanged decision and reason is not written again. Returns counts.
 */
export async function refreshArticleDecisions(db: Db, now: Date): Promise<{ articles: number; changed: number; decisions: Partial<Record<ContentDecision, number>> }> {
  const rows = rowsOf<ArticleRow>(
    await db.execute(sql`
      select o.calendar_id::text, o.post_id::text, p.collection, o.published_at, o.d28, o.d56, o.d90, c.content_decision, c.content_decision_reason
      from seo_topic_outcomes o join seo_editorial_calendar c on c.id = o.calendar_id join post p on p.id = o.post_id and p.deleted_at is null
      where c.status <> 'dropped' and p.status = 'published'
      order by o.published_at desc limit ${MAX_ARTICLE_DECISIONS}`),
  );
  const out = { articles: rows.length, changed: 0, decisions: {} as Partial<Record<ContentDecision, number>> };
  if (!rows.length) return out;
  const postIds = rows.map((r) => r.post_id);
  const [{ maintenanceStatuses }, { articleOverlaps }] = await Promise.all([import("./maintenance"), import("./feedback")]);
  const [through] = rowsOf<{ gsc: string | null }>(await db.execute(sql`select max(date)::text as gsc from seo_gsc_daily_totals where search_type = 'web'`));
  const [maintenance, overlaps] = await Promise.all([maintenanceStatuses(postIds, db), articleOverlaps(postIds, through?.gsc ?? null, db)]);
  for (const r of rows) {
    const d = decideArticle(
      {
        collection: r.collection,
        publishedAt: new Date(String(r.published_at)).toISOString(),
        d28: r.d28,
        d56: r.d56,
        d90: r.d90,
        overlap: overlaps.get(r.post_id) ?? null,
        maintenance: (maintenance.get(r.post_id) as MaintenanceStatus | undefined) ?? null,
        // Backlinks are measured for the whole site, not per article (seo_referring_domains): unknown, so never retired.
        referringDomains: null,
      },
      now,
    );
    if (d) out.decisions[d.decision] = (out.decisions[d.decision] ?? 0) + 1;
    if ((d?.decision ?? null) === r.content_decision && (d?.reason ?? null) === r.content_decision_reason) continue;
    await db.execute(sql`
      update seo_editorial_calendar set content_decision = ${d?.decision ?? null}, content_decision_reason = ${d?.reason ?? null},
        content_decision_inputs = ${d ? JSON.stringify({ rule: d.rule, version: d.version, subject: "article", ...d.inputs }) : null}::jsonb,
        content_decision_at = ${now.toISOString()}::timestamptz, updated_at = now()
      where id = ${r.calendar_id}`);
    out.changed++;
    if (d) recordContentDecision("article", d.decision);
  }
  log.info("content decisions refreshed", { operation: "content_decisions", articles: out.articles, changed: out.changed, decisions: JSON.stringify(out.decisions) });
  return out;
}

// --- Reading ---------------------------------------------------------------------------------------------------------

export type ProposalState = "proposed" | "awaiting_confirmation" | "confirmed" | "dismissed";

export type DecisionProposal = {
  decision: ContentDecision;
  state: ProposalState;
  recommendationId: string | null;
  by: string;
  at: string;
  confirmedBy?: string | null;
  confirmedAt?: string | null;
  dismissedBy?: string | null;
  dismissedAt?: string | null;
};

export type StoredDecision = {
  decision: ContentDecision;
  reason: string;
  inputs: DecisionInputs;
  at: string | null;
  /** article: decided from the published article; topic: from the topic's validation. */
  subject: "article" | "topic";
  needsConfirmation: boolean;
  proposal: DecisionProposal | null;
  /** The article it concerns, when there is one (a proposal needs it). */
  postId: string | null;
};

type DecisionRow = { content_decision: string | null; content_decision_reason: string | null; content_decision_inputs: Record<string, unknown> | null; content_decision_at: string | Date | null; content_decision_proposal: DecisionProposal | null; post_id: string | null };

const asInputs = (v: Record<string, unknown> | null): DecisionInputs => {
  const out: DecisionInputs = {};
  for (const [k, x] of Object.entries(v ?? {})) if (x === null || ["string", "number", "boolean"].includes(typeof x)) out[k] = x as string | number | boolean | null;
  return out;
};
const iso = (v: string | Date | null) => (v ? new Date(String(v)).toISOString() : null);

/** A Calendar item's decision: its own (an article's), else the decision of the topic it came from. */
export async function loadDecision(ref: { calendarId?: string | null; topicId?: string | null }, db?: Db): Promise<StoredDecision | null> {
  db ??= await getDb();
  if (ref.calendarId) {
    const [c] = rowsOf<DecisionRow>(
      await db.execute(sql`select content_decision, content_decision_reason, content_decision_inputs, content_decision_at, content_decision_proposal, post_id::text from seo_editorial_calendar where id = ${ref.calendarId}`),
    );
    if (c && isContentDecision(c.content_decision)) return stored(c, "article");
    const [t] = rowsOf<DecisionRow>(
      await db.execute(sql`select content_decision, content_decision_reason, content_decision_inputs, content_decision_at, null::jsonb as content_decision_proposal, null::text as post_id
        from seo_topic_candidates where calendar_id = ${ref.calendarId} and content_decision is not null order by content_decision_at desc nulls last limit 1`),
    );
    if (t && isContentDecision(t.content_decision)) return stored(t, "topic");
    return null;
  }
  if (ref.topicId) {
    const [t] = rowsOf<DecisionRow>(
      await db.execute(sql`select content_decision, content_decision_reason, content_decision_inputs, content_decision_at, null::jsonb as content_decision_proposal, null::text as post_id from seo_topic_candidates where id = ${ref.topicId}`),
    );
    if (t && isContentDecision(t.content_decision)) return stored(t, "topic");
  }
  return null;
}

function stored(r: DecisionRow, subject: "article" | "topic"): StoredDecision {
  const decision = r.content_decision as ContentDecision;
  return { decision, reason: r.content_decision_reason ?? "", inputs: asInputs(r.content_decision_inputs), at: iso(r.content_decision_at), subject, needsConfirmation: NEEDS_CONFIRMATION.has(decision), proposal: r.content_decision_proposal ?? null, postId: r.post_id };
}

/** The decisions of many Calendar items at once (MCP list_calendar): the item's own, else its topic's. */
export async function decisionsFor(calendarIds: string[], db?: Db): Promise<Map<string, { decision: ContentDecision; reason: string; proposal: ProposalState | null }>> {
  const out = new Map<string, { decision: ContentDecision; reason: string; proposal: ProposalState | null }>();
  if (!calendarIds.length) return out;
  db ??= await getDb();
  const ids = sql.join(calendarIds.map((id) => sql`${id}::uuid`), sql`, `);
  const rows = rowsOf<{ id: string; decision: string | null; reason: string | null; proposal: DecisionProposal | null }>(
    await db.execute(sql`
      select c.id::text, coalesce(c.content_decision, t.content_decision) as decision, case when c.content_decision is not null then c.content_decision_reason else t.content_decision_reason end as reason, c.content_decision_proposal as proposal
      from seo_editorial_calendar c
      left join lateral (select content_decision, content_decision_reason from seo_topic_candidates where calendar_id = c.id and content_decision is not null order by content_decision_at desc nulls last limit 1) t on true
      where c.id in (${ids})`),
  );
  for (const r of rows) if (isContentDecision(r.decision)) out.set(r.id, { decision: r.decision, reason: r.reason ?? "", proposal: r.proposal?.state ?? null });
  return out;
}

// --- The Calendar's actions -------------------------------------------------------------------------------------------

export class DecisionActionError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Which review-queue suggestion a proposal becomes (existing categories; retire has none, it is a note on the item). */
const PROPOSAL_CATEGORY: Record<Exclude<ContentDecision, "create" | "retire">, { category: "content_update" | "striking_distance" | "content_decay" | "cannibalization"; place: string }> = {
  update: { category: "content_update", place: "Content audit" },
  expand: { category: "striking_distance", place: "Content audit" },
  refresh: { category: "content_decay", place: "Content audit" },
  merge: { category: "cannibalization", place: "Technical SEO" },
};

type ItemRow = { id: string; title: string; post_id: string | null; path: string | null; content_decision: string | null; content_decision_reason: string | null; content_decision_proposal: DecisionProposal | null };

async function lockItem(db: Db, calendarId: string): Promise<ItemRow> {
  const [item] = rowsOf<ItemRow>(
    await db.execute(sql`
      select c.id::text, c.title, c.post_id::text, case when p.id is not null then '/' || p.collection || '/' || p.slug end as path, c.content_decision, c.content_decision_reason, c.content_decision_proposal
      from seo_editorial_calendar c left join post p on p.id = c.post_id and p.deleted_at is null and p.status = 'published'
      where c.id = ${calendarId} and c.status <> 'dropped' for update of c`),
  );
  if (!item) throw new DecisionActionError("Calendar item not found.", 404);
  return item;
}

/**
 * Turn the item's stored article decision into a proposal. update, expand and refresh become a pending suggestion in
 * Content audit and merge one in Technical SEO (the review queue a person already works through); retire is only a
 * note on the item. Merge and retire then wait for an admin to confirm. Idempotent: an open proposal for the same
 * decision is returned as it is.
 */
export async function proposeDecision(calendarId: string, by: string, now = new Date(), db?: Db): Promise<DecisionProposal> {
  db ??= await getDb();
  // Read before the transaction: the settings come from the app's own connection, not the transaction's.
  const [{ getSeoSettings }, { storeCandidate }, { fingerprint }] = await Promise.all([import("../seo-intel/settings"), import("../seo-intel/recommendations"), import("../seo-intel/rules")]);
  const settings = await getSeoSettings();
  return db.transaction(async (tx) => {
    const t = tx as unknown as Db;
    const item = await lockItem(t, calendarId);
    const decision = item.content_decision;
    if (!isContentDecision(decision) || decision === "create") throw new DecisionActionError("This item has no decision about a published article to propose.", 409);
    if (!item.post_id || !item.path) throw new DecisionActionError("The article is not published, so there is nothing to propose for it.", 409);
    const open = item.content_decision_proposal;
    if (open && open.decision === decision && (open.state === "proposed" || open.state === "awaiting_confirmation")) return open;
    let recommendationId: string | null = null;
    if (decision !== "retire") {
      const target = PROPOSAL_CATEGORY[decision];
      const site = (process.env.SITE_URL ?? "").replace(/\/+$/, "");
      const rec = await storeCandidate(
        t,
        {
          fingerprint: fingerprint(target.category, "content_decision", item.post_id),
          category: target.category,
          ruleKey: `${target.category}.content_decision`,
          articleId: item.post_id,
          url: site ? `${site}${item.path}` : item.path,
          query: null,
          problem: `Content decision for “${item.title}”: ${decision}. ${item.content_decision_reason ?? ""}`.trim().slice(0, 1000),
          proposedAction:
            decision === "merge"
              ? "Decide whether to combine the two articles. If you do, keep the stronger one, move what is missing into it and redirect the other by hand (308). Nothing is merged or redirected automatically."
              : decision === "expand"
                ? "Make the article deeper where searchers need more: the sections close to what ranks above it."
                : decision === "refresh"
                  ? "Bring the article up to date: check versions, commands and facts, and update what changed."
                  : "Update the parts the reason names; keep the article's scope and URL.",
          evidence: [{ metric: "content_decision", period: "current", value: null, valueText: decision, source: "rule", detail: { calendarId, version: "decision-v1" } }],
          inputs: { searchOpportunity: 0.5, rankingOpportunity: 0.5, relevance: 1, effort: decision === "merge" ? 0.7 : 0.4 },
          confidence: "medium",
          expectedImpact: "Not a forecast: a proposal from the content decision rules, for a person to review.",
        },
        settings,
        now.toISOString().slice(0, 10),
      );
      recommendationId = rec.id;
    }
    const proposal: DecisionProposal = { decision, state: NEEDS_CONFIRMATION.has(decision) ? "awaiting_confirmation" : "proposed", recommendationId, by, at: now.toISOString() };
    await t.execute(sql`update seo_editorial_calendar set content_decision_proposal = ${JSON.stringify(proposal)}::jsonb, updated_at = now() where id = ${calendarId}`);
    recordContentDecisionProposal(decision, "propose");
    return proposal;
  });
}

/**
 * An admin confirms a merge or retire proposal. Only the confirmation is recorded: the article stays published at its
 * URL, and the merge or retirement is done by hand in Content (a person's own edit, redirect or unpublish).
 */
export async function confirmDecision(calendarId: string, by: string, now = new Date(), db?: Db): Promise<DecisionProposal> {
  db ??= await getDb();
  return db.transaction(async (tx) => {
    const t = tx as unknown as Db;
    const item = await lockItem(t, calendarId);
    const p = item.content_decision_proposal;
    if (!p || p.state !== "awaiting_confirmation") throw new DecisionActionError("There is no merge or retire proposal waiting for confirmation.", 409);
    if (p.decision !== item.content_decision) throw new DecisionActionError("The decision changed since it was proposed; propose it again.", 409);
    const next: DecisionProposal = { ...p, state: "confirmed", confirmedBy: by, confirmedAt: now.toISOString() };
    await t.execute(sql`update seo_editorial_calendar set content_decision_proposal = ${JSON.stringify(next)}::jsonb, updated_at = now() where id = ${calendarId}`);
    recordContentDecisionProposal(p.decision, "confirm");
    return next;
  });
}

/** Dismiss an open proposal. Its review-queue suggestion, if any, stays for the review queue to reject. */
export async function dismissProposal(calendarId: string, by: string, now = new Date(), db?: Db): Promise<DecisionProposal> {
  db ??= await getDb();
  return db.transaction(async (tx) => {
    const t = tx as unknown as Db;
    const item = await lockItem(t, calendarId);
    const p = item.content_decision_proposal;
    if (!p || (p.state !== "proposed" && p.state !== "awaiting_confirmation")) throw new DecisionActionError("There is no open proposal to dismiss.", 409);
    const next: DecisionProposal = { ...p, state: "dismissed", dismissedBy: by, dismissedAt: now.toISOString() };
    await t.execute(sql`update seo_editorial_calendar set content_decision_proposal = ${JSON.stringify(next)}::jsonb, updated_at = now() where id = ${calendarId}`);
    recordContentDecisionProposal(p.decision, "dismiss");
    return next;
  });
}
