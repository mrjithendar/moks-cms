import { sql } from "drizzle-orm";
import type { Db } from "@/db";
import { rowsOf } from "@/db/rows";
import type { NewsSettings } from "./schema";

const DAY = 86_400_000;

/**
 * Content flow run logs and unused source items past the news settings' retention (Editorial → Editorial Settings → Discovery → Content Sources → Content sources → Fetching
 * "Keep unused source items", → Content flow run logs "Keep content flow run logs").
 *
 * news_dispatch_flow's daily housekeeping did this (agent `app/news/store.py` `prune`) until the flow was removed in
 * migration 0054; since then nothing pruned these tables (D-190 "Found, not changed" (a)). The daily SEO retention job
 * (lib/seo-intel/jobs.ts runRetention) now runs it. Same rules as the agent's prune: an item or candidate is kept
 * while an article was written from its cluster, and an item while it has a label (the classifier trains on labels).
 */
export async function pruneNews(db: Db, s: Pick<NewsSettings, "log_retention_days" | "item_retention_days">, now: Date) {
  const logsBefore = new Date(now.getTime() - s.log_retention_days * DAY).toISOString();
  const itemsBefore = new Date(now.getTime() - s.item_retention_days * DAY).toISOString();
  const n = async (q: ReturnType<typeof sql>) => Number(rowsOf<{ n: number }>(await db.execute(q))[0]?.n ?? 0);
  const logs = await n(sql`with d as (delete from news_run_logs where at < ${logsBefore}::timestamptz returning 1) select count(*)::int as n from d`);
  const items = await n(sql`with d as (delete from news_items i where fetched_at < ${itemsBefore}::timestamptz
      and not exists (select 1 from news_articles a where a.cluster_id = i.cluster_id)
      and not exists (select 1 from news_labels l where l.item_id = i.id) returning 1) select count(*)::int as n from d`);
  const candidates = await n(sql`with d as (delete from news_candidates k where created_at < ${itemsBefore}::timestamptz
      and not exists (select 1 from news_articles a where a.run_id = k.run_id and a.cluster_id = k.cluster_id) returning 1) select count(*)::int as n from d`);
  return { logs, items, candidates };
}
