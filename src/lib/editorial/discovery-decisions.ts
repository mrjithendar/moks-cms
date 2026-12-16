import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { DECISIONS_PAGE_SIZE, DISCOVERY_DECISIONS, type DiscoveryDecision, type DiscoveryDecisionInput } from "./discovery-decisions-policy";

/**
 * KAN-169 (D-378): the per-candidate decisions of each discovery run (seo_discovery_decisions, migration 0111), kept
 * 30 days. Written by the discovery callbacks, idempotent on (run_id, candidate_key): a replayed callback adds nothing,
 * and the first decision recorded for a candidate stands. Read, a page at a time, by Calendar → Discovery.
 */

/** Records decisions for one run; returns how many were new (a replay returns 0). */
export async function recordDecisions(db: Db, runId: string, decisions: DiscoveryDecisionInput[]): Promise<number> {
  let added = 0;
  for (let i = 0; i < decisions.length; i += 200) {
    const batch = decisions.slice(i, i + 200);
    const values = sql.join(
      batch.map((d) => sql`(${runId}, ${d.candidateKey}, ${d.title.slice(0, 300)}, ${d.source.slice(0, 40)}, ${d.decision}, ${d.rule.slice(0, 120)}, ${d.target ?? null}, ${JSON.stringify(d.detail ?? {})}::jsonb)`),
      sql`, `,
    );
    const rows = rowsOf<{ n: number }>(
      await db.execute(sql`with i as (insert into seo_discovery_decisions (run_id, candidate_key, title, source, decision, rule, target, detail) values ${values}
        on conflict (run_id, candidate_key) do nothing returning 1) select count(*)::int as n from i`),
    );
    added += Number(rows[0]?.n ?? 0);
  }
  return added;
}

/** The decisions recorded for these candidates of a run (the first one recorded for each), by candidate key. */
export async function decisionsFor(db: Db, runId: string, keys: string[]): Promise<Map<string, { decision: DiscoveryDecision; rule: string; target: string | null }>> {
  const out = new Map<string, { decision: DiscoveryDecision; rule: string; target: string | null }>();
  if (!keys.length) return out;
  const list = sql.join(keys.map((k) => sql`${k}`), sql`, `);
  for (const r of rowsOf<{ candidate_key: string; decision: DiscoveryDecision; rule: string; target: string | null }>(
    await db.execute(sql`select candidate_key, decision, rule, target from seo_discovery_decisions where run_id = ${runId} and candidate_key in (${list})`),
  ))
    out.set(r.candidate_key, { decision: r.decision, rule: r.rule, target: r.target });
  return out;
}

/** How many decisions a run recorded, in all and per decision. */
export async function decisionCounts(runId: string, db?: Db): Promise<{ total: number; byDecision: Partial<Record<DiscoveryDecision, number>> }> {
  const d = db ?? (await getDb());
  const rows = rowsOf<{ decision: DiscoveryDecision; n: number }>(await d.execute(sql`select decision, count(*)::int as n from seo_discovery_decisions where run_id = ${runId} group by decision`));
  const byDecision: Partial<Record<DiscoveryDecision, number>> = {};
  let total = 0;
  for (const r of rows) {
    byDecision[r.decision] = Number(r.n);
    total += Number(r.n);
  }
  return { total, byDecision };
}

export type DecisionRow = { candidateKey: string; title: string; source: string; decision: DiscoveryDecision; rule: string; target: string | null; detail: Record<string, unknown>; createdAt: string };

/**
 * One page of a run's decisions, grouped by decision (in the vocabulary's order), then by title; optionally only one
 * decision. Server-side paging: `page` from 1, DECISIONS_PAGE_SIZE rows a page.
 */
export async function listDecisions(runId: string, opts: { decision?: DiscoveryDecision | null; page?: number; pageSize?: number } = {}, db?: Db): Promise<{ rows: DecisionRow[]; total: number; page: number; pages: number }> {
  const d = db ?? (await getDb());
  const size = Math.min(Math.max(opts.pageSize ?? DECISIONS_PAGE_SIZE, 1), 100);
  const where = opts.decision ? sql`run_id = ${runId} and decision = ${opts.decision}` : sql`run_id = ${runId}`;
  const total = Number(rowsOf<{ n: number }>(await d.execute(sql`select count(*)::int as n from seo_discovery_decisions where ${where}`))[0]?.n ?? 0);
  const pages = Math.max(1, Math.ceil(total / size));
  const page = Math.min(Math.max(Math.trunc(opts.page ?? 1) || 1, 1), pages);
  const order = sql.join(DISCOVERY_DECISIONS.map((x, i) => sql`when ${x} then ${i}`), sql` `);
  const rows = rowsOf<{ candidate_key: string; title: string; source: string; decision: DiscoveryDecision; rule: string; target: string | null; detail: Record<string, unknown> | null; created_at: string | Date }>(
    await d.execute(sql`select candidate_key, title, source, decision, rule, target, detail, created_at from seo_discovery_decisions where ${where}
      order by case decision ${order} end, lower(title), candidate_key limit ${size} offset ${(page - 1) * size}`),
  );
  return {
    rows: rows.map((r) => ({ candidateKey: r.candidate_key, title: r.title, source: r.source, decision: r.decision, rule: r.rule, target: r.target, detail: r.detail ?? {}, createdAt: new Date(r.created_at).toISOString() })),
    total,
    page,
    pages,
  };
}
