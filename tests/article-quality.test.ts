import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { fakeR2 } from "./fake-r2";
import { freshDb } from "./db-helpers";
import type { AuditedImage } from "@/lib/editorial/quality/checks";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
const r2 = fakeR2();
vi.mock("@/lib/storage", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/storage")>()), ...r2 }));

const checks = await import("@/lib/editorial/quality/checks");
const facts = await import("@/lib/editorial/quality/facts");
const qsettings = await import("@/lib/editorial/quality/settings");
const service = await import("@/lib/editorial/quality/service");
const cb = await import("@/lib/editorial/quality/callbacks");
const store = await import("@/lib/editorial/quality/store");
const { qualityGate } = await import("@/lib/editorial/quality/gate");
const { approveQuality, rerunQuality } = await import("@/lib/editorial/quality/approve");
const { getQualityReport } = await import("@/lib/editorial/quality/report");
const pipeline = await import("@/lib/editorial/pipeline");
const cal = await import("@/lib/seo-intel/calendar");

type Facts = import("@/lib/editorial/quality/checks").QualityFacts;
type Image = import("@/lib/editorial/quality/checks").ImageFact;
type Result = import("@/lib/editorial/quality/types").CheckResult;

const NOW = new Date("2027-06-15T04:30:00Z");
const BODY =
  "Gateway API replaces most Ingress features in Kubernetes, and the migration is mostly mechanical once you know which resources map to which.\n\n## Why move\n\nIngress annotations differ between controllers. Gateway API puts the same features in typed resources that every implementation reads the same way.\n\n## How requests flow\n\nA client reaches the Gateway, an HTTPRoute matches the path, and the Service gets the request.\n\n![Request flow from client to Service](/media/00000000-0000-4000-8000-000000000002/flow.png)\n\nRead the [Ingress guide](/blog/ingress-guide) first if you are new to Ingress.";

function image(over: Partial<Image> = {}): Image {
  return { key: "featured", src: "/media/00000000-0000-4000-8000-000000000001/cover.png", role: "featured", mediaId: "00000000-0000-4000-8000-000000000001", resolved: true, alt: "Isometric illustration of a Gateway in front of three Services", caption: "", title: "", description: "", filename: "cover.png", width: 1376, height: 768, bytes: 180_000, contentType: "image/png", aiGenerated: true, infographic: false, credit: null, checksum: "a", section: null, ...over };
}

/** Facts that pass every rule: each test breaks one thing. */
function baseFacts(over: Partial<Facts> = {}): Facts {
  const post: Facts["post"] = {
    id: "p1",
    collection: "blog",
    slug: "gateway-api-migration",
    path: "/blog/gateway-api-migration",
    url: "https://example.com/blog/gateway-api-migration",
    title: "Migrating from Ingress to Gateway API",
    description: "How to move a Kubernetes cluster from Ingress to Gateway API: which resources map to which, and what to check after.",
    body: BODY,
    category: "kubernetes",
    tags: ["kubernetes"],
    contentType: "article",
    seoTitle: null,
    seoDescription: null,
    focusKeyphrase: null,
    canonicalUrl: null,
    featuredImage: { src: image().src, alt: image().alt },
    socialImage: null,
    socialTitle: null,
    socialDescription: null,
    customJsonLd: null,
    noindex: false,
    sources: [{ title: "Gateway API", url: "https://gateway-api.sigs.k8s.io/", publisher: "Kubernetes SIG Network" }],
    status: "draft",
    version: 3,
    publishedAt: null,
    updatedAt: null,
  };
  return {
    now: NOW,
    post,
    calendar: { id: "c1", title: post.title, status: "planned", pipelineState: "images_generated", targetDate: "2027-07-01", postId: "p1" },
    draft: { id: "d1", calendarId: "c1", flags: [], sources: ["https://gateway-api.sigs.k8s.io/"] },
    research: null,
    topic: { status: "valid", overridden: false },
    topicGateOn: true,
    images: [image(), image({ key: "body:1", src: "/media/00000000-0000-4000-8000-000000000002/flow.png", mediaId: "00000000-0000-4000-8000-000000000002", role: "infographic", infographic: true, aiGenerated: false, alt: "Request flow from client to Service", checksum: "b", section: "How requests flow" })],
    requested: [],
    duplicates: [],
    similar: null,
    internalLinks: [{ path: "/blog/ingress-guide", ok: true, reason: null }],
    cannibalization: [],
    siblings: { sameTopic: [], samePost: [], sameTitle: [] },
    publishIssues: [],
    outline: false,
    customJsonLdError: null,
    aiLabelsOn: true,
    earlierApproval: null,
    settings: { enabled: true, images: { minWidth: null, minHeight: null, maxBytes: null }, duplicateSimilarity: null },
    ...over,
  };
}

const byId = (results: Result[]) => new Map(results.map((r) => [r.checkId, r]));
const statusOf = (results: Result[], id: string) => byId(results).get(id)?.status;
const asStored = (results: Result[]) => results.map((r) => ({ ...r, ...checks.CHECK_BY_ID.get(r.checkId)! }));
const APPROVE = { verdict: "approve", score: 0.9, issues: [], unsupportedClaims: [], summary: "Accurate and well sourced." };
const passAudit = (key: string): AuditedImage => ({ key, verdict: "pass", score: 0.9, issues: [], altTextOk: true, suggestedAlt: "", missing: [] });
const visualRows = (f: Facts, audits: Record<string, ReturnType<typeof passAudit> | null>) => f.images.map((i) => checks.auditRow(i, audits[i.key] ?? null, { model: "vision", flowRunId: "r" }));
/** Every check of a run: the rules, the reviewer and the auditor. */
const allChecks = (f: Facts, review: Parameters<typeof checks.editorialChecks>[0] = APPROVE, audits?: Record<string, ReturnType<typeof passAudit> | null>) => [
  ...checks.ruleChecks(f),
  ...checks.editorialChecks(review, checks.isTechnical(f.post)),
  ...checks.visualChecks(visualRows(f, audits ?? Object.fromEntries(f.images.map((i) => [i.key, passAudit(i.key)]))), null),
];

describe("the check catalogue", () => {
  it("covers content, SEO, images and workflow, and every check reports one of the five statuses", () => {
    expect(new Set(checks.CHECKS.map((c) => c.category))).toEqual(new Set(["content", "seo", "images", "workflow"]));
    const ids = checks.CHECKS.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    const results = allChecks(baseFacts());
    expect(new Set(results.map((r) => r.checkId))).toEqual(new Set(ids));
    for (const r of results) expect(["passed", "failed", "warning", "unverified", "skipped"]).toContain(r.status);
  });

  it("a draft that passes every rule, the reviewer and the auditor is ready for review", () => {
    const results = allChecks(baseFacts());
    const { readiness, failures } = checks.readinessOf(asStored(results));
    expect(failures).toEqual([]);
    expect(readiness).toBe("ready_for_review");
  });
});

describe("content checks", () => {
  it("missing evidence: no sources fail, no fact-check on record is unverified, and both block", () => {
    const f = baseFacts({ draft: null, post: { ...baseFacts().post, sources: [] } });
    const results = allChecks(f);
    expect(statusOf(results, "research_sources")).toBe("failed");
    expect(statusOf(results, "factual_evidence")).toBe("unverified");
    const { readiness, failures } = checks.readinessOf(asStored(results));
    expect(readiness).toBe("blocked");
    expect(failures.map((x) => x.checkId)).toEqual(expect.arrayContaining(["research_sources", "factual_evidence"]));
    // A research brief that found too little fails even with sources elsewhere.
    expect(statusOf(checks.ruleChecks(baseFacts({ research: { status: "insufficient", sources: 1, unverifiedClaims: [] } })), "research_sources")).toBe("failed");
  });

  it("the crew's fact-check errors fail; research claims without a verified source warn", () => {
    expect(statusOf(checks.ruleChecks(baseFacts({ draft: { id: "d1", calendarId: "c1", flags: [{ code: "unsourced", severity: "error", message: "Version 1.2 is not in any source." }], sources: [] } })), "factual_evidence")).toBe("failed");
    const warned = checks.ruleChecks(baseFacts({ research: { status: "complete", sources: 3, unverifiedClaims: ["Gateway API is faster"] } }));
    expect(byId(warned).get("factual_evidence")).toMatchObject({ status: "warning", explanation: expect.stringContaining("Gateway API is faster") });
  });

  it("unsupported claims from the reviewer fail and block, quoted word for word", () => {
    const review = { ...APPROVE, verdict: "revise", unsupportedClaims: ["Gateway API is 40% faster than Ingress."], issues: [{ severity: "major", category: "unsupported_claim", problem: "No benchmark is cited." }] };
    const results = allChecks(baseFacts(), review);
    expect(byId(results).get("unsupported_claims")).toMatchObject({ status: "failed", explanation: expect.stringContaining('"Gateway API is 40% faster than Ingress."') });
    expect(statusOf(results, "editorial_review")).toBe("warning");
    expect(checks.readinessOf(asStored(results)).failures.map((x) => x.checkId)).toContain("unsupported_claims");
  });

  it("technical accuracy is judged for technical articles and skipped otherwise", () => {
    expect(statusOf(checks.editorialChecks(APPROVE, false), "technical_accuracy")).toBe("skipped");
    expect(statusOf(checks.editorialChecks({ ...APPROVE, issues: [{ severity: "blocker", category: "accuracy", problem: "kubectl apply -k is wrong here." }] }, true), "technical_accuracy")).toBe("failed");
    expect(checks.isTechnical({ contentType: "article", body: "Run:\n\n```bash\nkubectl get gateway\n```" })).toBe(true);
  });

  it("duplicate content fails on a shared title, and on similarity only at or above your limit", () => {
    expect(statusOf(checks.ruleChecks(baseFacts({ duplicates: ["Another live post already uses this title."] })), "duplicate_content")).toBe("failed");
    const similar = { path: "/blog/old", title: "Old", score: 0.82 };
    expect(statusOf(checks.ruleChecks(baseFacts({ similar })), "duplicate_content")).toBe("passed"); // no limit: reported only
    const limited = baseFacts({ similar, settings: { ...baseFacts().settings, duplicateSimilarity: 0.8 } });
    expect(statusOf(checks.ruleChecks(limited), "duplicate_content")).toBe("failed");
  });
});

describe("SEO and workflow checks", () => {
  it("fail broken internal links, an invalid canonical, a duplicate schedule and an outline left in", () => {
    const results = checks.ruleChecks(
      baseFacts({
        internalLinks: [{ path: "/blog/gone", ok: false, reason: "HTTP 404" }],
        post: { ...baseFacts().post, canonicalUrl: "not a url" },
        siblings: { sameTopic: [{ id: "c2", title: "Gateway API migration" }], samePost: [], sameTitle: [] },
        outline: true,
      }),
    );
    expect(statusOf(results, "internal_links")).toBe("failed");
    expect(statusOf(results, "canonical_url")).toBe("failed");
    expect(statusOf(results, "duplicate_scheduling")).toBe("failed");
    expect(statusOf(results, "publish_readiness")).toBe("failed");
  });

  it("a topic that failed validation fails; an approval of an earlier version is not carried over", () => {
    const results = checks.ruleChecks(baseFacts({ topic: { status: "rejected", overridden: false }, earlierApproval: { by: "editor@example.com", at: "2027-06-01T10:00:00.000Z" } }));
    expect(statusOf(results, "validated_topic")).toBe("failed");
    expect(byId(results).get("approval_status")).toMatchObject({ status: "warning", explanation: expect.stringContaining("needs approval again") });
  });
});

describe("image checks (rules)", () => {
  it("incorrect image metadata: missing alt fails, a file-name alt warns, unknown size fails, an over-size file fails", () => {
    const f = baseFacts();
    const noAlt = checks.ruleChecks({ ...f, images: [f.images[0]!, { ...f.images[1]!, alt: "" }] });
    expect(statusOf(noAlt, "alt_text")).toBe("failed");
    const fileAlt = checks.ruleChecks({ ...f, images: [f.images[0]!, { ...f.images[1]!, alt: "flow", filename: "flow.png" }] });
    expect(statusOf(fileAlt, "alt_text")).toBe("warning");
    const unsized = checks.ruleChecks({ ...f, images: [{ ...f.images[0]!, width: null }] });
    expect(statusOf(unsized, "image_dimensions")).toBe("failed");
    const heavy = checks.ruleChecks({ ...f, settings: { ...f.settings, images: { minWidth: 1600, minHeight: null, maxBytes: 100_000 } } });
    expect(byId(heavy).get("image_dimensions")).toMatchObject({ status: "failed", explanation: expect.stringContaining("1376×768") });
    expect(statusOf(heavy, "image_file_size")).toBe("failed");
    // No limits set: sizes are reported, the file size is not checked.
    expect(statusOf(checks.ruleChecks(f), "image_file_size")).toBe("skipped");
  });

  it("a broken image reference and a cover without alt text fail; an upload with no credit is unverified", () => {
    const f = baseFacts();
    const broken = checks.ruleChecks({ ...f, images: [f.images[0]!, { ...f.images[1]!, resolved: false }] });
    expect(statusOf(broken, "image_references")).toBe("failed");
    const coverNoAlt = checks.ruleChecks({ ...f, post: { ...f.post, featuredImage: { src: f.images[0]!.src, alt: " " } } });
    expect(statusOf(coverNoAlt, "featured_image")).toBe("failed");
    const uncredited = checks.ruleChecks({ ...f, images: [{ ...f.images[0]!, aiGenerated: false }] });
    expect(statusOf(uncredited, "image_attribution")).toBe("unverified");
    const credited = checks.ruleChecks({ ...f, images: [{ ...f.images[0]!, aiGenerated: false, caption: "Photo by the author" }] });
    expect(statusOf(credited, "image_attribution")).toBe("passed");
  });
});

describe("visual audit results", () => {
  it("visual audit failures: a failed image fails the audit, wrong alt text fails its accuracy, a wrong diagram fails", () => {
    const f = baseFacts();
    const rows = visualRows(f, {
      featured: { ...passAudit("featured"), altTextOk: false, suggestedAlt: "Three Services behind one Gateway", issues: ["The alt text names four Services; the image shows three."] },
      "body:1": { ...passAudit("body:1"), verdict: "fail", issues: ["The arrow goes from Service to Gateway."], missing: ["diagram: a diagram or infographic says exactly what the article says"] },
    });
    expect(rows[1]).toMatchObject({ verdict: "fail", aspects: { diagram: "failed" } });
    const results = checks.visualChecks(rows, null);
    expect(statusOf(results, "visual_audit")).toBe("failed");
    expect(byId(results).get("alt_text_accuracy")).toMatchObject({ status: "failed", explanation: expect.stringContaining("Three Services behind one Gateway") });
    expect(statusOf(results, "diagram_accuracy")).toBe("failed");
    expect(checks.readinessOf(asStored([...checks.ruleChecks(f), ...checks.editorialChecks(APPROVE, false), ...results])).readiness).toBe("blocked");
  });

  it("a fix verdict warns without blocking", () => {
    const f = baseFacts();
    const rows = visualRows(f, { featured: { ...passAudit("featured"), verdict: "fix", issues: ["Slightly soft."], missing: ["resolution: sharp"] }, "body:1": passAudit("body:1") });
    const results = checks.visualChecks(rows, null);
    expect(statusOf(results, "visual_audit")).toBe("warning");
    expect(statusOf(results, "image_presentation")).toBe("warning");
    expect(checks.readinessOf(asStored([...checks.ruleChecks(f), ...checks.editorialChecks(APPROVE, false), ...results])).readiness).toBe("ready_for_review");
  });
});

describe("unverified results", () => {
  it("a vision failure leaves every visual check unverified, never passed, and blocks", () => {
    const f = baseFacts();
    const rows = f.images.map((i) => checks.auditRow(i, null, { model: null, flowRunId: "r", error: "cms-vision is not configured" }));
    const results = checks.visualChecks(rows, "cms-vision is not configured");
    expect(new Set(results.map((r) => r.status))).toEqual(new Set(["unverified"]));
    const { readiness, failures } = checks.readinessOf(asStored([...checks.ruleChecks(f), ...checks.editorialChecks(APPROVE, false), ...results]));
    expect(readiness).toBe("blocked");
    expect(failures.map((x) => x.checkId)).toEqual(expect.arrayContaining(["visual_audit", "image_relevance", "alt_text_accuracy", "diagram_accuracy"]));
  });

  it("one image not audited makes the audit unverified even when the rest passed", () => {
    const f = baseFacts();
    const results = checks.visualChecks(visualRows(f, { featured: passAudit("featured"), "body:1": null }), null);
    expect(statusOf(results, "visual_audit")).toBe("unverified");
  });

  it("no review is unverified; a mandatory check with no result at all blocks", () => {
    expect(new Set(checks.editorialChecks({ error: "timeout" }, true).map((r) => r.status))).toEqual(new Set(["unverified"]));
    const rulesOnly = asStored(checks.ruleChecks(baseFacts()));
    const { readiness, failures } = checks.readinessOf(rulesOnly);
    expect(readiness).toBe("blocked");
    expect(failures.find((x) => x.checkId === "editorial_review")).toMatchObject({ status: "unverified", explanation: "No result was recorded for this check." });
    expect(checks.missingAsUnverified(["visual_audit"], "visual", "agent off").map((r) => r.checkId)).not.toContain("visual_audit");
  });
});

// --- the service, the callbacks, the pipeline and approval (database) -------------------------------------------------

const ADMIN = { id: "admin", role: "admin" as const, label: "admin@example.com" };
const EDITOR = { id: "admin", label: "editor@example.com" };
let db: Db;
const env = { ...process.env };
let kicked: { flow: string; inputs: Record<string, unknown>; runId: string }[] = [];
let kickoffStatus = 202;
let runStatus = "running";

beforeEach(async () => {
  db = await freshDb();
  kicked = [];
  kickoffStatus = 202;
  runStatus = "running";
  process.env.SEO_ORCHESTRATOR = "crewai";
  process.env.SEO_AGENT_URL = "http://agent.test";
  process.env.SEO_AGENT_TOKEN = "test-token";
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const u = new URL(String(url));
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    const kick = /^\/flows\/([a-z_]+)\/kickoff$/.exec(u.pathname);
    if (kick) {
      if (kickoffStatus !== 202) return json({ error: "agent down" }, kickoffStatus);
      const runId = crypto.randomUUID();
      kicked.push({ flow: kick[1]!, inputs: (JSON.parse(String(init?.body ?? "{}")) as { inputs: Record<string, unknown> }).inputs, runId });
      return json({ run_id: runId, status: "queued", existing: false }, 202);
    }
    const run = /^\/flows\/runs\/([^/]+)$/.exec(u.pathname);
    if (run) return json({ run_id: run[1], status: runStatus, error: runStatus === "failed" ? "vision model unavailable" : null });
    return json({ error: "not found" }, 404);
  });
});

afterEach(() => {
  setDbForTests(undefined);
  process.env = { ...env };
  vi.unstubAllGlobals();
});

async function enableGate() {
  await qsettings.saveQualitySettings({ enabled: true, images: { minWidth: null, minHeight: null, maxBytes: null }, duplicateSimilarity: null }, "admin");
}

/** A calendar item whose draft the crew wrote, with a cover, sources and a clean fact-check, at "article_drafted". */
async function draftedItem() {
  const title = "Migrating from Ingress to Gateway API";
  const id = (await cal.createItemWithMeta({ title, category: "kubernetes", targetDate: "2027-07-01", targetTime: "11:00" }, { source: "manual", brief: {} }))!;
  const { postId } = await cal.createDraftFromItem(id, ADMIN);
  const sharp = (await import("sharp")).default;
  const png = await sharp({ create: { width: 64, height: 36, channels: 3, background: "#336699" } }).png().toBuffer();
  const key = `test/${crypto.randomUUID()}.png`;
  await r2.putObject(key, png, { contentType: "image/png" });
  const [m] = await db.insert(schema.media).values({ filename: "cover.png", contentType: "image/png", storageKey: key, storageBackend: "r2", sizeBytes: png.length, width: 1376, height: 768, alt: "Cover", caption: "Image by the author" }).returning();
  const cover = { src: `/media/${m!.id}/cover.png`, alt: "Isometric illustration of a Gateway in front of three Services", width: 1376, height: 768 };
  await db.execute(sql`
    update post set
      body = ${"Gateway API replaces most Ingress features, and the migration is mostly mechanical once you know which resources map to which.\n\n## Why move\n\nIngress annotations differ between controllers. Gateway API puts the same features in typed resources that every implementation reads the same way.\n\n## How to move\n\nCreate a Gateway, then one HTTPRoute per Ingress rule, and check each route answers before you delete the Ingress."},
      description = ${"How to move a Kubernetes cluster from Ingress to Gateway API: which resources map to which, and what to check after."},
      featured_image = ${JSON.stringify(cover)}::jsonb,
      sources = ${JSON.stringify([{ title: "Gateway API", url: "https://gateway-api.sigs.k8s.io/", publisher: "Kubernetes SIG Network" }])}::jsonb
    where id = ${postId}`);
  const [p] = rowsOf<{ version: number }>(await db.execute(sql`select version from post where id = ${postId}`));
  await db.execute(sql`
    insert into seo_drafts (article_id, collection, kind, trigger, status, base_version, calendar_id, base_snapshot, flags, document)
    values (${postId}, 'blog', 'new_article', 'calendar', 'applied', ${p!.version}, ${id}, '{}'::jsonb, '[]'::jsonb, ${JSON.stringify({ sources: [{ url: "https://gateway-api.sigs.k8s.io/" }] })}::jsonb)`);
  await pipeline.moveTo(id, "article_drafted", { actor: "test" });
  return { id, postId, mediaId: m!.id };
}

const state = async (id: string) => rowsOf<{ pipeline_state: string; pipeline_note: string | null }>(await db.execute(sql`select pipeline_state, pipeline_note from seo_editorial_calendar where id = ${id}`))[0]!;
const visualRun = (runId: string) => kicked.find((k) => k.flow === "visual_auditor_flow" && k.inputs.quality_run_id === runId)!.runId;
const editorialRun = (runId: string) => kicked.find((k) => k.flow === "editorial_quality_flow" && k.inputs.quality_run_id === runId)!.runId;

async function report(runId: string, opts: { review?: Record<string, unknown>; audit?: Record<string, unknown> } = {}) {
  await cb.qualityVisualResult(runId, { flowRunId: visualRun(runId), model: "vision-model", audits: [{ ...passAudit("featured"), ...(opts.audit ?? {}) }] });
  return cb.qualityEditorialResult(runId, { flowRunId: editorialRun(runId), model: "primary-model", ...APPROVE, ...(opts.review ?? {}) });
}

describe("articles pushed from Git (D-223)", () => {
  it("are scheduled in the next free slot once every check passes: no approval, whatever the policy (a push with publish rights, D-351)", async () => {
    const settingsLib = await import("@/lib/editorial/settings");
    await settingsLib.saveEditorialSettings({ ...settingsLib.DEFAULT_EDITORIAL_SETTINGS, policy: "approval", times: ["09:00", "18:00"] }, { id: "admin", label: "admin@example.com" });
    const { id, postId } = await draftedItem();
    // As git-import.ts enterCalendar leaves it after an admin's posts:write push: source git, publish rights, topic
    // validated by the push, no schedule of a person's.
    await db.execute(sql`update seo_editorial_calendar set brief = coalesce(brief, '{}'::jsonb) || '{"source":"git","git_publish_rights":true}'::jsonb, target_date = null, target_time = null,
      schedule_origin = null, validation_override_by = 'git', validation_override_at = now(), validation_override_reason = 'source: git' where id = ${id}`);
    await pipeline.editorialTick(new Date("2027-06-15T04:30:00Z"));
    const run = (await store.latestRun(db, { calendarId: id }))!;
    await report(run.id);
    await pipeline.editorialTick(new Date("2027-06-15T04:31:00Z"));
    // Validated and scheduled in the same tick: no Ready for review, no approval.
    expect((await state(id)).pipeline_state).toBe("scheduled");
    const events = await pipeline.listEvents(id);
    expect(events.map((e) => e.state)).not.toContain("ready_for_review");
    expect(events.find((e) => e.state === "content_validated")?.note).toMatch(/Pushed from Git: no approval needed/);
    const [row] = rowsOf<{ status: string; published_at: string | null; schedule_origin: string | null }>(
      await db.execute(sql`select p.status, p.published_at, c.schedule_origin from post p join seo_editorial_calendar c on c.post_id = p.id where p.id = ${postId}`),
    );
    expect(row).toMatchObject({ status: "scheduled", schedule_origin: "automation" });
    expect(row!.published_at).toBeTruthy();
  });

  it("pushed with a draft-only key (G-SEC-1, D-351): checked, then waits for a person's review like any draft", async () => {
    const settingsLib = await import("@/lib/editorial/settings");
    await settingsLib.saveEditorialSettings({ ...settingsLib.DEFAULT_EDITORIAL_SETTINGS, policy: "approval", times: ["09:00", "18:00"] }, { id: "admin", label: "admin@example.com" });
    const { id, postId } = await draftedItem();
    await db.execute(sql`update seo_editorial_calendar set brief = coalesce(brief, '{}'::jsonb) || '{"source":"git","git_publish_rights":false}'::jsonb, target_date = null, target_time = null,
      schedule_origin = null, validation_override_by = 'git', validation_override_at = now(), validation_override_reason = 'source: git' where id = ${id}`);
    await pipeline.editorialTick(new Date("2027-06-15T04:30:00Z"));
    const run = (await store.latestRun(db, { calendarId: id }))!;
    await report(run.id);
    await pipeline.editorialTick(new Date("2027-06-15T04:31:00Z"));
    expect((await state(id)).pipeline_state).toBe("ready_for_review");
    const [row] = rowsOf<{ status: string }>(await db.execute(sql`select status from post where id = ${postId}`));
    expect(row!.status).toBe("draft");
  });
});

describe("quality gate in the pipeline", () => {
  it("off by default: drafts validate as before (D-148) and no check run starts", async () => {
    expect(await qsettings.getQualitySettings()).toEqual(qsettings.DEFAULT_QUALITY_SETTINGS);
    const { id } = await draftedItem();
    await pipeline.editorialTick(new Date("2027-06-15T04:30:00Z"));
    expect((await state(id)).pipeline_state).toBe("content_validated");
    expect(kicked).toEqual([]);
  });

  it("switched on later: an item validated before is checked and waits for approval instead of reaching the policy", async () => {
    const { id } = await draftedItem();
    await pipeline.editorialTick(new Date("2027-06-15T04:30:00Z"));
    expect((await state(id)).pipeline_state).toBe("content_validated");
    await enableGate();
    await pipeline.editorialTick(new Date("2027-06-15T04:31:00Z"));
    expect(await state(id)).toMatchObject({ pipeline_state: "images_generated", pipeline_note: expect.stringContaining("Checking quality") });
    const run = (await store.latestRun(db, { calendarId: id }))!;
    await report(run.id);
    await pipeline.editorialTick(new Date("2027-06-15T04:32:00Z"));
    expect((await state(id)).pipeline_state).toBe("ready_for_review");
    await approveQuality(id, EDITOR);
    await pipeline.editorialTick(new Date("2027-06-15T04:33:00Z"));
    expect((await state(id)).pipeline_state).toBe("content_validated"); // approved: stays for the policy
  });

  it("checks the draft, waits as Ready for review, and only a person's approval validates it", async () => {
    await enableGate();
    const { id, postId } = await draftedItem();
    await pipeline.editorialTick(new Date("2027-06-15T04:30:00Z"));
    expect(await state(id)).toMatchObject({ pipeline_state: "images_generated", pipeline_note: "Checking quality: waiting for the visual audit and the editorial review." });
    const run = (await store.latestRun(db, { calendarId: id }))!;
    expect(run).toMatchObject({ status: "running", trigger: "pipeline", postId, pending: ["visual", "editorial"] });
    expect(kicked.map((k) => [k.flow, k.inputs])).toEqual([
      ["visual_auditor_flow", { quality_run_id: run.id, post_id: postId, calendar_id: id }],
      ["editorial_quality_flow", { quality_run_id: run.id, post_id: postId, calendar_id: id }],
    ]);

    // The auditor reads the actual file (downscaled JPEG) and where each image sits.
    const imgs = await cb.qualityImages(run.id);
    expect(imgs.images.map((i) => [i.key, i.available])).toEqual([["featured", true]]);
    const data = await cb.qualityImageData(run.id, "featured");
    expect(data.contentType).toBe("image/jpeg");
    expect(Buffer.from(data.data, "base64").subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    const article = await cb.qualityArticle(run.id);
    expect(article.facts.map((x) => x.source_url)).toContain("https://gateway-api.sigs.k8s.io/");

    const done = await report(run.id);
    expect(done).toMatchObject({ status: "complete", readiness: "ready_for_review" });
    // Not approvable before the pipeline moves it.
    await expect(approveQuality(id, EDITOR)).rejects.toMatchObject({ status: 409 });
    await pipeline.editorialTick(new Date("2027-06-15T04:31:00Z"));
    expect((await state(id)).pipeline_state).toBe("ready_for_review");
    // Waiting for review: more ticks change nothing.
    await pipeline.editorialTick(new Date("2027-06-15T04:32:00Z"));
    expect((await state(id)).pipeline_state).toBe("ready_for_review");

    const gate = await qualityGate({ calendarId: id });
    expect(gate).toMatchObject({ required: true, passed: true, status: "passed", approval: null, runId: run.id });
    await approveQuality(id, EDITOR, { note: "Read it twice." });
    expect((await state(id)).pipeline_state).toBe("content_validated");
    expect((await qualityGate({ calendarId: id })).approval).toMatchObject({ by: "editor@example.com", runId: run.id });
    const events = await pipeline.listEvents(id);
    expect(events[0]).toMatchObject({ state: "content_validated", fromState: "ready_for_review", actor: "editor@example.com", detail: { qualityRunId: run.id } });
    const [a] = rowsOf<{ action: string }>(await db.execute(sql`select action from audit_log where action = 'seo.calendar.quality_approve' and target = ${id}`));
    expect(a).toBeTruthy();
    // Nothing was published by approval (no policy chosen).
    const [p] = rowsOf<{ status: string }>(await db.execute(sql`select status from post where id = ${postId}`));
    expect(p!.status).toBe("draft");

    const rep = await getQualityReport(id);
    expect(rep.audits).toHaveLength(1);
    expect(rep.categories.flatMap((c) => c.checks).every((c) => c.status !== "pending")).toBe(true);
  });

  it("approval blocking: unsupported claims block, the item fails with the reasons, approval is refused, an edit re-checks", async () => {
    await enableGate();
    const { id, postId } = await draftedItem();
    await pipeline.editorialTick(new Date("2027-06-15T04:30:00Z"));
    const run = (await store.latestRun(db, { calendarId: id }))!;
    expect(await report(run.id, { review: { verdict: "revise", unsupportedClaims: ["Gateway API is 40% faster than Ingress."] } })).toMatchObject({ readiness: "blocked" });
    await pipeline.editorialTick(new Date("2027-06-15T04:31:00Z"));
    const s = await state(id);
    expect(s.pipeline_state).toBe("validation_failed");
    expect(s.pipeline_note).toContain("Unsupported claims");
    await expect(approveQuality(id, EDITOR)).rejects.toMatchObject({ status: 409 });

    // A person corrects the post: the next tick checks the new version.
    await db.execute(sql`update post set body = body || ${"\n\nEvery claim here is in the Gateway API docs."}, saved_at = now() where id = ${postId}`);
    await pipeline.editorialTick(new Date("2027-06-15T04:40:00Z"));
    const second = (await store.latestRun(db, { calendarId: id }))!;
    expect(second.id).not.toBe(run.id);
    expect(second).toMatchObject({ trigger: "edit", status: "running" });
    await report(second.id);
    await pipeline.editorialTick(new Date("2027-06-15T04:41:00Z"));
    expect((await state(id)).pipeline_state).toBe("ready_for_review");
  });

  it("unverified results: the agent cannot start, so every agent check is unverified and the item is blocked", async () => {
    await enableGate();
    kickoffStatus = 503;
    const { id } = await draftedItem();
    await pipeline.editorialTick(new Date("2027-06-15T04:30:00Z"));
    const run = (await store.latestRun(db, { calendarId: id }))!;
    expect(run).toMatchObject({ status: "complete", readiness: "blocked" });
    const stored = await store.runChecks(db, run.id);
    for (const c of stored.filter((x) => x.source !== "rules")) expect(c.status).toBe("unverified");
    expect(stored.find((c) => c.checkId === "visual_audit")!.explanation).toMatch(/could not start/);
    const audits = await store.runAudits(db, run.id);
    expect(audits).toMatchObject([{ imageKey: "featured", verdict: "unverified" }]);
    const s = await state(id);
    expect(s.pipeline_state).toBe("validation_failed");
    await expect(approveQuality(id, EDITOR)).rejects.toMatchObject({ status: 409 });
  });

  it("a flow run that ends without reporting leaves its checks unverified (the worker notices)", async () => {
    await enableGate();
    const { id } = await draftedItem();
    await pipeline.editorialTick(new Date("2027-06-15T04:30:00Z"));
    const run = (await store.latestRun(db, { calendarId: id }))!;
    await cb.qualityEditorialResult(run.id, { flowRunId: editorialRun(run.id), ...APPROVE });
    runStatus = "failed";
    expect(await service.pollRunning()).toBe(1);
    const after = (await store.getRun(db, run.id))!;
    expect(after).toMatchObject({ status: "complete", readiness: "blocked" });
    const visual = (await store.runChecks(db, run.id)).find((c) => c.checkId === "visual_audit")!;
    expect(visual).toMatchObject({ status: "unverified", explanation: expect.stringContaining("vision model unavailable") });
  });

  it("an edit after the checks makes them stale: approval is refused and the item is checked again", async () => {
    await enableGate();
    const { id, postId } = await draftedItem();
    await pipeline.editorialTick(new Date("2027-06-15T04:30:00Z"));
    const run = (await store.latestRun(db, { calendarId: id }))!;
    await report(run.id);
    await pipeline.editorialTick(new Date("2027-06-15T04:31:00Z"));
    expect((await state(id)).pipeline_state).toBe("ready_for_review");
    await db.execute(sql`update post set title = 'Migrating from Ingress to Gateway API, step by step', saved_at = now() where id = ${postId}`);
    expect((await qualityGate({ calendarId: id })).status).toBe("stale");
    await expect(approveQuality(id, EDITOR)).rejects.toMatchObject({ status: 409, message: expect.stringContaining("changed since the checks") });
    await pipeline.editorialTick(new Date("2027-06-15T04:35:00Z"));
    expect((await store.latestRun(db, { calendarId: id }))!.id).not.toBe(run.id);
  });

  it("Check again replaces a running check run: the older run's late results are refused", async () => {
    await enableGate();
    const { id } = await draftedItem();
    await pipeline.editorialTick(new Date("2027-06-15T04:30:00Z"));
    const first = (await store.latestRun(db, { calendarId: id }))!;
    const second = await rerunQuality(id, EDITOR);
    expect(second).toMatchObject({ trigger: "rerun", status: "running" });
    expect((await store.getRun(db, first.id))!.status).toBe("cancelled");
    await expect(cb.qualityVisualResult(first.id, { flowRunId: visualRun(first.id), audits: [passAudit("featured")] })).rejects.toMatchObject({ status: 409 });
    // A result from another flow run than the one the check run started is refused too.
    await expect(cb.qualityEditorialResult(second.id, { flowRunId: crypto.randomUUID(), ...APPROVE })).rejects.toMatchObject({ status: 409 });
  });

  it("a broken image reference fails the visual audit without a model call", async () => {
    await enableGate();
    const { id, postId } = await draftedItem();
    await db.execute(sql`update post set body = body || ${"\n\n![Missing diagram](/images/does-not-exist.png)"} where id = ${postId}`);
    await pipeline.editorialTick(new Date("2027-06-15T04:30:00Z"));
    const run = (await store.latestRun(db, { calendarId: id }))!;
    const imgs = await cb.qualityImages(run.id);
    expect(imgs.images.find((i) => i.key === "body:1")).toMatchObject({ available: false, section: "How to move" });
    await report(run.id);
    const audits = await store.runAudits(db, run.id);
    expect(audits.find((a) => a.imageKey === "body:1")).toMatchObject({ verdict: "fail", issues: [expect.stringContaining("Broken reference")] });
    const stored = await store.runChecks(db, run.id);
    expect(stored.find((c) => c.checkId === "visual_audit")!.status).toBe("failed");
    expect(stored.find((c) => c.checkId === "image_references")!.status).toBe("failed");
  });
});

describe("helpers", () => {
  it("the section text an image must agree with stops at the next heading", () => {
    const body = "## A\n\nFirst.\n\n![x](/i.png)\n\n### A.1\n\nNested.\n\n## B\n\nSecond.";
    expect(facts.sectionText(body, "A")).toBe("First.\n\n### A.1\n\nNested.");
    expect(facts.sectionText(body, "B")).toBe("Second.");
    expect(facts.sectionText(body, null)).toBe("");
  });
});
