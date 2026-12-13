import fs from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { fakeR2 } from "./fake-r2";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
const r2 = fakeR2();
vi.mock("@/lib/storage", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/storage")>()), ...r2 }));

const pipeline = await import("@/lib/editorial/pipeline");
const publication = await import("@/lib/editorial/publication");
const flags = await import("@/lib/editorial/draft-flags");
const cal = await import("@/lib/seo-intel/calendar");
const { crewNotesForPost } = await import("@/lib/seo-intel/handoff");
const { scheduleItem } = await import("@/lib/seo-intel/calendar-schedule");
const { migrationsDir } = await import("@/db/migrate");

/**
 * D-198 (KAN-36): a fact-check error on an AI draft can be marked fixed by a person, and then stops blocking. Before it,
 * "CI/CD Tools Compared" and "Terraform & IaC" stayed at Validation failed: an edit re-validated against the same stored
 * flags. Also migration 0088's one-off corrections.
 *
 * REAL PGlite Postgres with every migration and the real pipeline; fetch (the SEO agent) is stubbed.
 */

const ADMIN = { id: "admin", role: "admin" as const, label: "admin@example.com" };
const NOW = new Date("2027-06-15T04:30:00Z");
const RUNNERS = "`kubectl -n runners get autoscalingrunnerset` output block: This is not from a recorded run. Replace it with real cluster output or remove it.";
const TF_LAB = "terraform version: Ephemeral lab (sandbox) failed with exit 127: /bin/bash: line 1: terraform: command not found\n";
const EROFS = "mkdir -p skills/x: Ephemeral lab (sandbox) failed with exit 1: mkdir: Read-only file system\n/bin/bash: line 2: x: No such file";
const REAL_LAB = "sshd -t: Ephemeral lab (sandbox) failed with exit 255: /etc/ssh/sshd_config line 3: Bad configuration option";

let db: Db;
const env = { ...process.env };

beforeEach(async () => {
  db = await freshDb();
  Object.assign(process.env, { SEO_ORCHESTRATOR: "crewai", SEO_AGENT_URL: "http://agent.test", SEO_AGENT_TOKEN: "test-token", SITE_URL: "https://jithendar.com" });
  await db.insert(schema.user).values([{ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" }]);
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ run_id: crypto.randomUUID(), status: "queued", existing: false }), { status: 202, headers: { "Content-Type": "application/json" } }));
});

afterEach(() => {
  setDbForTests(undefined);
  process.env = { ...env };
  vi.unstubAllGlobals();
});

async function cover() {
  const [m] = await db
    .insert(schema.media)
    .values({ filename: "cover.png", contentType: "image/png", storageKey: `test/${crypto.randomUUID()}.png`, storageBackend: "r2", sizeBytes: 1000, width: 1376, height: 768, alt: "Abstract cover" })
    .returning();
  return { src: `/media/${m!.id}/cover.png`, alt: "Abstract isometric illustration of a Kubernetes cluster", width: 1376, height: 768 };
}

type F = { severity: string; message: string; code?: string };

/** A written calendar item with a cover, whose crew draft carries `draftFlags`, after one tick (validation). */
async function itemWithFlags(draftFlags: F[], title = "CI/CD Tools Compared: How to Choose for Kubernetes in 2026") {
  const id = (await cal.createItemWithMeta({ title, category: "kubernetes", targetDate: "2027-07-01", targetTime: "11:00" }, { source: "manual", brief: {} }))!;
  const { postId } = await cal.createDraftFromItem(id, ADMIN);
  await db.execute(sql`
    update post set
      body = ${"## Why it matters\n\nGitHub Actions runs CI; Argo CD syncs what is in Git.\n\n## How to choose\n\nPick by team size and where the cluster runs."},
      description = ${`${title}: the criteria that decide it, from pipelines that run every day.`},
      featured_image = ${JSON.stringify(await cover())}::jsonb
    where id = ${postId}`);
  await db.execute(sql`
    insert into seo_drafts (article_id, collection, status, base_version, base_snapshot, kind, calendar_id, flags)
    values (${postId}, 'blog', 'superseded', 1, '{}'::jsonb, 'new_article', ${id}, ${JSON.stringify(draftFlags)}::jsonb)`);
  await pipeline.moveTo(id, "article_drafted", { actor: "test" });
  await publication.markTopicValidated(id, ADMIN, "Checked by the editor in the test.");
  await pipeline.editorialTick(NOW);
  return { id, postId };
}

const state = async (id: string) => rowsOf<{ pipeline_state: string; pipeline_note: string | null }>(await db.execute(sql`select pipeline_state, pipeline_note from seo_editorial_calendar where id = ${id}`))[0]!;
const stored = async (postId: string) => rowsOf<{ flags: (F & { resolved?: { label: string }; reclassified?: string })[] }>(await db.execute(sql`select flags from seo_drafts where article_id = ${postId}`))[0]!.flags;

describe("a fact-check error a person marks fixed (D-198)", () => {
  it("an edit alone never cleared it; marking it fixed checks the item again and lets it through", async () => {
    const { id, postId } = await itemWithFlags([{ severity: "error", code: "needs_fact_check", message: RUNNERS }, { severity: "warning", code: "style", message: "A long sentence." }]);
    expect(await state(id)).toMatchObject({ pipeline_state: "validation_failed", pipeline_note: "The draft has 1 fact-check error(s)." });
    // The person corrects the text: the tick re-validates against the same stored flag (the bug of KAN-36).
    await db.execute(sql`update post set body = body || ${"\n\nReal output now."}, saved_at = now() + interval '1 second' where id = ${postId}`);
    await pipeline.editorialTick(NOW);
    expect(await state(id)).toMatchObject({ pipeline_state: "validation_failed" });

    const out = await flags.resolveDraftFlag(ADMIN, postId, { message: RUNNERS });
    expect(out).toEqual({ resolved: 1, remaining: 0, rechecked: true });
    expect(await state(id)).toMatchObject({ pipeline_state: "images_generated", pipeline_note: expect.stringContaining("admin@example.com marked") });
    await pipeline.editorialTick(NOW);
    expect((await state(id)).pipeline_state).not.toBe("validation_failed");
    const [err, warn] = await stored(postId);
    expect(err).toMatchObject({ severity: "error", resolved: { label: "admin@example.com" } }); // kept, for the record
    expect(warn).not.toHaveProperty("resolved");
    const notes = await crewNotesForPost(postId);
    expect(notes!.flags[0]).toMatchObject({ message: RUNNERS, resolved: { label: "admin@example.com" } });
  });

  it("marks every copy of the same note, and the incomplete draft separately", async () => {
    const copy = RUNNERS.replace(/`/g, ""); // the SEO editor's copy of the reviewer's note (handoff.ts uniqueNotes)
    const { id, postId } = await itemWithFlags([
      { severity: "error", code: "needs_fact_check", message: RUNNERS },
      { severity: "error", code: "needs_fact_check", message: copy },
      { severity: "error", code: "incomplete", message: "The crew stopped early: crew token cap 300000 reached." },
    ]);
    expect(await state(id)).toMatchObject({ pipeline_note: "The draft has 3 fact-check error(s)." });
    expect(await flags.resolveDraftFlag(ADMIN, postId, { message: RUNNERS })).toMatchObject({ resolved: 2, remaining: 1 });
    await pipeline.editorialTick(NOW);
    expect(await state(id)).toMatchObject({ pipeline_state: "validation_failed", pipeline_note: "The draft has 1 fact-check error(s)." });
    expect(await crewNotesForPost(postId)).toMatchObject({ incompleteBlocks: true, incompleteFixedBy: null });

    expect(await flags.resolveDraftFlag(ADMIN, postId, { incomplete: true })).toMatchObject({ resolved: 1, remaining: 0, rechecked: true });
    expect(await crewNotesForPost(postId)).toMatchObject({ incompleteBlocks: false, incompleteFixedBy: "admin@example.com" });
    await pipeline.editorialTick(NOW);
    expect((await state(id)).pipeline_state).not.toBe("validation_failed");
  });

  it("refuses a note that is not an open error, and a post without an AI draft", async () => {
    const { postId } = await itemWithFlags([{ severity: "error", code: "needs_fact_check", message: RUNNERS }]);
    await flags.resolveDraftFlag(ADMIN, postId, { message: RUNNERS });
    await expect(flags.resolveDraftFlag(ADMIN, postId, { message: RUNNERS })).rejects.toMatchObject({ status: 409 });
    await expect(flags.resolveDraftFlag(ADMIN, postId, { message: "Something else entirely." })).rejects.toMatchObject({ status: 409 });
    await expect(flags.resolveDraftFlag(ADMIN, crypto.randomUUID(), { message: RUNNERS })).rejects.toMatchObject({ status: 404 });
  });

  it("a person's Schedule counts only open errors", async () => {
    const { id, postId } = await itemWithFlags([{ severity: "error", code: "needs_fact_check", message: RUNNERS }]);
    const before = await scheduleItem(id, ADMIN, "2027-07-01", "11:00", NOW);
    expect(before.note).toContain("mark each one fixed");
    await flags.resolveDraftFlag(ADMIN, postId, { message: RUNNERS });
    const after = await scheduleItem(id, ADMIN, "2027-07-01", "11:00", NOW);
    expect(after.note ?? "").not.toContain("fact-check error");
  });
});

describe("migration 0088's corrections", () => {
  const run = async () => {
    const file = fs.readFileSync(path.join(migrationsDir(), "0088_resolved_draft_flags.sql"), "utf8");
    for (const statement of file.split("--> statement-breakpoint").map((s) => s.trim()).filter(Boolean)) await db.execute(sql.raw(statement));
  };

  it("turns old lab errors of today's warning kinds into warnings, re-checks items stuck on errors, and does nothing twice", async () => {
    const tf = await itemWithFlags([{ severity: "error", code: "needs_fact_check", message: TF_LAB }, { severity: "error", code: "needs_fact_check", message: EROFS }], "Terraform & IaC");
    const real = await itemWithFlags([{ severity: "error", code: "needs_fact_check", message: REAL_LAB }], "SSH hardening");
    const other = await itemWithFlags([], "Item without flags");
    await db.execute(sql`update seo_editorial_calendar set pipeline_state = 'validation_failed', pipeline_note = 'The post has no cover image.' where id = ${other.id}`);
    expect(await state(tf.id)).toMatchObject({ pipeline_state: "validation_failed", pipeline_note: "The draft has 2 fact-check error(s)." });

    await run();
    expect((await stored(tf.postId)).map((f) => [f.severity, f.reclassified])).toEqual([["warning", "D-198"], ["warning", "D-198"]]);
    expect((await stored(real.postId)).map((f) => f.severity)).toEqual(["error"]); // a real failure of the command stays an error
    expect(await state(tf.id)).toMatchObject({ pipeline_state: "images_generated" });
    expect(await state(real.id)).toMatchObject({ pipeline_state: "images_generated" });
    expect(await state(other.id)).toMatchObject({ pipeline_state: "validation_failed" });
    const history = rowsOf<{ note: string }>(await db.execute(sql`select note from seo_calendar_events where calendar_id = ${tf.id} and detail ? 'recheck'`));
    expect(history).toEqual([expect.objectContaining({ note: expect.stringContaining("D-198") })]);

    await pipeline.editorialTick(NOW);
    expect((await state(tf.id)).pipeline_state).not.toBe("validation_failed");
    expect(await state(real.id)).toMatchObject({ pipeline_state: "validation_failed", pipeline_note: "The draft has 1 fact-check error(s)." });

    await run(); // again: nothing left to change (the real error's item is re-checked once more, harmlessly)
    expect((await stored(tf.postId)).map((f) => f.severity)).toEqual(["warning", "warning"]);
  });
});
