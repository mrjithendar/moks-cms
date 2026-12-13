import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { pruneNews } from "@/lib/news/retention";
import { freshDb } from "./db-helpers";

let db: Db;
beforeEach(async () => {
  db = await freshDb();
});

const count = async (table: string) => Number(rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from ${sql.raw(table)}`))[0]?.n);

async function seed() {
  const run = randomUUID();
  const source = randomUUID();
  const [used, labelled, unused] = [randomUUID(), randomUUID(), randomUUID()];
  await db.execute(sql`insert into news_runs (id, trigger) values (${run}, 'manual')`);
  await db.execute(sql`insert into news_sources (id, name, type, url) values (${source}, 'Feed', 'rss', 'https://example.com/feed')`);
  for (const c of [used, labelled, unused]) await db.execute(sql`insert into news_clusters (id, title) values (${c}, ${`cluster ${c}`})`);
  // An article was written from `used`; `labelled` has a training label; `unused` has neither.
  await db.execute(sql`insert into news_articles (run_id, cluster_id) values (${run}, ${used})`);
  const item = async (cluster: string, age: number) => {
    const id = randomUUID();
    await db.execute(sql`insert into news_items (id, source_id, url, url_hash, title, content_hash, cluster_id, fetched_at)
      values (${id}, ${source}, ${`https://example.com/${id}`}, ${id}, 'Item', ${id}, ${cluster}, now() - make_interval(days => ${age}))`);
    return id;
  };
  await item(used, 400);
  const lab = await item(labelled, 400);
  await db.execute(sql`insert into news_labels (item_id, topics, source) values (${lab}, '{ai}', 'human')`);
  await item(unused, 400);
  await item(unused, 10);
  for (const [cluster, age] of [[used, 400], [unused, 400], [labelled, 10]] as const) {
    await db.execute(sql`insert into news_candidates (run_id, cluster_id, score, model_version, decision, reason, created_at)
      values (${run}, ${cluster}, 0.5, 'v1', 'rejected', 'test', now() - make_interval(days => ${age}))`);
  }
  for (const age of [100, 10]) await db.execute(sql`insert into news_run_logs (run_id, message, at) values (${run}, 'step', now() - make_interval(days => ${age}))`);
}

describe("pruneNews (D-194)", () => {
  it("deletes logs and unused items and candidates past the news retention settings", async () => {
    await seed();
    const r = await pruneNews(db, { log_retention_days: 90, item_retention_days: 180 }, new Date());
    expect(r).toEqual({ logs: 1, items: 1, candidates: 1 });
    expect(await count("news_run_logs")).toBe(1);
    // Kept: the item whose cluster has an article, the labelled one, and the recent one.
    expect(await count("news_items")).toBe(3);
    expect(await count("news_candidates")).toBe(2);
  });

  it("keeps everything younger than the settings", async () => {
    await seed();
    expect(await pruneNews(db, { log_retention_days: 730, item_retention_days: 730 }, new Date())).toEqual({ logs: 0, items: 0, candidates: 0 });
  });
});
