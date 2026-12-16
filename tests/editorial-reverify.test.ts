/**
 * Weekly re-verification of published posts (D-291, KAN-131): which commands run again, when each post is due, the
 * callbacks reverify_published_flow calls, Re-verify, and the Calendar's Needs attention row.
 *
 * - REAL: PostgreSQL (PGlite), lib/editorial/reverify.ts, the Git lab report (its recordings are kept), NeedsAttention.
 * - MOCKED: the SEO agent's kickoff (a function passed in).
 */
import { sql } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { DEFAULT_EDITORIAL_SETTINGS } from "@/lib/editorial/policy";
import type { StuckItem } from "@/lib/editorial/stuck-alerts";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));

const rv = await import("@/lib/editorial/reverify");
const { attentionRows, NeedsAttention } = await import("@/components/editorial/NeedsAttention");
const { reverifyLine, readerLine, where } = await import("@/app/admin/posts/[id]/ReverifyPanel");

let db: Db;
beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
});
afterEach(() => setDbForTests(undefined));

const ev = (command: string, over: Record<string, unknown> = {}) => ({ id: `ev_${command.length}${String(over.mode ?? "")}`, via: "verify", mode: "sandbox", command, exit_code: 0, stdout: "", stderr: "", captured_at: "2026-12-01T00:00:00Z", run_id: "r", ...over });
const BODY = "Intro.\n\n```bash\ncmctl version --client\n```\n\n```bash\nkubectl get certificate -A\n```\n";

/** A published post with a calendar item and a draft holding these lab recordings. */
async function livePost(title: string, evidence: unknown[], body = BODY, status = "published") {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const [p] = await db.insert(schema.post).values({ collection: "blog", slug, title, description: "d", category: "kubernetes", contentType: "mdx", authorId: "admin", body, status, publishedAt: new Date("2026-12-01T00:00:00Z") }).returning();
  const [c] = rowsOf<{ id: string }>(
    await db.execute(sql`insert into seo_editorial_calendar (fingerprint, title, status, kind, post_id, brief, evidence) values (${`t:${slug}`}, ${title}, 'published', 'editorial_idea', ${p!.id}, '{}'::jsonb, '[]'::jsonb) returning id`),
  );
  await db.execute(sql`insert into seo_drafts (article_id, collection, kind, status, base_version, base_snapshot, calendar_id, document)
    values (${p!.id}, 'blog', 'new_article', 'published', 1, '{}'::jsonb, ${c!.id}, ${JSON.stringify({ lab_evidence: evidence })}::jsonb)`);
  return p!.id;
}

const row = async (postId: string) => rowsOf<Record<string, unknown>>(await db.execute(sql`select * from seo_post_reverify where post_id = ${postId}`))[0];

describe("which commands run again", () => {
  it("only the marked commands that passed, once each, while still in the post's text", () => {
    const evidence = [
      ev("cmctl version --client"),
      ev("cmctl version --client"),
      ev("kubectl get certificate -A", { mode: "k3s-ro" }),
      ev("kubectl get pods", { via: "capture" }), // the writer's capture_output call, not a marked command
      ev("cmctl renew x", { exit_code: 1 }), // it failed then: nothing to keep working
      ev("helm version"), // no longer in the post
    ];
    expect(rv.reverifyCommands(evidence, BODY).map((c) => [c.mode, c.command])).toEqual([
      ["sandbox", "cmctl version --client"],
      ["k3s-ro", "kubectl get certificate -A"],
    ]);
    expect(rv.reverifyCommands("nope", BODY)).toEqual([]);
  });

  it("since D-301: a session's blocks with their recipe, in block order, with the blocks a passing one needs (KAN-138)", () => {
    const body = "```bash\nmkdir app && cd app\nexport NAME=lab\n```\n\n```bash\nfalse-ish step\n```\n\n```bash\necho \"hi $NAME\"\n```\n\n```bash\nhelm lint .\n```\n";
    const lab = (block: number, session: string | null, outcome: string) => ({ block, session, outcome, lang: "bash", attrs: 'verify="sandbox"', expect: null, setup: [], teardown: [] });
    const evidence = [
      ev('# lab:session=demo\necho "hi $NAME"', { id: "ev_3", lab: lab(3, "demo", "passed") }),
      ev("# lab:session=demo\nmkdir app && cd app\nexport NAME=lab", { id: "ev_1", lab: lab(1, "demo", "output_mismatch") }), // needed by block 3
      ev("false-ish step  # lab:session=other", { id: "ev_2", exit_code: 1, lab: lab(2, "other", "failed") }), // its session has no passing block after it
      ev("helm lint .", { id: "ev_4", exit_code: 2, lab: lab(4, null, "passed") }), // should_fail: passed with exit 2
      ev("helm lint .", { id: "ev_4b", lab: lab(4, null, "passed") }), // the same block twice: once
      ev("kubectl get ns", { id: "ev_5", lab: lab(5, null, "passed") }), // no longer in the post
    ];
    const got = rv.reverifyCommands(evidence, body);
    expect(got.map((c) => [c.evidenceId, c.lab?.block, c.lab?.session])).toEqual([
      ["ev_1", 1, "demo"],
      ["ev_3", 3, "demo"],
      ["ev_4", 4, null],
    ]);
    expect(got[0]!.lab).toMatchObject({ attrs: 'verify="sandbox"', setup: [] });
    expect(rv.shownLine("# lab:session=demo\necho hi  # lab:export=X=(\\w+)")).toBe("echo hi");
  });

  // Phase 15 review (08-14), finding 6: the whole command must still be in the post, not only its first line.
  it("does not re-run a multi-line block whose later lines were edited since it was recorded", () => {
    const lab = (block: number) => ({ block, session: null, outcome: "passed", lang: "bash", attrs: 'verify="sandbox"', expect: null, setup: [], teardown: [] });
    const evidence = [ev("psql -c 'select 1'\npsql -c 'select 2'", { id: "ev_1", lab: lab(1) }), ev("echo a\necho b", { id: "ev_2" })];
    const same = "```bash\n  psql -c 'select 1'\n\n  psql -c 'select 2'\n```\n\n```bash\necho a\necho b\n```";
    const edited = "```bash\npsql -c 'select 1'\npsql -c 'drop table shop'\n```\n\n```bash\necho a\necho c\n```";
    expect(rv.reverifyCommands(evidence, same).map((c) => c.evidenceId)).toEqual(["ev_1", "ev_2"]);
    expect(rv.reverifyCommands(evidence, edited)).toEqual([]);
    expect(rv.commandInBody(edited, "psql -c 'select 1'")).toBe(true);
  });
});

describe("when a post is due", () => {
  const now = new Date("2026-12-14T12:00:00Z");
  const c = (postId: string, checkedAt: string | null, requestedAt: string | null = null) => ({ postId, title: postId, publishedAt: "2026-11-01T00:00:00Z", checkedAt, requestedAt });

  it("spreads the posts across the week: one per slot, a week split over the posts", () => {
    const cands = [c("a", null), c("b", "2026-12-01T00:00:00Z")];
    // 84 posts: one every 2 hours. The last scheduled claim was an hour ago, so nothing yet.
    const wait = rv.pickNext(cands, 84, now, new Date("2026-12-14T11:00:00Z"));
    expect(wait.post).toBeNull();
    expect(wait.reason).toBe("the next post is due in 1 h: one every 2 h, so the 84 published posts with lab-verified commands each get one check a week");
    // Two hours later: never checked first.
    expect(rv.pickNext(cands, 84, now, new Date("2026-12-14T10:00:00Z")).post?.postId).toBe("a");
    expect(rv.pickNext([c("b", "2026-12-01T00:00:00Z"), c("d", "2026-11-30T00:00:00Z")], 84, now, null).post?.postId).toBe("d");
  });

  it("waits a week after a post's last check, and takes a person's request first, at any time", () => {
    const recent = [c("a", "2026-12-10T00:00:00Z")];
    expect(rv.pickNext(recent, 1, now, null)).toMatchObject({ post: null, reason: "each of the 1 published post with lab-verified commands was checked in the last 7 days" });
    const asked = rv.pickNext([c("a", "2026-12-10T00:00:00Z", "2026-12-14T11:59:00Z")], 1, now, now);
    expect(asked).toMatchObject({ post: { postId: "a" }, requested: true });
    expect(rv.pickNext([], 0, now, null).reason).toMatch(/no published post has commands/);
  });
});

describe("the flow's callbacks", () => {
  it("hands out a due post with its commands, once, and stores a break without touching the post", async () => {
    const postId = await livePost("Rotating certificates", [ev("cmctl version --client"), ev("kubectl get certificate -A", { mode: "k3s-ro" })]);
    await livePost("A draft", [ev("cmctl version --client")], BODY, "draft"); // not live: never re-verified
    const next = await rv.reverifyNextCallback({ runId: "run-1" });
    expect(next.post).toMatchObject({ id: postId, title: "Rotating certificates", path: "/blog/rotating-certificates" });
    expect(next.commands?.map((x) => x.command)).toEqual(["cmctl version --client", "kubectl get certificate -A"]);
    expect(next.reason).toBe("it was never re-verified");
    // The same run asks again: the post is held, and the slot is used.
    expect(await rv.reverifyNextCallback({ runId: "run-1" })).toMatchObject({ post: null });

    const results = [
      { evidenceId: "ev_1", mode: "sandbox", command: "cmctl version --client", outcome: "passed", reason: "exit 0", exitCode: 0 },
      { evidenceId: "ev_2", mode: "k3s-ro", command: "kubectl get certificate -A", outcome: "broken", reason: "exit 1: no matches for kind Certificate", exitCode: 1 },
    ];
    expect(await rv.reverifyReportCallback({ runId: "other", postId, results })).toMatchObject({ ignored: true });
    expect(await rv.reverifyReportCallback({ runId: "run-1", postId, results })).toMatchObject({ ok: true, verdict: "broken" });
    expect(await row(postId)).toMatchObject({ verdict: "broken", run_id: null, passed: 1, broken: 1, last_run_id: "run-1" });
    const [post] = rowsOf<{ status: string; body: string }>(await db.execute(sql`select status, body from post where id = ${postId}`));
    expect(post).toEqual({ status: "published", body: BODY });

    const broken = await rv.brokenLivePosts(db);
    expect(broken).toEqual([expect.objectContaining({ id: postId, href: `/admin/posts/${postId}`, broken: 1, first: "kubectl get certificate -A" })]);
    const status = await rv.reverifyForPost(postId, db);
    expect(status).toMatchObject({ commands: 2, verdict: "broken", running: false });
    expect(reverifyLine(status!)).toMatch(/^Broken since .*The live post is unchanged/);

    // A later check that could run nothing keeps the break; one that passes clears it.
    await db.execute(sql`update seo_post_reverify set requested_at = now() where post_id = ${postId}`);
    await rv.reverifyNextCallback({ runId: "run-2" });
    await rv.reverifyReportCallback({ runId: "run-2", postId, results: results.map((r) => ({ ...r, outcome: "unchecked", reason: "the lab did not run" })), note: "The lab did not run: HTTP 503" });
    expect(await row(postId)).toMatchObject({ verdict: "broken", broken: 1, note: "The lab did not run: HTTP 503" });
    await db.execute(sql`update seo_post_reverify set requested_at = now() where post_id = ${postId}`);
    await rv.reverifyNextCallback({ runId: "run-3" });
    await rv.reverifyReportCallback({ runId: "run-3", postId, results: results.map((r) => ({ ...r, outcome: "passed" })) });
    expect(await row(postId)).toMatchObject({ verdict: "passed", broken: 0, broken_since: null });
    expect(await rv.brokenLivePosts(db)).toEqual([]);
  });

  it("keeps each result's block and session, and Needs attention shows the line readers see (D-301)", async () => {
    const postId = await livePost("Session post", [ev("cmctl version --client", { lab: { block: 1, session: "s", outcome: "passed" } })]);
    await rv.reverifyNextCallback({ runId: "run-s" });
    const results = [{ evidenceId: "ev_1", mode: "sandbox", command: "# lab:session=s\ncmctl version --client", outcome: "broken", reason: "exit 1", exitCode: 1, block: 1, session: "s" }];
    expect(await rv.reverifyReportCallback({ runId: "run-s", postId, results })).toMatchObject({ verdict: "broken" });
    expect((await rv.reverifyForPost(postId, db))!.results[0]).toMatchObject({ block: 1, session: "s" });
    expect(await rv.brokenLivePosts(db)).toEqual([expect.objectContaining({ id: postId, first: "cmctl version --client" })]);
    expect(where({ mode: "sandbox", block: 1, session: "s" })).toBe("sandbox, block 1, session s");
    expect(readerLine("# lab:session=s\ncmctl version --client")).toBe("cmctl version --client");
  });

  it("a peek says whether a run would get a post, and claims nothing (G-PERF-3)", async () => {
    expect(await rv.reverifyNextCallback({ runId: "schedule-precheck", peek: true })).toMatchObject({ post: null, due: false, posts: 0 });
    const postId = await livePost("Rotating certificates", [ev("cmctl version --client")]);
    expect(await rv.reverifyNextCallback({ runId: "schedule-precheck", peek: true })).toMatchObject({ post: null, due: true, reason: "it was never re-verified", posts: 1 });
    expect(await row(postId)).toBeUndefined(); // nothing claimed
    // Held by a live run: not due. Held by a run that ended without a report: due again, as the real call would free it.
    const runId = crypto.randomUUID();
    await db.execute(sql`insert into seo_flow_runs (run_id, flow_name, target_id, status, triggered_by) values (${runId}::uuid, 'reverify_published_flow', 'site', 'running', 'cron')`);
    expect((await rv.reverifyNextCallback({ runId })).post?.id).toBe(postId);
    await db.execute(sql`update seo_post_reverify set requested_at = now() where post_id = ${postId}`);
    expect(await rv.reverifyNextCallback({ runId: "schedule-precheck", peek: true })).toMatchObject({ due: false });
    await db.execute(sql`update seo_flow_runs set status = 'failed' where run_id = ${runId}::uuid`);
    expect(await rv.reverifyNextCallback({ runId: "schedule-precheck", peek: true })).toMatchObject({ due: true, reason: "a person asked for it (Re-verify)" });
    expect(await row(postId)).toMatchObject({ run_id: runId }); // the peek let nothing go
    // Checked this week and no request: nothing due.
    await rv.reverifyNextCallback({ runId: "run-2" });
    await rv.reverifyReportCallback({ runId: "run-2", postId, results: [{ evidenceId: "ev_1", mode: "sandbox", command: "cmctl version --client", outcome: "passed", reason: "exit 0", exitCode: 0 }] });
    expect(await rv.reverifyNextCallback({ runId: "schedule-precheck", peek: true })).toMatchObject({ due: false });
  });

  it("lets go of a post whose run ended without a report", async () => {
    const postId = await livePost("Rotating certificates", [ev("cmctl version --client")]);
    const runId = crypto.randomUUID();
    await db.execute(sql`insert into seo_flow_runs (run_id, flow_name, target_id, status, triggered_by) values (${runId}::uuid, 'reverify_published_flow', 'site', 'running', 'cron')`);
    expect((await rv.reverifyNextCallback({ runId })).post?.id).toBe(postId);
    await db.execute(sql`update seo_flow_runs set status = 'failed' where run_id = ${runId}::uuid`);
    await db.execute(sql`update seo_post_reverify set requested_at = now() where post_id = ${postId}`);
    expect((await rv.reverifyNextCallback({ runId: "run-2" })).post?.id).toBe(postId);
    expect(await row(postId)).toMatchObject({ run_id: "run-2" });
  });
});

describe("Re-verify", () => {
  it("puts the post first in line and starts the flow under the person's name", async () => {
    const postId = await livePost("Rotating certificates", [ev("cmctl version --client")]);
    const kickoff = vi.fn(async () => ({ run_id: "run-9", existing: false }));
    const out = await rv.requestReverify({ label: "admin@example.com" }, postId, { db, kickoff });
    expect(out).toMatchObject({ started: true, runId: "run-9" });
    expect(kickoff).toHaveBeenCalledExactlyOnceWith("reverify_published_flow", {}, { actor: "admin@example.com" });
    expect(await row(postId)).toMatchObject({ requested_by: "admin@example.com" });
    expect(reverifyLine((await rv.reverifyForPost(postId, db))!)).toMatch(/^Re-verify asked for/);
    expect((await rv.reverifyNextCallback({ runId: "run-9" })).requested).toBe(true);
  });

  it("refuses a post that is not live, and clears a post with nothing left to run", async () => {
    const draft = await livePost("A draft", [ev("cmctl version --client")], BODY, "draft");
    await expect(rv.requestReverify({ label: "a" }, draft, { db })).rejects.toThrow(/Only a published post/);
    const gone = await livePost("Edited since", [ev("helm version")]);
    await db.execute(sql`insert into seo_post_reverify (post_id, verdict) values (${gone}, 'broken')`);
    expect(await rv.requestReverify({ label: "a" }, gone, { db, kickoff: vi.fn() })).toMatchObject({ started: false, cleared: true });
    expect(await row(gone)).toBeUndefined();
  });
});

describe("Needs attention (D-212)", () => {
  const base = {
    settings: { ...DEFAULT_EDITORIAL_SETTINGS, policy: "approval" as const },
    failed: 0,
    stuck: [] as StuckItem[],
    stuckAfterHours: null as number | null,
    pastDue: 0,
    pastDueHref: "?due=past",
    readyToReview: 0,
    policyHref: "/s/policy",
    stuckHref: "/s/stuck",
  };

  it("lists the live posts whose commands broke, with a link to each editor", () => {
    const reverifyBroken = [{ id: "p1", title: "Rotating certificates", href: "/admin/posts/p1", broken: 1, since: null, first: "kubectl get certificate -A" }];
    expect(attentionRows({ ...base, reverifyBroken, readyToReview: 1 }).map((r) => r.id)).toEqual(["reverify", "review"]);
    const html = renderToStaticMarkup(NeedsAttention({ ...base, reverifyBroken })!);
    expect(html).toContain("1 live post has commands that passed the lab before and fail now");
    expect(html).toContain("It stays published and unchanged");
    expect(html).toContain('href="/admin/posts/p1"');
    expect(html).toContain("kubectl get certificate -A");
  });
});

describe("golden output (D-299, KAN-134)", () => {
  it("is the latest good recording of each command, or an output accepted after it", () => {
    const evidence = [
      ev("cmctl version --client", { id: "ev_a", stdout: "v1.15\n", captured_at: "2026-12-01T00:00:00Z" }),
      ev("cmctl version --client", { id: "ev_b", stdout: "v1.16\n", captured_at: "2026-12-02T00:00:00Z" }),
      // ran and passed, but missed its expected output (KAN-125): not a good output
      ev("cmctl version --client", { id: "ev_c", stdout: "garbage\n", captured_at: "2026-12-03T00:00:00Z", output_mismatch: true }),
      ev("kubectl get certificate -A", { id: "ev_k", mode: "k3s-ro", stdout: "", captured_at: "2026-12-01T00:00:00Z", output_mismatch: true }),
    ];
    const [cm, kc] = rv.reverifyCommands(evidence, BODY);
    expect(cm).toMatchObject({ evidenceId: "ev_b", expected: "v1.16\n", expectedFrom: "lab", expectedAt: "2026-12-02T00:00:00Z" });
    expect(kc).toMatchObject({ evidenceId: "ev_k", expected: null, expectedFrom: null });
    const key = rv.goldenKey("sandbox", "cmctl version --client");
    // Accepted after the recording: it wins. A newer passing lab run replaces an accepted output.
    expect(rv.reverifyCommands(evidence, BODY, { [key]: { output: "v1.17\n", acceptedAt: "2026-12-10T00:00:00Z", acceptedBy: "a" } })[0]).toMatchObject({ expected: "v1.17\n", expectedFrom: "accepted" });
    expect(rv.reverifyCommands(evidence, BODY, { [key]: { output: "v1.14\n", acceptedAt: "2026-12-01T12:00:00Z", acceptedBy: "a" } })[0]).toMatchObject({ expected: "v1.16\n", expectedFrom: "lab" });
  });

  it("stores drift as a warning, lists it in Needs attention, and Accept new output replaces the golden output", async () => {
    const postId = await livePost("Rotating certificates", [ev("cmctl version --client", { stdout: "v1.15\n" })]);
    const next = await rv.reverifyNextCallback({ runId: "run-1" });
    expect(next.commands?.[0]).toMatchObject({ expected: "v1.15\n", expectedFrom: "lab" });
    const drifted = { evidenceId: "ev_1", mode: "sandbox", command: "cmctl version --client", outcome: "passed", reason: "exit 0", exitCode: 0, drift: true, driftReason: "line 1: expected “v1.15”, got “v1.16”", output: "v1.16\n" };
    expect(await rv.reverifyReportCallback({ runId: "run-1", postId, results: [drifted] })).toMatchObject({ verdict: "passed" });
    expect(await row(postId)).toMatchObject({ verdict: "passed", drift: 1, broken: 0 });
    expect(await rv.brokenLivePosts(db)).toEqual([]);
    expect(await rv.driftLivePosts(db)).toEqual([{ id: postId, title: "Rotating certificates", href: `/admin/posts/${postId}`, drift: 1, first: "cmctl version --client" }]);
    const status = (await rv.reverifyForPost(postId, db))!;
    expect(status.drift).toBe(1);
    expect(status.results[0]).toMatchObject({ drift: true, output: "v1.16\n" });
    expect(reverifyLine(status)).toMatch(/but 1 printed something else than its last good output/);

    await expect(rv.acceptReverifyOutput({ label: "a" }, postId, { mode: "sandbox", command: "helm version" }, db)).rejects.toThrow(/nothing to accept/);
    expect(await rv.acceptReverifyOutput({ label: "admin@example.com" }, postId, { mode: "sandbox", command: "cmctl version --client" }, db)).toMatchObject({ accepted: true, drift: 0 });
    const r = (await row(postId))!;
    expect(r.drift).toBe(0);
    expect((r.golden as Record<string, { output: string; acceptedBy: string }>)[rv.goldenKey("sandbox", "cmctl version --client")]).toMatchObject({ output: "v1.16\n", acceptedBy: "admin@example.com" });
    expect(await rv.driftLivePosts(db)).toEqual([]);
    // The next check compares with the accepted output.
    await db.execute(sql`update seo_post_reverify set requested_at = now() where post_id = ${postId}`);
    expect((await rv.reverifyNextCallback({ runId: "run-2" })).commands?.[0]).toMatchObject({ expected: "v1.16\n", expectedFrom: "accepted" });
    // A drift reported on a command that broke is not kept.
    await rv.reverifyReportCallback({ runId: "run-2", postId, results: [{ ...drifted, outcome: "broken", reason: "exit 1" }] });
    expect(await row(postId)).toMatchObject({ verdict: "broken", drift: 0 });
  });

  it("is a warning row in Needs attention", () => {
    const base = { settings: { ...DEFAULT_EDITORIAL_SETTINGS, policy: "approval" as const }, failed: 0, stuck: [] as StuckItem[], stuckAfterHours: null, pastDue: 0, pastDueHref: "?", readyToReview: 0, policyHref: "/p", stuckHref: "/s" };
    const reverifyDrift = [{ id: "p1", title: "Rotating certificates", href: "/admin/posts/p1", drift: 2, first: "cmctl version --client" }];
    expect(attentionRows({ ...base, reverifyDrift })).toEqual([expect.objectContaining({ id: "reverify-drift", tone: "warning" })]);
    const html = renderToStaticMarkup(NeedsAttention({ ...base, reverifyDrift })!);
    expect(html).toContain("1 live post has commands that still work but printed something else than their last good lab output");
    expect(html).toContain("2 commands print something else: cmctl version --client");
  });
});
