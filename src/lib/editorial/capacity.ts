import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { LLM_SPEND_ALERT_KEY, type LlmSpendState } from "../seo-agent/llm-spend-alert";
import { capacity, capacitySettingsOf, BUDGET_READING_MAX_AGE_MINUTES, COST_ESTIMATE_DAYS, MIN_ARTICLES_FOR_ESTIMATE, reserveUsd, type BudgetInput, type Capacity, type CapacityInputs } from "./capacity-policy";
import { runCostSql } from "./costs";
import type { EditorialSettings } from "./policy";
import type { RankingSettings } from "./ranking-policy";
import { zonedParts } from "./zoned";

/**
 * KAN-166 / D-387: what capacity-aware scheduling reads (the pure decision is capacity-policy.ts). Everything here is a
 * read: the LiteLLM budget comes from the last D-345 spend check (the `setting` row it keeps, refreshed every 15
 * minutes), so no network call is made while the schedule lock is held, and no budget is ever changed.
 */

/** The flows that research, write and illustrate a calendar item (lib/seo-agent/orchestrate.ts). */
export const DRAFTING_FLOWS = ["content_research_agent_flow", "draft_topic_flow", "add_images_to_draft_flow"] as const;
const DRAFTING = sql.raw(DRAFTING_FLOWS.map((f) => `'${f}'`).join(", "));

/** Pipeline states per bucket (pipeline.ts PIPELINE_STATES). */
export const DRAFT_BUCKETS = {
  research: ["article_research"],
  drafting: ["article_drafted", "images_generated"],
  review: ["ready_for_review", "content_validated", "validation_failed"],
} as const;
const list = (xs: readonly string[]) => sql.raw(xs.map((x) => `'${x}'`).join(", "));

/** The tightest budget with a maximum (least money left above its reserve), or null. */
export function tightestBudget(state: LlmSpendState | null | undefined, reservePercent: number): BudgetInput | null {
  const budgets = (state?.budgets ?? []).filter((b) => Number.isFinite(b.maxUsd) && b.maxUsd > 0 && Number.isFinite(b.spendUsd));
  let best: BudgetInput | null = null;
  for (const b of budgets) {
    const x: BudgetInput = { scope: b.scope, name: b.name, spendUsd: b.spendUsd, maxUsd: b.maxUsd };
    const left = (y: BudgetInput) => y.maxUsd - y.spendUsd - reserveUsd(y, reservePercent);
    if (!best || left(x) < left(best)) best = x;
  }
  return best;
}

/**
 * The average AI cost of one calendar article over the last COST_ESTIMATE_DAYS days (KAN-159's run cost, a run shared
 * by several items split between them), or null with fewer than MIN_ARTICLES_FOR_ESTIMATE articles.
 */
export async function averageArticleCostUsd(db: Db, now = new Date()): Promise<number | null> {
  const since = new Date(now.getTime() - COST_ESTIMATE_DAYS * 86_400_000).toISOString();
  const [r] = rowsOf<{ usd: number | null; n: number }>(
    await db.execute(sql`
      select coalesce(sum(x.cost / cardinality(x.calendar_ids)), 0)::float8 as usd, count(distinct c.id)::int as n
      from (select r.calendar_ids, ${runCostSql("r")} as cost from seo_flow_runs r
            where r.started_at >= ${since}::timestamptz and cardinality(r.calendar_ids) > 0 and r.flow_name in (${DRAFTING})) x
      cross join lateral unnest(x.calendar_ids) as c(id)`),
  );
  const n = Number(r?.n ?? 0);
  if (n < MIN_ARTICLES_FOR_ESTIMATE) return null;
  return Math.round((Number(r?.usd ?? 0) / n) * 10_000) / 10_000;
}

type Live = { queued: number; research: number; drafting: number; review: number; running: number; scheduled_by_run: number; spend: LlmSpendState | null };

/**
 * The in-flight work, the drafting runs, the run's scheduled count and the last budget reading, in one query. An item
 * "waiting to be written" is dated, has no post yet and its preparation time has come by `writeBy` (a local date: today
 * plus the preparation lead; null without a lead, when every one is written at once): a topic a commit just scheduled
 * counts at once, so two commits at the same moment see each other's work.
 */
async function liveInputs(db: Db, runId: string | null, writeBy: string | null): Promise<Live> {
  const [r] = rowsOf<Live>(
    await db.execute(sql`
      select
        count(*) filter (where c.pipeline_state in ('topic_selected', 'calendar_created') and c.post_id is null and c.target_date is not null and (${writeBy}::date is null or c.target_date <= ${writeBy}::date))::int as queued,
        count(*) filter (where c.pipeline_state in (${list(DRAFT_BUCKETS.research)}))::int as research,
        count(*) filter (where c.pipeline_state in (${list(DRAFT_BUCKETS.drafting)}))::int as drafting,
        count(*) filter (where c.pipeline_state in (${list(DRAFT_BUCKETS.review)}))::int as review,
        (select count(*)::int from seo_flow_runs f where f.status in ('queued', 'running', 'retrying') and f.flow_name in (${DRAFTING})) as running,
        (select count(*)::int from seo_editorial_calendar s where ${runId}::text is not null and s.fingerprint like 'topic:%' and s.brief -> 'topic' ->> 'runId' = ${runId}) as scheduled_by_run,
        (select value from setting where key = ${LLM_SPEND_ALERT_KEY}) as spend
      from seo_editorial_calendar c where c.status not in ('dropped', 'published')`),
  );
  const spend = r?.spend ? ((typeof r.spend === "string" ? JSON.parse(r.spend) : r.spend) as LlmSpendState) : null;
  return { queued: Number(r?.queued ?? 0), research: Number(r?.research ?? 0), drafting: Number(r?.drafting ?? 0), review: Number(r?.review ?? 0), running: Number(r?.running ?? 0), scheduled_by_run: Number(r?.scheduled_by_run ?? 0), spend };
}

/**
 * The local date up to which a dated item's writing has started (today plus the preparation lead), or null without a
 * lead: then every scheduled item is written straight away (D-197), whatever its date, so all of them count.
 */
export function writeByDate(editorial: Pick<EditorialSettings, "preparation">, now: Date, tz: string): string | null {
  const lead = editorial.preparation.leadHours;
  if (lead === null) return null;
  return zonedParts(new Date(now.getTime() + lead * 3_600_000), tz).date;
}

export type CapacityContext = {
  editorial: EditorialSettings;
  ranking: RankingSettings;
  /** The owner's cap for the run (perRunCap), "all" for all valid topics. */
  ownerCap: number | "all";
  /** The schedule run, so its earlier commits count against its cap; null outside a run (Calendar). */
  runId: string | null;
  costPerArticleUsd: number | null;
  /** Free slots in the window (freeSlotCount); null: not counted or no publishing limit. */
  freeSlots: number | null;
  tz: string;
  now: Date;
};

/** The run's capacity now (one query). Read only. */
export async function capacityNow(ctx: CapacityContext, db?: Db): Promise<Capacity> {
  db ??= await getDb();
  const settings = capacitySettingsOf(ctx.ranking);
  const live = await liveInputs(db, ctx.runId, writeByDate(ctx.editorial, ctx.now, ctx.tz));
  const checkedAt = live.spend?.checkedAt ?? null;
  const stale = checkedAt === null || ctx.now.getTime() - new Date(checkedAt).getTime() > BUDGET_READING_MAX_AGE_MINUTES * 60_000;
  const inputs: CapacityInputs = {
    ownerCap: ctx.ownerCap === "all" ? null : ctx.ownerCap,
    scheduledThisRun: live.scheduled_by_run,
    drafts: { queued: live.queued, research: live.research, drafting: live.drafting, review: live.review },
    maxOpenDrafts: settings.maxOpenDrafts,
    runningDrafts: live.running,
    maxRunningDrafts: settings.maxRunningDrafts,
    freeSlots: ctx.freeSlots,
    budget: tightestBudget(live.spend, settings.budgetReservePercent),
    budgetCheckedAt: checkedAt,
    budgetStale: checkedAt !== null && stale,
    budgetReservePercent: settings.budgetReservePercent,
    costPerArticleUsd: ctx.costPerArticleUsd,
  };
  // No reading at all is reported as "no budget read", not as a stale one.
  if (checkedAt === null) inputs.budget = null;
  return capacity(inputs);
}

