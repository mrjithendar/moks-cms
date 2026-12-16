import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { schema, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { migrateDb, migrationsDir } from "@/db/migrate";

/**
 * Migration 0102 (D-351): keyword metrics keyed per market, a device on rank rows and the 90-day outcome window. It
 * applies twice without error, lets two markets and two devices coexist, and its rollback returns to the old keys,
 * keeping the configured market's metrics and the desktop ranks.
 */
const statements = (file: string) =>
  fs
    .readFileSync(file, "utf8")
    .split("--> statement-breakpoint")
    .map((x) => x.trim())
    .filter(Boolean);
const UP = path.resolve(migrationsDir(), "0102_seo_markets_outcomes.sql");
const DOWN = path.resolve(migrationsDir(), "..", "rollback", "0102_seo_markets_outcomes.down.sql");

describe("migration 0102", () => {
  let pg: PGlite;
  let db: Db;
  const run = async (file: string) => {
    for (const stmt of statements(file)) await db.execute(sql.raw(stmt));
  };
  const columns = async (table: string) =>
    rowsOf<{ column_name: string }>(await db.execute(sql`select column_name from information_schema.columns where table_name = ${table}`)).map((r) => r.column_name);
  const metric = (query: string, location: number, volume: number, at: string) =>
    db.execute(sql`insert into seo_keyword_metrics (query, location_code, language_code, search_volume, fetched_at) values (${query}, ${location}, 'en', ${volume}, ${at})`);
  const rank = (device: string, position: number) =>
    db.execute(sql`insert into seo_serp_ranks (query, checked_on, location_code, language_code, device, position) values ('k8s', '2026-12-01', 2356, 'en', ${device}, ${position})`);

  beforeEach(async () => {
    pg = new PGlite();
    db = drizzle(pg, { schema }) as unknown as Db;
    await migrateDb(db);
  }, 60_000);
  afterEach(async () => pg.close());

  it("keeps each market's metrics and each device's rank, applies again, and rolls back to the configured market", async () => {
    await run(UP); // idempotent
    await metric("k8s", 2840, 1000, "2026-12-01T00:00:00Z");
    await metric("k8s", 2356, 70, "2026-11-01T00:00:00Z");
    await rank("desktop", 3);
    await rank("mobile", 5);
    await expect(rank("mobile", 6)).rejects.toThrow(); // still one row per device a day
    await expect(rank("tablet", 6)).rejects.toThrow();
    expect(await columns("seo_topic_outcomes")).toContain("d90");

    // The saved market is India: rollback keeps its (older) metrics, not the newer US ones.
    await db.execute(sql`insert into setting (key, value) values ('seo', '{"dataforseo":{"locationCode":2356,"languageCode":"en"}}'::jsonb)`);
    await run(DOWN);
    expect(rowsOf(await db.execute(sql`select location_code, search_volume from seo_keyword_metrics`))).toEqual([{ location_code: 2356, search_volume: 70 }]);
    expect(rowsOf(await db.execute(sql`select position from seo_serp_ranks`))).toEqual([{ position: 3 }]);
    expect(await columns("seo_serp_ranks")).not.toContain("device");
    expect(await columns("seo_topic_outcomes")).not.toContain("d90");
    await expect(metric("k8s", 2840, 1, "2026-12-02T00:00:00Z")).rejects.toThrow(); // the old key: one row per query
    expect(rowsOf(await db.execute(sql`select 1 from schema_migrations where name like '0102_%'`))).toHaveLength(0);

    await run(UP); // forward again after a rollback
    await metric("k8s", 2840, 1000, "2026-12-02T00:00:00Z");
    expect(rowsOf(await db.execute(sql`select device from seo_serp_ranks`))).toEqual([{ device: "desktop" }]);
  });
});
