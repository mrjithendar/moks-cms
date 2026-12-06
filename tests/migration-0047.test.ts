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
 * Migration 0047 (D-112): the direct Gemini integration's settings are archived (never its key) and removed, and the
 * saved GEMINI_* limits move to MEDIA_*. Replayed over data in the shape a site had before it, then rolled back.
 */
const statements = (file: string) =>
  fs
    .readFileSync(path.resolve(migrationsDir(), file), "utf8")
    .split("--> statement-breakpoint")
    .map((x) => x.trim())
    .filter(Boolean);

const SEALED = { v: 1, iv: "aXY=", tag: "dGFn", data: "c2VjcmV0LWNpcGhlcnRleHQ=" };

describe("migration 0047", () => {
  let pg: PGlite;
  let db: Db;
  const run = async (file: string) => {
    for (const stmt of statements(file)) await db.execute(sql.raw(stmt));
  };
  const setting = async (key: string) => rowsOf<{ value: Record<string, unknown> }>(await db.execute(sql`select value from setting where key = ${key}`))[0]?.value;
  const archive = async () => rowsOf<{ source: string; item: Record<string, unknown> }>(await db.execute(sql`select source, item from llm_config_archive where source like 'setting:integrations%' or source like 'setting:runtime%' order by id`));

  beforeEach(async () => {
    pg = new PGlite();
    db = drizzle(pg, { schema }) as unknown as Db;
    await migrateDb(db);
    const put = (key: string, value: unknown) => db.execute(sql`insert into setting (key, value) values (${key}, ${JSON.stringify(value)}::jsonb) on conflict (key) do update set value = excluded.value`);
    await put("integrations", { social: { github: { enabled: true, clientId: "gh" } }, gemini: { enabled: true, apiKey: SEALED, model: "gemini-3.1-flash-image", imageSize: "2K" }, indexNow: { enabled: true, key: "k" } });
    await put("runtime", {
      values: { GEMINI_IMAGE_DAILY_LIMIT: "7", GEMINI_IMAGE_USER_CONCURRENCY: "2", GEMINI_IMAGE_USER_HOURLY_LIMIT: "3", MEDIA_IMAGE_USER_HOURLY_LIMIT: "9", GEMINI_VIDEO_MODEL: "veo-x", GEMINI_VIDEO_TIMEOUT_MS: "900000", CAL_LINK: "x" },
      secrets: { CAL_WEBHOOK_SECRET: SEALED },
    });
    await run("0047_media_generation_jobs.sql"); // replayed over the old shapes (idempotent)
  }, 60_000);

  afterEach(async () => {
    await pg.close();
  });

  it("removes the Gemini settings without keeping its key, and keeps everything else", async () => {
    expect(await setting("integrations")).toEqual({ social: { github: { enabled: true, clientId: "gh" } }, indexNow: { enabled: true, key: "k" } });
    const rows = await archive();
    expect(rows.find((r) => r.source === "setting:integrations.gemini")!.item).toEqual({ enabled: true, model: "gemini-3.1-flash-image", imageSize: "2K" });
    expect(JSON.stringify(rows)).not.toContain(SEALED.data);
    expect(rows.find((r) => r.source === "setting:runtime.values")!.item).toEqual({ GEMINI_VIDEO_MODEL: "veo-x" });
  });

  it("moves the saved limits to their new names, a value already under the new name winning", async () => {
    expect(await setting("runtime")).toEqual({
      values: { MEDIA_IMAGE_DAILY_LIMIT: "7", MEDIA_JOB_USER_CONCURRENCY: "2", MEDIA_IMAGE_USER_HOURLY_LIMIT: "9", MEDIA_VIDEO_TIMEOUT_MS: "900000", CAL_LINK: "x" },
      secrets: { CAL_WEBHOOK_SECRET: SEALED },
    });
  });

  it("can be rolled back: the job table goes, the media stays, the options return without a key", async () => {
    // Newest first: 0076's seo_draft_images (D-179) references media_generation_job.
    await run("../rollback/0076_editorial_research_drafting.down.sql");
    await run("0047_media_generation_jobs.down.sql".replace(/^/, "../rollback/"));
    expect(rowsOf(await db.execute(sql`select 1 from information_schema.tables where table_name = 'media_generation_job'`))).toEqual([]);
    expect(rowsOf(await db.execute(sql`select 1 from information_schema.columns where table_name = 'media' and column_name = 'tags'`))).toEqual([]);
    expect(((await setting("integrations")) as { gemini: unknown }).gemini).toMatchObject({ model: "gemini-3.1-flash-image", apiKey: null, enabled: false });
    expect(rowsOf(await db.execute(sql`select 1 from schema_migrations where name = '0047_media_generation_jobs.sql'`))).toEqual([]);
  });
});
