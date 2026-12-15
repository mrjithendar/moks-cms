import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { schema, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { changesAppearance, migrateDb, migrationsDir } from "@/db/migrate";
import { defaultConfig, normalizeConfig } from "@/lib/site-config/schema";
import { themeCss } from "@/lib/site-config/css";

/**
 * Migration 0098 (D-324): the published and draft appearance switch to the system fonts (nothing to download), as a
 * new revision; everything else is kept. Replayed over a site that had published Inter, then rolled back.
 */
const statements = (file: string) =>
  fs
    .readFileSync(file, "utf8")
    .split("--> statement-breakpoint")
    .map((x) => x.trim())
    .filter(Boolean);
const UP = path.resolve(migrationsDir(), "0098_system_fonts.sql");
const DOWN = path.resolve(migrationsDir(), "..", "rollback", "0098_system_fonts.down.sql");
const SYSTEM = { body: "system", heading: "system", code: "system-mono" };

type Row = { key: string; config: ReturnType<typeof defaultConfig>; version: number; base_version: number; updated_by: string | null };

describe("migration 0098", () => {
  let pg: PGlite;
  let db: Db;
  const run = async (file: string) => {
    for (const stmt of statements(file)) await db.execute(sql.raw(stmt));
  };
  const rows = async () => Object.fromEntries(rowsOf<Row>(await db.execute(sql`select key, config, version, base_version, updated_by from site_config`)).map((r) => [r.key, r]));
  const revisions = async () => rowsOf<{ version: number; reason: string; payload: { schemaVersion: number; config: Row["config"] } }>(await db.execute(sql`select version, reason, payload from revision where entity = 'site-config' order by version`));
  const put = (key: string, config: unknown, version: number, baseVersion: number) =>
    db.execute(sql`insert into site_config (key, config, schema_version, version, base_version, updated_by) values (${key}, ${JSON.stringify(config)}::jsonb, 1, ${version}, ${baseVersion}, null)`);

  const published = defaultConfig();
  published.general.siteName = "Jithendar.com";
  published.theme.headingWeight = 600;

  beforeEach(async () => {
    pg = new PGlite();
    db = drizzle(pg, { schema }) as unknown as Db;
    await migrateDb(db); // 0098 included: nothing to change on an empty site
    await put("published", published, 3, 3);
    await db.execute(sql`insert into revision (entity, entity_id, version, reason, payload) values ('site-config', 'site', 3, 'publish', ${JSON.stringify({ schemaVersion: 1, config: published })}::jsonb)`);
  }, 60_000);

  afterEach(async () => {
    await pg.close();
  });

  it("left a site without published settings alone", async () => {
    const fresh = new PGlite();
    const freshDb = drizzle(fresh, { schema }) as unknown as Db;
    await migrateDb(freshDb);
    expect(rowsOf(await freshDb.execute(sql`select key from site_config`))).toEqual([]);
    await fresh.close();
  });

  it("switches the published fonts to the system ones as a new revision, keeping everything else", async () => {
    const draft = structuredClone(published);
    draft.general.tagline = "Unpublished tagline";
    await put("draft", draft, 7, 3);
    await run(UP);
    const r = await rows();
    expect(r.published!.config.theme.fonts).toEqual(SYSTEM);
    expect(r.published!.version).toBe(4);
    expect(r.published!.base_version).toBe(4);
    expect(r.published!.config.general.siteName).toBe("Jithendar.com");
    expect(r.published!.config.theme.headingWeight).toBe(600);
    expect({ ...r.published!.config, theme: { ...r.published!.config.theme, fonts: published.theme.fonts } }).toEqual(published);
    // The draft keeps its own unpublished change and gets the fonts too, still based on what is live.
    expect(r.draft!.config.theme.fonts).toEqual(SYSTEM);
    expect(r.draft!.config.general.tagline).toBe("Unpublished tagline");
    expect(r.draft!.version).toBe(8);
    expect(r.draft!.base_version).toBe(4);
    const revs = await revisions();
    expect(revs.map((x) => x.version)).toEqual([3, 4]);
    expect(revs[1]!.reason).toContain("migration 0098");
    expect(revs[1]!.payload.config.theme.fonts).toEqual(SYSTEM);
    // What the site renders: no web font in the stacks.
    const { config, fallbacks } = normalizeConfig(r.published!.config);
    expect(fallbacks).toEqual([]);
    expect(themeCss(config)).not.toMatch(/--font-(sans|heading|mono):var\(/);
  });

  it("changes nothing when run again", async () => {
    await run(UP);
    await run(UP);
    expect((await rows()).published!.version).toBe(4);
    expect((await revisions()).length).toBe(2);
  });

  it("rolls back to the fonts from before, as another revision", async () => {
    await put("draft", published, 3, 3);
    await run(UP);
    await run(DOWN);
    const r = await rows();
    expect(r.published!.config.theme.fonts).toEqual(published.theme.fonts);
    expect(r.draft!.config.theme.fonts).toEqual(published.theme.fonts);
    expect(r.published!.version).toBe(5);
    expect((await revisions()).at(-1)!.reason).toContain("rollback of migration 0098");
    expect(rowsOf(await db.execute(sql`select 1 from schema_migrations where name = '0098_system_fonts.sql'`))).toEqual([]);
  });

  it("marks 0098 as a change of appearance (caches cleared on start)", () => {
    expect(changesAppearance(["0097_discovery_funnel.sql"])).toBe(false);
    expect(changesAppearance(["0097_discovery_funnel.sql", "0098_system_fonts.sql"])).toBe(true);
  });
});
