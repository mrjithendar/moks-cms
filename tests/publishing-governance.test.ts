import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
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
const governance = await import("@/lib/editorial/governance");
const cal = await import("@/lib/seo-intel/calendar");
const posts = await import("@/lib/posts");
const { pushPostFile } = await import("@/lib/post-files");
const { migrateDb, migrationsDir } = await import("@/db/migrate");

/**
 * Phase 12, publishing governance (D-354).
 *
 * - REAL: PostgreSQL (PGlite) with every migration, the eligibility check, the publishing transactions, the publish
 *   requests, the Git import and the append-only audit table.
 * - MOCKED: the SEO agent (fetch answers 503 for publication attempts, so the web app publishes inline), R2, Next's
 *   cache. No LiteLLM call is made.
 */

const ADMIN = { id: "admin", role: "admin" as const, label: "admin@example.com" };
const NOW = new Date("2027-06-15T04:30:00Z");
let db: Db;
const env = { ...process.env };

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

async function runningImage(postId: string) {
  const [j] = await db.insert(schema.mediaGenerationJob).values({ kind: "image", userId: "admin", status: "running", purpose: "illustration", prompt: "an illustration", postId, heartbeatAt: new Date() }).returning();
  return j!.id;
}
const finishJob = (id: string) => db.update(schema.mediaGenerationJob).set({ status: "completed", completedAt: new Date() }).where(eq(schema.mediaGenerationJob.id, id));
const postOf = async (id: string) => rowsOf<{ status: string; body: string; version: number }>(await db.execute(sql`select status, body, version from post where id = ${id}`))[0]!;
const auditOf = async (calendarId: string) =>
  rowsOf<{ event: string; actor: string; actor_id: string | null; post_version: number | null; content_hash: string | null; publication_id: string | null; detail: Record<string, unknown> }>(
    await db.execute(sql`select event, actor, actor_id, post_version, content_hash, publication_id, detail from seo_publication_audit where calendar_id = ${calendarId} order by created_at, id`),
  );
const textHash = async (postId: string) => rowsOf<{ h: string }>(await db.execute(sql`select editorial_text_hash(${postId}::uuid) as h`))[0]!.h;
const requestOf = async (id: string) => rowsOf<{ at: string | null; text_hash: string | null }>(await db.execute(sql`select publish_request_at as at, publish_request_text_hash as text_hash from seo_editorial_calendar where id = ${id}`))[0]!;

// --- The governance status ---------------------------------------------------------------------------------------------

describe("the governance status (pure)", () => {
  const base = { draft: "drafting", publication: "not_scheduled", postStatus: "draft", rejected: false, cancelled: false } as const;
  it("maps the stored lifecycle to the ten statuses without a new stored state", () => {
    expect(governance.governanceStatus({ ...base })).toBe("draft");
    expect(governance.governanceStatus({ ...base, draft: "ready_for_review" })).toBe("awaiting_review");
    expect(governance.governanceStatus({ ...base, publication: "awaiting_approval" })).toBe("awaiting_review");
    expect(governance.governanceStatus({ ...base, draft: "rejected", rejected: true })).toBe("changes_requested");
    expect(governance.governanceStatus({ ...base, draft: "approved", publication: "approved" })).toBe("approved");
    expect(governance.governanceStatus({ ...base, publication: "scheduled", postStatus: "scheduled" })).toBe("scheduled");
    expect(governance.governanceStatus({ ...base, publication: "publishing" })).toBe("publishing");
    expect(governance.governanceStatus({ ...base, publication: "published", postStatus: "published" })).toBe("published");
    expect(governance.governanceStatus({ ...base, publication: "failed" })).toBe("failed");
    expect(governance.governanceStatus({ ...base, publication: "cancelled", cancelled: true })).toBe("withdrawn");
    expect(governance.governanceStatus({ ...base, publication: "published", postStatus: "archived" })).toBe("archived");
    expect(Object.keys(governance.GOVERNANCE_LABELS)).toEqual([...governance.GOVERNANCE_STATUSES]);
  });
});

// --- Revision-bound approval and the immutable audit ------------------------------------------------------------------

describe("the immutable publication audit", () => {
  it("records the approval with the exact revision it covers, and the publication in the same transaction", async () => {
    const { id, postId } = await readyItem();
    await publication.approvePublication(id, ADMIN, { note: "Reads well." });
    const [approved] = await auditOf(id);
    const [cal1] = rowsOf<{ approved_content_hash: string }>(await db.execute(sql`select approved_content_hash from seo_editorial_calendar where id = ${id}`));
    expect(approved).toMatchObject({ event: "approved", actor: "admin@example.com", content_hash: cal1!.approved_content_hash, detail: { source: "approve", note: "Reads well." } });
    expect(approved!.post_version).toBe((await postOf(postId)).version);

    const saved = await posts.publishPost(ADMIN, postId, { publishedAt: NOW.toISOString() }, {}, NOW);
    expect(saved.status).toBe("published");
    const events = (await auditOf(id)).map((r) => r.event);
    expect(events).toEqual(expect.arrayContaining(["approved", "published"]));
    const published = (await auditOf(id)).find((r) => r.event === "published")!;
    const [attempt] = rowsOf<{ id: string }>(await db.execute(sql`select id from seo_publications where calendar_id = ${id} and status = 'published'`));
    expect(published.publication_id).toBe(attempt!.id);
  });

  it("records written in one transaction keep the order they were written in (not the transaction's start time)", async () => {
    const { id } = await readyItem();
    const order = ["approved", "publish_requested", "published", "verified", "follow_up_done", "approval_cleared", "approved", "published"] as const;
    for (let round = 0; round < 5; round++) {
      await db.transaction(async (tx) => {
        for (const event of order) await governance.appendPublicationAudit(tx, { calendarId: id, event, actor: { label: "admin@example.com" } });
      });
    }
    const rows = rowsOf<{ event: string; created_at: string }>(await db.execute(sql`select event, created_at from seo_publication_audit where calendar_id = ${id} order by created_at, id`));
    expect(rows.map((r) => r.event)).toEqual(Array.from({ length: 5 }, () => [...order]).flat());
    const times = rows.map((r) => new Date(r.created_at).getTime());
    expect(new Set(rows.map((r) => String(r.created_at))).size).toBe(rows.length);
    expect([...times].sort((a, b) => a - b)).toEqual(times);
  });

  it("refuses to change, delete or truncate a record", async () => {
    const { id } = await readyItem();
    await publication.approvePublication(id, ADMIN);
    const refusal = async (q: Promise<unknown>) => {
      const err = await q.then(() => null, (e: unknown) => e as { message?: string; cause?: { message?: string } });
      return `${err?.cause?.message ?? ""} ${err?.message ?? ""}`;
    };
    expect(await refusal(db.execute(sql`update seo_publication_audit set actor = 'someone else' where calendar_id = ${id}`))).toMatch(/append-only: UPDATE/);
    expect(await refusal(db.execute(sql`delete from seo_publication_audit where calendar_id = ${id}`))).toMatch(/append-only: DELETE/);
    expect(await refusal(db.execute(sql`truncate seo_publication_audit`))).toMatch(/append-only: TRUNCATE/);
    expect(await refusal(db.execute(sql`update seo_publication_audit set event = 'published' where calendar_id = ${id}`))).toMatch(/append-only: UPDATE/);
    expect(await refusal(db.execute(sql`update seo_publication_audit set actor = 'erased user', content_hash = 'other' where calendar_id = ${id}`))).toMatch(/append-only: UPDATE/);
    expect(await refusal(db.execute(sql`update seo_publication_audit set actor = 'erased user', created_at = now() - interval '1 day' where calendar_id = ${id}`))).toMatch(/append-only: UPDATE/);
    expect(await auditOf(id)).toHaveLength(1);
  });

  it("allows only a personal-data erasure to replace who acted; what happened stays", async () => {
    const { id } = await readyItem();
    await publication.approvePublication(id, ADMIN, { note: "Checked with eve@example.com first." });
    const [before] = await auditOf(id);
    const refusal = async (q: Promise<unknown>) => {
      const err = await q.then(() => null, (e: unknown) => e as { message?: string; cause?: { message?: string } });
      return `${err?.cause?.message ?? ""} ${err?.message ?? ""}`;
    };
    // Not an erasure: dropping the account id but keeping the name, or rewriting the detail around the words.
    expect(await refusal(db.execute(sql`update seo_publication_audit set actor_id = null where calendar_id = ${id}`))).toMatch(/append-only: UPDATE/);
    expect(await refusal(db.execute(sql`update seo_publication_audit set detail = '{"note": "erased user approved nothing"}'::jsonb where calendar_id = ${id}`))).toMatch(/append-only: UPDATE/);
    expect(await refusal(db.execute(sql`update seo_publication_audit set actor = 'erased user', detail = '{}'::jsonb where calendar_id = ${id}`))).toMatch(/append-only: UPDATE/);
    // The erasure itself (lib/privacy/service.ts): who acted, and their address in the detail.
    await db.execute(sql`update seo_publication_audit set actor_id = null, actor = 'erased user' where calendar_id = ${id}`);
    await db.execute(sql`update seo_publication_audit set detail = regexp_replace(detail::text, 'eve@example\.com', 'erased user', 'gi')::jsonb where calendar_id = ${id}`);
    const [after] = await auditOf(id);
    expect(after).toMatchObject({ event: before!.event, actor: "erased user", actor_id: null, content_hash: before!.content_hash, post_version: before!.post_version, detail: { note: "Checked with erased user first." } });
  });

  it("two simultaneous publishes of one post leave one publication and one published record", async () => {
    const { id, postId } = await readyItem();
    const results = await Promise.allSettled([
      posts.publishPost(ADMIN, postId, { publishedAt: NOW.toISOString() }, {}, NOW),
      posts.publishPost(ADMIN, postId, { publishedAt: NOW.toISOString() }, {}, NOW),
    ]);
    expect(results.some((r) => r.status === "fulfilled")).toBe(true);
    expect(rowsOf(await db.execute(sql`select 1 from seo_publications where calendar_id = ${id} and status = 'published'`))).toHaveLength(1);
    expect((await auditOf(id)).filter((r) => r.event === "published")).toHaveLength(1);
  });

  it("a rejection clears the approval and is recorded; the view shows the governance status and the records", async () => {
    const { id } = await readyItem();
    await publication.approvePublication(id, ADMIN);
    await publication.rejectDraft(id, ADMIN, "The fix needs a rollback step.");
    expect((await auditOf(id)).map((r) => r.event)).toEqual(["approved", "approval_cleared"]);
    const view = (await publication.publicationView(id, ADMIN))!;
    expect(view.governance.status).toBe("changes_requested");
    expect(view.governance.label).toBe("Changes requested");
    expect(view.labels.audit).toBe(governance.AUDIT_EVENT_LABELS);
    expect(view.labels.audit.approval_cleared).toBe("Approval cleared");
    expect(view.governance.audit.map((r) => r.event)).toEqual(["approval_cleared", "approved"]);
    const older = await governance.publicationAuditOf(id, { before: view.governance.audit[0]!.at });
    expect(older.map((r) => r.event)).toEqual(["approved"]);
  });

  it("an edit after the approval makes it stale: an API key's publish is refused and nothing is published", async () => {
    const { id, postId } = await readyItem();
    await publication.approvePublication(id, ADMIN);
    await db.execute(sql`update post set body = body || ${"\n\nOne more paragraph added after the approval."} where id = ${postId}`);
    const key = { id: "admin", role: "admin" as const, label: "api:k3y9" };
    await expect(posts.publishPost(key, postId, { publishedAt: NOW.toISOString() }, {}, NOW)).rejects.toMatchObject({ status: 409 });
    expect((await postOf(postId)).status).toBe("draft");
    expect((await auditOf(id)).map((r) => r.event)).toEqual(["approved"]);
  });
});

// --- Publish requests bound to the text (row 24, G-QC-4) ------------------------------------------------------------

describe("a queued publish request is bound to the text it approved (D-354)", () => {
  it("is withdrawn when the text changes while it waits; nothing is published", async () => {
    const { id, postId } = await readyItem();
    const job = await runningImage(postId);
    const saved = await posts.publishPost(ADMIN, postId, { publishedAt: NOW.toISOString() }, {}, NOW);
    expect(saved.queued).toBeTruthy();
    expect((await requestOf(id)).text_hash).toBe(await textHash(postId));
    expect((await auditOf(id)).map((r) => r.event)).toEqual(["publish_requested"]);

    await db.execute(sql`update post set body = body || ${"\n\nA paragraph the requester never saw."} where id = ${postId}`);
    await finishJob(job);
    expect(await publication.publishRequestsTick(NOW)).toMatchObject({ done: 0, withdrawn: 1 });
    expect((await postOf(postId)).status).toBe("draft");
    expect((await requestOf(id)).at).toBeNull();
    expect((await requestOf(id)).text_hash).toBeNull();
    const withdrawn = (await auditOf(id)).find((r) => r.event === "publish_request_withdrawn")!;
    expect(String(withdrawn.detail.reason)).toMatch(/text changed after admin@example.com asked to publish it/);
    expect((await auditOf(id)).some((r) => r.event === "published")).toBe(false);
  });

  it("is carried out when only images were added while it waited", async () => {
    const { id, postId } = await readyItem();
    const job = await runningImage(postId);
    await posts.publishPost(ADMIN, postId, { publishedAt: NOW.toISOString() }, {}, NOW);
    const before = await textHash(postId);
    const img = (await cover()).src;
    await db.execute(sql`update post set body = ${BODY.replace("## Fix it", `![A diagram of the DNS lookup path](${img})\n\n## Fix it`)} where id = ${postId}`);
    expect(await textHash(postId)).toBe(before);
    await finishJob(job);
    expect(await publication.publishRequestsTick(NOW)).toMatchObject({ done: 1, withdrawn: 0 });
    expect((await postOf(postId)).status).toBe("published");
    expect((await auditOf(id)).map((r) => r.event)).toEqual(expect.arrayContaining(["publish_requested", "approved", "published"]));
  });

  it("a request from before the binding (no stored text) keeps the old behaviour", async () => {
    const { id, postId } = await readyItem();
    const job = await runningImage(postId);
    await posts.publishPost(ADMIN, postId, { publishedAt: NOW.toISOString() }, {}, NOW);
    await db.execute(sql`update seo_editorial_calendar set publish_request_text_hash = null where id = ${id}`);
    await finishJob(job);
    expect(await publication.publishRequestsTick(NOW)).toMatchObject({ done: 1 });
  });

  it("the publishing transaction refuses a save whose text is not the text the request approved", async () => {
    const { id, postId } = await readyItem();
    await expect(posts.publishPost(ADMIN, postId, { publishedAt: NOW.toISOString() }, { requestTextHash: "not-the-text" }, NOW)).rejects.toMatchObject({ status: 409, issues: ["request_text_changed"] });
    expect((await postOf(postId)).status).toBe("draft");
    expect((await auditOf(id)).some((r) => r.event === "published" || r.event === "approved")).toBe(false);
  });
});

// --- G-SEC-1: Git pushes with and without publish rights --------------------------------------------------------------

describe("an article pushed from Git (G-SEC-1)", () => {
  const mdx = (slug: string, extra = "") =>
    `---\ntitle: Rotating cert-manager certificates without surprises\nslug: ${slug}\ndescription: A description that is comfortably longer than fifty characters for the schema.\nauthor: admin\ncategory: kubernetes\ncontentType: tutorial\nstatus: published\npublishedAt: 2026-10-27T18:00:00+05:30\n${extra}---\nIntro paragraph.\n\n## Why rotate\n\nCertificates expire.\n`;
  const brief = async (id: string) => rowsOf<{ brief: Record<string, unknown> }>(await db.execute(sql`select brief from seo_editorial_calendar where id = ${id}`))[0]!.brief;
  const approvalNeeded = async (id: string) => {
    const e = await eligibility.publicationEligibility(id, { mode: "schedule", db });
    return e.reasons.some((r) => r.code === "approval_missing" || r.code === "approval_stale");
  };

  it("from a draft-only key (posts:draft) waits for a person's approval", async () => {
    const out = await pushPostFile({ actor: ADMIN, canPublish: false }, "blog", "draft-key", mdx("draft-key"));
    const id = out.calendar!.id;
    expect(await brief(id)).toMatchObject({ source: "git", git_publish_rights: false });
    expect(governance.gitSelfApproved(await brief(id))).toBe(false);
    expect(await approvalNeeded(id)).toBe(true);
  });

  it("from an admin's key with posts:write keeps D-223: the push is the approval", async () => {
    const out = await pushPostFile({ actor: ADMIN, canPublish: true }, "blog", "write-key", mdx("write-key"));
    const id = out.calendar!.id;
    expect(await brief(id)).toMatchObject({ source: "git", git_publish_rights: true });
    expect(await approvalNeeded(id)).toBe(false);
  });

  it("a later push with a draft-only key takes the exemption away", async () => {
    const out = await pushPostFile({ actor: ADMIN, canPublish: true }, "blog", "repush", mdx("repush"));
    const id = out.calendar!.id;
    expect(await brief(id)).toMatchObject({ git_publish_rights: true });
    const again = await pushPostFile({ actor: ADMIN, canPublish: false }, "blog", "repush", mdx("repush").replace("Certificates expire.", "Certificates expire, and renewals fail quietly."));
    expect(again.action).toBe("updated");
    expect(await brief(id)).toMatchObject({ git_publish_rights: false });
    expect(await approvalNeeded(id)).toBe(true);
  });

  it("a non-admin's key never has publish rights, whatever its scopes", () => {
    expect(governance.pushHasPublishRights({ actor: { role: "author" }, canPublish: true })).toBe(false);
    expect(governance.pushHasPublishRights({ actor: { role: "admin" }, canPublish: false })).toBe(false);
    expect(governance.pushHasPublishRights({ actor: { role: "admin" }, canPublish: true })).toBe(true);
  });
});

// --- Migration 0104 ---------------------------------------------------------------------------------------------------

describe("migration 0104", () => {
  const statements = (file: string) =>
    fs
      .readFileSync(file, "utf8")
      .split("--> statement-breakpoint")
      .map((x) => x.trim())
      .filter(Boolean);
  const UP = path.resolve(migrationsDir(), "0104_publishing_governance.sql");
  const DOWN = path.resolve(migrationsDir(), "..", "rollback", "0104_publishing_governance.down.sql");
  let pg: PGlite;
  let mdb: Db;
  const run = async (file: string) => {
    for (const stmt of statements(file)) await mdb.execute(sql.raw(stmt));
  };
  const hasTable = async (name: string) => rowsOf(await mdb.execute(sql`select 1 from information_schema.tables where table_name = ${name}`)).length > 0;
  const columns = async (table: string) => rowsOf<{ column_name: string }>(await mdb.execute(sql`select column_name from information_schema.columns where table_name = ${table}`)).map((r) => r.column_name);

  beforeEach(async () => {
    pg = new PGlite();
    mdb = drizzle(pg, { schema }) as unknown as Db;
    await migrateDb(mdb);
  }, 60_000);
  afterEach(async () => pg.close());

  it("applies again without error, rolls back cleanly and applies forward again", async () => {
    expect(await hasTable("seo_publication_audit")).toBe(true);
    expect(await columns("seo_editorial_calendar")).toContain("publish_request_text_hash");
    await run(UP);
    await run(DOWN);
    expect(await hasTable("seo_publication_audit")).toBe(false);
    expect(await columns("seo_editorial_calendar")).not.toContain("publish_request_text_hash");
    expect(rowsOf(await mdb.execute(sql`select 1 from pg_proc where proname = 'editorial_text_hash'`))).toHaveLength(0);
    expect(rowsOf(await mdb.execute(sql`select 1 from schema_migrations where name like '0104_%'`))).toHaveLength(0);
    await run(UP);
    expect(await hasTable("seo_publication_audit")).toBe(true);
  });

  it("gives an existing Git item publish rights only when its last push was an admin's posts:write key; publishes nothing", async () => {
    await run(DOWN);
    await mdb.execute(sql`insert into "user" (id, name, email, role) values ('owner', 'Owner', 'owner@example.com', 'admin'), ('writer', 'Writer', 'writer@example.com', 'author')`);
    await mdb.execute(sql`insert into api_key (user_id, name, prefix, hash, scopes) values
      ('owner', 'CI', 'wr1t', 'h1', array['posts:write','images:write']),
      ('owner', 'Drafts', 'dr4f', 'h2', array['posts:draft']),
      ('writer', 'Writer', 'au7h', 'h3', array['posts:write'])`);
    const mk = async (slug: string) => {
      const [p] = rowsOf<{ id: string }>(await mdb.execute(sql`insert into post (collection, slug, title, description, body, category, content_type, author_id, status) values ('blog', ${slug}, ${slug}, 'd', 'b', 'kubernetes', 'tutorial', 'owner', 'scheduled') returning id`));
      const [c] = rowsOf<{ id: string }>(
        await mdb.execute(sql`insert into seo_editorial_calendar (title, fingerprint, kind, post_id, brief) values (${slug}, ${`git:${slug}`}, 'measured', ${p!.id}, '{"source":"git"}'::jsonb) returning id`),
      );
      return { postId: p!.id, id: c!.id };
    };
    const owner = await mk("owner-push");
    const draft = await mk("draft-push");
    const author = await mk("author-push");
    const unknown = await mk("no-audit");
    const manual = rowsOf<{ id: string }>(await mdb.execute(sql`insert into seo_editorial_calendar (title, fingerprint, kind, brief) values ('manual', 'manual-1', 'measured', '{"source":"manual"}'::jsonb) returning id`))[0]!;
    const entry = (actor: string, actorId: string, target: string) => mdb.execute(sql`insert into audit_log (actor, actor_id, action, target) values (${actor}, ${actorId}, 'post.create', ${target})`);
    await entry("api:wr1t", "owner", owner.postId);
    await entry("api:dr4f", "owner", draft.postId);
    await entry("api:au7h", "writer", author.postId);
    await run(UP);
    const rights = async (id: string) => rowsOf<{ r: string | null; from: string | null }>(await mdb.execute(sql`select brief ->> 'git_publish_rights' as r, brief ->> 'git_publish_rights_from' as from from seo_editorial_calendar where id = ${id}`))[0]!;
    expect(await rights(owner.id)).toEqual({ r: "true", from: "audit_log" });
    expect(await rights(draft.id)).toEqual({ r: "false", from: "unknown" });
    expect(await rights(author.id)).toEqual({ r: "false", from: "unknown" });
    expect(await rights(unknown.id)).toEqual({ r: "false", from: "unknown" });
    expect(await rights(manual.id)).toEqual({ r: null, from: null });
    // Nothing was published, scheduled or unscheduled.
    expect(rowsOf<{ status: string }>(await mdb.execute(sql`select status from post`)).every((p) => p.status === "scheduled")).toBe(true);
    // The rollback takes the keys away again.
    await run(DOWN);
    expect(await rights(owner.id)).toEqual({ r: null, from: null });
  });

  it("editorial_text_hash ignores inline images and the cover, but not the text", async () => {
    await mdb.execute(sql`insert into "user" (id, name, email, role) values ('owner', 'Owner', 'owner@example.com', 'admin')`);
    const [post] = rowsOf<{ id: string }>(await mdb.execute(sql`insert into post (collection, slug, title, description, body, category, content_type, author_id) values ('blog', 's', 't', 'd', ${"Intro.\n\n## A\n\nText."}, 'kubernetes', 'tutorial', 'owner') returning id`));
    const h = async () => rowsOf<{ h: string }>(await mdb.execute(sql`select editorial_text_hash(${post!.id}::uuid) as h`))[0]!.h;
    const first = await h();
    await mdb.execute(sql`update post set body = ${"Intro.\n\n## A\n\n![An image](/media/x/a.png)\n\nText."}, featured_image = '{"src":"/media/y/c.png","alt":"c"}'::jsonb where id = ${post!.id}`);
    expect(await h()).toBe(first);
    await mdb.execute(sql`update post set body = ${"Intro.\n\n## A\n\nDifferent text."} where id = ${post!.id}`);
    expect(await h()).not.toBe(first);
  });
});

// --- Migration 0107 ---------------------------------------------------------------------------------------------------

describe("migration 0107 (records of drafts and corrections)", () => {
  const statements = (file: string) =>
    fs
      .readFileSync(file, "utf8")
      .split("--> statement-breakpoint")
      .map((x) => x.trim())
      .filter(Boolean);
  const UP = path.resolve(migrationsDir(), "0107_publication_audit_drafts.sql");
  const DOWN = path.resolve(migrationsDir(), "..", "rollback", "0107_publication_audit_drafts.down.sql");
  let pg: PGlite;
  let mdb: Db;
  const run = async (file: string) => {
    for (const stmt of statements(file)) await mdb.execute(sql.raw(stmt));
  };
  const count = async (where = sql`true`) => rowsOf<{ n: number }>(await mdb.execute(sql`select count(*)::int as n from seo_publication_audit where ${where}`))[0]!.n;
  const refused = (q: Promise<unknown>) => q.then(() => false, () => true);

  beforeEach(async () => {
    pg = new PGlite();
    mdb = drizzle(pg, { schema }) as unknown as Db;
    await migrateDb(mdb);
  }, 60_000);
  afterEach(async () => pg.close());

  it("applies again, keeps calendar records through a rollback and archives draft records, and the trigger stays erasure-only either way", async () => {
    await run(UP);
    await mdb.execute(sql`insert into seo_publication_audit (calendar_id, event, actor, actor_id) values (gen_random_uuid(), 'approved', 'a@example.com', 'a')`);
    await mdb.execute(sql`insert into seo_publication_audit (post_id, draft_id, event, actor) values (gen_random_uuid(), gen_random_uuid(), 'rolled_back', 'a@example.com')`);
    // Every record names a calendar item, or a draft and its post.
    expect(await refused(mdb.execute(sql`insert into seo_publication_audit (draft_id, event, actor) values (gen_random_uuid(), 'published', 'x')`))).toBe(true);
    expect(await refused(mdb.execute(sql`update seo_publication_audit set actor_id = null where actor_id = 'a'`))).toBe(true);

    await run(DOWN);
    await run(DOWN); // running it twice adds no duplicates to the archive
    expect(await count()).toBe(1);
    const archived = rowsOf<{ event: string; draft_id: string | null }>(
      await mdb.execute(sql`select event, draft_id from seo_publication_audit_0107_archive`),
    );
    expect(archived).toHaveLength(1);
    expect(archived[0]).toMatchObject({ event: "rolled_back" });
    expect(archived[0]!.draft_id).not.toBeNull();
    expect(await count(sql`event = 'approved'`)).toBe(1);
    expect(await refused(mdb.execute(sql`insert into seo_publication_audit (post_id, event, actor) values (gen_random_uuid(), 'published', 'x')`))).toBe(true);
    expect(await refused(mdb.execute(sql`update seo_publication_audit set actor_id = null where actor_id = 'a'`))).toBe(true);
    expect(await refused(mdb.execute(sql`delete from seo_publication_audit`))).toBe(true);
    await mdb.execute(sql`update seo_publication_audit set actor_id = null, actor = 'erased user' where actor_id = 'a'`);
    expect(rowsOf(await mdb.execute(sql`select 1 from schema_migrations where name like '0107_%'`))).toHaveLength(0);

    await run(UP);
    await mdb.execute(sql`insert into seo_publication_audit (post_id, draft_id, event, actor) values (gen_random_uuid(), gen_random_uuid(), 'published', 'a@example.com')`);
    expect(await count()).toBe(2);
  });
});
