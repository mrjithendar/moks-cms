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
 * Migration 0099 (D-340): additive columns and the DataForSEO budget holds table. It applies twice without error,
 * marks earlier published attempts' after-publish work as done, and its rollback removes exactly what it added.
 */
const statements = (file: string) =>
  fs
    .readFileSync(file, "utf8")
    .split("--> statement-breakpoint")
    .map((x) => x.trim())
    .filter(Boolean);
const UP = path.resolve(migrationsDir(), "0099_workflow_reliability.sql");
const DOWN = path.resolve(migrationsDir(), "..", "rollback", "0099_workflow_reliability.down.sql");

describe("migration 0099", () => {
  let pg: PGlite;
  let db: Db;
  const run = async (file: string) => {
    for (const stmt of statements(file)) await db.execute(sql.raw(stmt));
  };
  const columns = async (table: string) =>
    rowsOf<{ column_name: string }>(await db.execute(sql`select column_name from information_schema.columns where table_name = ${table}`)).map((r) => r.column_name);
  const hasTable = async (name: string) => rowsOf(await db.execute(sql`select 1 from information_schema.tables where table_name = ${name}`)).length > 0;

  beforeEach(async () => {
    pg = new PGlite();
    db = drizzle(pg, { schema }) as unknown as Db;
    await migrateDb(db);
  }, 60_000);
  afterEach(async () => pg.close());

  it("adds the columns and table, applies again without error, and rolls back cleanly", async () => {
    expect(await columns("seo_publications")).toEqual(expect.arrayContaining(["after_publish_at", "after_publish_error", "after_publish_attempts"]));
    expect(await columns("seo_topic_candidates")).toEqual(expect.arrayContaining(["schedule_failures", "schedule_retry_at", "schedule_error"]));
    expect(await hasTable("dataforseo_budget_holds")).toBe(true);
    await run(UP); // idempotent
    await run(DOWN);
    expect(await columns("seo_publications")).not.toContain("after_publish_at");
    expect(await columns("seo_topic_candidates")).not.toContain("schedule_failures");
    expect(await hasTable("dataforseo_budget_holds")).toBe(false);
    expect(rowsOf(await db.execute(sql`select 1 from schema_migrations where name like '0099_%'`))).toHaveLength(0);
    await run(UP); // forward again after a rollback
    expect(await hasTable("dataforseo_budget_holds")).toBe(true);
  });
});
