import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";

/**
 * KAN-183 (D-393): the admin's skills get an immutable version history, a rollback and the registry's preview.
 * Before this, an edit overwrote the text and only bumped a counter: no earlier version could be seen or restored.
 */
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [] }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
let currentUser: SessionUser | null = null;
vi.mock("@/lib/session", () => ({ getSessionUser: async () => currentUser, requireRole: async () => currentUser, requireUser: async () => currentUser }));
const previewCalls: unknown[] = [];
vi.mock("@/lib/seo-agent/client", async (orig) => ({
  ...(await orig<typeof import("@/lib/seo-agent/client")>()),
  previewAdminSkill: async (agent: string, skill: unknown) => {
    previewCalls.push({ agent, skill });
    return { skill: (skill as { name: string }).name, agent, source: "admin", decision: { status: "loaded", reason: null } };
  },
}));

const skills = await import("@/lib/seo-agent/skills");
const { handleCallback } = await import("@/lib/seo-agent/internal-server");
const { migrateDb, migrationsDir } = await import("@/db/migrate");
const versionsRoute = await import("@/app/api/admin/seo/skills/[id]/versions/route");
const rollbackRoute = await import("@/app/api/admin/seo/skills/[id]/rollback/route");
const previewRoute = await import("@/app/api/admin/seo/skills/[id]/preview/route");

const ADMIN: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
const ACTOR = { id: "admin", role: "admin" as const, label: "admin@example.com" };
const CB_TOKEN = "c".repeat(40);
const CUSTOM = { name: "kubernetes-upgrades", description: "How to write about Kubernetes upgrades.", instructions: "- v1: name the version skew rules.", agents: ["editorial.writer"], tags: ["topic:kubernetes"] };

/** What the SEO agent gets at the start of its next crew run (GET /internal/seo-agent/skills, app/crews/skills.py fetch). */
const served = async () =>
  ((await handleCallback("GET", "/internal/seo-agent/skills", `Bearer ${CB_TOKEN}`, undefined, { ...process.env, SEO_AGENT_CALLBACK_TOKEN: CB_TOKEN })).body as { skills: { name: string; version: number; instructions: string }[] }).skills;
const req = (url: string, method: string, body?: unknown) =>
  new Request(`https://jithendar.com${url}`, { method, headers: { origin: "https://jithendar.com", host: "jithendar.com", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const params = (id: string) => ({ params: Promise.resolve({ id }) });

let db: Db;
beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values({ id: ADMIN.id, name: ADMIN.name, email: ADMIN.email, role: "admin" });
  currentUser = ADMIN;
  previewCalls.length = 0;
});
afterEach(() => {
  setDbForTests(undefined);
  currentUser = null;
});

describe("version history", () => {
  it("keeps every content version of an admin skill (regression: an edit used to overwrite the only copy)", async () => {
    const s = await skills.createSkill(ACTOR, CUSTOM, db);
    await skills.updateSkill(ACTOR, s.id, { instructions: "- v2: also link the upgrade notes." }, db);
    await skills.updateSkill(ACTOR, s.id, { enabled: false }, db); // not a content change: no new version
    const { items, next } = await skills.listSkillVersions(s.id, {}, db);
    expect(items.map((v) => [v.version, v.change, v.current])).toEqual([
      [2, "update", true],
      [1, "create", false],
    ]);
    expect(items[1]!.instructions).toBe(CUSTOM.instructions);
    expect(items[0]!.createdBy).toBe(ACTOR.label);
    expect(next).toBeNull();
  });

  it("records the shipped defaults as version 1, and a reset as a version of its own", async () => {
    await skills.ensureDefaultSkills(db);
    const s = (await skills.listSkills(db)).find((x) => x.name === "troubleshooting-article")!;
    await skills.updateSkill(ACTOR, s.id, { instructions: `${s.instructions}\n- Extra.` }, db);
    await skills.resetSkill(ACTOR, s.id, db);
    const { items } = await skills.listSkillVersions(s.id, {}, db);
    expect(items.map((v) => v.change)).toEqual(["reset", "update", "default"]);
    expect(items[0]!.instructions).toBe(items[2]!.instructions);
  });

  it("stores the sha256 of the instructions, the hash the SEO agent records per run for an admin skill", async () => {
    const s = await skills.createSkill(ACTOR, CUSTOM, db);
    const [v] = (await skills.listSkillVersions(s.id, {}, db)).items;
    const { createHash } = await import("node:crypto");
    expect(v!.sha256).toBe(createHash("sha256").update(CUSTOM.instructions).digest("hex"));
  });

  it("cannot be changed or deleted, and outlives a deleted skill", async () => {
    const s = await skills.createSkill(ACTOR, CUSTOM, db);
    const why = (p: Promise<unknown>) => p.then(() => "no error", (e: { message?: string; cause?: { message?: string } }) => `${e.message} ${e.cause?.message ?? ""}`);
    expect(await why(db.execute(sql`update seo_agent_skill_versions set instructions = 'x' where skill_id = ${s.id}`))).toMatch(/immutable/);
    expect(await why(db.execute(sql`delete from seo_agent_skill_versions where skill_id = ${s.id}`))).toMatch(/immutable/);
    await skills.deleteSkill(ACTOR, s.id, db);
    expect(rowsOf(await db.execute(sql`select version from seo_agent_skill_versions where skill_id = ${s.id}`))).toHaveLength(1);
  });

  it("is listed a page at a time, newest first", async () => {
    const s = await skills.createSkill(ACTOR, CUSTOM, db);
    for (let i = 2; i <= 5; i++) await skills.updateSkill(ACTOR, s.id, { instructions: `- v${i}.` }, db);
    const p1 = await skills.listSkillVersions(s.id, { limit: 2 }, db);
    expect(p1.items.map((v) => v.version)).toEqual([5, 4]);
    const p2 = await skills.listSkillVersions(s.id, { limit: 2, before: p1.next! }, db);
    expect(p2.items.map((v) => v.version)).toEqual([3, 2]);
    const p3 = await skills.listSkillVersions(s.id, { limit: 2, before: p2.next! }, db);
    expect(p3.items.map((v) => v.version)).toEqual([1]);
    expect(p3.next).toBeNull();
    expect((await skills.listSkillVersions(s.id, { limit: 500 }, db)).items).toHaveLength(5); // capped at VERSION_PAGE.max
  });

  it("keeps the version being replaced when it had no row yet (a skill last changed before migration 0115)", async () => {
    const s = await skills.createSkill(ACTOR, CUSTOM, db);
    // As if an older release changed the skill during a rolling deploy: version 2 with no history row.
    await db.execute(sql`update seo_agent_skills set instructions = '- old release edit.', version = 2 where id = ${s.id}`);
    await skills.updateSkill(ACTOR, s.id, { instructions: "- v3." }, db);
    const { items } = await skills.listSkillVersions(s.id, {}, db);
    expect(items.map((v) => [v.version, v.change, v.instructions])).toEqual([
      [3, "update", "- v3."],
      [2, "backfill", "- old release edit."],
      [1, "create", CUSTOM.instructions],
    ]);
  });
});

describe("rollback", () => {
  it("restores the earlier text as a new version, audited, and the next run gets it", async () => {
    const s = await skills.createSkill(ACTOR, CUSTOM, db);
    await skills.updateSkill(ACTOR, s.id, { instructions: "- v2: a bad edit.", tags: ["intent:how-to"] }, db);
    expect((await served()).find((x) => x.name === s.name)).toMatchObject({ version: 2, instructions: "- v2: a bad edit." });

    const r = await skills.rollbackSkill(ACTOR, s.id, { version: 1, expectedVersion: 2, reason: "the edit broke the writer" }, db);
    expect(r).toMatchObject({ changed: true, restored: 1, skill: { version: 3, instructions: CUSTOM.instructions, tags: CUSTOM.tags, enabled: true } });
    // The next crew run fetches the enabled skills again: it gets the rolled-back text as version 3.
    expect((await served()).find((x) => x.name === s.name)).toMatchObject({ version: 3, instructions: CUSTOM.instructions });

    const { items } = await skills.listSkillVersions(s.id, {}, db);
    expect(items[0]).toMatchObject({ version: 3, change: "rollback", rolledBackFrom: 1, current: true });
    expect(items[0]!.sha256).toBe(items[2]!.sha256);
    const [a] = rowsOf<{ action: string; target: string; detail: Record<string, unknown> }>(await db.execute(sql`select action, target, detail from audit_log where action = 'seo.skill.rollback'`));
    expect(a).toMatchObject({ target: s.name, detail: { from: 2, to: 3, restored: 1, reason: "the edit broke the writer" } });
  });

  it("keeps the skill's enabled state, and a second identical rollback writes nothing (idempotent)", async () => {
    const s = await skills.createSkill(ACTOR, CUSTOM, db);
    await skills.updateSkill(ACTOR, s.id, { instructions: "- v2." }, db);
    await skills.updateSkill(ACTOR, s.id, { enabled: false }, db);
    const first = await skills.rollbackSkill(ACTOR, s.id, { version: 1 }, db);
    expect(first.skill).toMatchObject({ version: 3, enabled: false });
    const again = await skills.rollbackSkill(ACTOR, s.id, { version: 1 }, db);
    expect(again).toMatchObject({ changed: false, skill: { version: 3 } });
    expect((await skills.listSkillVersions(s.id, {}, db)).items).toHaveLength(3);
  });

  it("refuses a version that is not earlier, not stored, or a skill changed since the admin looked", async () => {
    const s = await skills.createSkill(ACTOR, CUSTOM, db);
    await skills.updateSkill(ACTOR, s.id, { instructions: "- v2." }, db);
    await expect(skills.rollbackSkill(ACTOR, s.id, { version: 2 }, db)).rejects.toMatchObject({ status: 400 });
    await expect(skills.rollbackSkill(ACTOR, s.id, { version: 1, expectedVersion: 1 }, db)).rejects.toMatchObject({ status: 409 });
    await db.execute(sql`update seo_agent_skills set version = 4 where id = ${s.id}`);
    await expect(skills.rollbackSkill(ACTOR, s.id, { version: 3 }, db)).rejects.toMatchObject({ status: 404 });
    await expect(skills.rollbackSkill(ACTOR, s.id, { version: "1" }, db)).rejects.toMatchObject({ status: 400 });
  });

  it("refuses a version that names an agent that no longer exists (assignment to a removed agent)", async () => {
    const crew = { key: "docs_team", label: "Docs team", spec: { agents: [{ key: "editor", role: "Docs editor" }] } };
    await db.execute(sql`insert into crewai_crews (key, label, definition, spec) values (${crew.key}, ${crew.label}, 'spec', ${JSON.stringify(crew.spec)}::jsonb)`);
    const s = await skills.createSkill(ACTOR, { ...CUSTOM, agents: ["docs_team.editor"] }, db);
    await skills.updateSkill(ACTOR, s.id, { agents: ["editorial.writer"] }, db);
    await db.execute(sql`update crewai_crews set deleted_at = now() where key = 'docs_team'`);
    const err = await skills.rollbackSkill(ACTOR, s.id, { version: 1 }, db).then(() => null, (e: unknown) => e as { status: number; issues: string[] });
    expect(err).not.toBeNull();
    expect(err).toMatchObject({ status: 409 });
    expect(err!.issues.join(" ")).toContain("docs_team.editor");
    expect((await skills.listSkills(db)).find((x) => x.id === s.id)).toMatchObject({ version: 2, agents: ["editorial.writer"] });
  });

  it("never lets two changes from the same version overwrite each other unseen", async () => {
    const s = await skills.createSkill(ACTOR, CUSTOM, db);
    await skills.updateSkill(ACTOR, s.id, { instructions: "- v2." }, db);
    const results = await Promise.allSettled([skills.rollbackSkill(ACTOR, s.id, { version: 1 }, db), skills.updateSkill(ACTOR, s.id, { instructions: "- v3 by someone else." }, db)]);
    const versions = (await skills.listSkillVersions(s.id, {}, db)).items.map((v) => v.version);
    expect(new Set(versions).size).toBe(versions.length); // never two rows for one version
    const cur = (await skills.listSkills(db)).find((x) => x.id === s.id)!;
    expect(versions[0]).toBe(cur.version); // the history always ends at the skill's current content
    for (const r of results) if (r.status === "rejected") expect(r.reason).toMatchObject({ status: 409 });
  });
});

describe("the admin API", () => {
  it("lists versions, rolls back and previews through the routes", async () => {
    setDbForTests(db);
    const s = await skills.createSkill(ACTOR, CUSTOM, db);
    await skills.updateSkill(ACTOR, s.id, { instructions: "- v2." }, db);

    const list = await versionsRoute.GET(req(`/api/admin/seo/skills/${s.id}/versions?limit=1`, "GET"), params(s.id));
    expect(list.status).toBe(200);
    expect(await list.json()).toMatchObject({ items: [{ version: 2 }], next: 2 });

    const rb = await rollbackRoute.POST(req(`/api/admin/seo/skills/${s.id}/rollback`, "POST", { version: 1, expectedVersion: 2 }), params(s.id));
    expect(rb.status).toBe(200);
    expect(await rb.json()).toMatchObject({ changed: true, skill: { version: 3 } });
    const stale = await rollbackRoute.POST(req(`/api/admin/seo/skills/${s.id}/rollback`, "POST", { version: 1, expectedVersion: 2 }), params(s.id));
    expect(stale.status).toBe(409);

    const pv = await previewRoute.POST(req(`/api/admin/seo/skills/${s.id}/preview`, "POST", { agent: "editorial_intelligence.writer", version: 2 }), params(s.id));
    expect(pv.status).toBe(200);
    expect(previewCalls).toEqual([{ agent: "editorial_intelligence.writer", skill: expect.objectContaining({ name: CUSTOM.name, instructions: "- v2.", version: 2, enabled: true }) }]);
    const bad = await previewRoute.POST(req(`/api/admin/seo/skills/${s.id}/preview`, "POST", { agent: "nope" }), params(s.id));
    expect(bad.status).toBe(400);

    currentUser = { ...ADMIN, role: "author" } as SessionUser;
    expect((await rollbackRoute.POST(req(`/api/admin/seo/skills/${s.id}/rollback`, "POST", { version: 1 }), params(s.id))).status).toBe(403);
    expect((await versionsRoute.GET(req(`/api/admin/seo/skills/${s.id}/versions`, "GET"), params(s.id))).status).toBe(403);
  });
});

describe("migration 0115", () => {
  const statements = (file: string) =>
    fs
      .readFileSync(file, "utf8")
      .split("--> statement-breakpoint")
      .map((x) => x.trim())
      .filter(Boolean);
  const UP = path.resolve(migrationsDir(), "0115_skill_versions.sql");
  const DOWN = path.resolve(migrationsDir(), "..", "rollback", "0115_skill_versions.down.sql");

  it("backfills each existing skill's current content as its version, and its rollback drops only the history", async () => {
    const pg = new PGlite();
    const m = drizzle(pg, { schema }) as unknown as Db;
    try {
      await migrateDb(m);
      const run = async (file: string) => {
        for (const stmt of statements(file)) await m.execute(sql.raw(stmt));
      };
      await run(DOWN);
      expect(rowsOf(await m.execute(sql`select to_regclass('seo_agent_skill_versions') as t`))[0]).toEqual({ t: null });
      await m.execute(sql`insert into seo_agent_skills (name, description, instructions, agents, tags, version, updated_by)
        values ('old-skill', 'An old skill.', '- edited three times.', '{"editorial.writer"}'::text[], '{}'::text[], 4, 'someone@example.com')`);
      await run(UP);
      await run(UP); // idempotent
      const rows = rowsOf<{ name: string; version: number; change: string; created_by: string }>(await m.execute(sql`select name, version, change, created_by from seo_agent_skill_versions`));
      expect(rows).toEqual([{ name: "old-skill", version: 4, change: "backfill", created_by: "someone@example.com" }]);
      await run(DOWN);
      expect(rowsOf(await m.execute(sql`select name, version from seo_agent_skills`))).toEqual([{ name: "old-skill", version: 4 }]);
    } finally {
      await pg.close();
    }
  }, 60_000);
});
