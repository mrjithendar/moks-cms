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

const ledger = await import("@/lib/editorial/stage-checkpoints");
const publication = await import("@/lib/editorial/publication");
const pipeline = await import("@/lib/editorial/pipeline");
const eligibility = await import("@/lib/editorial/eligibility");
const cal = await import("@/lib/seo-intel/calendar");
const posts = await import("@/lib/posts");
const { evidenceRows } = await import("@/lib/lab/evidence-ingest");
const { handleCallback } = await import("@/lib/seo-agent/internal-server");
const { migrationsDir } = await import("@/db/migrate");

/**
 * KAN-206 (D-411): the web app's half of recovering interrupted workflows and replaying failed stages.
 *
 * - REAL: PostgreSQL (PGlite) with every migration (0122 included), the stage ledger and its callback route, the replay
 *   and reconciliation functions with their audit entries, the publication approval and eligibility code.
 * - STUBBED: the SEO agent (fetch: a replay request is recorded and answered with a queued run; nothing runs), R2.
 * - The agent's half (classification, resume, reconciliation, circuit breaker, retry budget, failover) is
 *   seo-agent/tests/test_flow_recovery.py.
 */

const ADMIN = { id: "admin", role: "admin" as const, label: "admin@example.com" };
const API_KEY = { id: "admin", role: "admin" as const, label: "api:k3y9" };
const NOW = new Date("2027-06-15T04:30:00Z");
const TOKEN = "c".repeat(40);
const D1 = "1".repeat(64);
const D2 = "2".repeat(64);
let db: Db;
const realCritical = eligibility.gates.critical;
let replays: { path: string; body: Record<string, unknown> }[] = [];
let agentDown = false;
const env = { ...process.env };

beforeEach(async () => {
  db = await freshDb();
  replays = [];
  agentDown = false;
  Object.assign(process.env, { SEO_ORCHESTRATOR: "crewai", SEO_AGENT_URL: "http://agent.test", SEO_AGENT_TOKEN: "test-token", SITE_URL: "https://jithendar.com" });
  await db.insert(schema.user).values([{ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" }]);
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const u = new URL(String(url));
    if (u.pathname.endsWith("/replay")) {
      if (agentDown) return new Response(JSON.stringify({ detail: "agent down" }), { status: 503, headers: { "Content-Type": "application/json" } });
      replays.push({ path: u.pathname, body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
      return new Response(JSON.stringify({ run_id: crypto.randomUUID(), status: "queued", existing: false }), { status: 202, headers: { "Content-Type": "application/json" } });
    }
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

const callback = (body: unknown) => handleCallback("POST", "/internal/seo-agent/flows/stage-checkpoints", `Bearer ${TOKEN}`, body, { ...process.env, SEO_AGENT_CALLBACK_TOKEN: TOKEN }, {});
const op = async (body: Record<string, unknown>) => {
  const r = (await callback(body)) as { status: number; body: { result: unknown } };
  expect(r.status).toBe(200);
  return r.body.result as never;
};

async function flowRun(status = "succeeded", extra: { idempotency_key?: string; trigger_run_id?: string } = {}) {
  const id = crypto.randomUUID();
  await db.execute(sql`insert into seo_flow_runs (run_id, flow_name, target_id, status, inputs, triggered_by, idempotency_key, trigger_run_id)
    values (${id}, 'draft_topic_flow', 'site', ${status}, '{}'::jsonb, 'manual', ${extra.idempotency_key ?? null}, ${extra.trigger_run_id ?? null})`);
  return id;
}

/** research → draft (side effect, keyed) → check, all committed, for one run's lineage. */
async function ledgerOf(runId: string, articleId: string | null = null) {
  const lineage = `run:${runId}`;
  const stages = [
    { stage: "research", stage_order: 0, idempotency_key: null, effect: null },
    { stage: "draft", stage_order: 1, idempotency_key: `draft:${lineage}`, effect: "draft" },
    { stage: "check", stage_order: 2, idempotency_key: null, effect: null },
  ];
  for (const s of stages) {
    await op({ op: "start", lineage, run_id: runId, attempt: 1, input_digest: D1, article_id: articleId, ...s });
    await op({ op: "commit", lineage, run_id: runId, attempt: 1, stage: s.stage, output_ref: { [s.stage]: "ok" } });
  }
  return lineage;
}

const statuses = async (lineage: string) =>
  rowsOf<{ stage: string; status: string; invalidated_reason: string | null }>(await db.execute(sql`select stage, status, invalidated_reason from seo_flow_stage_checkpoints where lineage = ${lineage} order by stage_order, created_at`));
const audits = async (action: string) => rowsOf<{ actor: string; target: string; severity: string; detail: Record<string, unknown> }>(await db.execute(sql`select actor, target, severity, detail from audit_log where action = ${action}`));

async function evidence(articleId: string, revisionId: string | null = null) {
  const [r] = rowsOf<{ id: string }>(
    await db.execute(sql`insert into lab_signed_evidence (article_id, revision_id, job_uid, attempt, target, mode, kind, status, envelope, envelope_sha256, cms_sig, countersigned_at)
      values (${articleId}, ${revisionId}, ${crypto.randomUUID()}, 1, 'linux-lab', 'sandbox', 'container', 'accepted', '{}'::jsonb, 'x', ${"a".repeat(64)}, now()) returning id::text as id`),
  );
  return r!.id;
}

// --- Migration ------------------------------------------------------------------------------------------------------------

describe("migration 0122 (KAN-206)", () => {
  const statements = (file: string) =>
    fs
      .readFileSync(file, "utf8")
      .split("--> statement-breakpoint")
      .map((x) => x.trim())
      .filter(Boolean);
  const UP = path.resolve(migrationsDir(), "0122_flow_recovery.sql");
  const DOWN = path.resolve(migrationsDir(), "..", "rollback", "0122_flow_recovery.down.sql");
  const run = async (file: string) => {
    for (const stmt of statements(file)) await db.execute(sql.raw(stmt));
  };
  const hasTable = async (name: string) => rowsOf(await db.execute(sql`select 1 from information_schema.tables where table_name = ${name}`)).length > 0;
  const hasColumn = async (table: string, column: string) => rowsOf(await db.execute(sql`select 1 from information_schema.columns where table_name = ${table} and column_name = ${column}`)).length > 0;

  it("is additive, applies twice, keeps one committed effect per key, and rolls back cleanly", async () => {
    expect(await hasTable("seo_flow_stage_checkpoints")).toBe(true);
    expect(await hasColumn("lab_signed_evidence", "invalidated_at")).toBe(true);
    const runId = await flowRun();
    await ledgerOf(runId);
    // A second committed row with the same effect key is refused by the table itself.
    await expect(
      db.execute(sql`insert into seo_flow_stage_checkpoints (lineage, run_id, stage, attempt, input_digest, idempotency_key, status) values ('run:x', 'x', 'draft', 1, ${D1}, ${`draft:run:${runId}`}, 'committed')`),
    ).rejects.toThrow();
    await expect(db.execute(sql`insert into seo_flow_stage_checkpoints (lineage, run_id, stage, attempt, input_digest, status) values ('run:x', 'x', 'Bad Stage', 1, ${D1}, 'started')`)).rejects.toThrow();
    await run(UP); // idempotent
    expect(rowsOf(await db.execute(sql`select count(*)::int as n from seo_flow_stage_checkpoints`))).toEqual([{ n: 3 }]);
    await run(DOWN);
    expect(await hasTable("seo_flow_stage_checkpoints")).toBe(false);
    expect(await hasColumn("lab_signed_evidence", "invalidated_at")).toBe(false);
    expect(await hasTable("seo_flow_checkpoints")).toBe(true); // D-391's research checkpoints stay
    expect(rowsOf(await db.execute(sql`select 1 from schema_migrations where name = '0122_flow_recovery.sql'`))).toHaveLength(0);
    // The evidence reader still works without the column (to_jsonb).
    const id = await evidence("article-x");
    expect((await evidenceRows([id], db)).get(id)?.status).toBe("accepted");
    await run(UP);
    expect(await hasTable("seo_flow_stage_checkpoints")).toBe(true);
  });
});

// --- The agent's ledger callback ----------------------------------------------------------------------------------------

describe("the stage ledger callback (KAN-206)", () => {
  it("records one durable effect: a commit delivered twice and a second attempt under the same key are duplicates", async () => {
    const runId = await flowRun("running");
    const lineage = `run:${runId}`;
    const draft = { lineage, run_id: runId, stage: "draft", stage_order: 1, input_digest: D1, idempotency_key: "draft:k1", effect: "draft" };
    await op({ op: "start", attempt: 1, ...draft });
    expect(await op({ op: "start", attempt: 1, ...draft })).toMatchObject({ status: "started" }); // the same start again: one row
    expect(await op({ op: "commit", lineage, run_id: runId, stage: "draft", attempt: 1, output_ref: { draftId: "d1" } })).toMatchObject({ status: "committed", duplicate: false });
    expect(await op({ op: "commit", lineage, run_id: runId, stage: "draft", attempt: 1, output_ref: { draftId: "d2" } })).toMatchObject({ duplicate: true, output_ref: { draftId: "d1" } });
    await op({ op: "start", attempt: 2, ...draft });
    expect(await op({ op: "commit", lineage, run_id: runId, stage: "draft", attempt: 2, output_ref: { draftId: "d3" } })).toMatchObject({ status: "reconciled", duplicate: true, output_ref: { draftId: "d1" } });
    expect(await op({ op: "effect", idempotency_key: "draft:k1" })).toMatchObject({ status: "committed", output_ref: { draftId: "d1" } });
    expect(rowsOf(await db.execute(sql`select count(*)::int as n from seo_flow_stage_checkpoints where status = 'committed'`))).toEqual([{ n: 1 }]);
    // An effect nobody could confirm is counted for the alert.
    await op({ op: "start", attempt: 1, ...draft, stage: "upload", stage_order: 2, idempotency_key: "upload:1", effect: "upload" });
    await op({ op: "mark", lineage, run_id: runId, stage: "upload", attempt: 1, status: "uncertain" });
    expect(await op({ op: "count_uncertain" })).toBe(1);
    expect(((await callback({ op: "nope" })) as { status: number }).status).toBe(400);
  });

  it("changed inputs invalidate the stage and every later one, and the article's Lab evidence, without deleting anything", async () => {
    const runId = await flowRun("running");
    const lineage = await ledgerOf(runId, "post-1");
    const ev = await evidence("post-1");
    const other = await evidence("post-2");
    expect((await evidenceRows([ev], db)).get(ev)?.status).toBe("accepted");
    expect(await op({ op: "invalidate", lineage, from_order: 1, reason: "inputs_changed" })).toBe(2);
    expect(await statuses(lineage)).toEqual([
      { stage: "research", status: "committed", invalidated_reason: null },
      { stage: "draft", status: "invalidated", invalidated_reason: "inputs_changed" },
      { stage: "check", status: "invalidated", invalidated_reason: "inputs_changed" },
    ]);
    expect(((await op({ op: "latest", lineage })) as { stage: string }[]).map((r) => r.stage)).toEqual(["research"]);
    const read = await evidenceRows([ev, other], db);
    expect(read.get(ev)?.status).toBe("invalidated"); // never counts as accepted again
    expect(read.get(other)?.status).toBe("accepted"); // another article's evidence is untouched
  });

  it("invalidates only the evidence of the revision the invalidated stages made, not the article's other revisions", async () => {
    const runId = await flowRun("running");
    const lineage = `run:${runId}`;
    await op({ op: "start", lineage, run_id: runId, attempt: 1, input_digest: D1, article_id: "post-3", stage: "save", stage_order: 0, idempotency_key: "draft:d-new:x", effect: "draft" });
    await op({ op: "commit", lineage, run_id: runId, attempt: 1, stage: "save", output_ref: { draftId: "d-new" } });
    const mine = await evidence("post-3", "d-new");
    const unsigned = await evidence("post-3");
    const older = await evidence("post-3", "d-old");
    expect(await op({ op: "invalidate", lineage, from_order: 0, reason: "inputs_changed" })).toBe(1);
    const read = await evidenceRows([mine, unsigned, older], db);
    expect(read.get(mine)?.status).toBe("invalidated");
    expect(read.get(unsigned)?.status).toBe("invalidated"); // signed for no revision: it cannot be told apart
    expect(read.get(older)?.status).toBe("accepted"); // the article's other revision keeps its evidence
  });
});

// --- Replay and reconciliation --------------------------------------------------------------------------------------------

describe("a person's stage replay (KAN-206)", () => {
  it("invalidates the stage and the later ones with its audit entry, then asks the agent for the run once", async () => {
    const runId = await flowRun("failed");
    const lineage = await ledgerOf(runId);
    const r = await ledger.requestStageReplay(runId, { stage: "draft", reason: "The draft cut a section." }, ADMIN);
    expect(r).toMatchObject({ stage: "draft", invalidated: 2, run: { status: "queued" }, agentError: null });
    expect(replays).toEqual([{ path: `/flows/runs/${runId}/replay`, body: { stage: "draft", key: r.replayId, actor: "admin@example.com" } }]);
    expect((await statuses(lineage)).map((s) => s.status)).toEqual(["committed", "invalidated", "invalidated"]);
    expect(await audits("editorial.run.replay")).toEqual([
      { actor: "admin@example.com", target: runId, severity: "notice", detail: { flow: "draft_topic_flow", stage: "draft", reason: "The draft cut a section.", replayId: r.replayId, invalidated: 2 } },
    ]);
    const view = await ledger.stageReplayView(runId);
    expect(view).toMatchObject({ run: { id: runId, status: "failed" }, lineage, history: [{ action: "editorial.run.replay", actor: "admin@example.com" }] });
    expect(view.stages).toHaveLength(3); // invalidated rows are kept
    // The replay run itself (key replay:<run>:…, trigger_run_id = the run) reads the same lineage.
    const replayRun = await flowRun("succeeded", { idempotency_key: `replay:${runId}:${r.replayId}`, trigger_run_id: runId });
    expect((await ledger.stageReplayView(replayRun)).lineage).toBe(lineage);
  });

  it("is refused while the run is going, for a stage without a checkpoint, and while an effect waits for reconciliation", async () => {
    const going = await flowRun("running");
    await ledgerOf(going);
    await expect(ledger.requestStageReplay(going, { stage: "draft", reason: "" }, ADMIN)).rejects.toMatchObject({ status: 409 });
    const ended = await flowRun("failed");
    const lineage = await ledgerOf(ended);
    await expect(ledger.requestStageReplay(ended, { stage: "images", reason: "" }, ADMIN)).rejects.toMatchObject({ status: 404 });
    await expect(ledger.requestStageReplay(crypto.randomUUID(), { stage: "draft", reason: "" }, ADMIN)).rejects.toMatchObject({ status: 404 });
    await op({ op: "mark", lineage, run_id: ended, stage: "draft", attempt: 1, status: "uncertain" });
    await expect(ledger.requestStageReplay(ended, { stage: "check", reason: "" }, ADMIN)).rejects.toMatchObject({ status: 409, code: "needs_reconciliation" });
    expect(replays).toEqual([]);
    expect(await audits("editorial.run.replay")).toEqual([]);
    // A person settles it (audited); then the replay goes ahead.
    await ledger.resolveUncertainStage(ended, { stage: "draft", outcome: "happened", note: "The draft is in the review queue." }, ADMIN);
    expect(await audits("editorial.run.reconcile")).toEqual([
      { actor: "admin@example.com", target: ended, severity: "warning", detail: { stage: "draft", effect: "draft", outcome: "happened", note: "The draft is in the review queue." } },
    ]);
    expect((await ledger.requestStageReplay(ended, { stage: "check", reason: "" }, ADMIN)).invalidated).toBe(1);
  });

  it("keeps the invalidation when the agent is down and says so", async () => {
    agentDown = true;
    const runId = await flowRun("failed");
    const lineage = await ledgerOf(runId);
    const r = await ledger.requestStageReplay(runId, { stage: "check", reason: "" }, ADMIN);
    expect(r.run).toBeNull();
    expect(r.agentError).toBeTruthy();
    expect((await statuses(lineage)).map((s) => s.status)).toEqual(["committed", "committed", "invalidated"]);
  });
});

// --- Acceptance 2: a stale approval cannot publish ------------------------------------------------------------------------

async function cover() {
  const [m] = await db
    .insert(schema.media)
    .values({ filename: "cover.png", contentType: "image/png", storageKey: `test/${crypto.randomUUID()}.png`, storageBackend: "r2", sizeBytes: 1000, width: 1376, height: 768, alt: "Abstract cover" })
    .returning();
  return { src: `/media/${m!.id}/cover.png`, alt: "Abstract isometric illustration of a Kubernetes cluster", width: 1376, height: 768 };
}
const BODY = "## Why DNS times out\n\nCoreDNS answers slowly when ndots is high and search domains multiply every lookup.\n\n## Fix it\n\nLower ndots in the pod spec and verify with `kubectl exec`.";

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

describe("a replay with changed input cannot publish under the earlier approval (KAN-206 acceptance 2)", () => {
  it("the replayed draft makes the approval stale: eligibility holds it and the publish save is refused", async () => {
    eligibility.gates.critical = async () => [];
    const { id, postId } = await readyItem();
    await publication.approvePublication(id, ADMIN);
    const approved = async () =>
      rowsOf<{ current: boolean }>(await db.execute(sql`select approved_content_hash = editorial_content_hash(post_id) as current from seo_editorial_calendar where id = ${id}`))[0]!.current;
    expect(await approved()).toBe(true);
    const reasonsNow = async () => (await eligibility.publicationEligibility(id, { mode: "publish", now: NOW, db })).reasons.map((r) => r.code);
    expect(await reasonsNow()).not.toContain("approval_stale");
    // The drafting run's ledger, its article being the post; a person replays the draft stage with a changed brief.
    const runId = await flowRun("succeeded");
    const lineage = await ledgerOf(runId, postId);
    const ev = await evidence(postId);
    const r = await ledger.requestStageReplay(runId, { stage: "draft", reason: "The brief changed: cover NodeLocal DNSCache." }, ADMIN);
    expect(r.invalidated).toBe(2);
    expect((await evidenceRows([ev], db)).get(ev)?.status).toBe("invalidated");
    // The replayed stage saves its new draft (what the agent's draft save does to the post) and commits its checkpoint.
    await db.execute(sql`update post set body = ${`${BODY}\n\n## NodeLocal DNSCache\n\nRun a cache on every node so lookups stay local.`} where id = ${postId}`);
    const replayRunId = r.run!.id;
    await op({ op: "start", lineage, run_id: replayRunId, attempt: 1, stage: "draft", stage_order: 1, input_digest: D2, idempotency_key: `draft:${lineage}:${replayRunId}`, effect: "draft", article_id: postId });
    await op({ op: "commit", lineage, run_id: replayRunId, attempt: 1, stage: "draft", output_ref: { draftId: "d2" } });
    // The approval no longer covers the post: it cannot publish, by the scheduled path or a save.
    expect(await approved()).toBe(false);
    expect(await reasonsNow()).toContain("approval_stale");
    await expect(posts.publishPost(API_KEY, postId, { publishedAt: "2027-07-01T05:30:00.000Z" }, {}, NOW)).rejects.toMatchObject({ status: 409, issues: [expect.stringContaining("approve it again")] });
    expect(rowsOf<{ status: string }>(await db.execute(sql`select status from post where id = ${postId}`))[0]!.status).toBe("draft");
  });
});
