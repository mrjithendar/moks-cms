/**
 * Articles pushed from Git go through the editorial calendar before they are drafts (D-199, KAN-45).
 *
 * - REAL: PostgreSQL (PGlite), PUT /api/v1/posts/by-path's pushPostFile, the calendar, the editorial pipeline tick,
 *   the draft image planner, the quality gate, the Posts list.
 * - MOCKED: the SEO agent (fetch stub: kickoffs are recorded, nothing runs), R2.
 */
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

const { pushPostFile } = await import("@/lib/post-files");
const git = await import("@/lib/editorial/git-import");
const pipeline = await import("@/lib/editorial/pipeline");
const draftImages = await import("@/lib/editorial/draft-images");
const images = await import("@/lib/editorial/images");
const posts = await import("@/lib/posts");
const cal = await import("@/lib/seo-intel/calendar");
const { qualityGate } = await import("@/lib/editorial/quality/gate");
const { sectionsOf } = await import("@/lib/media-gen/plan");

const ADMIN = { id: "admin", role: "admin" as const, label: "admin@example.com" };
const AUTH = { actor: ADMIN, canPublish: false };
let db: Db;
let kickoffs: { path: string; body: Record<string, unknown> }[] = [];
const env = { ...process.env };

const BODY = "Intro paragraph.\n\n## Why rotate\n\nCertificates expire, and a renewal that nobody watches fails quietly.\n\n## How cert-manager renews\n\ncert-manager renews a certificate before it expires and stores it in a Secret.\n";
/** BODY with a section long enough to explain a mechanism: only such a section gets an illustration (D-348). */
const RICH_BODY = BODY.replace(
  "cert-manager renews a certificate before it expires and stores it in a Secret.\n",
  `cert-manager renews a certificate before it expires and stores it in a Secret. ${"The controller watches each Certificate, works out when a third of its lifetime is left, and asks the issuer for a new one, so the pods keep serving the old certificate until the new Secret arrives. ".repeat(3)}\n`,
);
const mdx = (slug: string, body = BODY, extra = "") =>
  `---\ntitle: Rotating cert-manager certificates without surprises\nslug: ${slug}\ndescription: A description that is comfortably longer than fifty characters for the schema.\nauthor: admin\ncategory: kubernetes\ncontentType: tutorial\nstatus: published\npublishedAt: 2026-10-27T18:00:00+05:30\n${extra}---\n${body}`;

beforeEach(async () => {
  db = await freshDb();
  kickoffs = [];
  process.env.SEO_ORCHESTRATOR = "crewai";
  process.env.SEO_AGENT_URL = "http://agent.test";
  process.env.SEO_AGENT_TOKEN = "test-token";
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    kickoffs.push({ path: new URL(String(url)).pathname, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {} });
    return new Response(JSON.stringify({ run_id: crypto.randomUUID(), status: "queued", existing: false }), { status: 202, headers: { "Content-Type": "application/json" } });
  });
});
afterEach(() => {
  setDbForTests(undefined);
  process.env = { ...env };
  vi.unstubAllGlobals();
});

const item = async (id: string) =>
  rowsOf<Record<string, unknown>>(
    await db.execute(sql`select fingerprint, status, pipeline_state, schedule_origin, post_id, owner_id, brief, validation_override_reason, validation_state from seo_editorial_calendar where id = ${id}`),
  )[0]!;

/** A media library image, as a cover or an inline image refers to it. */
async function mediaImage(filename: string, alt: string) {
  const [m] = await db.insert(schema.media).values({ filename, contentType: "image/png", storageKey: `test/${crypto.randomUUID()}.png`, storageBackend: "r2", sizeBytes: 800, width: 1600, height: 900, alt }).returning();
  return { id: m!.id, src: `/media/${m!.id}/${filename}` };
}

async function pushed(slug = "cert-manager-rotation", source = mdx(slug)) {
  const out = await pushPostFile(AUTH, "blog", slug, source);
  expect(out.action).toBe("created");
  expect(out.calendar).toBeDefined();
  const [d] = rowsOf<{ id: string }>(await db.execute(sql`select id from seo_drafts where calendar_id = ${out.calendar!.id} and kind = 'git_import'`));
  return { out, calendarId: out.calendar!.id, postId: out.id, draftId: d!.id };
}

describe("a new article pushed from Git", () => {
  it("enters the calendar with source git at Drafted, images pending, and its images flow starts", async () => {
    const { out, calendarId, postId, draftId } = await pushed();
    expect(out).toMatchObject({ status: "draft", calendar: { state: "article_drafted", admin: `/admin/calendar?open=c:${calendarId}` } });
    expect(await item(calendarId)).toMatchObject({
      fingerprint: "git:blog/cert-manager-rotation",
      status: "in_review",
      pipeline_state: "article_drafted",
      // The author chose the topic; the pipeline schedules it once its checks pass (D-223).
      schedule_origin: null,
      validation_override_reason: git.GIT_VALIDATION_REASON,
      validation_state: "valid",
      post_id: postId,
      owner_id: "admin",
      brief: expect.objectContaining({ source: "git", collection: "blog", slug: "cert-manager-rotation" }),
    });
    expect((await cal.getItem(calendarId))?.source).toBe("git");
    // The images are recorded against a draft row no review queue shows.
    expect(rowsOf<{ status: string; article_id: string }>(await db.execute(sql`select status, article_id from seo_drafts where id = ${draftId}`))[0]).toEqual({ status: "superseded", article_id: postId });
    expect(kickoffs).toEqual([{ path: "/flows/add_images_to_draft_flow/kickoff", body: expect.objectContaining({ inputs: { calendar_id: calendarId, draft_id: draftId, article_id: postId } }) }]);
  });

  it("is not listed in Posts while it is being prepared, and is once it is ready for review", async () => {
    const { calendarId, postId } = await pushed();
    const ids = async () => (await posts.listPosts(ADMIN, { status: "draft" })).map((p) => p.id);
    expect(await ids()).not.toContain(postId);
    expect((await posts.postCounts()).draft ?? 0).toBe(0);
    expect(await git.preparingFromGitCount()).toBe(1);
    await pipeline.moveTo(calendarId, "ready_for_review", { actor: "test", db });
    expect(await ids()).toContain(postId);
    expect((await posts.postCounts()).draft).toBe(1);
    expect(await git.preparingFromGitCount()).toBe(0);
  });

  it("always gets a generated cover, even when its file names one, and one illustration where it has no image (D-228)", async () => {
    await images.saveImagesSettings({ articleImages: 1, infographics: null }, "admin");
    const hero = await mediaImage("hero.png", "A certificate");
    const cover = `featuredImage: { src: ${hero.src}, alt: A certificate, width: 1600, height: 900 }\n`;
    const { calendarId, draftId } = await pushed("cert-manager-rotation", mdx("cert-manager-rotation", RICH_BODY, cover));
    const planned = await draftImages.planDraftImages(calendarId, { draftId });
    // The plan; whether the illustration's job starts depends on the image model (none is configured here).
    expect(planned.images.map((i) => [i.assetType, i.section?.heading ?? null, i.src])).toEqual([
      ["featured_image", null, null],
      ["supporting_illustration", "How cert-manager renews", null],
    ]);
    // Asked for, not taken from the file: the generated one replaces the file's cover when it is made.
    expect(planned.images[0]!.status).not.toBe("inserted");
  });

  it("puts the generated cover in place of the one its file names (D-228)", async () => {
    await images.saveImagesSettings({ articleImages: null, infographics: null }, "admin");
    const hero = await mediaImage("hero.png", "A certificate");
    const cover = `featuredImage: { src: ${hero.src}, alt: A certificate, width: 1600, height: 900 }\n`;
    const { calendarId, draftId, postId } = await pushed("cert-manager-rotation", mdx("cert-manager-rotation", BODY, cover));
    await draftImages.planDraftImages(calendarId, { draftId });
    const made = await mediaImage("made.png", "A generated cover");
    await db.execute(sql`update media set width = 1376, height = 768 where id = ${made.id}`);
    await db.execute(sql`update seo_draft_images set status = 'generated', media_id = ${made.id}, src = ${made.src} where draft_id = ${draftId} and asset_type = 'featured_image'`);
    await draftImages.settleDraftImages(calendarId, { draftId });
    const [p] = rowsOf<{ src: string }>(await db.execute(sql`select featured_image ->> 'src' as src from post where id = ${postId}`));
    expect(p!.src).toBe(made.src);
  });

  it("brings an image of its own: no diagrams or illustrations are added, only a cover is made (D-228)", async () => {
    await images.saveImagesSettings({ articleImages: 2, infographics: 1 }, "admin");
    const shot = await mediaImage("shot.png", "A renewal in the logs");
    const body = RICH_BODY.replace("## Why rotate\n", `## Why rotate\n\n![A renewal in the logs](${shot.src})\n`);
    const { calendarId, draftId } = await pushed("cert-manager-rotation", mdx("cert-manager-rotation", body));
    const planned = await draftImages.planDraftImages(calendarId, { draftId });
    expect(planned.images.map((i) => [i.assetType, i.src])).toEqual([
      ["featured_image", null],
      ["inline_image", shot.src],
    ]);
    // The same body written by the crew would get new images in the sections without one.
    expect(draftImages.planImages(body, { articleImages: 2, infographics: 1 }, null).some((i) => i.assetType !== "featured_image" && i.assetType !== "inline_image")).toBe(true);
  });

  it("is always checked, even while the quality gate is off for the calendar's own drafts", async () => {
    const { calendarId } = await pushed();
    expect((await qualityGate({ calendarId })).required).toBe(true);
    const other = (await cal.createItemWithMeta({ title: "A topic added by hand" }, { source: "manual" }))!;
    expect((await qualityGate({ calendarId: other })).required).toBe(false);

    await db.execute(sql`update post set featured_image = ${JSON.stringify({ src: "/images/x.jpg", alt: "x", width: 1600, height: 900 })}::jsonb where id = (select post_id from seo_editorial_calendar where id = ${calendarId})`);
    await pipeline.moveTo(calendarId, "images_generated", { actor: "test", db });
    kickoffs = [];
    await pipeline.editorialTick();
    // The pipeline started a quality check run (the Visual Auditor and the Editorial Quality Reviewer in the agent).
    expect(rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from seo_quality_runs where calendar_id = ${calendarId}`))[0]!.n).toBe(1);
    expect(kickoffs.map((k) => k.path).sort()).toEqual(["/flows/editorial_quality_flow/kickoff", "/flows/visual_auditor_flow/kickoff"]);
    expect((await item(calendarId)).pipeline_state).toBe("images_generated");
  });

  it("is never written or rewritten by the crew: Generate and Regenerate are refused (D-223)", async () => {
    const { calendarId } = await pushed();
    const orch = await import("@/lib/seo-agent/orchestrate");
    kickoffs = [];
    await expect(orch.draftNewArticle(calendarId, ADMIN)).rejects.toMatchObject({ status: 409, message: orch.GIT_NO_DRAFT });
    await expect(orch.improveCalendarDraft(calendarId, ADMIN, "make it shorter")).rejects.toMatchObject({ status: 409, message: orch.GIT_NO_DRAFT });
    expect(kickoffs).toEqual([]);
  });

  it("is left for the pipeline to schedule: no person's schedule is set (D-223)", async () => {
    const { calendarId } = await pushed();
    expect((await item(calendarId)).schedule_origin).toBeNull();
    expect(pipeline.waitingNote({ policy: "auto" } as never, { schedule_origin: "person", target_date: "2027-01-01", brief: { source: "git" } })).toMatch(/A person controls this item's schedule/);
  });
});

describe("the same article pushed again", () => {
  it("updates the same item, keeps the cover, puts back the images made for it and checks it again", async () => {
    const { calendarId, postId, draftId } = await pushed();
    // What the calendar made: a cover and an illustration at the end of "How cert-manager renews".
    const { id: mediaId, src } = await mediaImage("renewal.png", "A renewal timeline");
    const section = sectionsOf(BODY).find((s) => s.heading === "How cert-manager renews")!;
    await db.execute(sql`
      insert into seo_draft_images (calendar_id, post_id, draft_id, asset_type, placement, position, section, status, media_id, src, alt)
      values (${calendarId}, ${postId}, ${draftId}, 'supporting_illustration', 'inline', 1, ${JSON.stringify({ heading: section.heading, level: section.level, ordinal: section.ordinal, index: section.index })}::jsonb, 'inserted', ${mediaId}, ${src}, 'A renewal timeline')`);
    const coverImage = await mediaImage("cover.png", "Cover");
    const cover = { src: coverImage.src, alt: "Cover", width: 1600, height: 900 };
    await db.execute(sql`update post set featured_image = ${JSON.stringify(cover)}::jsonb, body = ${`${BODY}\n![A renewal timeline](${src})\n`} where id = ${postId}`);
    await pipeline.moveTo(calendarId, "ready_for_review", { actor: "test", db });

    // The author fixes a sentence and pushes again; the file has no cover and no image.
    const again = await pushPostFile(AUTH, "blog", "cert-manager-rotation", mdx("cert-manager-rotation", BODY.replace("fails quietly", "fails without a sound")));
    expect(again).toMatchObject({ action: "updated", id: postId, calendar: { id: calendarId, state: "article_drafted" } });
    const [p] = rowsOf<{ featured_image: unknown; body: string }>(await db.execute(sql`select featured_image, body from post where id = ${postId}`));
    expect(p!.featured_image).toEqual(cover);
    expect(p!.body).not.toContain(src);
    expect(rowsOf<{ status: string }>(await db.execute(sql`select status from seo_draft_images where draft_id = ${draftId}`))[0]!.status).toBe("generated");

    await draftImages.settleDraftImages(calendarId, { draftId });
    const [after] = rowsOf<{ body: string }>(await db.execute(sql`select body from post where id = ${postId}`));
    expect(after!.body).toContain("fails without a sound");
    expect(after!.body).toContain(`![A renewal timeline](${src})`);
    expect(rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from seo_editorial_calendar`))[0]!.n).toBe(1);
  });

  it("puts a draft that was pushed before D-199 (no calendar item) in the calendar as a Git article (D-366)", async () => {
    const created = await posts.createPost(ADMIN, { collection: "blog", slug: "older-draft", title: "An older draft pushed before the calendar path", description: "A description that is comfortably longer than fifty characters for the schema.", body: "Old.", category: "kubernetes", contentType: "tutorial", status: "draft" }, { incompleteDrafts: true });
    const out = await pushPostFile(AUTH, "blog", "older-draft", mdx("older-draft", "New body.\n"));
    expect(out).toMatchObject({ action: "updated", id: created.id, calendar: { state: "article_drafted" } });
    const items = rowsOf<{ post_id: string; brief: { source?: string } }>(await db.execute(sql`select post_id, brief from seo_editorial_calendar where post_id = ${created.id} and status <> 'dropped'`));
    expect(items).toEqual([expect.objectContaining({ post_id: created.id, brief: expect.objectContaining({ source: "git" }) })]);
    // It stays a draft, and like any Git article it is out of the Posts list while its images and checks run.
    expect(rowsOf<{ status: string }>(await db.execute(sql`select status from post where id = ${created.id}`))[0]!.status).toBe("draft");
    expect((await posts.listPosts(ADMIN, { status: "draft" })).map((x) => x.id)).not.toContain(created.id);
    expect(await git.preparingFromGitCount()).toBe(1);
  });
});

describe("the lab check of an article pushed from Git (D-201)", () => {
  const MARKED = `${BODY}\n## Check it\n\n\`\`\`bash verify="sandbox"\nkubectl get certificate -A\n\`\`\`\n`;
  const CLEAN = MARKED.replace(' verify="sandbox"', "");
  const draftRow = async (id: string) => rowsOf<{ flags: { code: string; severity: string; message: string; source?: string }[]; document: { lab: import("@/lib/editorial/git-import").GitLab } }>(await db.execute(sql`select flags, document from seo_drafts where id = ${id}`))[0]!;
  const report = (draftId: string, runId: string, flags: { claim: string; reason: string; severity: string }[], body = CLEAN) => ({ draftId, runId, body, flags, detail: { verified: 0, failed: flags.length } });
  const issues = async (postId: string, calendarId: string) => (await import("@/lib/editorial/eligibility")).contentIssues(db, postId, calendarId);

  it("hands the body to the first run that asks, once; any other draft gets nothing", async () => {
    const { calendarId, draftId } = await pushed("cert-manager-rotation", mdx("cert-manager-rotation", MARKED));
    expect((await draftRow(draftId)).document.lab).toMatchObject({ status: "pending" });
    expect(await git.gitLabSourceCallback(calendarId, { draftId, runId: "run-1" })).toMatchObject({ lab: true, body: MARKED });
    expect(await git.gitLabSourceCallback(calendarId, { draftId, runId: "run-2" })).toEqual({ lab: false });
    expect(await git.gitLabSourceCallback(calendarId, { draftId: crypto.randomUUID(), runId: "run-1" })).toEqual({ lab: false });
    await git.gitLabReportCallback(calendarId, report(draftId, "run-1", []));
    expect(await git.gitLabSourceCallback(calendarId, { draftId, runId: "run-1" })).toEqual({ lab: false });
  });

  it("keeps a failed command as an error that stops validation, and saves the body without the lab's attributes", async () => {
    const { calendarId, postId, draftId } = await pushed("cert-manager-rotation", mdx("cert-manager-rotation", MARKED));
    await git.gitLabSourceCallback(calendarId, { draftId, runId: "run-1" });
    // A report from a run that did not take the check changes nothing.
    expect(await git.gitLabReportCallback(calendarId, report(draftId, "run-x", [{ claim: "x", reason: "y", severity: "error" }]))).toMatchObject({ ignored: true });
    const r = await git.gitLabReportCallback(calendarId, report(draftId, "run-1", [{ claim: "kubectl get certificate -A", reason: "exit 1: no matches for kind Certificate", severity: "error" }]));
    expect(r).toMatchObject({ ok: true, bodyUpdated: true, errors: 1 });
    const d = await draftRow(draftId);
    expect(d.document.lab).toMatchObject({ status: "done", runId: "run-1", detail: { failed: 1 } });
    expect(d.flags).toEqual([{ code: "needs_fact_check", severity: "error", message: "kubectl get certificate -A: exit 1: no matches for kind Certificate", source: "lab" }]);
    expect(rowsOf<{ body: string }>(await db.execute(sql`select body from post where id = ${postId}`))[0]!.body).toBe(CLEAN);
    expect((await issues(postId, calendarId)).join(" ")).toMatch(/fact-check|error/i);
  });

  it("keeps the lab's per-block transcript with the check, capped, and links the flag to its block (KAN-127)", async () => {
    const { calendarId, draftId } = await pushed("cert-manager-rotation", mdx("cert-manager-rotation", MARKED));
    await git.gitLabSourceCallback(calendarId, { draftId, runId: "run-1" });
    const reason = "Ephemeral lab (sandbox) failed with exit 1: no matches for kind Certificate";
    const transcript = [
      { block: 1, mode: "sandbox", command: "kubectl get certificate -A", outcome: "failed", exit_code: 1, stdout: "x".repeat(20_000), stderr: "<script>no matches</script>", seconds: 0.8, total_s: 12.4, notes: [reason] },
      { nonsense: true },
    ];
    await git.gitLabReportCallback(calendarId, { ...report(draftId, "run-1", [{ claim: "kubectl get certificate -A", reason, severity: "error" }]), transcript });
    const d = await draftRow(draftId);
    const { labTranscriptOf, labBlockForFlag, LAB_STDOUT_MAX } = await import("@/lib/editorial/lab-transcript");
    const t = labTranscriptOf(d.document);
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ block: 1, outcome: "failed", exitCode: 1, stderr: "<script>no matches</script>", seconds: 0.8 });
    expect(t[0]!.stdout).toHaveLength(LAB_STDOUT_MAX);
    expect(labBlockForFlag(d.flags[0]!.message, t)).toBe(1);
  });

  it("keeps the lab's recordings on the draft, for the weekly re-verification once it is live (D-291)", async () => {
    const { calendarId, draftId } = await pushed("cert-manager-rotation", mdx("cert-manager-rotation", MARKED));
    await git.gitLabSourceCallback(calendarId, { draftId, runId: "run-1" });
    const evidence = [{ id: "ev_1", via: "verify", mode: "sandbox", command: "kubectl get certificate -A", exit_code: 0, stdout: "", stderr: "" }];
    await git.gitLabReportCallback(calendarId, { ...report(draftId, "run-1", []), evidence });
    const d = rowsOf<{ document: { lab_evidence: unknown[] } }>(await db.execute(sql`select document from seo_drafts where id = ${draftId}`))[0]!;
    expect(d.document.lab_evidence).toEqual(evidence);
  });

  // KAN-182 (D-382): an imported record keeps a pass only with the lab manager's attestation for this post and draft.
  it("stores an imported pass without a valid lab attestation as not verified by the Lab, never as a pass", async () => {
    const { createHash, createHmac } = await import("node:crypto");
    const vs = await import("@/lib/editorial/verification-summary");
    const { renderMetrics } = await import("@/lib/metrics");
    const { calendarId, postId, draftId } = await pushed("cert-manager-rotation", mdx("cert-manager-rotation", MARKED));
    await git.gitLabSourceCallback(calendarId, { draftId, runId: "run-1" });
    const CMD = "kubectl get certificate -A";
    const sha = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
    const attest = (revision: string, key = vs.labAttestationKey("test-token")!) => {
      const body = {
        v: 2, record_schema: 2, mode: "sandbox", at: new Date().toISOString(),
        items: [{ block: null, command_sha256: vs.commandDigest(CMD), exit_code: 0, timed_out: false, output_sha256: sha("No resources found") }],
        runtime: { mode: "sandbox", image_digest: null, arch: "arm64", emulated: false, runtime_class: null, api_token: false, cluster: null, job_deleted: true },
        subject: { article_id: null, revision_id: revision },
      };
      return { ...body, sig: createHmac("sha256", key).update(vs.canonicalRecordJson(body), "utf8").digest("hex") };
    };
    const record = (extra: Record<string, unknown>) => {
      const r: Record<string, unknown> = { schema: 2, block: 1, mode: "sandbox", category: "kubernetes", command: CMD, output: "No resources found", outcome: "passed", collector: "lab-manager", verified_at: new Date().toISOString(), lab_attestation: null, ...extra };
      return { ...r, checksum: sha(vs.canonicalRecordJson(r)) };
    };
    const records = [
      record({}), // a "passed" with no attestation at all
      record({ lab_attestation: attest("some-other-draft") }), // copied from another article's draft
      record({ lab_attestation: attest(draftId, vs.labAttestationKey("not-the-lab")!) }), // signed with another key
      record({ lab_attestation: attest(draftId) }), // the lab manager's own, for this draft
      record({ outcome: "failed" }),
    ];
    await git.gitLabReportCallback(calendarId, { ...report(draftId, "run-1", []), records });
    const stored = rowsOf<{ document: { verification_records: Record<string, unknown>[] } }>(await db.execute(sql`select document from seo_drafts where id = ${draftId}`))[0]!.document.verification_records;
    expect(stored.map((r) => r.outcome)).toEqual(["needs_human_verification", "needs_human_verification", "needs_human_verification", "passed", "failed"]);
    expect(stored[0]).toMatchObject({ lab_verified: false, reason: "Not verified by the Lab: no lab attestation." });
    expect(stored[1]!.reason).toBe("Not verified by the Lab: signed for another article.");
    expect(stored[2]!.reason).toBe("Not verified by the Lab: signature does not match.");
    expect(stored[3]).toEqual(records[3]);
    // The stored records still pass their own checksum (the evidence stays readable), and the page shows one pass only.
    for (const r of stored) expect(vs.verifyRecord(r)).toEqual({ ok: true });
    const v = vs.summarizeVerification({ records: stored.slice(0, 3), body: CLEAN, attestationKey: vs.labAttestationKey("test-token"), subject: { articleId: postId, revisionIds: new Set([draftId]) } });
    expect(v?.passed).toBe(0);
    expect(await renderMetrics()).toMatch(/moks_lab_attestation_failures_total\{reason="no lab attestation",where="import"\} 1/);
  });

  it("leaves the body as it is when the post was edited while the commands ran", async () => {
    const { calendarId, postId, draftId } = await pushed("cert-manager-rotation", mdx("cert-manager-rotation", MARKED));
    await git.gitLabSourceCallback(calendarId, { draftId, runId: "run-1" });
    await db.execute(sql`update post set version = version + 1 where id = ${postId}`);
    expect(await git.gitLabReportCallback(calendarId, report(draftId, "run-1", []))).toMatchObject({ bodyUpdated: false });
    expect((await draftRow(draftId)).document.lab.status).toBe("done");
  });

  it("holds the images while the check runs; a run that ended without it leaves a warning and the item goes on", async () => {
    const { calendarId, draftId } = await pushed();
    const runId = crypto.randomUUID();
    await db.execute(sql`insert into seo_flow_runs (run_id, flow_name, target_id, status, inputs, started_at, triggered_by)
      values (${runId}::uuid, 'add_images_to_draft_flow', ${calendarId}, 'running', ${JSON.stringify({ calendar_id: calendarId, draft_id: draftId })}::jsonb, now(), 'manual')`);
    expect(await git.gitLabWait(db, draftId, 60_000)).toMatch(/lab check/);
    await db.execute(sql`update seo_flow_runs set status = 'failed' where run_id = ${runId}::uuid`);
    expect(await git.gitLabWait(db, draftId, 60_000)).toBeNull();
    const d = await draftRow(draftId);
    expect(d.document.lab).toMatchObject({ status: "not_run", note: expect.stringMatching(/ended \(failed\)/) });
    expect(d.flags).toEqual([expect.objectContaining({ code: "lab_not_run", severity: "warning", source: "lab" })]);
    // With no run at all it waits out the grace period, then goes on the same way.
    const other = await pushed("another-article", mdx("another-article"));
    expect(await git.gitLabWait(db, other.draftId, 60_000)).toMatch(/lab check/);
    expect(await git.gitLabWait(db, other.draftId, 0)).toBeNull();
    expect((await draftRow(other.draftId)).document.lab.status).toBe("not_run");
  });

  it("the editorial tick waits for it before placing the images", async () => {
    const { calendarId, draftId } = await pushed();
    await pipeline.editorialTick();
    expect((await item(calendarId)).pipeline_state).toBe("article_drafted");
    expect(rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from seo_draft_images where draft_id = ${draftId}`))[0]!.n).toBe(0);
    const [n] = rowsOf<{ note: string | null }>(await db.execute(sql`select pipeline_note as note from seo_editorial_calendar where id = ${calendarId}`));
    expect(n!.note).toMatch(/lab check/);
  });

  it("runs again when the article is pushed again: the last check's flags go and its images flow starts again", async () => {
    const { calendarId, draftId } = await pushed("cert-manager-rotation", mdx("cert-manager-rotation", MARKED));
    await git.gitLabSourceCallback(calendarId, { draftId, runId: "run-1" });
    await git.gitLabReportCallback(calendarId, report(draftId, "run-1", [{ claim: "kubectl get certificate -A", reason: "exit 1", severity: "error" }]));
    await pipeline.moveTo(calendarId, "validation_failed", { actor: "test", db });
    kickoffs = [];
    await pushPostFile(AUTH, "blog", "cert-manager-rotation", mdx("cert-manager-rotation", MARKED.replace("fails quietly", "fails without a sound")));
    const d = await draftRow(draftId);
    expect(d.flags).toEqual([]);
    expect(d.document.lab).toMatchObject({ status: "pending" });
    expect(d.document.lab.runId).toBeUndefined();
    expect(kickoffs.map((k) => k.path)).toEqual(["/flows/add_images_to_draft_flow/kickoff"]);
    expect(await git.gitLabSourceCallback(calendarId, { draftId, runId: "run-2" })).toMatchObject({ lab: true });
  });
});

describe("the lab callbacks refuse bad requests", () => {
  it("answers 400 for a bad calendar id and 404 for a report on a draft that is not a Git article's", async () => {
    await expect(git.gitLabSourceCallback("nope", {})).rejects.toMatchObject({ status: 400 });
    await expect(git.gitLabReportCallback(crypto.randomUUID(), { draftId: crypto.randomUUID(), body: "x" })).rejects.toMatchObject({ status: 404 });
  });
});
