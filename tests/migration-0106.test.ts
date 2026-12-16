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
 * Migration 0106 (D-358): rank rows record which results-page features link to the site. Existing rows read as
 * owning none, the migration applies twice without error, and its rollback drops only the new column.
 */
const statements = (file: string) =>
  fs
    .readFileSync(file, "utf8")
    .split("--> statement-breakpoint")
    .map((x) => x.trim())
    .filter(Boolean);
const UP = path.resolve(migrationsDir(), "0106_serp_owned_features.sql");
const DOWN = path.resolve(migrationsDir(), "..", "rollback", "0106_serp_owned_features.down.sql");

describe("migration 0106", () => {
  let pg: PGlite;
  let db: Db;
  const run = async (file: string) => {
    for (const stmt of statements(file)) await db.execute(sql.raw(stmt));
  };
  const columns = async () =>
    rowsOf<{ column_name: string }>(await db.execute(sql`select column_name from information_schema.columns where table_name = 'seo_serp_ranks'`)).map((r) => r.column_name);

  beforeEach(async () => {
    pg = new PGlite();
    db = drizzle(pg, { schema }) as unknown as Db;
    await migrateDb(db);
  }, 60_000);
  afterEach(async () => pg.close());

  it("defaults to no owned features, applies again, and rolls back keeping the rank rows", async () => {
    await db.execute(sql`insert into seo_serp_ranks (query, checked_on, location_code, language_code, device, position) values ('k8s', '2026-12-01', 2356, 'en', 'desktop', 3)`);
    await run(UP); // idempotent
    expect(rowsOf(await db.execute(sql`select owned_features from seo_serp_ranks`))).toEqual([{ owned_features: [] }]);

    await run(DOWN);
    expect(await columns()).not.toContain("owned_features");
    expect(rowsOf(await db.execute(sql`select position from seo_serp_ranks`))).toEqual([{ position: 3 }]);
    expect(rowsOf(await db.execute(sql`select 1 from schema_migrations where name = '0106_serp_owned_features.sql'`))).toHaveLength(0);

    await run(UP);
    expect(await columns()).toContain("owned_features");
  });
});
