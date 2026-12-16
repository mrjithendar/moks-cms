import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { schema, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { migrateDb, migrationsDir } from "@/db/migrate";

/** Migration 0111 (D-378, KAN-169): the per-candidate discovery decisions. Applies twice, rolls back cleanly. */
const statements = (file: string) =>
  fs
    .readFileSync(file, "utf8")
    .split("--> statement-breakpoint")
    .map((x) => x.trim())
    .filter(Boolean);
const UP = path.resolve(migrationsDir(), "0111_discovery_decisions.sql");
const DOWN = path.resolve(migrationsDir(), "..", "rollback", "0111_discovery_decisions.down.sql");

describe("migration 0111", () => {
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

  it("adds the table, is idempotent on run and candidate, refuses an unknown decision, and rolls back cleanly", async () => {
    expect(await hasTable("seo_discovery_decisions")).toBe(true);
    await db.execute(sql`insert into seo_discovery_decisions (run_id, candidate_key, decision) values ('r', 'k', 'created') on conflict (run_id, candidate_key) do nothing`);
    await db.execute(sql`insert into seo_discovery_decisions (run_id, candidate_key, decision) values ('r', 'k', 'unusable') on conflict (run_id, candidate_key) do nothing`);
    expect(rowsOf(await db.execute(sql`select decision from seo_discovery_decisions`))).toEqual([{ decision: "created" }]);
    await expect(db.execute(sql`insert into seo_discovery_decisions (run_id, candidate_key, decision) values ('r', 'k2', 'rejected')`)).rejects.toThrow();
    await run(UP); // idempotent
    await run(DOWN);
    expect(await hasTable("seo_discovery_decisions")).toBe(false);
    expect(await hasTable("seo_topic_candidates")).toBe(true); // what existed before stays
    expect(rowsOf(await db.execute(sql`select 1 from schema_migrations where name = '0111_discovery_decisions.sql'`))).toHaveLength(0);
    await run(UP);
    expect(await hasTable("seo_discovery_decisions")).toBe(true);
  });
});
