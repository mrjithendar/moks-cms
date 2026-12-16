import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { schema, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { migrateDb, migrationsDir } from "@/db/migrate";

/** Migration 0120 (D-408, KAN-195): signed Lab evidence v3. Applies twice, keeps one accepted row per Job attempt, rolls back cleanly. */
const statements = (file: string) =>
  fs
    .readFileSync(file, "utf8")
    .split("--> statement-breakpoint")
    .map((x) => x.trim())
    .filter(Boolean);
const UP = path.resolve(migrationsDir(), "0120_lab_signed_evidence.sql");
const DOWN = path.resolve(migrationsDir(), "..", "rollback", "0120_lab_signed_evidence.down.sql");

describe("migration 0120", () => {
  let pg: PGlite;
  let db: Db;
  const run = async (file: string) => {
    for (const stmt of statements(file)) await db.execute(sql.raw(stmt));
  };
  const hasTable = async (name: string) => rowsOf(await db.execute(sql`select 1 from information_schema.tables where table_name = ${name}`)).length > 0;
  const insert = (status: string, sig: string | null, uid = "uid-1") =>
    db.execute(sql`insert into lab_signed_evidence (job_uid, attempt, target, mode, kind, status, envelope, envelope_sha256, cms_sig, countersigned_at)
      values (${uid}, 1, 'linux-lab', 'sandbox', 'container', ${status}, '{}'::jsonb, 'x', ${sig}, ${sig ? new Date().toISOString() : null})`);

  beforeEach(async () => {
    pg = new PGlite();
    db = drizzle(pg, { schema }) as unknown as Db;
    await migrateDb(db);
  }, 60_000);
  afterEach(async () => pg.close());

  it("adds the table, allows one accepted row per Job attempt and any number of rejections, and rolls back cleanly", async () => {
    expect(await hasTable("lab_signed_evidence")).toBe(true);
    await insert("accepted", "a".repeat(64));
    await expect(insert("accepted", "b".repeat(64))).rejects.toThrow(); // a replay
    await insert("rejected", null);
    await insert("rejected", null);
    await expect(insert("accepted", null, "uid-2")).rejects.toThrow(); // accepted needs a countersignature
    await expect(insert("pending", null, "uid-3")).rejects.toThrow();
    await run(UP); // idempotent
    expect(rowsOf(await db.execute(sql`select count(*)::int as n from lab_signed_evidence`))).toEqual([{ n: 3 }]);
    await run(DOWN);
    expect(await hasTable("lab_signed_evidence")).toBe(false);
    expect(await hasTable("seo_drafts")).toBe(true); // what existed before stays
    expect(rowsOf(await db.execute(sql`select 1 from schema_migrations where name = '0120_lab_signed_evidence.sql'`))).toHaveLength(0);
    await run(UP);
    expect(await hasTable("lab_signed_evidence")).toBe(true);
  });
});
