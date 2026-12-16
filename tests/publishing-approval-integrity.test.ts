import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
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

const publication = await import("@/lib/editorial/publication");
const pipeline = await import("@/lib/editorial/pipeline");
const eligibility = await import("@/lib/editorial/eligibility");
const settings = await import("@/lib/editorial/settings");
const cal = await import("@/lib/seo-intel/calendar");
const posts = await import("@/lib/posts");
const seoPublish = await import("@/lib/seo-intel/publish");
const { pushPostFile } = await import("@/lib/post-files");
const { renderMetrics } = await import("@/lib/metrics");
const { migrateDb, migrationsDir } = await import("@/db/migrate");

/**
 * KAN-184 (D-383): publishing approvals, version integrity, mandatory quality blockers and transactional audit records.
 *
 * - REAL: PostgreSQL (PGlite) with every migration, the approval paths, the publishing transactions, the settings lock,
 *   the append-only publication record and its trigger.
 * - STUBBED: the critical-blocker reader (eligibility.gates.critical), so every path can be shown refusing the same
 *   blocker without running the quality crew (the blockers themselves are tested in quality-claims and article-quality);
 *   the SEO agent (fetch answers 503 for publication attempts, so the web app publishes inline), R2 and Next's cache.
 *   No LiteLLM call is made.
 */

const ADMIN = { id: "admin", role: "admin" as const, label: "admin@example.com" };
const API_KEY = { id: "admin", role: "admin" as const, label: "api:k3y9" };
const NOW = new Date("2027-06-15T04:30:00Z");
const BLOCKER = { checkId: "claim_evidence", label: "Claims without evidence", status: "failed", explanation: "A claim is contradicted by its evidence." };
let db: Db;
const env = { ...process.env };
const realCritical = eligibility.gates.critical;

beforeEach(async () => {
  db = await freshDb();
  Object.assign(process.env, { SEO_ORCHESTRATOR: "crewai", SEO_AGENT_URL: "http://agent.test", SEO_AGENT_TOKEN: "test-token", SITE_URL: "https://jithendar.com" });
  await db.insert(schema.user).values([{ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" }]);
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
  vi.stubGlobal("fetch", async (url: string) => {
    const u = new URL(String(url));
    if (u.pathname.startsWith("/editorial/publications/")) return new Response(JSON.stringify({ error: "agent down" }), { status: 503, headers: { "Content-Type": "application/json" } });
    return new Response(JSON.stringify({ run_id: crypto.randomUUID(), status: "queued", existing: false }), { status: 202, headers: { "Content-Type": "application/json" } });
  });
});
afterEach(() => {
  eligibility.gates.critical = realCritical;
  setDbForTests(undefined);
  process.env = { ...env };
  vi.unstubAllGlobals();
});

const blockEverything = () => {
  eligibility.gates.critical = async () => [BLOCKER];
};

async function cover() {
  const [m] = await db
    .insert(schema.media)
    .values({ filename: "cover.png", contentType: "image/png", storageKey: `test/${crypto.randomUUID()}.png`, storageBackend: "r2", sizeBytes: 1000, width: 1376, height: 768, alt: "Abstract cover" })
    .returning();
  return { src: `/media/${m!.id}/cover.png`, alt: "Abstract isometric illustration of a Kubernetes cluster", width: 1376, height: 768 };
}

const BODY = "## Why DNS times out\n\nCoreDNS answers slowly when ndots is high and search domains multiply every lookup.\n\n## Fix it\n\nLower ndots in the pod spec and verify with `kubectl exec`.";

/** A calendar item whose draft is written, has its cover and passed validation (content_validated). */
async function readyItem(title = "Debugging Kubernetes DNS timeouts in EKS clusters") {
  const id = (await cal.createItemWithMeta({ title, category: "kubernetes", targetDate: "2027-07-01", targetTime: "11:00" }, { source: "manual", brief: {} }))!;
  const { postId } = await cal.createDraftFromItem(id, ADMIN);
  await db.execute(sql`
    update post set body = ${BODY}, description = ${`${title}: what goes wrong, how to fix it and how to check that the fix holds.`},
      featured_image = ${JSON.stringify(await cover())}::jsonb
    where id = ${postId}`);
  await pipeline.moveTo(id, "article_drafted", { actor: "test" });
  await publication.markTopicValidated(id, ADMIN, "Checked by the editor in the test.");
  await pipeline.editorialTick(NOW);
  return { id, postId };
}

const postOf = async (id: string) => rowsOf<{ status: string; version: number }>(await db.execute(sql`select status, version from post where id = ${id}`))[0]!;
const auditOf = async (calendarId: string) =>
  rowsOf<{ id: string; event: string; actor: string; detail: Record<string, unknown> }>(
    await db.execute(sql`select id, event, actor, detail from seo_publication_audit where calendar_id = ${calendarId} order by created_at, id`),
  );
const approvalOf = async (id: string) => rowsOf<{ approved_at: string | null; approval_source: string | null }>(await db.execute(sql`select approved_at, approval_source from seo_editorial_calendar where id = ${id}`))[0]!;
const auditLog = async (action: string) => rowsOf<{ action: string; severity: string; detail: Record<string, unknown> | null }>(await db.execute(sql`select action, severity, detail from audit_log where action = ${action}`));
const refusal = async (q: Promise<unknown>) => {
  const err = await q.then(() => null, (e: unknown) => e as { message?: string; cause?: { message?: string } });
  return `${err?.cause?.message ?? ""} ${err?.message ?? ""}`;
};

/** Make every insert into a table whose action/event matches fail, to show what else rolls back with it. */
async function failInserts(table: "audit_log" | "seo_publication_audit", column: "action" | "event", value: string) {
  await db.execute(
    sql.raw(`create or replace function kan184_fail() returns trigger language plpgsql as $$ begin
      if new."${column}" = '${value}' then raise exception 'kan184: % refused', new."${column}"; end if; return new; end $$`),
  );
  await db.execute(sql.raw(`create trigger kan184_fail before insert on "${table}" for each row execute function kan184_fail()`));
}

// --- One approval path ------------------------------------------------------------------------------------------------

describe("one approval function for every path (KAN-184)", () => {
  it("the quality review's approval refuses what approvePublication refuses: an item that is already published", async () => {
    const { id, postId } = await readyItem();
    await publication.approvePublication(id, ADMIN);
    await posts.publishPost(ADMIN, postId, { publishedAt: NOW.toISOString() }, {}, NOW);
    expect((await postOf(postId)).status).toBe("published");
    const before = await auditOf(id);
    // On master this recorded a second approval of the live post (source "quality") without any state check.
    await expect(publication.approvalFromQualityReview(id, ADMIN)).rejects.toMatchObject({ message: expect.stringMatching(/already published/) });
    expect(await auditOf(id)).toEqual(before);
    expect((await approvalOf(id)).approval_source).toBe("editor"); // the publishing save was the last approval
  });

  it("an API key's quality approval never counts as an approval for publication", async () => {
    const { id } = await readyItem();
    expect(await publication.approvalFromQualityReview(id, API_KEY)).toBe(false);
    expect((await approvalOf(id)).approved_at).toBeNull();
    expect(await auditOf(id)).toEqual([]);
  });

  it("records approver, content hash, the blockers checked and the source, in the same statement as the approval", async () => {
    const { id, postId } = await readyItem();
    await publication.approvalFromQualityReview(id, ADMIN, "Checked in the review.");
    const [rec] = await auditOf(id);
    expect(rec).toMatchObject({ event: "approved", actor: "admin@example.com", detail: { source: "quality", note: "Checked in the review.", blockersChecked: true } });
    const [h] = rowsOf<{ approved: string; now: string }>(await db.execute(sql`select approved_content_hash as approved, editorial_content_hash(post_id) as now from seo_editorial_calendar where id = ${id}`));
    expect(h!.approved).toBe(h!.now);
    expect((await postOf(postId)).status).toBe("draft");
    // Its audit-log entry commits with it.
    expect(await auditLog("seo.calendar.approve")).toHaveLength(1);
  });

  it("an approval whose audit-log entry cannot be written is not recorded either", async () => {
    const { id } = await readyItem();
    await failInserts("audit_log", "action", "seo.calendar.approve");
    expect(await refusal(publication.approvePublication(id, ADMIN))).toMatch(/kan184/);
    expect((await approvalOf(id)).approved_at).toBeNull();
    expect(await auditOf(id)).toEqual([]);
  });
});

// --- Critical blockers on every publish path -------------------------------------------------------------------------

describe("a critical blocker is refused on every path (KAN-184)", () => {
  it("a claim the evidence contradicts (KAN-161) is a critical blocker, in a person's article too, and refuses approval", async () => {
    const claims = await import("@/lib/editorial/quality/claims");
    const checks = await import("@/lib/editorial/quality/checks");
    const evidence = [{ kind: "excerpt" as const, ref: "evidence:1", text: "The database increases memory consumption by 30%.", url: "https://example.org/a", version: null, stale: false, versionMismatch: false, retrievedAt: null }];
    const [claim] = claims.evaluateClaims("The database reduces memory consumption by 30%.", { aiDrafted: false, evidence, unverified: [], reviews: {} });
    expect(claim).toMatchObject({ verdict: "contradicted", confidence: "high", blocking: true });
    // What the claim_evidence check stores when a claim blocks (checks.evidenceChecks): failed, and critical (D-355).
    const stored = [{ checkId: "claim_evidence", status: "failed" as const, explanation: `1 claim of 1 without evidence or a person's acceptance`, evidence: { aiDrafted: false, material: 1, verdicts: { contradicted: 1 } } }];
    const found = checks.criticalBlockers(stored);
    expect(found.map((f) => [f.checkId, f.status])).toEqual([["claim_evidence", "failed"]]);
    const { id } = await readyItem();
    eligibility.gates.critical = async () => found;
    await expect(publication.approvePublication(id, ADMIN)).rejects.toMatchObject({ status: 409, code: "quality" });
    expect((await approvalOf(id)).approved_at).toBeNull();
  });

  it("Calendar Approve and the quality review's Approve", async () => {
    const { id } = await readyItem();
    blockEverything();
    await expect(publication.approvePublication(id, ADMIN)).rejects.toMatchObject({ status: 409, code: "quality", issues: [expect.stringContaining("Claims without evidence")] });
    await expect(publication.approvalFromQualityReview(id, ADMIN)).rejects.toMatchObject({ status: 409, code: "quality" });
    expect((await approvalOf(id)).approved_at).toBeNull();
    expect(await auditOf(id)).toEqual([]);
  });

  it("an admin's editor save that publishes or schedules, and an API key's save", async () => {
    const { id, postId } = await readyItem();
    await publication.approvePublication(id, ADMIN);
    blockEverything();
    await expect(posts.publishPost(ADMIN, postId, { publishedAt: NOW.toISOString() }, {}, NOW)).rejects.toMatchObject({ status: 409 });
    await expect(posts.publishPost(ADMIN, postId, { publishedAt: "2027-07-01T05:30:00Z" }, {}, NOW)).rejects.toMatchObject({ status: 409 });
    await expect(posts.publishPost(API_KEY, postId, { publishedAt: NOW.toISOString() }, {}, NOW)).rejects.toMatchObject({ status: 409 });
    expect((await postOf(postId)).status).toBe("draft");
    expect((await auditOf(id)).map((r) => r.event)).toEqual(["approved"]);
  });

  it("the publish tick does not publish a scheduled post once a blocker appears", async () => {
    const { id, postId } = await readyItem();
    await publication.approvePublication(id, ADMIN);
    await posts.publishPost(ADMIN, postId, { publishedAt: "2027-06-15T05:00:00Z" }, {}, NOW);
    expect((await postOf(postId)).status).toBe("scheduled");
    blockEverything();
    await posts.publishDuePosts(new Date("2027-06-15T05:01:00Z"));
    expect((await postOf(postId)).status).not.toBe("published");
    expect((await auditOf(id)).some((r) => r.event === "published")).toBe(false);
  });

  it("a Git push, with publish rights or with a posts:draft key, never publishes past a blocker", async () => {
    blockEverything();
    const mdx = (slug: string) =>
      `---\ntitle: Rotating cert-manager certificates without surprises\nslug: ${slug}\ndescription: A description that is comfortably longer than fifty characters for the schema.\nauthor: admin\ncategory: kubernetes\ncontentType: tutorial\nstatus: published\npublishedAt: 2026-10-27T18:00:00+05:30\n---\nIntro paragraph.\n\n## Why rotate\n\nCertificates expire.\n`;
    for (const [slug, canPublish] of [["git-write", true], ["git-draft", false]] as const) {
      const out = await pushPostFile({ actor: ADMIN, canPublish }, "blog", slug, mdx(slug)).catch((e: unknown) => ({ refused: e }));
      const [p] = rowsOf<{ status: string }>(await db.execute(sql`select status from post where slug = ${slug}`));
      expect(p?.status ?? "none", `${slug}: ${JSON.stringify(out).slice(0, 200)}`).not.toBe("published");
      const [c] = rowsOf<{ id: string }>(await db.execute(sql`select c.id from seo_editorial_calendar c join post p on p.id = c.post_id where p.slug = ${slug}`));
      if (c) {
        const e = await eligibility.publicationEligibility(c.id, { mode: "publish_now", db, approver: ADMIN });
        expect(e.reasons.map((r) => r.code)).toContain("quality_failed");
      }
    }
  });

  it("counts every refusal by its reason (moks_editorial_publication_refused_total)", async () => {
    const { id, postId } = await readyItem();
    blockEverything();
    await expect(publication.approvePublication(id, ADMIN)).rejects.toMatchObject({ code: "quality" });
    await expect(posts.publishPost(ADMIN, postId, { publishedAt: NOW.toISOString() }, {}, NOW)).rejects.toMatchObject({ status: 409 });
    const text = await renderMetrics();
    expect(text).toMatch(/moks_editorial_publication_refused_total\{path="approve",reason="critical_blocker"\} [1-9]/);
    expect(text).toMatch(/moks_editorial_publication_refused_total\{path="save",reason="quality_failed"\} [1-9]/);
  });
});

// --- The append-only record ------------------------------------------------------------------------------------------

describe("the publication record is append-only with no free update path (KAN-184)", () => {
  it("refuses an update that swaps one email address in a record for another", async () => {
    const { id } = await readyItem();
    await publication.approvePublication(id, ADMIN, { note: "Checked with eve@example.com first." });
    // On master the 0107 trigger allowed this: both texts read the same once every address is replaced.
    expect(await refusal(db.execute(sql`update seo_publication_audit set detail = regexp_replace(detail::text, 'eve@example\.com', 'mallory@example.com', 'gi')::jsonb where calendar_id = ${id}`))).toMatch(
      /append-only: UPDATE/,
    );
    expect(await refusal(db.execute(sql`update seo_publication_audit set actor = 'erased user', detail = regexp_replace(detail::text, 'eve@example\.com', 'mallory@example.com', 'gi')::jsonb where calendar_id = ${id}`))).toMatch(
      /append-only: UPDATE/,
    );
    // Moving one address to another place is not an erasure either.
    expect(await refusal(db.execute(sql`update seo_publication_audit set detail = '{"note": "Checked with first.", "source": "eve@example.com"}'::jsonb where calendar_id = ${id}`))).toMatch(/append-only: UPDATE/);
    const [rec] = await auditOf(id);
    expect(rec!.detail).toMatchObject({ note: "Checked with eve@example.com first." });
  });

  it("still allows exactly the personal-data erasure, address by address", async () => {
    const { id } = await readyItem();
    await publication.approvePublication(id, ADMIN, { note: "Checked with Eve@Example.com and bob@example.com." });
    await db.execute(sql`update seo_publication_audit set actor_id = null, actor = 'erased user' where calendar_id = ${id}`);
    await db.execute(sql`update seo_publication_audit set detail = regexp_replace(detail::text, 'eve@example\.com', 'erased user', 'gi')::jsonb where calendar_id = ${id}`);
    const [rec] = await auditOf(id);
    expect(rec).toMatchObject({ actor: "erased user", detail: { note: "Checked with erased user and bob@example.com." } });
    expect(await refusal(db.execute(sql`delete from seo_publication_audit where calendar_id = ${id}`))).toMatch(/append-only: DELETE/);
  });
  it("the erasure names the address it erases, so an address inside a longer one is erased as the privacy code does it", async () => {
    const { id } = await readyItem();
    await publication.approvePublication(id, ADMIN, { note: "Asked xbob@example.com." });
    // Without the erasure's setting, the only address the trigger can see is the whole one.
    expect(await refusal(db.execute(sql`update seo_publication_audit set detail = regexp_replace(detail::text, 'bob@example\.com', 'erased user', 'gi')::jsonb where calendar_id = ${id}`))).toMatch(
      /append-only: UPDATE/,
    );
    await db.transaction(async (tx) => {
      await tx.execute(sql`select set_config('moks.erased_address', 'bob@example.com', true)`);
      await tx.execute(sql`update seo_publication_audit set detail = regexp_replace(detail::text, 'bob@example\.com', 'erased user', 'gi')::jsonb where calendar_id = ${id}`);
    });
    const [rec] = await auditOf(id);
    expect(rec!.detail).toMatchObject({ note: "Asked xerased user." });
  });
});

describe("migration 0110", () => {
  const statements = (file: string) =>
    fs
      .readFileSync(file, "utf8")
      .split("--> statement-breakpoint")
      .map((x) => x.trim())
      .filter(Boolean);
  const UP = path.resolve(migrationsDir(), "0110_publication_audit_strict.sql");
  const DOWN = path.resolve(migrationsDir(), "..", "rollback", "0110_publication_audit_strict.down.sql");

  it("applies, rolls back to the 0107 trigger and applies again; delete stays refused either way", async () => {
    const pg = new PGlite();
    const mdb = drizzle(pg, { schema }) as unknown as Db;
    try {
      await migrateDb(mdb);
      const run = async (file: string) => {
        for (const stmt of statements(file)) await mdb.execute(sql.raw(stmt));
      };
      const refused = (q: Promise<unknown>) => q.then(() => false, () => true);
      const swap = (from: string, to: string) => mdb.execute(sql`update seo_publication_audit set detail = jsonb_build_object('note', ${to}::text) where detail ->> 'note' = ${from}`);
      await mdb.execute(sql`insert into seo_publication_audit (calendar_id, event, actor, actor_id, detail) values (gen_random_uuid(), 'approved', 'a@example.com', 'a', '{"note": "eve@example.com"}')`);
      expect(rowsOf(await mdb.execute(sql`select 1 from schema_migrations where name = '0110_publication_audit_strict.sql'`))).toHaveLength(1);
      expect(await refused(swap("eve@example.com", "mallory@example.com"))).toBe(true);

      await run(DOWN);
      expect(rowsOf(await mdb.execute(sql`select 1 from schema_migrations where name = '0110_publication_audit_strict.sql'`))).toHaveLength(0);
      expect(await refused(swap("eve@example.com", "mallory@example.com"))).toBe(false); // the 0107 behaviour, back
      expect(await refused(mdb.execute(sql`delete from seo_publication_audit`))).toBe(true);

      await run(UP);
      await run(UP); // applying it twice is harmless
      expect(await refused(swap("mallory@example.com", "eve@example.com"))).toBe(true);
      await swap("mallory@example.com", "erased user");
      expect(await refused(mdb.execute(sql`delete from seo_publication_audit`))).toBe(true);
      expect(await refused(mdb.execute(sql`truncate seo_publication_audit`))).toBe(true);
    } finally {
      await pg.close();
    }
  }, 60_000);
});

// --- Settings, pause and resume audits commit with their change ----------------------------------------------------

describe("settings, pause and resume audits commit with the change (KAN-184, G-EV-4)", () => {
  it("a pause whose audit cannot be written does not pause", async () => {
    await failInserts("audit_log", "action", "editorial.pause");
    expect(await refusal(settings.setPaused(true, "Incident", ADMIN))).toMatch(/kan184/);
    expect((await settings.getEditorialSettings()).paused).toBe(false);
  });

  it("pause and resume write their audit in the change's transaction, as warning and notice", async () => {
    await settings.setPaused(true, "Incident", ADMIN);
    await settings.setPaused(true, "Still the incident", ADMIN); // no change of state: no second pause entry
    await settings.setPaused(false, "", ADMIN);
    expect(await auditLog("editorial.pause")).toEqual([expect.objectContaining({ severity: "warning", detail: { reason: "Incident" } })]);
    expect(await auditLog("editorial.resume")).toEqual([expect.objectContaining({ severity: "notice" })]);
  });

  it("a settings save writes before/after with the save; a failed audit leaves the old settings", async () => {
    const current = await settings.getEditorialSettings();
    await settings.saveEditorialSettings({ ...current, limits: { ...current.limits, perDay: 3 } }, ADMIN);
    const [entry] = await auditLog("editorial.settings.update");
    expect(entry).toMatchObject({ severity: "notice" });
    expect((entry!.detail as { after: { limits: { perDay: number } } }).after.limits.perDay).toBe(3);

    await failInserts("audit_log", "action", "editorial.settings.update");
    const now = await settings.getEditorialSettings();
    expect(await refusal(settings.saveEditorialSettings({ ...now, limits: { ...now.limits, perDay: 7 } }, ADMIN))).toMatch(/kan184/);
    expect((await settings.getEditorialSettings()).limits.perDay).toBe(3);
  });
});

// --- Optimization drafts: the approval at scheduling time is required -------------------------------------------------

describe("an optimization draft approved for later is scheduled only with its governance record (KAN-184)", () => {
  async function titleDraft() {
    const [p] = await db
      .insert(schema.post)
      .values({
        collection: "blog",
        slug: "live-post",
        title: "Live post about Kubernetes DNS",
        description: "A live post about Kubernetes DNS timeouts and how to fix them in practice.",
        body: BODY,
        category: "kubernetes",
        tags: ["kubernetes"],
        contentType: "tutorial",
        status: "published",
        authorId: "admin",
        publishedAt: new Date("2026-01-01T00:00:00Z"),
        version: 1,
      })
      .returning();
    const change = {
      id: "c1",
      type: "title",
      location: { blockId: null, headingPath: null, field: "seoTitle" },
      before: "Live post about Kubernetes DNS",
      after: "Kubernetes DNS timeouts: causes and fixes",
      rationale: "Clearer title.",
      evidenceRef: [],
      sourceUrls: [],
      origin: "rules",
      decision: "accepted",
      edited: null,
      flags: [],
    };
    const snapshot = { title: p!.title, description: p!.description, seoTitle: null, seoDescription: null, body: BODY, collection: "blog", slug: "live-post", version: 1 };
    const [d] = rowsOf<{ id: string }>(
      await db.execute(sql`insert into seo_drafts (article_id, collection, kind, status, base_version, base_snapshot, changes, trigger)
        values (${p!.id}, 'blog', 'optimize', 'ready_for_review', 1, ${JSON.stringify(snapshot)}::jsonb, ${JSON.stringify([change])}::jsonb, 'manual') returning id`),
    );
    return { draftId: d!.id, postId: p!.id };
  }
  const draftRow = async (id: string) => rowsOf<{ status: string; scheduled_for: string | null }>(await db.execute(sql`select status, scheduled_for from seo_drafts where id = ${id}`))[0]!;
  const draftAudit = async (id: string) => rowsOf<{ event: string; detail: Record<string, unknown> }>(await db.execute(sql`select event, detail from seo_publication_audit where draft_id = ${id} order by created_at`));

  it("Approve, publish later: the schedule, its record and its audit entry commit together", async () => {
    const { draftId } = await titleDraft();
    const later = new Date(Date.now() + 3 * 3600_000).toISOString();
    await expect(seoPublish.approveDraft(draftId, ADMIN, { publishAt: later })).resolves.toMatchObject({ status: "scheduled" });
    expect((await draftRow(draftId)).status).toBe("scheduled");
    expect((await draftAudit(draftId)).map((r) => r.event)).toEqual(["approved"]);
    expect(await auditLog("seo.draft.schedule")).toHaveLength(1);
  });

  it("is not scheduled when its governance record cannot be written (fail closed)", async () => {
    const { draftId } = await titleDraft();
    await failInserts("seo_publication_audit", "event", "approved");
    const later = new Date(Date.now() + 3 * 3600_000).toISOString();
    // On master the record was best effort: the draft was scheduled to publish with no approval on record.
    expect(await refusal(seoPublish.approveDraft(draftId, ADMIN, { publishAt: later }))).toMatch(/kan184/);
    expect(await draftRow(draftId)).toMatchObject({ status: "ready_for_review", scheduled_for: null });
    expect(await auditLog("seo.draft.schedule")).toEqual([]);
  });

  it("the agent's approval (crewai) is not stored without its governance record", async () => {
    const { draftId } = await titleDraft();
    await failInserts("seo_publication_audit", "event", "approved");
    expect(await refusal(seoPublish.recordApproval(draftId, ADMIN))).toMatch(/kan184/);
    expect(rowsOf(await db.execute(sql`select 1 from seo_draft_approvals where draft_id = ${draftId}`))).toEqual([]);
  });

  it("an API key never approves a change to a live post", async () => {
    const { draftId } = await titleDraft();
    await expect(seoPublish.approveDraft(draftId, API_KEY)).rejects.toMatchObject({ status: 403 });
    expect((await draftRow(draftId)).status).toBe("ready_for_review");
  });
});
