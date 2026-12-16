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
 * Migration 0100 (D-347): the research brief's details column. It applies twice without error, keeps existing briefs
 * (they read {}), and its rollback removes exactly what it added.
 */
const statements = (file: string) =>
  fs
    .readFileSync(file, "utf8")
    .split("--> statement-breakpoint")
    .map((x) => x.trim())
    .filter(Boolean);
const UP = path.resolve(migrationsDir(), "0100_research_evidence.sql");
const DOWN = path.resolve(migrationsDir(), "..", "rollback", "0100_research_evidence.down.sql");

describe("migration 0100", () => {
  let pg: PGlite;
  let db: Db;
  const run = async (file: string) => {
    for (const stmt of statements(file)) await db.execute(sql.raw(stmt));
  };
  const columns = async () =>
    rowsOf<{ column_name: string }>(await db.execute(sql`select column_name from information_schema.columns where table_name = 'seo_editorial_research'`)).map((r) => r.column_name);

  beforeEach(async () => {
    pg = new PGlite();
    db = drizzle(pg, { schema }) as unknown as Db;
    await migrateDb(db);
  }, 60_000);
  afterEach(async () => pg.close());

  it("adds details with a {} default, applies again without error, and rolls back cleanly", async () => {
    expect(await columns()).toContain("details");
    await run(UP); // idempotent
    await run(DOWN);
    expect(await columns()).not.toContain("details");
    expect(await columns()).toContain("claims"); // the brief itself stays
    expect(rowsOf(await db.execute(sql`select 1 from schema_migrations where name like '0100_%'`))).toHaveLength(0);
    await run(UP); // forward again after a rollback
    const [d] = rowsOf<{ d: string }>(await db.execute(sql`select column_default as d from information_schema.columns where table_name = 'seo_editorial_research' and column_name = 'details'`));
    expect(d!.d).toContain("'{}'::jsonb");
  });
});
