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
 * Migration 0103 (D-353): the content maintenance tables. It applies twice without error
 * and its rollback removes exactly what it added.
 */
const statements = (file: string) =>
  fs
    .readFileSync(file, "utf8")
    .split("--> statement-breakpoint")
    .map((x) => x.trim())
    .filter(Boolean);
const UP = path.resolve(migrationsDir(), "0103_content_maintenance.sql");
const DOWN = path.resolve(migrationsDir(), "..", "rollback", "0103_content_maintenance.down.sql");

describe("migration 0103", () => {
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

  it("adds the tables, applies again without error, and rolls back cleanly", async () => {
    for (const t of ["seo_content_dependencies", "seo_post_maintenance", "seo_post_maintenance_events"]) expect(await hasTable(t)).toBe(true);
    expect(await columns("seo_post_maintenance")).toEqual(expect.arrayContaining(["status", "signals", "tested_versions", "correction", "applied_fixes", "dismissed"]));
    await run(UP); // idempotent
    await run(DOWN);
    for (const t of ["seo_content_dependencies", "seo_post_maintenance", "seo_post_maintenance_events"]) expect(await hasTable(t)).toBe(false);
    expect(await hasTable("seo_post_reverify")).toBe(true); // what existed before stays
    expect(rowsOf(await db.execute(sql`select 1 from schema_migrations where name = '0103_content_maintenance.sql'`))).toHaveLength(0);
    await run(UP); // forward again after a rollback
    expect(await hasTable("seo_post_maintenance")).toBe(true);
  });
});
