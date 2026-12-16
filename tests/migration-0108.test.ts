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
 * Migration 0108 (D-366): drafts from the site's repository with no calendar item get a parked Git item. Only drafts
 * and posts in review whose file is in the content ledger and that belong to no live calendar item; running it again
 * adds nothing; its rollback deletes the items still parked and leaves the posts and any prepared item.
 */
const statements = (file: string) =>
  fs
    .readFileSync(file, "utf8")
    .split("--> statement-breakpoint")
    .map((x) => x.trim())
    .filter(Boolean);
const UP = path.resolve(migrationsDir(), "0108_git_drafts_in_calendar.sql");
const DOWN = path.resolve(migrationsDir(), "..", "rollback", "0108_git_drafts_in_calendar.down.sql");

describe("migration 0108", () => {
  let pg: PGlite;
  let db: Db;
  const run = async (file: string) => {
    for (const stmt of statements(file)) await db.execute(sql.raw(stmt));
  };
  const items = async () =>
    rowsOf<{ fingerprint: string; status: string; pipeline_state: string; source: string; parked: string; rights: string; post_slug: string; owner_id: string | null }>(
      await db.execute(sql`
        select c.fingerprint, c.status, c.pipeline_state, c.brief ->> 'source' as source, c.brief ->> 'git_parked' as parked,
          c.brief ->> 'git_publish_rights' as rights, p.slug as post_slug, c.owner_id
        from seo_editorial_calendar c left join post p on p.id = c.post_id order by c.fingerprint`),
    );

  beforeEach(async () => {
    pg = new PGlite();
    db = drizzle(pg, { schema }) as unknown as Db;
    await migrateDb(db);
  }, 60_000);
  afterEach(async () => pg.close());

  it("parks every repository draft without a calendar item, once, and rolls back what is still parked", async () => {
    await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
    const post = (slug: string, status: string, extra: Record<string, unknown> = {}) => ({ collection: "blog", slug, title: `Title ${slug}`, description: "d", category: "kubernetes", contentType: "mdx", authorId: "admin", status, ...extra });
    const rows = await db
      .insert(schema.post)
      .values([
        post("git-draft", "draft"),
        post("git-review", "review"),
        post("git-published", "published", { publishedAt: new Date("2026-12-01T00:00:00Z") }),
        post("git-trashed", "draft", { deletedAt: new Date() }),
        post("crew-draft", "draft"),
        post("admin-draft", "draft"),
      ] as never)
      .returning({ id: schema.post.id, slug: schema.post.slug });
    const id = (slug: string) => rows.find((r) => r.slug === slug)!.id;
    for (const slug of ["git-draft", "git-review", "git-published", "git-trashed", "crew-draft"]) await db.insert(schema.bundledImport).values({ collection: "blog", slug });
    // A crew draft exported to the repository keeps its own item.
    await db.execute(sql`insert into seo_editorial_calendar (fingerprint, title, status, kind, priority_band, brief, post_id) values ('crew:1', 'Crew', 'in_review', 'editorial_idea', 'low', '{"source":"discovery"}'::jsonb, ${id("crew-draft")})`);

    await run(UP);
    await run(UP); // idempotent
    expect(await items()).toEqual([
      { fingerprint: "crew:1", status: "in_review", pipeline_state: "calendar_created", source: "discovery", parked: null, rights: null, post_slug: "crew-draft", owner_id: null },
      { fingerprint: "git:blog/git-draft", status: "in_review", pipeline_state: "calendar_created", source: "git", parked: "migration_0108", rights: "false", post_slug: "git-draft", owner_id: "admin" },
      { fingerprint: "git:blog/git-review", status: "in_review", pipeline_state: "calendar_created", source: "git", parked: "migration_0108", rights: "false", post_slug: "git-review", owner_id: "admin" },
    ]);
    // The audit trail: one event per item, saying where it came from.
    const events = rowsOf<{ state: string; actor: string; evidence: string }>(
      await db.execute(sql`select e.state, e.actor, e.detail ->> 'evidence' as evidence from seo_calendar_events e join seo_editorial_calendar c on c.id = e.calendar_id where c.brief ->> 'git_parked' = 'migration_0108'`),
    );
    expect(events).toEqual([
      { state: "calendar_created", actor: "git", evidence: "bundled_import" },
      { state: "calendar_created", actor: "git", evidence: "bundled_import" },
    ]);

    // An item prepared since (it has a git_import draft row) survives the rollback; the posts are never touched.
    const [prepared] = rowsOf<{ id: string }>(await db.execute(sql`select id from seo_editorial_calendar where fingerprint = 'git:blog/git-review'`));
    await db.execute(sql`insert into seo_drafts (article_id, collection, kind, trigger, status, base_version, base_snapshot, calendar_id) values (${id("git-review")}, 'blog', 'git_import', 'git', 'superseded', 1, '{}'::jsonb, ${prepared!.id})`);
    await db.execute(sql`update seo_editorial_calendar set pipeline_state = 'article_drafted' where id = ${prepared!.id}`);
    await run(DOWN);
    expect((await items()).map((i) => i.fingerprint)).toEqual(["crew:1", "git:blog/git-review"]);
    expect(rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from post`))[0]!.n).toBe(6);
    expect(rowsOf(await db.execute(sql`select 1 from schema_migrations where name = '0108_git_drafts_in_calendar.sql'`))).toHaveLength(0);
  });
});
