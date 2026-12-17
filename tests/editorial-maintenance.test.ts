/**
 * Self-maintaining technical content (Phase 13, D-356): the dependency inventory, the signals and statuses, the
 * mechanical corrections, and the whole lifecycle of a published article whose dependency changes.
 *
 * - REAL: PostgreSQL (PGlite), lib/editorial/dependencies.ts, maintenance.ts, reverify.ts (its callbacks, as the
 *   reverify flow calls them), the optimisation draft review and publish path (seo-intel/drafts.ts, publish.ts).
 * - FAKED: the package registry (a lookup function) and the lab (the test reports each run's results, as the flow
 *   would after running the handed-out commands). No model, no network.
 */
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import type { Actor } from "@/lib/posts";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

const deps = await import("@/lib/editorial/dependencies");
const m = await import("@/lib/editorial/maintenance");
const rv = await import("@/lib/editorial/reverify");
const drafts = await import("@/lib/seo-intel/drafts");
const pub = await import("@/lib/seo-intel/publish");
const { updatePost } = await import("@/lib/posts");
const { attentionRows } = await import("@/components/editorial/NeedsAttention");
const { maintenanceLine } = await import("@/app/admin/posts/[id]/MaintenancePanel");
const { DEFAULT_EDITORIAL_SETTINGS } = await import("@/lib/editorial/policy");

const admin: Actor = { id: "admin", role: "admin", label: "admin@example.com" };
let db: Db;
beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
});
afterEach(() => setDbForTests(undefined));

const CMD = "pip install requests==2.31.0";
const BODY = [
  "Requests is the HTTP library most Python scripts start with. This walkthrough installs a pinned version and checks it.",
  "",
  "```bash",
  CMD,
  "```",
  "",
  "Then confirm the version that the interpreter imports, so the rest of the article runs against the same release.",
  "",
].join("\n");

const ev = (command: string) => ({ id: "ev_1", via: "verify", mode: "sandbox", command, exit_code: 0, stdout: "Successfully installed requests-2.31.0\n", stderr: "", captured_at: "2026-12-01T00:00:00Z", run_id: "r" });

/** A published post with a calendar item and the draft holding its lab recordings (as the calendar pipeline leaves it). */
async function livePost(body = BODY, evidence: unknown[] = [ev(CMD)]) {
  const [p] = await db
    .insert(schema.post)
    .values({ collection: "blog", slug: "requests-pinned", title: "Pinning requests in Python", description: "Install a pinned requests release and check which version Python imports, so the examples run against one known release.", category: "kubernetes", tags: ["kubernetes"], contentType: "tutorial", authorId: "admin", body, status: "published", publishedAt: new Date("2026-12-01T00:00:00Z") })
    .returning();
  const [c] = rowsOf<{ id: string }>(
    await db.execute(sql`insert into seo_editorial_calendar (fingerprint, title, status, kind, post_id, brief, evidence) values ('t:requests', 'Pinning requests', 'published', 'editorial_idea', ${p!.id}, '{}'::jsonb, '[]'::jsonb) returning id`),
  );
  await db.execute(sql`insert into seo_drafts (article_id, collection, kind, status, base_version, base_snapshot, calendar_id, document)
    values (${p!.id}, 'blog', 'new_article', 'published', 1, '{}'::jsonb, ${c!.id}, ${JSON.stringify({ lab_evidence: evidence })}::jsonb)`);
  return p!.id;
}

const registry = (latest: string) => async () => ({ latest });
const maint = async (postId: string) => rowsOf<Record<string, unknown>>(await db.execute(sql`select * from seo_post_maintenance where post_id = ${postId}`))[0]!;
const events = async (postId: string) => rowsOf<{ kind: string; detail: Record<string, unknown> }>(await db.execute(sql`select kind, detail from seo_post_maintenance_events where post_id = ${postId} order by id`));
const reverifyRow = async (postId: string) => rowsOf<Record<string, unknown>>(await db.execute(sql`select * from seo_post_reverify where post_id = ${postId}`))[0];

/** One reverify run as the flow makes it: take the next post, "run" the commands, report each with this outcome. */
async function labRun(runId: string, outcome: "passed" | "broken", now: Date) {
  const next = (await rv.reverifyNextCallback({ runId }, now)) as { post: { id: string } | null; commands?: { command: string; mode: string; expected: string | null; evidenceId: string | null }[]; reason: string };
  if (!next.post) return { next, report: null };
  const results = next.commands!.map((c) => ({ evidenceId: c.evidenceId, mode: c.mode, command: c.command, outcome, reason: outcome === "broken" ? "exit 1: ImportError" : "", exitCode: outcome === "broken" ? 1 : 0 }));
  const report = await rv.reverifyReportCallback({ runId, postId: next.post.id, results });
  return { next, report };
}

describe("the dependency inventory", () => {
  it("reads packages, images, Kubernetes APIs, tools and documentation from the article's text", () => {
    const body = [
      "See the [Requests docs](https://requests.readthedocs.io/en/latest/) and [the repo](https://github.com/psf/requests).",
      "",
      "```bash",
      "pip install requests==2.31.0",
      "npm install express@4.18.2",
      "docker run --rm nginx:1.25 nginx -v",
      "kubectl apply -f hpa.yaml",
      "```",
      "",
      "```yaml",
      "apiVersion: autoscaling/v2beta2",
      "kind: HorizontalPodAutoscaler",
      "```",
      "",
    ].join("\n");
    const got = deps.extractDependencies(body, ["pip install requests==2.31.0"]);
    const pick = (kind: string) => got.filter((d) => d.kind === kind).map((d) => [d.ecosystem, d.name, d.version]);
    expect(pick("package")).toEqual(expect.arrayContaining([["pypi", "requests", "2.31.0"], ["npm", "express", "4.18.2"]]));
    expect(got.some((d) => d.kind === "image" && d.name.endsWith("nginx") && d.version === "1.25")).toBe(true);
    expect(pick("k8s_api")).toEqual([["kubernetes", "HorizontalPodAutoscaler", "autoscaling/v2beta2"]]);
    expect(pick("tool").map((t) => t[1])).toEqual(expect.arrayContaining(["pip", "npm", "docker", "kubectl"]));
    expect(pick("doc").map((t) => t[1])).toContain("https://requests.readthedocs.io/en/latest/");
    expect(pick("github_repo").map((t) => t[1])).toContain("psf/requests");
    // only the block holding a lab-verified command is "verified"
    expect(got.find((d) => d.name === "requests" && d.kind === "package")!.verified).toBe(true);
    expect(got.find((d) => d.kind === "k8s_api")!.verified).toBe(false);
    expect(deps.extractDependencies("no code here")).toEqual([]);
  });

  it("judges a newer release by its level: major and minor are relevant, a patch is not", () => {
    expect(deps.assessRelease("2.31.0", "3.0.0")).toMatchObject({ relevant: true, level: "major" });
    expect(deps.assessRelease("2.31.0", "2.32.0")).toMatchObject({ relevant: true, level: "minor" });
    expect(deps.assessRelease("2.31.0", "2.31.1")).toMatchObject({ relevant: false, level: "patch" });
    expect(deps.assessRelease("2.31.0", "2.31.0")).toMatchObject({ relevant: false, level: "same" });
    expect(deps.assessRelease("main", "2.0")).toMatchObject({ relevant: false, level: "unknown" });
  });
});

describe("signals, statuses and corrections (pure)", () => {
  const now = new Date("2026-12-16T06:00:00Z");
  const base = { dependencies: [], reverify: null, links: new Map(), releases: [], decay: null, since: null, now };

  it("a removed Kubernetes API with a compatible replacement gets a mechanical correction; one without does not", () => {
    const body = "Scale it.\n\n```yaml\napiVersion: autoscaling/v2beta2\nkind: HorizontalPodAutoscaler\n```\n\nIngress:\n\n```yaml\napiVersion: extensions/v1beta1\nkind: Ingress\n```\n";
    const signals = m.signalsFor({ ...base, body, dependencies: deps.extractDependencies(body) });
    const apis = signals.filter((s) => s.code === "deprecated_api");
    expect(apis).toHaveLength(2);
    expect(apis.find((s) => s.message.startsWith("HorizontalPodAutoscaler"))!.fix).toMatchObject({ from: "apiVersion: autoscaling/v2beta2", to: "apiVersion: autoscaling/v2" });
    expect(apis.find((s) => s.message.startsWith("Ingress"))!.fix).toBeUndefined(); // the manifest needs more than a new apiVersion
    const c = m.proposeCorrection({ body, version: 3 }, signals, now)!;
    expect(c.changes).toHaveLength(1);
    expect(c.changes[0]).toMatchObject({ type: "code_block", origin: "rules", decision: "pending" });
    expect(c.changes[0]!.after).toContain("autoscaling/v2\n");
    expect(c.changes[0]!.after).not.toContain("v2beta2");
    expect(c.fingerprint).toBe(m.proposeCorrection({ body, version: 3 }, signals, now)!.fingerprint); // deterministic
    expect(m.proposeCorrection({ body, version: 3 }, [], now)).toBeNull();
  });

  it("obsolete configuration, moved documentation, failing and drifting commands, search decline and a due check", () => {
    const body = "Start it.\n\n```bash\ndocker-compose up -d\n```\n\nDocs: https://example.org/old-guide\n";
    const signals = m.signalsFor({
      ...base,
      body,
      dependencies: deps.extractDependencies(body),
      links: new Map([["https://example.org/old-guide", { status: "redirect", finalUrl: "https://example.org/new-guide" }]]),
      reverify: { verdict: "broken", checkedAt: "2026-12-01T00:00:00Z", commands: 1, drift: 1, results: [{ evidenceId: null, mode: "sandbox", command: "docker-compose up -d", outcome: "broken", reason: "", exitCode: 127 }] },
      decay: { dropPct: -0.35 },
    });
    const codes = signals.map((s) => s.code);
    expect(codes).toEqual(expect.arrayContaining(["obsolete_config", "documentation_moved", "failed_command", "output_changed", "search_decline", "verification_due"]));
    expect(signals.find((s) => s.code === "obsolete_config")!.fix).toMatchObject({ from: "docker-compose ", to: "docker compose " });
    expect(signals.find((s) => s.code === "search_decline")!.message).toContain("35%");
    expect(m.statusOf(signals, null, false)).toBe("broken_example");
  });

  it("the status is the most urgent reason, and a correction's state comes before any signal", () => {
    const sig = (outcome: string | null) => ({ code: "version_behind" as const, outcome: outcome as never, message: "" });
    expect(m.statusOf([], null, false)).toBe("current");
    expect(m.statusOf([sig(null)], null, false)).toBe("current"); // informational only
    expect(m.statusOf([sig("verification_due"), sig("refresh_recommended")], null, false)).toBe("refresh_recommended");
    expect(m.statusOf([sig("potentially_outdated"), sig("documentation_changed")], null, false)).toBe("documentation_changed");
    expect(m.statusOf([sig("broken_example")], { state: "testing" }, false)).toBe("correction_proposed");
    expect(m.statusOf([sig("broken_example")], { state: "submitted" }, true)).toBe("awaiting_approval");
    expect(m.statusOf([sig("broken_example")], { state: "failed" }, false)).toBe("broken_example");
    for (const s of m.MAINTENANCE_STATUSES) expect(maintenanceLine({ status: s, lastVerifiedAt: null, correction: null }).length).toBeGreaterThan(10);
  });
});

describe("the lifecycle of a published article whose dependency changes", () => {
  it("passes, fails after a dependency change, gets a tested correction, and passes re-verification once approved", async () => {
    const id = await livePost();
    const t0 = new Date("2026-12-10T06:00:00Z");

    // 1. The first scan: inventory, the registry's latest release (the same as the article's), a check due.
    const first = await m.runContentMaintenance({ db, now: t0, lookup: registry("2.31.0") });
    expect(first).toMatchObject({ posts: 1, scanned: 1, lookups: 1, dependencyChanges: 0 });
    const inv = rowsOf<{ kind: string; name: string; version: string | null; verified: boolean; latest_version: string | null }>(await db.execute(sql`select kind, name, version, verified, latest_version from seo_content_dependencies where post_id = ${id} order by kind`));
    expect(inv).toEqual(expect.arrayContaining([{ kind: "package", name: "requests", version: "2.31.0", verified: true, latest_version: "2.31.0" }]));
    expect((await maint(id)).status).toBe("verification_due");

    // 2. The weekly lab check passes: Current, and readers see the date and the tested version.
    const run1 = await labRun("run-1", "passed", t0);
    expect(run1.next.commands!.map((c) => c.command)).toEqual([CMD]);
    expect(run1.report).toMatchObject({ verdict: "passed" });
    expect((await maint(id)).status).toBe("current");
    const reader = await m.readerVerification(id, db);
    expect(reader).toMatchObject({ versions: [{ name: "requests", version: "2.31.0" }] });
    expect(reader!.verifiedAt).toBeTruthy();

    // 3. The dependency changes: a new major release. The affected article is found, the change is relevant, and its
    //    examples are queued for the lab before anything is proposed.
    const t1 = new Date("2026-12-11T06:00:00Z");
    const second = await m.runContentMaintenance({ db, now: t1, lookup: registry("3.0.0") });
    expect(second).toMatchObject({ dependencyChanges: 1, requested: 1 });
    expect((await maint(id)).status).toBe("potentially_outdated");
    expect((await maint(id)).correction).toBeNull();
    expect((await events(id)).find((e) => e.kind === "dependency_changed")!.detail).toMatchObject({ name: "requests", from: "2.31.0", to: "3.0.0", used: "2.31.0", relevance: { relevant: true, level: "major" } });
    expect((await reverifyRow(id))!.requested_at).toBeTruthy();

    // 4. The re-execution in the isolated lab fails: Broken example is recorded, then a correction is proposed and its
    //    changed command queued for a regression run. The live article is untouched.
    const run2 = await labRun("run-2", "broken", t1);
    expect(run2.next.commands!.map((c) => c.command)).toEqual([CMD]);
    expect(run2.report).toMatchObject({ verdict: "broken" });
    const afterBreak = await maint(id);
    expect(afterBreak.status).toBe("correction_proposed");
    expect(afterBreak.correction).toMatchObject({ state: "testing", tested: true, fixes: [{ from: "requests==2.31.0", to: "requests==3.0.0" }] });
    expect((await db.select().from(schema.post)).find((p) => p.id === id)!.body).toBe(BODY);

    // 5. The regression run gets the corrected command, without the old golden output, and passes: the correction
    //    becomes an optimisation draft in the review queue. The post's own verdict stays as the lab last found it.
    const run3 = await labRun("run-3", "passed", t1);
    expect(run3.next.commands).toEqual([expect.objectContaining({ command: "pip install requests==3.0.0", expected: null })]);
    expect(run3.next.reason).toMatch(/proposed correction/);
    expect(run3.report).toMatchObject({ correction: "submitted" });
    expect((await reverifyRow(id))!.verdict).toBe("broken");
    const waiting = await maint(id);
    expect(waiting.status).toBe("awaiting_approval");
    const [draft] = rowsOf<{ id: string; status: string; trigger: string; changes: { type: string; after: string; sourceUrls: string[] }[]; categories: string[] }>(
      await db.execute(sql`select id, status, trigger, changes, categories from seo_drafts where article_id = ${id} and kind = 'optimize'`),
    );
    expect(draft).toMatchObject({ status: "ready_for_review", trigger: "maintenance", categories: ["freshness"] });
    expect(draft!.changes[0]!.after).toContain("pip install requests==3.0.0");
    expect(draft!.changes[0]!.sourceUrls).toEqual(["https://pypi.org/project/requests/3.0.0/"]);
    const attention = await m.maintenanceAttention(db);
    expect(attention).toEqual([expect.objectContaining({ id, status: "awaiting_approval", href: `/admin/review/${draft!.id}` })]);
    // nothing was published: the article still has its original text
    expect((await db.select().from(schema.post)).find((p) => p.id === id)!.body).toBe(BODY);

    // 6. An editor approves it through the ordinary review: the CMS update path publishes a new version.
    await drafts.decideChange(draft!.id, "c1", "accepted");
    await expect(pub.approveDraft(draft!.id, admin)).resolves.toMatchObject({ status: "published" });
    const live = (await db.select().from(schema.post)).find((p) => p.id === id)!;
    expect(live.body).toContain("pip install requests==3.0.0");
    expect(live.version).toBe(2);

    // 7. The next scan sees the approved correction: the corrected command is what the lab re-runs from now on.
    await m.runContentMaintenance({ db, now: new Date("2026-12-12T06:00:00Z"), lookup: registry("3.0.0") });
    expect((await events(id)).map((e) => e.kind)).toContain("correction_applied");
    expect((await maint(id)).status).toBe("broken_example"); // the last lab check of the live article is still the failed one
    const run4 = await labRun("run-4", "passed", new Date("2026-12-12T06:00:00Z"));
    expect(run4.next.commands!.map((c) => c.command)).toEqual(["pip install requests==3.0.0"]);
    expect(run4.report).toMatchObject({ verdict: "passed" });
    expect((await maint(id)).status).toBe("current");
    expect(await m.readerVerification(id, db)).toMatchObject({ versions: [{ name: "requests", version: "3.0.0" }] });
    // a minimal audit trail of every step, without command output
    const kinds = (await events(id)).map((e) => e.kind);
    expect(kinds).toEqual(expect.arrayContaining(["dependency_changed", "reverification_requested", "verification_run", "correction_proposed", "correction_tested", "correction_submitted", "correction_applied", "status_changed"]));
    expect(JSON.stringify(await events(id))).not.toContain("Successfully installed");
  });

  it("a human edit discards a pending correction, and a rejected correction is not proposed again", async () => {
    const id = await livePost();
    const t0 = new Date("2026-12-10T06:00:00Z");
    await m.runContentMaintenance({ db, now: t0, lookup: registry("2.31.0") });
    await labRun("run-1", "passed", t0);
    await m.runContentMaintenance({ db, now: new Date("2026-12-11T06:00:00Z"), lookup: registry("3.0.0") });
    await labRun("run-2", "passed", t0); // the re-execution still passes: the pin is outdated, not broken
    expect((await maint(id)).correction).toMatchObject({ state: "testing" });

    // A person edits the article in the meantime: the correction is discarded, their text stays.
    await updatePost(admin, id, { body: BODY.replace("Then confirm", "Next, confirm") }, { baseVersion: 1 });
    await m.scanPost(db, id);
    expect((await events(id)).find((e) => e.kind === "correction_discarded")!.detail.reason).toMatch(/edited/);
    expect((await db.select().from(schema.post)).find((p) => p.id === id)!.body).toContain("Next, confirm");

    // The edited article is checked in the lab first; then a new correction (against version 2) is tested and
    // submitted; the editor rejects it: never proposed again.
    expect((await maint(id)).correction).toBeNull();
    await labRun("run-3", "passed", t0);
    expect((await maint(id)).correction).toMatchObject({ state: "testing", baseVersion: 2 });
    await labRun("run-4", "passed", t0);
    const draftId = (await maint(id)).draft_id as string;
    expect(draftId).toBeTruthy();
    await db.execute(sql`update seo_drafts set status = 'rejected' where id = ${draftId}`);
    await m.scanPost(db, id);
    await m.scanPost(db, id);
    const row = await maint(id);
    expect(row.correction).toBeNull();
    expect((row.dismissed as string[]).length).toBe(1);
    expect(row.status).toBe("potentially_outdated");
    expect(rowsOf(await db.execute(sql`select 1 from seo_drafts where article_id = ${id} and kind = 'optimize' and status = 'ready_for_review'`))).toHaveLength(0);
  });

  it("a tested correction never takes over another flow's draft; it waits and goes to review once that draft is decided", async () => {
    const id = await livePost();
    const t0 = new Date("2026-12-10T06:00:00Z");
    await m.runContentMaintenance({ db, now: t0, lookup: registry("2.31.0") });
    await labRun("run-1", "passed", t0);
    await m.runContentMaintenance({ db, now: new Date("2026-12-11T06:00:00Z"), lookup: registry("3.0.0") });
    await labRun("run-2", "broken", t0);
    expect((await maint(id)).correction).toMatchObject({ state: "testing" });

    // While the correction is in the lab, another flow starts an optimisation draft and is still generating it.
    const [other] = rowsOf<{ id: string }>(
      await db.execute(sql`insert into seo_drafts (article_id, collection, kind, status, base_version, base_snapshot, trigger) values (${id}, 'blog', 'optimize', 'generating', 1, '{}'::jsonb, 'weekly') returning id`),
    );
    const run3 = await labRun("run-3", "passed", t0);
    expect(run3.report).toMatchObject({ correction: "passed" });
    const [still] = rowsOf<{ status: string; trigger: string; changes: unknown[] }>(await db.execute(sql`select status, trigger, changes from seo_drafts where id = ${other!.id}`));
    expect(still).toMatchObject({ status: "generating", trigger: "weekly", changes: [] });
    const waiting = await maint(id);
    expect(waiting).toMatchObject({ status: "correction_proposed", draft_id: null });
    expect(waiting.correction).toMatchObject({ state: "passed" });
    expect(await m.maintenanceAttention(db)).toEqual([expect.objectContaining({ id, status: "correction_proposed", reason: expect.stringMatching(/open draft/) })]);
    await m.scanPost(db, id); // still open: nothing changes
    expect((await maint(id)).correction).toMatchObject({ state: "passed" });

    // That draft is decided (rejected): the next scan submits the tested correction, without another lab run.
    await db.execute(sql`update seo_drafts set status = 'rejected' where id = ${other!.id}`);
    await m.scanPost(db, id);
    const row = await maint(id);
    expect(row.status).toBe("awaiting_approval");
    expect(row.correction).toMatchObject({ state: "submitted" });
    const [d] = rowsOf<{ id: string; status: string; trigger: string; changes: { after: string }[] }>(await db.execute(sql`select id, status, trigger, changes from seo_drafts where id = ${row.draft_id as string}`));
    expect(d).toMatchObject({ status: "ready_for_review", trigger: "maintenance" });
    expect(d!.changes[0]!.after).toContain("pip install requests==3.0.0");
    expect((await reverifyRow(id))!.requested_at).toBeNull();
  });

  it("a correction whose regression run fails is not submitted, and a scan with nothing new changes nothing", async () => {
    const id = await livePost();
    const t0 = new Date("2026-12-10T06:00:00Z");
    await m.runContentMaintenance({ db, now: t0, lookup: registry("2.31.0") });
    await labRun("run-1", "passed", t0);
    await m.runContentMaintenance({ db, now: new Date("2026-12-11T06:00:00Z"), lookup: registry("3.0.0") });
    await labRun("run-2", "broken", t0);
    const run3 = await labRun("run-3", "broken", t0); // the corrected command fails too
    expect(run3.report).toMatchObject({ correction: "failed" });
    const row = await maint(id);
    expect(row.correction).toMatchObject({ state: "failed" });
    expect(row.status).toBe("broken_example");
    expect(rowsOf(await db.execute(sql`select 1 from seo_drafts where article_id = ${id} and kind = 'optimize'`))).toHaveLength(0);
    const before = (await events(id)).length;
    await m.scanPost(db, id);
    expect((await events(id)).length).toBe(before); // idempotent: no new record, no new proposal
  });

  it("only published articles are scanned, and the Calendar lists the ones that need a person", async () => {
    const id = await livePost();
    await db.execute(sql`update post set status = 'draft' where id = ${id}`);
    expect(await m.scanPost(db, id)).toBeNull();
    const rows = attentionRows({ settings: DEFAULT_EDITORIAL_SETTINGS, failed: 0, stuck: [], stuckAfterHours: null, pastDue: 0, pastDueHref: "#", readyToReview: 0, policyHref: "#", stuckHref: "#", maintenance: [{ id, title: "Pinning requests", href: `/admin/posts/${id}`, status: "potentially_outdated", label: "Potentially outdated", reason: "requests 2.31.0: a new major release." }] });
    expect(rows.find((r) => r.id === "maintenance")).toBeTruthy();
  });
});

describe("approved corrections keep the lab recordings usable", () => {
  it("rewrites a recording only while the corrected text is in the article, without its old output", () => {
    const evidence = [ev(CMD)];
    const fixes = [{ from: "requests==2.31.0", to: "requests==3.0.0" }];
    const fixedBody = BODY.replace("2.31.0", "3.0.0");
    const got = rv.reverifyCommands(rv.rewriteEvidence(evidence, fixedBody, fixes), fixedBody);
    expect(got).toEqual([expect.objectContaining({ command: "pip install requests==3.0.0", expected: null })]);
    // rolled back: the article has the original again, so the original recording is used, golden output and all
    expect(rv.reverifyCommands(rv.rewriteEvidence(evidence, BODY, fixes), BODY)).toEqual([expect.objectContaining({ command: CMD, expected: "Successfully installed requests-2.31.0\n" })]);
    expect(rv.rewriteEvidence(evidence, BODY, null)).toBe(evidence);
  });
});
