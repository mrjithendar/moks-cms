/**
 * KAN-167 (D-397, the review's section 4): the whole editorial workflow, end to end, in an isolated environment.
 *
 * One topic goes Discovery → Validation → Content decision → Scheduling → Research → Writing → Images → Lab → Quality →
 * Approval → Publishing → Live verification → Maintenance through the web app's own entry points (the callbacks the
 * SEO agent's flows call, the worker ticks and a person's actions), then the review's failure scenarios run on the same
 * path. The key assertion: no failed critical quality check can lead to automatic publication.
 *
 * Isolation (never production):
 * - REAL: PGlite Postgres with every migration, and the web app's discovery, validation, decision, scheduling, research,
 *   handoff, draft images, pipeline, quality gate, eligibility, approval, publication, live-verification and maintenance
 *   code. Every automatic path runs: editorialTick, publishDuePosts, publishRequestsTick and publicationSweep.
 * - STUBBED: the SEO agent (a fetch stub records each flow kickoff and answers 202; the test then calls the callback the
 *   flow would call, with the payload it would send), LiteLLM's model list, R2 (fakeR2), finished image jobs (the rows
 *   image_generation_flow writes), the Lab (its transcript arrives on the draft as draft_topic_flow sends it), the
 *   package registry (a lookup function) and the live site (a localhost origin via SEO_VERIFY_FETCH_ORIGIN).
 * - NOT COVERED HERE, and not faked: the agent's own flows and crews, real model output, the real Lab sandbox, real
 *   image models and the real public site. Those run in seo-agent's pytest suite (test_research_drafting.py,
 *   test_quality_flows.py, test_stage_checkpoints.py, test_flows.py), the browser job (D-397) and the owner's checks.
 */
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb, schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { fakeR2 } from "./fake-r2";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
const r2 = fakeR2();
vi.mock("@/lib/storage", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/storage")>()), ...r2 }));
vi.mock("@/lib/infographics/service", () => ({
  saveInfographic: async (_actor: unknown, body: { spec: { title: string } }) => {
    const db = await getDb();
    const [m] = await db.insert(schema.media).values({ filename: "infographic.png", contentType: "image/png", storageKey: `test/${crypto.randomUUID()}.png`, storageBackend: "r2", sizeBytes: 900, width: 1200, height: 800, alt: `Infographic: ${body.spec.title}` }).returning();
    return { mediaId: m!.id, src: `/media/${m!.id}/infographic.png`, width: 1200, height: 800, alt: `Infographic: ${body.spec.title}` };
  },
}));

const discovery = await import("@/lib/editorial/discovery");
const flows = await import("@/lib/editorial/topic-flows");
const decisions = await import("@/lib/editorial/decision-store");
const briefs = await import("@/lib/editorial/research-briefs");
const callbacks = await import("@/lib/seo-agent/callbacks");
const draftImages = await import("@/lib/editorial/draft-images");
const images = await import("@/lib/editorial/images");
const pipeline = await import("@/lib/editorial/pipeline");
const qsettings = await import("@/lib/editorial/quality/settings");
const qstore = await import("@/lib/editorial/quality/store");
const qcb = await import("@/lib/editorial/quality/callbacks");
const { approveQuality } = await import("@/lib/editorial/quality/approve");
const eligibility = await import("@/lib/editorial/eligibility");
const publication = await import("@/lib/editorial/publication");
const settingsLib = await import("@/lib/editorial/settings");
const posts = await import("@/lib/posts");
const maintenance = await import("@/lib/editorial/maintenance");

const ADMIN = { id: "admin", role: "admin" as const, label: "admin@example.com" };
const DOC = "https://cert-manager.io/docs/usage/certificate/";
const LIVE = "http://localhost:3999";
const NOW = new Date("2027-06-15T04:30:00Z");
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

let db: Db;
const env = { ...process.env };
const realFetch = globalThis.fetch;
const realGates = { ...eligibility.gates };
/** Every flow the web app asked the agent to start: name, inputs and the run id the stub gave it. */
let kicked: { flow: string; inputs: Record<string, unknown>; runId: string }[] = [];
/** What the stubbed agent says about a flow run it was asked about (/flows/runs/:id). */
let runStatus = "running";
/** What the "live site" serves for a path (SEO_VERIFY_FETCH_ORIGIN, localhost only). */
let livePage: (path: string) => { status: number; body: string } = () => ({ status: 404, body: "" });

beforeEach(async () => {
  db = await freshDb();
  kicked = [];
  runStatus = "running";
  livePage = () => ({ status: 404, body: "" });
  vi.stubEnv("CONTENT_DIR", "");
  (await import("@/lib/content")).invalidateContent();
  Object.assign(process.env, {
    SEO_ORCHESTRATOR: "crewai",
    SEO_AGENT_URL: "http://agent.test",
    SEO_AGENT_TOKEN: "test-token",
    LITELLM_BASE_URL: "http://litellm.test:4000/v1",
    LITELLM_API_KEY: "sk-test-virtual-key-0123456789",
    SITE_URL: "https://jithendar.com",
    SEO_VERIFY_FETCH_ORIGIN: LIVE,
  });
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
  // A published article on the same subject, which the research links to (an internal link the checks resolve).
  await db.insert(schema.post).values({ collection: "blog", slug: "cert-manager-lets-encrypt", title: "cert-manager and Let's Encrypt", description: "Issuing certificates from Let's Encrypt with cert-manager, and checking that the first one was issued.", body: "## Section\n\nSome text.", category: "kubernetes", tags: ["kubernetes"], contentType: "tutorial", status: "published", publishedAt: new Date("2026-10-29T00:00:00Z"), authorId: "admin" });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const u = new URL(String(url));
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (u.protocol !== "http:" && u.protocol !== "https:") return realFetch(url, init);
    if (u.origin === LIVE) {
      const p = livePage(u.pathname);
      return new Response(p.body, { status: p.status, headers: { "Content-Type": "text/html" } });
    }
    if (u.hostname === "litellm.test" && u.pathname.endsWith("/model/info")) {
      return json({ data: [{ model_name: "moks-cms-image", model_info: { mode: "image_generation", supported_endpoints: ["/v1/images/generations"], media_controls: { sizes: ["1024x1024", "1536x1024"], max_n: 1 } }, litellm_params: { model: "gemini/gemini-3.1-flash-image" } }] });
    }
    if (u.hostname === "litellm.test") return json({ data: [] });
    const kick = /^\/flows\/([a-z_]+)\/kickoff$/.exec(u.pathname);
    if (kick) {
      const runId = crypto.randomUUID();
      kicked.push({ flow: kick[1]!, inputs: (JSON.parse(String(init?.body ?? "{}")) as { inputs?: Record<string, unknown> }).inputs ?? {}, runId });
      return json({ run_id: runId, status: "queued", existing: false }, 202);
    }
    const run = /^\/flows\/runs\/([^/]+)$/.exec(u.pathname);
    if (run) return json({ run_id: run[1], status: runStatus, error: null });
    // publish_flow is not started here: the web app publishes due posts itself (its documented fallback).
    if (u.pathname.startsWith("/editorial/publications/")) return json({ error: "agent down" }, 503);
    return json({ run_id: crypto.randomUUID(), status: "queued", existing: false }, 202);
  });
});

afterEach(() => {
  setDbForTests(undefined);
  process.env = { ...env };
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  Object.assign(eligibility.gates, realGates);
});

// --- Fixtures: what each flow sends ----------------------------------------------------------------------------------

const TITLE = "cert-manager certificate rotation in practice";
const COMMAND = "kubectl get certificate -n web";
const NUMBERS = "Rotating every 90 days, with renewal at 60 days, leaves 30 days to notice a failure.";
const BODY = [
  "cert-manager renews a certificate before it expires, so a cluster that runs it rarely serves an expired one. This guide shows when the renewal happens and how to check it.",
  "",
  "## Why rotate",
  "",
  `Short-lived certificates limit the damage of a leaked key. ${NUMBERS}`,
  "",
  "## How cert-manager renews",
  "",
  ...Array(4).fill("The controller compares the certificate's notAfter with renewBefore and issues a new CertificateRequest through the same issuer, so the Secret is replaced in place and pods that watch it reload the key."),
  "",
  "## Verify",
  "",
  "List the certificates and read their Ready condition:",
  "",
  "```bash verify=sandbox",
  COMMAND,
  "```",
  "",
  `The [Certificate resource](${DOC}) documents the fields, and [cert-manager and Let's Encrypt](/blog/cert-manager-lets-encrypt) covers the issuer.`,
].join("\n");

/** One Lab block as draft_topic_flow records it (lab_transcript on the draft document). */
const labBlock = (over: Record<string, unknown> = {}) => ({ block: 1, mode: "sandbox", command: COMMAND, outcome: "passed", exit_code: 0, stdout: "NAME   READY\nweb    True\n", stderr: "", seconds: 0.4, notes: [], ...over });

/** The research brief content_research_agent_flow saves (POST /editorial/research). */
const brief = (calendarId: string, over: Record<string, unknown> = {}) => ({
  calendarId,
  runId: "run-research-1",
  status: "complete",
  topic: TITLE,
  scope: "Renewal and verification; not issuer setup.",
  searchIntent: "informational",
  summary: "cert-manager renews certificates before they expire.",
  findings: [{ statement: "Renewal is automatic", sourceIds: ["s1"], confidence: 0.9 }],
  claims: [
    { id: "c1", claim: "cert-manager renews a certificate before it expires", evidence: "renewBefore sets when renewal starts", sourceIds: ["s1"], verified: true, support: "supported", confidence: 0.9 },
    { id: "c2", claim: NUMBERS, evidence: NUMBERS, sourceIds: ["s1"], verified: true, support: "supported", confidence: 0.9 },
  ],
  sources: [
    { id: "s1", url: DOC, title: "Certificate resource", publisher: "cert-manager", publishedAt: "2026-11-30", reliability: "high", kind: "official_docs" },
    { id: "s2", url: "/blog/cert-manager-lets-encrypt/", title: "cert-manager and Let's Encrypt", kind: "site", reliability: "high" },
  ],
  conflicts: [],
  gaps: [],
  outline: ["Why rotate", "How cert-manager renews", "Verify"],
  internalLinks: [{ path: "/blog/cert-manager-lets-encrypt", anchor: "cert-manager and Let's Encrypt" }],
  model: { agent: "editorial_intelligence.researcher", model_alias: "cms-primary" },
  ...over,
});

/** The document draft_topic_flow saves for the item's draft (POST /drafts/:id). */
const topicDoc = (researchId: string, over: Record<string, unknown> = {}) => ({
  flow: "draft_topic_flow",
  research_id: researchId,
  title: "How cert-manager renews certificates",
  seo_title: "cert-manager renew: how certificate renewal works",
  meta_description: "How cert-manager renew works: when certificates are renewed, what decides the moment, and how to verify a renewal in your cluster.",
  slug: "cert-manager-renew-certificates",
  focus_keyword: "cert-manager renew",
  secondary_keywords: ["certificate rotation"],
  excerpt: "When cert-manager renews a certificate, what decides the moment, and how to check that it worked.",
  body_mdx: BODY,
  og_title: "How cert-manager renews certificates",
  og_description: "When cert-manager renews a certificate and how to check that it worked in your own cluster.",
  schema_type: "BlogPosting",
  content_type: "analysis",
  category: "kubernetes",
  tags: ["cert-manager", "tls"],
  source_references: [{ title: "Certificate resource", url: DOC, publisher: "cert-manager" }],
  sources: [{ title: "Certificate resource", url: DOC, publisher: "cert-manager" }],
  lab_transcript: [labBlock()],
  ...over,
});

// --- Stage helpers: each calls the entry point the real flow or person calls -----------------------------------------

const item = async (id: string) =>
  rowsOf<{ pipeline_state: string; pipeline_note: string | null; status: string; post_id: string | null }>(await db.execute(sql`select pipeline_state, pipeline_note, status, post_id from seo_editorial_calendar where id = ${id}`))[0]!;
const postOf = async (id: string) =>
  rowsOf<{ status: string; published_at: string | null; slug: string; collection: string; title: string; description: string; seo_title: string | null; seo_description: string | null; version: number }>(
    await db.execute(sql`select status, published_at, slug, collection, title, description, seo_title, seo_description, version from post where id = ${id}`),
  )[0]!;
const draftOf = async (calendarId: string) => rowsOf<{ id: string; status: string }>(await db.execute(sql`select id, status from seo_drafts where calendar_id = ${calendarId} order by created_at desc limit 1`))[0]!;
const attemptsOf = async (calendarId: string) =>
  rowsOf<{ id: string; status: string; executor: string; error_type: string | null; verification: { state: string; attempts: number } | null }>(
    await db.execute(sql`select id, status, executor, error_type, verification from seo_publications where calendar_id = ${calendarId} order by attempt`),
  );
const setSettings = (over: Record<string, unknown>) => settingsLib.saveEditorialSettings({ ...settingsLib.DEFAULT_EDITORIAL_SETTINGS, ...over }, { id: "admin", label: "admin@example.com" });
const enableGate = () => qsettings.saveQualitySettings({ enabled: true, images: { minWidth: null, minHeight: null, maxBytes: null }, duplicateSimilarity: null }, "admin");

/** Discovery (find_content_topics_flow) and validation (validate_calendar_topic_flow): one valid topic. */
let discoveryRuns = 0;
async function discoverAndValidate(title = TITLE) {
  const n = ++discoveryRuns;
  const { createdIds } = await discovery.saveCandidates({ runId: `disc-${n}`, candidates: [{ title, summary: "How cert-manager renews certificates", keywords: ["cert-manager"], sources: [{ kind: "news" as const, ref: title, url: "https://example.org/a" }], signals: { news_source_count: 2 } }] });
  const candidateId = createdIds[0]!;
  await flows.validationClaimCallback({ runId: `val-${n}`, limit: 10, candidateIds: [candidateId] }, NOW);
  await flows.validationResultCallback({ runId: `val-${n}`, results: [{ candidateId, outcome: "valid", improvedTitle: `${title}: renewal and verification`, improvedDescription: "When renewal happens and how to check it.", angle: "How renewal works", audience: "Platform engineers", keywords: ["cert-manager"], score: 0.8, scores: { audience_relevance: 0.9 }, explanation: "Worth an article.", evidence: [{ url: DOC, title: "Certificate resource", note: "" }], model: { execution_id: "e1", model_alias: "cms-primary" } }] }, NOW);
  return candidateId;
}

/** Scheduling (schedule_topic_flow's commit): the topic becomes a calendar item and drafting starts. */
async function scheduleTopic(candidateId: string) {
  const r = await flows.scheduleCommitCallback({ runId: `sched-${candidateId}`, method: "weights-v1", ranked: [{ candidateId, score: 0.9, factors: {}, contributions: {}, penalties: [], explanation: "Rank 1" }], selected: [candidateId] }, NOW);
  return { calendarId: r.scheduled[0]!.calendarId, drafting: r.drafting };
}

/** Finish an image job the way image_generation_flow does: a kept media row, its generation row, the job completed. */
async function finishImage(jobId: string, alt: string) {
  const [m] = await db.insert(schema.media).values({ filename: `${crypto.randomUUID()}.png`, contentType: "image/png", storageKey: `test/${crypto.randomUUID()}.png`, storageBackend: "r2", sizeBytes: 812_000, width: 1536, height: 1024, alt, title: "Renewal", caption: "How renewal works", description: "A drawn renewal timeline", aiGenerated: true }).returning();
  await db.execute(sql`insert into image_generation (user_id, model, aspect_ratio, image_size, prompt_sha256, prompt_chars, status, media_id, job_id, attempt, variant, prompt) values ('admin', 'gemini', '3:2', '1K', 'x', 100, 'kept', ${m!.id}, ${jobId}, 1, 0, 'a renewal timeline')`);
  await db.execute(sql`update media_generation_job set status = 'completed', completed_at = now() where id = ${jobId}`);
}

/** Images (add_images_to_draft_flow): plan the cover, finish its job, settle it into the post. */
async function addImages(calendarId: string, draftId: string) {
  await images.saveImagesSettings({ articleImages: null, infographics: null }, "admin");
  const planned = await draftImages.planDraftImages(calendarId, { draftId, runId: "run-images-1" });
  for (const i of planned.images) if (i.jobId) await finishImage(i.jobId, "A certificate timeline with the renewal point marked before expiry");
  return draftImages.settleDraftImages(calendarId, { draftId });
}

const runOf = (flow: string, qualityRunId: string) => kicked.find((k) => k.flow === flow && k.inputs.quality_run_id === qualityRunId)!.runId;
const PASS_AUDIT = { key: "featured", verdict: "pass", score: 0.9, issues: [], altTextOk: true, suggestedAlt: "", missing: [] };
const APPROVE_REVIEW = { verdict: "approve", score: 0.9, issues: [], unsupportedClaims: [], summary: "Accurate and well sourced." };

/** Quality (visual_auditor_flow and editorial_quality_flow report their results). */
async function reportQuality(calendarId: string, review: Record<string, unknown> = {}) {
  const run = (await qstore.latestRun(db, { calendarId }))!;
  await qcb.qualityVisualResult(run.id, { flowRunId: runOf("visual_auditor_flow", run.id), model: "vision-model", audits: [PASS_AUDIT] });
  return qcb.qualityEditorialResult(run.id, { flowRunId: runOf("editorial_quality_flow", run.id), model: "primary-model", ...APPROVE_REVIEW, ...review });
}
const failedChecks = async (calendarId: string) =>
  (await qstore.runChecks(db, (await qstore.latestRun(db, { calendarId }))!.id)).filter((c) => c.status === "failed").map((c) => c.checkId);

/** A person's Approve on the quality review: the quality approval and, for an admin, the publication approval (the route does both). */
async function approve(calendarId: string) {
  await approveQuality(calendarId, ADMIN, { note: "Read it." });
  await publication.approvalFromQualityReview(calendarId, ADMIN, "Read it.");
}

/** Discovery to Images: a written draft with its cover, whatever the Lab transcript and research say. */
async function writtenItem(opts: { title?: string; research?: Record<string, unknown>; doc?: Record<string, unknown>; body?: string } = {}) {
  const candidateId = await discoverAndValidate(opts.title);
  const { calendarId } = await scheduleTopic(candidateId);
  const draft = await draftOf(calendarId);
  const { researchId } = await briefs.saveResearch(brief(calendarId, opts.research));
  const document = topicDoc(researchId, { ...(opts.body ? { body_mdx: opts.body } : {}), ...opts.doc });
  // draft_topic_flow validates its document first (POST /articles/:id/validate) and saves the flags it gets back.
  const { flags } = await callbacks.validate((await item(calendarId)).post_id!, { draftId: draft.id, kind: "new_article", document });
  await callbacks.saveDraft(draft.id, { kind: "new_article", document, changes: [], flags, threadId: draft.id, researchId });
  await addImages(calendarId, draft.id);
  const { post_id } = await item(calendarId);
  return { candidateId, calendarId, postId: post_id!, draftId: draft.id, researchId };
}

const goodPage = (title: string, url: string, description: string) =>
  `<html><head><title>${title} | Jithendar</title><link rel="canonical" href="${url}"><meta name="description" content="${description}"><meta property="og:title" content="${title}"><script type="application/ld+json">[{"@context":"https://schema.org","@type":"TechArticle","headline":"x"}]</script></head><body><article></article></body></html>`;

// --- The whole workflow ----------------------------------------------------------------------------------------------

describe("the editorial workflow, end to end (KAN-167)", () => {
  it("Discovery → Validation → Content decision → Scheduling → Research → Writing → Images → Lab → Quality → Approval → Publishing → Live verification → Maintenance", async () => {
    await enableGate();
    await setSettings({ policy: "auto", times: ["09:00", "18:00"] });

    // Discovery and validation.
    const candidateId = await discoverAndValidate();
    const [topic] = rowsOf<{ validation_status: string }>(await db.execute(sql`select validation_status from seo_topic_candidates where id = ${candidateId}`));
    expect(topic!.validation_status).toBe("valid");

    // Content decision: stored with the validation, with its reason.
    expect(await decisions.loadDecision({ topicId: candidateId })).toMatchObject({ subject: "topic", decision: expect.any(String), reason: expect.any(String) });

    // Scheduling: a calendar item with its draft post (never published), and research starts.
    const { calendarId, drafting } = await scheduleTopic(candidateId);
    expect(drafting).toEqual([{ calendarId, started: true }]);
    expect(kicked.map((k) => k.flow)).toEqual(["content_research_agent_flow"]);
    expect(await item(calendarId)).toMatchObject({ pipeline_state: "article_research" });
    const postId = (await item(calendarId)).post_id!;
    expect((await postOf(postId)).status).toBe("draft");

    // Research, then writing: the draft lands in the post.
    const draft = await draftOf(calendarId);
    const { researchId } = await briefs.saveResearch(brief(calendarId));
    await callbacks.saveDraft(draft.id, { kind: "new_article", document: topicDoc(researchId), changes: [], threadId: draft.id, researchId });
    expect(await item(calendarId)).toMatchObject({ pipeline_state: "article_drafted" });
    expect((await postOf(postId)).title).toBe("How cert-manager renews certificates");

    // Images.
    expect(await addImages(calendarId, draft.id)).toMatchObject({ pending: 0, failed: 0 });
    await pipeline.editorialTick(at(1));

    // Lab and Quality: the gate starts both checks and they pass; the Lab transcript shows the command passed.
    expect(kicked.map((k) => k.flow)).toEqual(expect.arrayContaining(["visual_auditor_flow", "editorial_quality_flow"]));
    expect(await reportQuality(calendarId)).toMatchObject({ status: "complete", readiness: "ready_for_review" });
    const checks = await qstore.runChecks(db, (await qstore.latestRun(db, { calendarId }))!.id);
    expect(checks.find((c) => c.checkId === "execution_evidence")!.status).toBe("passed");
    expect(checks.find((c) => c.checkId === "claim_evidence")!.status).toBe("passed");
    await pipeline.editorialTick(at(2));
    expect((await item(calendarId)).pipeline_state).toBe("ready_for_review");
    expect((await postOf(postId)).status).toBe("draft");

    // Approval: a person approves the checked version (as the quality review's Approve does: both approvals).
    await approve(calendarId);
    expect((await item(calendarId)).pipeline_state).toBe("content_validated");

    // Publishing: the policy schedules it at its planned time, and the publish tick publishes it when it is due.
    await pipeline.editorialTick(at(3));
    expect(await item(calendarId)).toMatchObject({ pipeline_state: "scheduled" });
    const scheduled = await postOf(postId);
    expect(scheduled.status).toBe("scheduled");
    const due = new Date(new Date(scheduled.published_at!).getTime() + 60_000);
    // Scheduling set the publication time; that is not content, so the checked and approved version is still current.
    expect(await eligibility.publicationEligibility(calendarId, { mode: "publish", now: due, db })).toMatchObject({ eligible: true });
    expect(await posts.publishDuePosts(due)).toHaveLength(1);
    expect(await item(calendarId)).toMatchObject({ pipeline_state: "published", status: "published" });
    const live = await postOf(postId);
    expect(live.status).toBe("published");

    // Live verification: the publication sweep reads the live page and records that it passed.
    const url = `https://jithendar.com/${live.collection}/${live.slug}`;
    livePage = (path) => (path === `/${live.collection}/${live.slug}` ? { status: 200, body: goodPage(live.seo_title ?? live.title, url, live.seo_description ?? live.description) } : { status: 404, body: "" });
    await publication.publicationSweep(new Date(due.getTime() + publication.VERIFY_DELAYS_MS[0] + 1_000));
    expect((await attemptsOf(calendarId))[0]).toMatchObject({ status: "published", verification: { state: "passed" } });

    // Maintenance: the daily scan inventories the published article and its Lab-verified command.
    const scan = await maintenance.runContentMaintenance({ db, now: new Date(due.getTime() + 86_400_000), lookup: async () => ({ latest: null }) });
    expect(scan.failed).toBe(0);
    const view = await maintenance.maintenanceForPost(postId, db);
    expect(view).not.toBeNull();
    expect(maintenance.MAINTENANCE_STATUSES).toContain(view!.status);
  });
});

// --- Failure scenarios (the review's list) ----------------------------------------------------------------------------

/**
 * Every automatic path, over two days: the pipeline (which schedules under the auto policy), the publish tick, queued
 * publish requests and the publication sweep (verification and recovery). Nothing a person does.
 */
async function runAutomation(fromMinute = 4) {
  for (const m of [fromMinute, fromMinute + 60, 6 * 60, 24 * 60, 48 * 60]) {
    await pipeline.editorialTick(at(m));
    await posts.publishDuePosts(at(m));
    await publication.publishRequestsTick(at(m));
    await publication.publicationSweep(at(m));
  }
}

/** The automation ran and did not publish: the post is not live and no attempt published it. */
async function expectNotPublished(calendarId: string, postId: string) {
  await runAutomation();
  expect((await postOf(postId)).status).not.toBe("published");
  expect((await attemptsOf(calendarId)).filter((a) => a.status === "published")).toEqual([]);
  expect((await item(calendarId)).pipeline_state).not.toBe("published");
}

/** The most permissive automation the settings allow: the policy schedules by itself and no approval is required. */
const permissive = () => setSettings({ policy: "auto", requireApproval: false, times: ["09:00", "18:00"] });

/** The pipeline starts the check run; the agent's two checks report; the pipeline reads the result. */
async function checkQuality(calendarId: string, review: Record<string, unknown> = {}) {
  await pipeline.editorialTick(at(1));
  const result = await reportQuality(calendarId, review);
  await pipeline.editorialTick(at(2));
  return result;
}

describe("failure scenarios: nothing that failed is published automatically (KAN-167)", () => {
  beforeEach(async () => {
    await enableGate();
    await permissive();
  });

  it("missing research evidence: research that found too few sources stops the draft at research_failed", async () => {
    // The research flow gives up: the item stops at research_failed and has no article to publish.
    const candidateId = await discoverAndValidate();
    const { calendarId } = await scheduleTopic(candidateId);
    const draft = await draftOf(calendarId);
    await callbacks.setDraftStatus(draft.id, { status: "generation_failed", reason: "Research insufficient: one source found, two independent ones are needed." });
    expect(await item(calendarId)).toMatchObject({ pipeline_state: "research_failed" });
    await expectNotPublished(calendarId, (await item(calendarId)).post_id!);
  });

  it("missing research evidence: a draft written from a brief that found too few sources fails the critical research check", async () => {
    const second = await writtenItem({ research: { status: "insufficient", claims: [], sources: [] } });
    await checkQuality(second.calendarId);
    expect(await failedChecks(second.calendarId)).toContain("research_sources");
    expect((await item(second.calendarId)).pipeline_state).toBe("validation_failed");
    await expectNotPublished(second.calendarId, second.postId);
  });

  it("contradictory sources: evidence that says the opposite of a claim fails claim evidence", async () => {
    const opposite = "Rotating every 90 days, with renewal at 60 days, does not leave 30 days to notice a failure.";
    const w = await writtenItem({ research: { claims: [{ id: "c2", claim: NUMBERS, evidence: opposite, sourceIds: ["s1"], verified: true, support: "supported", confidence: 0.9 }], conflicts: [{ topic: "Renewal window", positions: [{ claim: NUMBERS, sourceIds: ["s2"] }, { claim: opposite, sourceIds: ["s1"] }], note: "The sources disagree." }] } });
    await checkQuality(w.calendarId);
    expect(await failedChecks(w.calendarId)).toContain("claim_evidence");
    expect((await item(w.calendarId)).pipeline_state).toBe("validation_failed");
    await expectNotPublished(w.calendarId, w.postId);
  });

  it("fabricated personal experience: a first-hand claim with no Lab run or author note behind it fails claim evidence", async () => {
    const body = BODY.replace("## How cert-manager renews", "I ran cert-manager on 40 production clusters for three years and never saw a renewal fail.\n\n## How cert-manager renews");
    const w = await writtenItem({ body });
    await checkQuality(w.calendarId);
    expect(await failedChecks(w.calendarId)).toContain("claim_evidence");
    await expectNotPublished(w.calendarId, w.postId);
  });

  it("incorrect technical instructions: the reviewer's major technical issue and the crew's fact-check error hold the article", async () => {
    const w = await writtenItem({ doc: { fact_check_flags: [{ claim: "kubectl get certificate -n web --renew forces a renewal", reason: "No such flag: renewal is forced with cmctl renew.", severity: "error" }] } });
    await checkQuality(w.calendarId, { verdict: "revise", issues: [{ severity: "major", category: "technical accuracy", location: "Verify", problem: "The command shown does not force a renewal.", suggestion: "Use cmctl renew." }] });
    const failed = await failedChecks(w.calendarId);
    expect(failed).toEqual(expect.arrayContaining(["technical_accuracy", "factual_evidence"]));
    expect((await item(w.calendarId)).pipeline_state).toBe("validation_failed");
    await expectNotPublished(w.calendarId, w.postId);
  });

  it("failed Lab execution: a command that failed in the Lab fails execution evidence", async () => {
    const w = await writtenItem({
      doc: {
        lab_transcript: [labBlock({ outcome: "failed", exit_code: 1, stdout: "", stderr: 'error: the server doesn\'t have a resource type "certificate"' })],
        fact_check_flags: [{ claim: COMMAND, reason: "Ephemeral lab (sandbox) failed with exit 1", severity: "error" }],
      },
    });
    await checkQuality(w.calendarId);
    expect(await failedChecks(w.calendarId)).toContain("execution_evidence");
    expect((await item(w.calendarId)).pipeline_state).toBe("validation_failed");
    await expectNotPublished(w.calendarId, w.postId);
  });

  it("interrupted writing, then workflow resumption: the stalled draft fails, nothing publishes, and Resume carries on from the research", async () => {
    const candidateId = await discoverAndValidate();
    const { calendarId } = await scheduleTopic(candidateId);
    const draft = await draftOf(calendarId);
    const { researchId } = await briefs.saveResearch(brief(calendarId, { checkpoint: { inputsHash: "a".repeat(64) } }));
    // The agent stopped while writing: its run record ended without a draft, and the sweep releases the draft.
    await db.execute(sql`update seo_flow_runs set status = 'lost' where inputs ->> 'calendar_id' = ${calendarId}`);
    const { failDraftsWithoutRun } = await import("@/lib/seo-intel/stuck-drafts");
    expect(await failDraftsWithoutRun(db, { olderThanSeconds: 0, draftId: draft.id })).toHaveLength(1);
    expect(await item(calendarId)).toMatchObject({ pipeline_state: "generation_failed" });
    const postId = (await item(calendarId)).post_id!;
    expect((await eligibility.publicationEligibility(calendarId, { mode: "publish", now: at(5), db })).reasons.map((r) => r.code)).toContain("article_incomplete");
    await expectNotPublished(calendarId, postId);

    // Resume: the same draft is written again from the stored research (no new research run), and the workflow goes on.
    const { resumeCalendarDraft } = await import("@/lib/seo-agent/orchestrate");
    kicked = [];
    expect(await resumeCalendarDraft(calendarId, ADMIN)).toMatchObject({ resumed: true });
    expect(kicked).toHaveLength(1);
    expect(kicked[0]!.inputs).toMatchObject({ calendar_id: calendarId });
    await callbacks.saveDraft(draft.id, { kind: "new_article", document: topicDoc(researchId), changes: [], threadId: draft.id, researchId });
    expect(await item(calendarId)).toMatchObject({ pipeline_state: "article_drafted" });
    expect((await postOf(postId)).status).toBe("draft");
  });

  it("duplicate callbacks: a repeated schedule commit, draft save or check result changes nothing twice", async () => {
    const candidateId = await discoverAndValidate();
    const first = await scheduleTopic(candidateId);
    // The same commit delivered again (the agent retried after a timeout): no second item, no second drafting run.
    const again = await flows.scheduleCommitCallback({ runId: `sched-${candidateId}`, method: "weights-v1", ranked: [{ candidateId, score: 0.9, factors: {}, contributions: {}, penalties: [], explanation: "Rank 1" }], selected: [candidateId] }, NOW);
    expect(again.scheduled.filter((s) => s.calendarId !== first.calendarId)).toEqual([]);
    expect(rowsOf(await db.execute(sql`select id from seo_editorial_calendar where status <> 'dropped'`))).toHaveLength(1);
    expect(kicked.filter((k) => k.flow === "content_research_agent_flow")).toHaveLength(1);

    const draft = await draftOf(first.calendarId);
    const { researchId } = await briefs.saveResearch(brief(first.calendarId));
    const save = () => callbacks.saveDraft(draft.id, { kind: "new_article", document: topicDoc(researchId), changes: [], threadId: draft.id, researchId });
    await save();
    const postId = (await item(first.calendarId)).post_id!;
    const version = (await postOf(postId)).version;
    // The draft was applied to the post (superseded by it): a second delivery is refused and writes nothing.
    await expect(save()).rejects.toMatchObject({ status: 409 });
    expect((await postOf(postId)).version).toBe(version);

    await addImages(first.calendarId, draft.id);
    await checkQuality(first.calendarId);
    const run = (await qstore.latestRun(db, { calendarId: first.calendarId }))!;
    await expect(qcb.qualityEditorialResult(run.id, { flowRunId: runOf("editorial_quality_flow", run.id), model: "primary-model", ...APPROVE_REVIEW })).rejects.toMatchObject({ status: 409 });
    expect((await qstore.runChecks(db, run.id)).filter((c) => c.checkId === "technical_accuracy")).toHaveLength(1);
  });

  it("budget exhaustion: a check the budget stopped is unverified, and unverified blocks publication", async () => {
    const w = await writtenItem();
    await pipeline.editorialTick(at(1));
    // The editorial review's run stopped on its budget before it reported; the visual audit did report.
    const run = (await qstore.latestRun(db, { calendarId: w.calendarId }))!;
    await qcb.qualityVisualResult(run.id, { flowRunId: runOf("visual_auditor_flow", run.id), model: "vision-model", audits: [PASS_AUDIT] });
    runStatus = "paused_budget";
    await pipeline.editorialTick(at(2));
    const checks = await qstore.runChecks(db, run.id);
    expect(checks.find((c) => c.checkId === "technical_accuracy")!.status).toBe("unverified");
    expect((await item(w.calendarId)).pipeline_state).toBe("validation_failed");
    await expectNotPublished(w.calendarId, w.postId);

    // The drafting run itself paused on the budget: the item stops at generation_failed with the reason.
    const candidateId = await discoverAndValidate("cert-manager renewal alerts that reach a person");
    const { calendarId } = await scheduleTopic(candidateId);
    await callbacks.setDraftStatus((await draftOf(calendarId)).id, { status: "generation_failed", reason: "Paused: the monthly AI budget is used up." });
    expect(await item(calendarId)).toMatchObject({ pipeline_state: "generation_failed" });
    await expectNotPublished(calendarId, (await item(calendarId)).post_id!);
  });

  it("stale approval: an edit after the approval withdraws it, and the scheduled post does not publish", async () => {
    await setSettings({ policy: "auto", requireApproval: true, times: ["09:00", "18:00"] });
    const w = await writtenItem();
    await checkQuality(w.calendarId);
    await approve(w.calendarId);
    await pipeline.editorialTick(at(3));
    expect((await postOf(w.postId)).status).toBe("scheduled");
    // A person edits the text after approving it.
    const before = await postOf(w.postId);
    await posts.updatePost(ADMIN, w.postId, { body: `${BODY}\n\nOne more paragraph added after the approval.` }, { baseVersion: before.version });
    const reasons = (await eligibility.publicationEligibility(w.calendarId, { mode: "publish", now: at(60 * 24), db })).reasons.map((r) => r.code);
    expect(reasons).toEqual(expect.arrayContaining(["approval_stale"]));
    await expectNotPublished(w.calendarId, w.postId);
  });

  it("failed publishing: a publish that keeps failing backs off and stops at publish_failed; the post stays unpublished", async () => {
    await setSettings({ policy: "auto", requireApproval: true, times: ["09:00", "18:00"] });
    const w = await writtenItem();
    await checkQuality(w.calendarId);
    await approve(w.calendarId);
    await pipeline.editorialTick(at(3));
    const due = new Date(new Date((await postOf(w.postId)).published_at!).getTime() + 60_000);
    await db.execute(sql.raw(`create or replace function fail_publish() returns trigger language plpgsql as $$ begin if new.status = 'published' then raise exception 'storage unavailable'; end if; return new; end $$`));
    await db.execute(sql.raw(`create trigger fail_publish before update on post for each row execute function fail_publish()`));
    let t = due;
    for (let n = 1; n <= pipeline.MAX_PUBLISH_ATTEMPTS; n++) {
      expect(await posts.publishDuePosts(t)).toEqual([]);
      t = new Date(t.getTime() + pipeline.publishBackoffMs(n) + 1_000);
    }
    expect(await item(w.calendarId)).toMatchObject({ pipeline_state: "publish_failed" });
    expect((await postOf(w.postId)).status).not.toBe("published");
    expect((await attemptsOf(w.calendarId)).map((a) => a.status)).toEqual(Array(pipeline.MAX_PUBLISH_ATTEMPTS).fill("failed"));

    // Workflow resumption after the cause is fixed: a person's Retry, then the next tick publishes the approved version.
    await db.execute(sql.raw(`drop trigger fail_publish on post`));
    await publication.retryPublication(w.calendarId, ADMIN, { now: t });
    expect(await posts.publishDuePosts(new Date(t.getTime() + pipeline.MIN_LEAD_MS + 10_000))).toEqual([w.postId]);
    expect((await attemptsOf(w.calendarId)).at(-1)).toMatchObject({ status: "published" });
  });
});

// --- The key assertion ------------------------------------------------------------------------------------------------

/**
 * A stored check run whose critical check failed. The row is the one the check run already wrote for the post as it is
 * now; only its status changes, as when the check finds a problem (the scenarios above produce four of the seven from
 * real input; this covers all seven the same way, so none depends on how a fixture happens to trip it).
 */
async function failCritical(calendarId: string, checkId: string) {
  const run = (await qstore.latestRun(db, { calendarId }))!;
  const changed = rowsOf(await db.execute(sql`update seo_quality_checks set status = 'failed', explanation = ${`${checkId} failed in this test.`} where run_id = ${run.id} and check_id = ${checkId} returning check_id`));
  expect(changed).toHaveLength(1);
}

describe("no failed critical quality check can lead to automatic publication (KAN-167)", async () => {
  const { CRITICAL_CHECKS } = await import("@/lib/editorial/quality/checks");
  const cases = [...CRITICAL_CHECKS].flatMap((checkId) => [true, false].flatMap((gate) => (["before scheduling", "after scheduling"] as const).map((when) => ({ checkId, gate, when }))));

  it("covers every critical check (seven since KAN-171 added source copying)", () => {
    // A new critical check fails this test until it is listed here, so the cases below always cover all of them.
    expect([...CRITICAL_CHECKS].sort()).toEqual(["citation_validity", "claim_evidence", "execution_evidence", "factual_evidence", "research_sources", "software_versions", "source_copying"]);
    expect(cases).toHaveLength(28);
  });

  it.each(cases)("$checkId failed, quality gate $gate, found $when: the auto policy, the publish tick, queued requests and the sweep never publish it", async ({ checkId, gate, when }) => {
    // The most permissive automation: the auto policy, no approval required, and a person's approval given anyway.
    await enableGate();
    await permissive();
    const w = await writtenItem();
    await checkQuality(w.calendarId);
    await approve(w.calendarId);
    // The owner may switch the gate off: the rules' critical blockers still hold (D-355).
    if (!gate) await qsettings.saveQualitySettings({ enabled: false, images: { minWidth: null, minHeight: null, maxBytes: null }, duplicateSimilarity: null }, "admin");
    if (when === "after scheduling") {
      await pipeline.editorialTick(at(3));
      expect((await postOf(w.postId)).status).toBe("scheduled");
    }
    await failCritical(w.calendarId, checkId);
    for (const mode of ["schedule", "publish"] as const) {
      const e = await eligibility.publicationEligibility(w.calendarId, { mode, now: at(60 * 24), db });
      expect(e.eligible).toBe(false);
      expect(e.reasons).toEqual(expect.arrayContaining([expect.objectContaining({ code: "quality_failed", kind: "hold" })]));
    }
    await expectNotPublished(w.calendarId, w.postId);
  });

  it("a person's Publish queued while the checks ran is not carried out once a critical check fails", async () => {
    await enableGate();
    await permissive();
    const w = await writtenItem();
    await pipeline.editorialTick(at(1));
    // The checks are still running: Publish is queued until they pass.
    const { queued } = await publication.publishNow(w.calendarId, ADMIN, { now: at(1) });
    expect(queued).not.toBeNull();
    await failCritical(w.calendarId, "claim_evidence");
    await reportQuality(w.calendarId);
    await expectNotPublished(w.calendarId, w.postId);
  });
});

describe("the same automation does publish when nothing failed (controls for the tests above)", () => {
  it.each([true, false])("quality gate %s: approved, scheduled by the auto policy, published by the publish tick", async (gate) => {
    await enableGate();
    await permissive();
    const w = await writtenItem();
    await checkQuality(w.calendarId);
    await approve(w.calendarId);
    if (!gate) await qsettings.saveQualitySettings({ enabled: false, images: { minWidth: null, minHeight: null, maxBytes: null }, duplicateSimilarity: null }, "admin");
    await pipeline.editorialTick(at(3));
    expect((await postOf(w.postId)).status).toBe("scheduled");
    await runAutomation();
    expect((await postOf(w.postId)).status).toBe("published");
    expect((await attemptsOf(w.calendarId)).filter((a) => a.status === "published")).toHaveLength(1);
  });

  it("a person's Publish queued while the checks ran is carried out when they pass", async () => {
    await enableGate();
    await permissive();
    const w = await writtenItem();
    await pipeline.editorialTick(at(1));
    expect((await publication.publishNow(w.calendarId, ADMIN, { now: at(1) })).queued).not.toBeNull();
    await reportQuality(w.calendarId);
    await runAutomation();
    expect((await postOf(w.postId)).status).toBe("published");
  });
});

describe("the quality content hash leaves the publication time out (KAN-167, found by the workflow test above)", () => {
  /** The hash as it was computed before: the same subject with the publication time in it. */
  const before = async (post: import("@/lib/editorial/quality/checks").PostFacts, imgs: import("@/lib/editorial/quality/checks").ImageFact[]) => {
    const { createHash } = await import("node:crypto");
    const subject = {
      v: 1,
      post: { ...post, version: undefined, updatedAt: undefined, status: undefined, url: undefined },
      images: imgs.map((i) => ({ k: i.key, s: i.src, a: i.alt, c: i.caption, cr: i.credit, w: i.width, h: i.height, b: i.bytes, m: i.mediaId, d: i.description })),
    };
    return createHash("sha256").update(JSON.stringify(subject)).digest("hex");
  };

  it("hashes a post with no publication time exactly as before, ignores the time, and still accepts a run stored with it", async () => {
    const facts = await import("@/lib/editorial/quality/facts");
    const w = await writtenItem();
    const draftPost = (await facts.loadPost(db, w.postId))!;
    const imgs = await facts.loadImages(db, draftPost);
    expect(draftPost.publishedAt).toBeNull();
    expect(facts.contentHash(draftPost, imgs)).toBe(await before(draftPost, imgs));
    expect(facts.contentHashes(draftPost, imgs)).toEqual([facts.contentHash(draftPost, imgs)]);

    await db.execute(sql`update post set published_at = '2027-06-15T12:30:00Z' where id = ${w.postId}`);
    const scheduledPost = (await facts.loadPost(db, w.postId))!;
    expect(facts.contentHash(scheduledPost, imgs)).toBe(facts.contentHash(draftPost, imgs));
    // A run stored before this change, while the post had this publication time, is still about the post as it is.
    const stored = await before(scheduledPost, imgs);
    expect(facts.isCurrentHash(facts.contentHashes(scheduledPost, imgs), stored)).toBe(true);
    // Any change to the content still makes both stale.
    const edited = { ...scheduledPost, body: `${scheduledPost.body}\n\nMore.` };
    expect(facts.isCurrentHash(facts.contentHashes(edited, imgs), stored)).toBe(false);
    expect(facts.isCurrentHash(facts.contentHashes(edited, imgs), facts.contentHash(scheduledPost, imgs))).toBe(false);
  });
});
