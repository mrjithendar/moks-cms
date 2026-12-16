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
 * Migration 0101 (Phase 11, D-355): two new tables for claim-to-evidence (the claims of a check run, a person's
 * decision on a claim). Additive only: it applies twice without error and its rollback removes exactly what it added.
 */
const statements = (file: string) =>
  fs
    .readFileSync(file, "utf8")
    .split("--> statement-breakpoint")
    .map((x) => x.trim())
    .filter(Boolean);
const UP = path.resolve(migrationsDir(), "0101_quality_claims.sql");
const DOWN = path.resolve(migrationsDir(), "..", "rollback", "0101_quality_claims.down.sql");

describe("migration 0101", () => {
  let pg: PGlite;
  let db: Db;
  const run = async (file: string) => {
    for (const stmt of statements(file)) await db.execute(sql.raw(stmt));
  };
  const hasTable = async (name: string) => rowsOf(await db.execute(sql`select 1 from information_schema.tables where table_name = ${name}`)).length > 0;

  beforeEach(async () => {
    pg = new PGlite();
    db = drizzle(pg, { schema }) as unknown as Db;
    await migrateDb(db);
  }, 60_000);
  afterEach(async () => pg.close());

  it("adds the claim tables, refuses an unknown verdict, applies again without error, and rolls back cleanly", async () => {
    expect(await hasTable("seo_quality_claims")).toBe(true);
    expect(await hasTable("seo_quality_claim_reviews")).toBe(true);
    await expect(db.execute(sql`insert into seo_quality_claim_reviews (post_id, claim_key, decision, decided_by) values (gen_random_uuid(), 'k', 'maybe', 'x')`)).rejects.toThrow();
    await run(UP); // idempotent
    await run(DOWN);
    expect(await hasTable("seo_quality_claims")).toBe(false);
    expect(await hasTable("seo_quality_claim_reviews")).toBe(false);
    expect(rowsOf(await db.execute(sql`select 1 from schema_migrations where name like '0101_%'`))).toHaveLength(0);
    // Earlier tables are untouched.
    expect(await hasTable("seo_quality_runs")).toBe(true);
    await run(UP); // forward again after a rollback
    expect(await hasTable("seo_quality_claims")).toBe(true);
  });
});
