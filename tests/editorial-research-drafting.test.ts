/**
 * D-179 research-first drafting, the web app's side: research briefs (persistence, source attribution), the draft
 * written from one (handoff into the post), the drafting switch, and the images of such a draft (plan, metadata,
 * placement, failures, the pipeline, retry, rollback).
 *
 * Mocked vs live:
 * - REAL: PGlite Postgres with every migration (0076 included), the research, handoff, draft-images, pipeline and
 *   orchestrate code, image job creation (media_generation_job rows) and the post updates.
 * - MOCKED: the SEO agent (fetch stub: kickoffs are recorded, nothing runs), LiteLLM's model list (fetch stub), R2
 *   (fakeR2) and the infographic renderer (stores a media row). Finished image jobs are simulated by writing the rows
 *   image_generation_flow would write (media, image_generation, job completed).
 * - NOT COVERED HERE: the agent's flows (seo-agent/tests/test_research_drafting.py), real image models, a real cluster.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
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

const briefs = await import("@/lib/editorial/research-briefs");
const research = await import("@/lib/editorial/research");
const draftImages = await import("@/lib/editorial/draft-images");
const images = await import("@/lib/editorial/images");
const pipeline = await import("@/lib/editorial/pipeline");
const handoff = await import("@/lib/seo-intel/handoff");
const callbacks = await import("@/lib/seo-agent/callbacks");
const orchestrate = await import("@/lib/seo-agent/orchestrate");
const cal = await import("@/lib/seo-intel/calendar");
const editorialSettings = await import("@/lib/editorial/settings");
const { IMAGES_HELD_NOTE } = await import("@/lib/editorial/policy");

const ADMIN = { id: "admin", role: "admin" as const, label: "admin@example.com" };
const DOC = "https://cert-manager.io/docs/usage/certificate/";
const NOW = new Date("2027-06-15T04:30:00Z");
let db: Db;
let kickoffs: { path: string; body: Record<string, unknown> }[] = [];
const env = { ...process.env };
const realFetch = globalThis.fetch;

beforeEach(async () => {
  db = await freshDb();
  kickoffs = [];
  process.env.SEO_ORCHESTRATOR = "crewai";
  process.env.SEO_AGENT_URL = "http://agent.test";
  process.env.SEO_AGENT_TOKEN = "test-token";
  process.env.LITELLM_BASE_URL = "http://litellm.test:4000/v1";
  process.env.LITELLM_API_KEY = "sk-test-virtual-key-0123456789";
  delete process.env.SITE_URL;
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
  await db.insert(schema.post).values({ collection: "blog", slug: "cert-manager-lets-encrypt", title: "cert-manager and Let's Encrypt", description: "A fixture description that is comfortably longer than seventy characters for tests.", body: "## Section\n\nSome text.", category: "kubernetes", tags: ["kubernetes"], contentType: "tutorial", status: "published", publishedAt: new Date("2026-10-29T00:00:00Z"), authorId: "admin" });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const u = new URL(String(url));
    if (u.protocol !== "http:" && u.protocol !== "https:") return realFetch(url, init); // next/og's own wasm (data: URL)
    if (u.hostname === "litellm.test" && u.pathname.endsWith("/model/info")) {
      return Response.json({ data: [{ model_name: "moks-cms-image", model_info: { mode: "image_generation", supported_endpoints: ["/v1/images/generations"], media_controls: { sizes: ["1024x1024", "1536x1024"], max_n: 1 } }, litellm_params: { model: "gemini/gemini-3.1-flash-image" } }] });
    }
    if (u.hostname === "litellm.test") return Response.json({ data: [] });
    kickoffs.push({ path: u.pathname, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {} });
    return new Response(JSON.stringify({ run_id: crypto.randomUUID(), status: "queued", existing: false }), { status: 202, headers: { "Content-Type": "application/json" } });
  });
});
afterEach(() => {
  setDbForTests(undefined);
  process.env = { ...env };
  vi.unstubAllGlobals();
});

/** A calendar item with its outline post and an agent-owned new_article draft (what runEditorialCrew reserves). */
async function itemWithDraft(brief: Record<string, unknown> = {}) {
  const id = (await cal.createItemWithMeta({ title: "Rotating cert-manager certificates", category: "kubernetes" }, { source: "discovery", brief }))!;
  const { postId } = await cal.createDraftFromItem(id, ADMIN);
  const [p] = rowsOf<{ body: string; version: number }>(await db.execute(sql`select body, version from post where id = ${postId}`));
  const [d] = rowsOf<{ id: string }>(
    await db.execute(sql`
      insert into seo_drafts (article_id, collection, kind, trigger, status, base_version, calendar_id, base_snapshot)
      values (${postId}, 'blog', 'new_article', 'calendar', 'generating', ${p!.version}, ${id}, ${JSON.stringify({ body: p!.body })}::jsonb) returning id`),
  );
  await db.execute(sql`update seo_drafts set thread_id = id where id = ${d!.id}`);
  return { id, postId, draftId: d!.id };
}

const brief = (calendarId: string, over: Record<string, unknown> = {}) => ({
  calendarId,
  runId: "run-research-1",
  status: "complete",
  topic: "Rotating cert-manager certificates",
  scope: "Renewal and verification; not issuer setup.",
  searchIntent: "informational",
  summary: "cert-manager renews certificates before they expire.",
  findings: [{ statement: "Renewal is automatic", sourceIds: ["s1"], confidence: 0.9 }],
  claims: [
    { id: "c1", claim: "cert-manager renews at two thirds of the duration", evidence: "renewBefore defaults to a third", sourceIds: ["s1"], verified: true, support: "supported", confidence: 0.9 },
    { id: "c2", claim: "Rests only on an unpublished page", sourceIds: ["s3"], verified: true, support: "supported" },
    { id: "c3", claim: "Setup is covered on the site", sourceIds: ["s5", "s2"], verified: true, support: "supported" },
  ],
  sources: [
    { id: "s1", url: DOC, title: "Certificate resource", publisher: "cert-manager", publishedAt: "2026-11-30", reliability: "high", kind: "official_docs" },
    { id: "s2", url: "/blog/cert-manager-lets-encrypt/", title: "cert-manager and Let's Encrypt", kind: "site", reliability: "high" },
    { id: "s3", url: "/blog/not-published", title: "Draft" },
    { id: "s4", url: "javascript:alert(1)", title: "Bad" },
    { id: "s5", url: `${DOC}#renewal`, title: "Certificate resource, renewal" },
  ],
  conflicts: [{ topic: "Default window", positions: [{ claim: "a third", sourceIds: ["s1"] }, { claim: "30 days", sourceIds: ["s4"] }], note: "Docs win" }],
  gaps: ["How often clusters rotate"],
  outline: ["Why rotate", "How cert-manager renews", "Verify"],
  internalLinks: [{ path: "/blog/cert-manager-lets-encrypt", anchor: "cert-manager and Let's Encrypt" }, { path: "/blog/nope" }],
  model: { agent: "editorial_intelligence.researcher", model_alias: "cms-primary" },
  ...over,
});

// --- research briefs ---------------------------------------------------------------------------------------------------

describe("research briefs: source attribution (pure)", () => {
  it("keeps only real URLs and published site paths, merges one source listed twice and never verifies an unsourced claim", () => {
    const parsed = briefs.saveResearchSchema.parse(brief("00000000-0000-4000-8000-000000000001"));
    const { brief: b, sources, attribution } = briefs.attribute(parsed, new Set(["/blog/cert-manager-lets-encrypt"]), NOW);
    expect(sources.map((s) => [s.id, s.url, s.kind])).toEqual([
      ["s1", DOC, "official_docs"],
      ["s2", "/blog/cert-manager-lets-encrypt", "site"],
    ]);
    expect(sources[0]).toMatchObject({ publishedAt: "2026-11-30T00:00:00.000Z", accessedAt: NOW.toISOString(), reliability: "high" });
    expect(attribution.dropped.sources.map((d) => d.why)).toEqual(["no published article on this site has that path", "not an http(s) URL or a site path"]);
    expect(b.claims.map((c) => [c.id, c.sourceIds, c.verified])).toEqual([
      ["c1", ["s1"], true],
      ["c2", [], false],
      ["c3", ["s1", "s2"], true], // the #renewal copy of s1 is s1
    ]);
    expect(attribution.unverified).toEqual(["Rests only on an unpublished page"]);
    expect(b.internalLinks.map((l) => l.path)).toEqual(["/blog/cert-manager-lets-encrypt"]);
    expect(b.conflicts[0]!.positions.map((p) => p.sourceIds)).toEqual([["s1"], []]);
    expect(briefs.independentSources(b.claims, sources)).toBe(2); // cert-manager.io and this site
    expect(briefs.requiredSources({ minSources: null, minSourcesNews: null }, false)).toBe(0);
    expect(briefs.requiredSources({ minSources: 2, minSourcesNews: null }, true)).toBe(2);
    expect(briefs.requiredSources({ minSources: null, minSourcesNews: null }, true)).toBe(1);
  });
});

describe("research briefs: evidence (Phase 07, D-347)", () => {
  const assessed = (over: Record<string, unknown> = {}) =>
    brief("00000000-0000-4000-8000-000000000001", {
      claims: [
        { id: "c1", claim: "cert-manager renews at two thirds of the duration", evidence: "renewBefore defaults to a third", sourceIds: ["s1"], citedSourceIds: ["s1", "s5"], verified: true, support: "supported", evidenceIds: ["e1"] },
        { id: "c2", claim: "A URL alone", sourceIds: ["s1"], citedSourceIds: ["s1"], verified: true, support: "not_retrieved" },
        { id: "c3", claim: "The page says otherwise", sourceIds: ["s2"], verified: true, support: "unsupported" },
        { id: "c4", claim: "Older caller, no assessment", sourceIds: ["s1"], verified: true },
      ],
      sources: [
        { id: "s1", url: DOC, title: "Certificate resource", kind: "official_docs", tier: "official_docs", tierRank: 0, version: "1.16", retrieved: true, stale: false },
        { id: "s2", url: "/blog/cert-manager-lets-encrypt/", title: "cert-manager and Let's Encrypt", kind: "site", tier: "site_article", retrieved: true },
        { id: "s5", url: `${DOC}#renewal`, title: "Certificate resource, renewal" },
      ],
      details: { version: 1, researchQuestions: ["When does cert-manager renew?"], evidence: [{ id: "e1", claimId: "c1", sourceId: "s1", url: DOC, status: "supported", excerpt: "renewBefore defaults to a third" }] },
      ...over,
    });

  it("verifies only a claim the retrieved text supports, keeps what each claim cited, and keeps source tiers (pure)", () => {
    const { brief: b, sources, attribution } = briefs.attribute(briefs.saveResearchSchema.parse(assessed()), new Set(["/blog/cert-manager-lets-encrypt"]), NOW);
    expect(b.claims.map((c) => [c.id, c.verified, c.support ?? null])).toEqual([
      ["c1", true, "supported"],
      ["c2", false, "not_retrieved"], // a known URL alone is not evidence
      ["c3", false, "unsupported"],
      ["c4", false, null], // KAN-172: no support record, not verified (fail closed), whatever the caller says
    ]);
    expect(b.claims[0]!.citedSourceIds).toEqual(["s1"]); // the #renewal copy is s1
    expect(attribution.unverified).toEqual(["A URL alone", "The page says otherwise", "Older caller, no assessment"]);
    expect(sources[0]).toMatchObject({ tier: "official_docs", tierRank: 0, version: "1.16", retrieved: true, stale: false });
    expect(sources[1]).toMatchObject({ tier: "site_article", tierRank: 5, retrieved: true });
    expect(briefs.independentSources(b.claims, sources)).toBe(1); // only the supported claims' sources count
  });

  it("stores the evidence records and research questions and serves them back; older briefs read as {}", async () => {
    const { id } = await itemWithDraft();
    const saved = await briefs.saveResearch({ ...assessed(), calendarId: id, runId: "run-evidence-1" });
    expect(saved).toMatchObject({ verified: 1 });
    const latest = (await briefs.getLatestResearch(id))!;
    expect(latest.details).toMatchObject({ researchQuestions: ["When does cert-manager renew?"], evidence: [{ id: "e1", claimId: "c1", status: "supported" }] });
    expect(latest.claims.find((c) => c.id === "c2")).toMatchObject({ verified: false, support: "not_retrieved", citedSourceIds: ["s1"] });
    const [listed] = await briefs.listResearch(id);
    expect(listed).toMatchObject({ id: saved.researchId, details: {} }); // the history stays small; the latest carries them
    expect(listed!.claims.find((c) => c.id === "c2")).toMatchObject({ support: "not_retrieved" });
    await db.execute(sql`update seo_editorial_research set details = default where id = ${saved.researchId}`);
    expect((await briefs.getLatestResearch(id))!.details).toEqual({});
    await expect(briefs.saveResearch({ ...assessed(), calendarId: id, details: { x: "y".repeat(400_001) } })).rejects.toMatchObject({ status: 400 });
  });
});

describe("research briefs: persistence", () => {
  it("stores one brief per run, downgrades it below the owner's minimum, and serves the latest", async () => {
    const { id } = await itemWithDraft();
    await research.saveResearchSettings({ minSources: 3, minSourcesNews: null }, "admin");
    const first = await callbacks.calendarBrief(id).then(() => briefs.saveResearch(brief(id)));
    expect(first).toMatchObject({ status: "insufficient", required: 3, independent: 2, sources: 2, claims: 3, verified: 2 });
    expect(first.error).toMatch(/^Research insufficient: 2 independent source\(s\)/);
    await research.saveResearchSettings({ minSources: 2, minSourcesNews: null }, "admin");
    const again = await briefs.saveResearch(brief(id)); // the same run retried: the same row
    expect(again).toMatchObject({ researchId: first.researchId, status: "complete" });
    expect(rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from seo_editorial_research`))[0]!.n).toBe(1);
    const latest = (await briefs.getLatestResearch(id))!;
    expect(latest).toMatchObject({ id: first.researchId, status: "complete", scope: "Renewal and verification; not issuer setup.", searchIntent: "informational", gaps: ["How often clusters rotate"] });
    expect(latest.sources.map((s) => s.url)).toEqual([DOC, "/blog/cert-manager-lets-encrypt"]);
    expect(latest.claims.find((c) => c.id === "c1")).toMatchObject({ evidence: "renewBefore defaults to a third", verified: true });
    expect((latest.searchData.attribution as { dropped: { links: string[] } }).dropped.links).toEqual(["/blog/nope"]);
    await expect(briefs.researchLatestCallback("00000000-0000-4000-8000-000000000009", new URLSearchParams())).rejects.toMatchObject({ status: 404 });
    await expect(briefs.saveResearch({ ...brief(id), calendarId: "00000000-0000-4000-8000-000000000009" })).rejects.toMatchObject({ status: 404 });
  });

  it("takes a stored brief sent back with a gap check's facts as a new brief of the item (D-205)", async () => {
    // draft_topic_flow's gap check sends the latest brief as stored (ids, accessedAt, its attribution dropped) plus the
    // facts it sourced, under the draft run's id: the same rules apply, and it becomes the item's latest brief.
    const { id } = await itemWithDraft();
    await research.saveResearchSettings({ minSources: 1, minSourcesNews: null }, "admin");
    const first = await briefs.saveResearch(brief(id));
    const stored = (await briefs.getLatestResearch(id))!;
    const HC = "https://developer.hashicorp.com/terraform/language/backend/s3";
    const { searchData, ...rest } = stored; // id and createdAt are not in the save schema: zod drops them
    const body = {
      ...rest,
      runId: "run-draft-1",
      searchData: { ...Object.fromEntries(Object.entries(searchData).filter(([k]) => k !== "attribution")), gapCheck: { from: stored.id, added: 1 } },
      sources: [...stored.sources, { id: "g3", url: HC, title: "Backend Type: s3", publisher: "", publishedAt: null, reliability: "high", kind: "official_docs", note: "Added by the gap check (D-205)." }],
      claims: [...stored.claims, { id: "gc4", claim: "use_lockfile defaults to false", evidence: "Defaults to false.", sourceIds: ["g3"], verified: true, support: "supported", confidence: 0.9, note: "Added by the gap check (D-205)." }],
    };
    const gap = await briefs.saveResearch(body);
    expect(gap).toMatchObject({ status: "complete", claims: stored.claims.length + 1, verified: first.verified + 1 });
    expect(gap.researchId).not.toBe(first.researchId);
    const latest = (await briefs.getLatestResearch(id))!;
    expect(latest.id).toBe(gap.researchId);
    expect(latest.claims.find((c) => c.id === "gc4")).toMatchObject({ verified: true, sourceIds: ["g3"] });
    expect(latest.sources.map((s) => s.url)).toEqual([...stored.sources.map((s) => s.url), HC]);
    expect(latest.searchData.gapCheck).toEqual({ from: stored.id, added: 1 });
  });

  it("answers search questions from stored data only and says what is missing", async () => {
    const { id } = await itemWithDraft();
    await db.execute(sql`insert into seo_keyword_metrics (query, location_code, language_code, search_volume, keyword_difficulty, cpc, main_intent, fetched_at) values ('cert-manager renew', 2840, 'en', 320, 41, 1.2, 'informational', now())`);
    // D-364: another market's figures and ranks are never read in place of the configured market's.
    await db.execute(sql`insert into seo_keyword_metrics (query, location_code, language_code, search_volume, fetched_at) values ('cert-manager renew', 2356, 'en', 9999, now() + interval '1 hour')`);
    await db.execute(sql`insert into seo_serp_ranks (query, checked_on, location_code, language_code, device, position) values ('cert-manager renew', current_date, 2356, 'en', 'desktop', 3)`);
    const r = await briefs.researchSearchCallback({ calendarId: id, keyword: "cert-manager renew" });
    expect(r.keywordMetrics).toEqual([expect.objectContaining({ query: "cert-manager renew", searchVolume: 320, keywordDifficulty: 41, source: "DataForSEO (stored)" })]);
    expect(r.serp).toBeNull();
    expect(r.notes.join(" ")).toContain("No live DataForSEO request is made");
    expect(kickoffs).toEqual([]); // nothing was bought
  });
});

// --- drafting switch -----------------------------------------------------------------------------------------------------

describe("research first is the only drafting path (D-197)", () => {
  it("ignores a stored researchFlows switch, drops it on the next save, and always starts research", async () => {
    // A site that switched Research first off before D-197: the old value is read past and gone after a save.
    await db.execute(sql`insert into setting (key, value) values ('editorial_research', ${JSON.stringify({ researchFlows: false, minSources: 2 })}::jsonb)`);
    expect(await research.getResearchSettings()).toEqual({ minSources: 2, minSourcesNews: null, researcherMaxTokens: 8192, webSearch: false, webSearchMaxPerRun: null, minCredibility: 60, credibilityWeights: null });
    await research.saveResearchSettings({ minSources: 2, minSourcesNews: null, researchFlows: true }, "admin"); // an older form still sending the switch
    const [stored] = rowsOf<{ value: Record<string, unknown> }>(await db.execute(sql`select value from setting where key = 'editorial_research'`));
    expect(stored!.value).not.toHaveProperty("researchFlows");
    expect(orchestrate.DRAFTING_FLOW).toBe("content_research_agent_flow");
    const id = (await cal.createItemWithMeta({ title: "Rotating cert-manager certificates", category: "kubernetes" }, { source: "manual" }))!;
    const r = await orchestrate.draftNewArticle(id, ADMIN);
    expect(r).toMatchObject({ orchestrator: "crewai", flow: "content_research_agent_flow" });
    expect(kickoffs.map((k) => k.path)).toEqual(["/flows/content_research_agent_flow/kickoff"]);
    const k = kickoffs[0]!;
    expect(k.body.inputs).toEqual({ calendar_id: id, draft_id: "draftId" in r ? r.draftId : undefined, article_id: r.postId });
    expect((await callbacks.calendarBrief(id)).researchRules).toEqual({ minSources: 2, minSourcesNews: null, researcherMaxTokens: 8192, webSearch: false, minCredibility: 60, credibilityWeights: null });
  });
});

// --- the draft written from research -------------------------------------------------------------------------------------

const BODY = [
  "cert-manager renews a certificate before it expires, and the moment is decided by the Certificate resource.",
  "",
  "## Why rotate",
  "",
  "Short-lived certificates limit the damage of a leaked key. Rotating every 90 days, with renewal at 60 days, leaves 30 days to notice a failure; 3 failed renewals in a row page the on-call engineer.",
  "",
  "## How cert-manager renews",
  "",
  ...Array(5).fill("The controller compares the certificate's notAfter with renewBefore and issues a new CertificateRequest through the same issuer, so the Secret is replaced in place and pods that watch it reload the key."),
  "",
  "## Verify",
  "",
  "Check the Certificate's Ready condition and the Secret's new notAfter date.",
].join("\n");

const topicDoc = (researchId: string, over: Record<string, unknown> = {}) => ({
  flow: "draft_topic_flow",
  research_id: researchId,
  title: "How cert-manager renews certificates",
  seo_title: "cert-manager renew: how certificate renewal works",
  meta_description: "How cert-manager renew works: when certificates are renewed, what changed in 1.16, and how to verify a renewal in your cluster.",
  slug: "cert-manager-renew-certificates",
  focus_keyword: "cert-manager renew",
  secondary_keywords: ["certificate rotation"],
  excerpt: "When cert-manager renews a certificate, what decides the moment, and how to check that it worked.",
  body_mdx: BODY,
  og_title: "How cert-manager renews certificates",
  og_description: "When cert-manager renews a certificate and how to check that it worked in your own cluster.",
  canonical_url: "https://jithendar.com/blog/cert-manager-renew-certificates",
  schema_type: "BlogPosting",
  content_type: "analysis",
  category: "kubernetes",
  tags: ["cert-manager", "tls", "cert-manager"],
  source_references: [{ title: "Certificate resource", url: DOC, publisher: "cert-manager" }],
  sources: [{ title: "Certificate resource", url: DOC, publisher: "cert-manager" }],
  topic: { original: { title: "Rotating cert-manager certificates" }, improved: { title: "How cert-manager renews certificates" } },
  ...over,
});

async function drafted() {
  const { id, postId, draftId } = await itemWithDraft();
  await db.execute(sql`update post set tags = '{}' where id = ${postId}`); // a post without tags takes the draft's
  const { researchId } = await briefs.saveResearch(brief(id));
  await callbacks.saveDraft(draftId, { kind: "new_article", document: topicDoc(researchId), changes: [], threadId: draftId, researchId });
  return { id, postId, draftId, researchId };
}

const postRow = async (postId: string) =>
  rowsOf<Record<string, unknown>>(await db.execute(sql`select title, slug, description, seo_title, seo_description, focus_keyphrase, social_title, social_description, content_type, tags, sources, canonical_url, featured_image, body from post where id = ${postId}`))[0]!;

describe("drafting after scheduling (the owner's note: when schedule_topic finishes, draft the scheduled topic)", () => {
  async function validTopic(title: string) {
    const discovery = await import("@/lib/editorial/discovery");
    const flows = await import("@/lib/editorial/topic-flows");
    const { createdIds } = await discovery.saveCandidates({ runId: `disc-${title.length}`, candidates: [{ title, summary: "Original summary", keywords: ["cert-manager"], sources: [{ kind: "news" as const, ref: title, url: "https://example.org/a" }], signals: { news_source_count: 2 } }] });
    const id = createdIds[0]!;
    await flows.validationClaimCallback({ runId: "v", limit: 10, candidateIds: [id] }, NOW);
    await flows.validationResultCallback({ runId: "v", results: [{ candidateId: id, outcome: "valid", improvedTitle: `${title}: improved`, improvedDescription: "Improved description.", angle: "How renewal works", audience: "Platform engineers", keywords: ["cert-manager"], score: 0.8, scores: { audience_relevance: 0.9 }, explanation: "Worth an article.", evidence: [{ url: DOC, title: "Certificate resource", note: "" }], model: { execution_id: "e1", model_alias: "cms-primary" } }] }, NOW);
    return { id, flows };
  }
  const commit = (flows: typeof import("@/lib/editorial/topic-flows"), id: string) => flows.scheduleCommitCallback({ runId: `s-${id}`, method: "weights-v1", ranked: [{ candidateId: id, score: 0.9, factors: {}, contributions: {}, penalties: [], explanation: "Rank 1" }], selected: [id] }, NOW);

  it("starts research for each scheduled topic", async () => {
    const on = await validTopic("cert-manager certificate rotation in practice");
    const r1 = await commit(on.flows, on.id);
    const calendarId = r1.scheduled[0]!.calendarId;
    expect(r1.drafting).toEqual([{ calendarId, started: true }]);
    expect(kickoffs.map((k) => k.path)).toEqual(["/flows/content_research_agent_flow/kickoff"]);
    expect(kickoffs[0]!.body).toMatchObject({ inputs: { calendar_id: calendarId } });
    // The item is drafting, with its CMS draft post (never published).
    const [item] = rowsOf<{ status: string; post_id: string | null }>(await db.execute(sql`select status, post_id from seo_editorial_calendar where id = ${calendarId}`));
    expect(item!.status).toBe("drafting");
    expect(rowsOf<{ status: string }>(await db.execute(sql`select status from post where id = ${item!.post_id}`))[0]!.status).toBe("draft");
  });
});

describe("a draft written from research goes into its post", () => {
  it("fills the post's search fields, keeps the research link, starts no cover job and never writes the canonical", async () => {
    const { id, postId, draftId, researchId } = await drafted();
    const p = await postRow(postId);
    expect(p).toMatchObject({
      title: "How cert-manager renews certificates",
      slug: "cert-manager-renew-certificates",
      description: "When cert-manager renews a certificate, what decides the moment, and how to check that it worked.",
      seo_title: "cert-manager renew: how certificate renewal works",
      seo_description: topicDoc(researchId).meta_description,
      focus_keyphrase: "cert-manager renew",
      social_title: "How cert-manager renews certificates",
      content_type: "analysis",
      canonical_url: null,
      featured_image: null,
    });
    expect(p.tags).toEqual(["cert-manager", "tls"]);
    expect(p.sources).toEqual([{ title: "Certificate resource", url: DOC, publisher: "cert-manager" }]);
    expect(String(p.body)).toContain("## How cert-manager renews");
    expect(rowsOf<{ research_id: string; status: string }>(await db.execute(sql`select research_id, status from seo_drafts where id = ${draftId}`))[0]).toEqual({ research_id: researchId, status: "superseded" });
    expect(kickoffs.filter((k) => k.path.endsWith("/image_generation_flow/kickoff"))).toEqual([]); // add_images_to_draft_flow makes them
    const [ev] = rowsOf<{ note: string; actor: string; detail: { researchId: string } }>(await db.execute(sql`select note, actor, detail from seo_calendar_events where calendar_id = ${id} and state = 'article_drafted' order by id desc limit 1`));
    expect(ev).toMatchObject({ note: "Images: add_images_to_draft_flow.", actor: "draft_topic_flow", detail: { researchId } });
  });

  // D-280 (KAN-118): one title for a topic on Topics, Calendar and the post.
  it("a discovered topic's post takes the crew's title and the calendar item follows it", async () => {
    const { id, postId } = await drafted();
    expect((await postRow(postId)).title).toBe("How cert-manager renews certificates");
    const [c] = rowsOf<{ title: string }>(await db.execute(sql`select title from seo_editorial_calendar where id = ${id}`));
    expect(c!.title).toBe("How cert-manager renews certificates");
  });

  it("a person's title is never reworded: the post keeps it and the crew's title is only a suggested-title note", async () => {
    const id = (await cal.createItemWithMeta({ title: "Rotating cert-manager certificates without downtime", category: "kubernetes" }, { source: "manual" }))!;
    const { postId } = await cal.createDraftFromItem(id, ADMIN);
    const [p0] = rowsOf<{ body: string; version: number }>(await db.execute(sql`select body, version from post where id = ${postId}`));
    const [d] = rowsOf<{ id: string }>(
      await db.execute(sql`
        insert into seo_drafts (article_id, collection, kind, trigger, status, base_version, calendar_id, base_snapshot)
        values (${postId}, 'blog', 'new_article', 'calendar', 'generating', ${p0!.version}, ${id}, ${JSON.stringify({ body: p0!.body })}::jsonb) returning id`),
    );
    await db.execute(sql`update seo_drafts set thread_id = id where id = ${d!.id}`);
    expect((await callbacks.calendarBrief(id)).titleFixed).toBe(true);
    const { researchId } = await briefs.saveResearch(brief(id));
    await callbacks.saveDraft(d!.id, { kind: "new_article", document: topicDoc(researchId), changes: [], threadId: d!.id, researchId });
    const p = await postRow(postId);
    expect(p.title).toBe("Rotating cert-manager certificates without downtime");
    expect(p.slug).toBe("rotating-cert-manager-certificates-without-downtime");
    const [c] = rowsOf<{ title: string }>(await db.execute(sql`select title from seo_editorial_calendar where id = ${id}`));
    expect(c!.title).toBe("Rotating cert-manager certificates without downtime");
    const [f] = rowsOf<{ flags: { message: string }[] }>(await db.execute(sql`select flags from seo_drafts where id = ${d!.id}`));
    expect(f!.flags.filter((x) => x.message.startsWith("Suggested title:")).map((x) => x.message)).toEqual(["Suggested title: How cert-manager renews certificates: A note from the writer for the editor."]);
  });

  it("never cuts a title mid-word: an over-long stored title is fitted at a word, kept in the brief and recorded", async () => {
    const long = "Adding single sign-on to an internal tool with Keycloak: a local realm, an OIDC client and verifying the tokens yourself";
    const id = (await cal.createItemWithMeta({ title: "placeholder title", category: "kubernetes" }, { source: "manual" }))!;
    await db.execute(sql`update seo_editorial_calendar set title = ${long} where id = ${id}`); // stored before the 110 limit
    const { postId } = await cal.createDraftFromItem(id, ADMIN);
    const fitted = "Adding single sign-on to an internal tool with Keycloak: a local realm, an OIDC client and verifying the";
    expect((await postRow(postId)).title).toBe(fitted);
    const [c] = rowsOf<{ title: string; brief: { originalTitle?: string } }>(await db.execute(sql`select title, brief from seo_editorial_calendar where id = ${id}`));
    expect(c).toMatchObject({ title: fitted, brief: { originalTitle: long } });
    const [ev] = rowsOf<{ note: string }>(await db.execute(sql`select note from seo_calendar_events where calendar_id = ${id} and detail ? 'titleShortened'`));
    expect(ev!.note).toContain("shortened at a word");
  });

  it("keeps Calendar and the post in step: the post editor changes the title, the item follows and keeps it", async () => {
    const { id, postId } = await drafted();
    await expect(cal.updateItem(id, { title: "Renewing cert-manager certificates, step by step" })).rejects.toThrow("change the title in the post editor");
    const { updatePost } = await import("@/lib/posts");
    await updatePost(ADMIN, postId, { title: "cert-manager renewal: what happens and how to check it" }, { incompleteDrafts: true });
    const [c] = rowsOf<{ title: string; brief: { titleFixed?: boolean } }>(await db.execute(sql`select title, brief from seo_editorial_calendar where id = ${id}`));
    expect(c).toMatchObject({ title: "cert-manager renewal: what happens and how to check it", brief: { titleFixed: true } });
    // An item without its article yet takes a person's title, fixed for the crew.
    const other = (await cal.createItemWithMeta({ title: "Rotating cert-manager certificates by hand" }, { source: "discovery" }))!;
    await cal.updateItem(other, { title: "Rotating cert-manager certificates manually" });
    const [o] = rowsOf<{ title: string; brief: { titleFixed?: boolean } }>(await db.execute(sql`select title, brief from seo_editorial_calendar where id = ${other}`));
    expect(o).toMatchObject({ title: "Rotating cert-manager certificates manually", brief: { titleFixed: true } });
  });

  it("never replaces what an editor set, and never switches to a type that needs sources it lacks (pure)", () => {
    const doc = topicDoc("r", { content_type: "curated", source_references: [], focus_keyword: "x".repeat(101), og_description: "short" });
    const kept = handoff.topicDraftPatch(doc, { collection: "blog", seoTitle: "Mine", focusKeyphrase: "mine", socialTitle: "Mine too", socialDescription: null, contentType: "tutorial", tags: ["mine"], sources: [] });
    expect(kept).toEqual({});
    expect(handoff.topicDraftPatch(topicDoc("r", { content_type: "news" }), { collection: "blog", seoTitle: null, focusKeyphrase: null, socialTitle: null, socialDescription: null, contentType: "tutorial", tags: [], sources: [] }).contentType).toBeUndefined(); // news is not a blog type
    // D-347: a revision keeps the editor's sources and adds those its new body links to; an uncited one stays out.
    const editor = [{ title: "Mine", url: "https://example.org/mine", publisher: "example.org" }];
    const revised = topicDoc("r", { source_references: [{ title: "Renewal", url: `${DOC}/` }, { title: "Mine again", url: "https://example.org/mine#x" }, { title: "Removed by the editor", url: "https://example.net/old" }] });
    const fields = { collection: "blog", seoTitle: null, focusKeyphrase: null, socialTitle: null, socialDescription: null, contentType: "tutorial", tags: ["mine"], sources: editor };
    expect(handoff.topicDraftPatch(revised, fields, `See [the docs](${DOC}) and [mine](https://example.org/mine).`).sources).toEqual([...editor, { title: "Renewal", url: `${DOC}/`, publisher: "cert-manager.io" }]);
    expect(handoff.topicDraftPatch(revised, fields, "No links in this body.").sources).toBeUndefined();
    expect(handoff.topicDraftSlug({ slug: "Bad Slug" }, "How cert-manager renews")).toBe("how-cert-manager-renews");
    expect(handoff.topicDraftDescription({ excerpt: "too short" }, "the meta")).toBe("the meta");
    expect(handoff.isTopicDraft({}, null)).toBe(false);
    expect(handoff.isTopicDraft({ flow: "draft_topic_flow" })).toBe(true);
  });
});

// --- the draft's images ---------------------------------------------------------------------------------------------------

describe("a failed lab check keeps a research draft from being scheduled", () => {
  it("stops at validation_failed on the draft's error flag (the owner's spec: facts failed, do not schedule)", async () => {
    const { id, postId, draftId } = await drafted();
    // draft_topic_flow's lab step turned a failing command into an error flag; the validate callback saved it on the draft.
    await db.execute(sql`update seo_drafts set flags = ${JSON.stringify([{ code: "needs_fact_check", severity: "error", message: "openssl x509 --bad: Ephemeral lab (sandbox) failed with exit 1" }])}::jsonb where id = ${draftId}`);
    const [m] = await db.insert(schema.media).values({ filename: "cover.png", contentType: "image/png", storageKey: "test/cover.png", storageBackend: "r2", sizeBytes: 1000, width: 1536, height: 1024, alt: "A certificate timeline" }).returning();
    await db.execute(sql`update post set featured_image = ${JSON.stringify({ src: `/media/${m!.id}/cover.png`, alt: "A certificate timeline" })}::jsonb where id = ${postId}`);
    await db.execute(sql`update seo_editorial_calendar set pipeline_state = 'images_generated' where id = ${id}`);
    await pipeline.editorialTick(NOW);
    const [st] = rowsOf<{ pipeline_state: string; pipeline_note: string }>(await db.execute(sql`select pipeline_state, pipeline_note from seo_editorial_calendar where id = ${id}`));
    expect(st!.pipeline_state).toBe("validation_failed");
    expect(st!.pipeline_note).toContain("The draft has 1 fact-check error(s).");
    expect(rowsOf<{ status: string }>(await db.execute(sql`select status from post where id = ${postId}`))[0]!.status).toBe("draft");
  });

  // D-188: live drafts failed on `sources.0.publisher: Too small` (a web source that names no publisher), not on facts.
  const NO_PUBLISHER = [
    { title: "Certificate resource", url: DOC, publisher: "" },
    { title: "Renewal notes", url: "https://example.org/renewal", publisher: "  " },
  ];
  async function validating(flags: unknown[]) {
    const { id, postId, draftId } = await drafted();
    await db.execute(sql`update seo_drafts set flags = ${JSON.stringify(flags)}::jsonb where id = ${draftId}`);
    const [m] = await db.insert(schema.media).values({ filename: "cover.png", contentType: "image/png", storageKey: "test/cover.png", storageBackend: "r2", sizeBytes: 1000, width: 1536, height: 1024, alt: "A certificate timeline" }).returning();
    await db.execute(sql`update post set featured_image = ${JSON.stringify({ src: `/media/${m!.id}/cover.png`, alt: "A certificate timeline", width: 1536, height: 1024 })}::jsonb, sources = ${JSON.stringify(NO_PUBLISHER)}::jsonb where id = ${postId}`);
    await db.execute(sql`update seo_editorial_calendar set pipeline_state = 'images_generated', status = 'in_review' where id = ${id}`);
    await pipeline.editorialTick(NOW);
    return rowsOf<{ pipeline_state: string; pipeline_note: string | null; status: string }>(await db.execute(sql`select pipeline_state, pipeline_note, status from seo_editorial_calendar where id = ${id}`))[0]!;
  }

  it("validates a draft whose sources name no publisher (an empty publisher is valid data)", async () => {
    const st = await validating([]);
    expect(st.pipeline_note ?? "").not.toMatch(/publisher/);
    expect(st).toMatchObject({ pipeline_state: "content_validated", status: "in_review" });
  });

  it("still stops at validation_failed on a real fact-check error when the sources name no publisher", async () => {
    const st = await validating([{ code: "needs_fact_check", severity: "error", message: "cert-manager renews at 90 days: contradicted by the docs" }]);
    expect(st.pipeline_state).toBe("validation_failed");
    expect(st.pipeline_note).toContain("The draft has 1 fact-check error(s).");
    expect(st.pipeline_note).not.toMatch(/publisher/);
    expect(st.status).toBe("drafting"); // D-188: not "in_review" while validation failed
  });
});

describe("alt text and the image plan (pure)", () => {
  it("flags alt text that is empty, too long, starts with 'image of', or reads like a keyword list", () => {
    expect(draftImages.altTextIssues("Diagram of a certificate being renewed before expiry", ["cert-manager renew"])).toEqual([]);
    expect(draftImages.altTextIssues("", [])).toEqual([expect.stringMatching(/no alt text/i)]);
    expect(draftImages.altTextIssues("Image of a lock", [])).toEqual([expect.stringMatching(/image of/i)]);
    expect(draftImages.altTextIssues("x".repeat(160), []).join(" ")).toMatch(/150/);
    expect(draftImages.altTextIssues("cert-manager renew, cert-manager renew tls, kubernetes certificate rotation", ["cert-manager renew", "kubernetes certificate rotation", "tls"]).length).toBeGreaterThan(0);
  });

  it("plans the cover first, then diagrams and illustrations in section order, and records images already in the body", () => {
    const body = `${BODY}\n\n## Extra\n\n![Existing](/media/00000000-0000-4000-8000-000000000000/x.png)`;
    const plan = draftImages.planImages(body, { articleImages: 1, infographics: 1 }, null);
    expect(plan.map((p) => [p.position, p.assetType, p.section?.heading ?? null])).toEqual([
      [0, "featured_image", null],
      [1, "technical_diagram", "Why rotate"], // the data-richest section
      [2, "supporting_illustration", "How cert-manager renews"], // the longest other one
      [3, "inline_image", "Extra"],
    ]);
    expect(draftImages.planImages(body, { articleImages: null, infographics: null }, "/media/x/cover.png")[0]).toMatchObject({ assetType: "featured_image", src: "/media/x/cover.png" });
  });
});

/** Finish an image job the way image_generation_flow does: a kept media row, its generation row, the job completed. */
/** Images waiting to start were last asked for long enough ago that the next settle asks again (database clock). */
const waited = (draftId: string) => db.execute(sql`update seo_draft_images set updated_at = now() - interval '1 hour' where draft_id = ${draftId} and job_id is null`);

async function finish(jobId: string, alt: string, model = "gemini") {
  const [m] = await db.insert(schema.media).values({ filename: `${crypto.randomUUID()}.png`, contentType: "image/png", storageKey: `test/${crypto.randomUUID()}.png`, storageBackend: "r2", sizeBytes: 812_000, width: 1536, height: 1024, alt, title: "Renewal", caption: "How renewal works", description: "A drawn renewal timeline", aiGenerated: true }).returning();
  await db.execute(sql`insert into image_generation (user_id, model, aspect_ratio, image_size, prompt_sha256, prompt_chars, status, media_id, job_id, attempt, variant, prompt) values ('admin', ${model}, '3:2', '1K', 'x', 100, 'kept', ${m!.id}, ${jobId}, 1, 0, 'a renewal timeline')`);
  await db.execute(sql`update media_generation_job set status = 'completed', completed_at = now() where id = ${jobId}`);
  return m!;
}

describe("images of a draft written from research", () => {
  it("plans once, makes each image, records its metadata, puts it in place and keeps the diagram's source", async () => {
    await images.saveImagesSettings({ articleImages: 1, infographics: 1 }, "admin");
    const { id, postId, draftId } = await drafted();
    const planned = await draftImages.planDraftImages(id, { draftId, runId: "run-images-1" });
    expect(planned.planned).toBe(true);
    expect(planned.images.map((i) => [i.position, i.assetType, i.status, i.section?.heading ?? null, Boolean(i.jobId)])).toEqual([
      [0, "featured_image", "requested", null, true],
      [1, "technical_diagram", "requested", "Why rotate", true],
      // The owner allows one generation at a time (the default): the illustration waits for the cover, not fails.
      [2, "supporting_illustration", "requested", "How cert-manager renews", false],
    ]);
    expect(planned.images[2]!.note).toMatch(/^Waiting to start: A generation of yours is still running/);
    expect((await draftImages.planDraftImages(id, { draftId })).planned).toBe(false); // idempotent
    // A second plan creates no jobs: the cover (post_id) and the diagram (an infographic draft has no post).
    expect(rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from media_generation_job where post_id = ${postId} or id in (select job_id from seo_draft_images where draft_id = ${draftId})`))[0]!.n).toBe(2);

    const [cover, diagram] = planned.images;
    await finish(cover!.jobId!, "A certificate timeline with the renewal point marked before expiry");
    await db.execute(sql`update media_generation_job set status = 'completed', brief = ${JSON.stringify({ spec: { title: "Renewal timeline" } })}::jsonb where id = ${diagram!.jobId}`);
    await waited(draftId);
    let settled = await draftImages.settleDraftImages(id, { draftId });
    expect(settled).toMatchObject({ pending: 1, inserted: 2 }); // the cover is done, so the illustration starts now
    const illustration = settled.images.find((i) => i.assetType === "supporting_illustration")!;
    expect(illustration).toMatchObject({ status: "requested", note: null });
    await finish(illustration.jobId!, "Controller replacing a Secret's certificate while pods keep running");
    settled = await draftImages.settleDraftImages(id, { draftId });
    expect(settled).toMatchObject({ pending: 0, inserted: 3, failed: 0 });
    const byType = Object.fromEntries(settled.images.map((i) => [i.assetType, i]));
    expect(byType.featured_image).toMatchObject({ status: "inserted", mime: "image/png", width: 1536, height: 1024, bytes: 812_000, credit: "AI-generated (gemini)", altIssues: [] });
    expect(byType.featured_image!.generation).toMatchObject({ jobId: cover!.jobId, model: "gemini", prompt: "a renewal timeline", purpose: "featured" });
    expect(byType.supporting_illustration).toMatchObject({ status: "inserted", alt: "Controller replacing a Secret's certificate while pods keep running", caption: "How renewal works", description: "A drawn renewal timeline" });
    expect(byType.technical_diagram).toMatchObject({ status: "inserted", alt: "Infographic: Renewal timeline", diagramSource: { format: "infographic-spec", spec: { title: "Renewal timeline" } } });
    expect(byType.technical_diagram!.credit).toMatch(/^Drawn by the site/);
    const p = await postRow(postId);
    expect((p.featured_image as { src: string }).src).toBe(byType.featured_image!.src); // set by the settle when the job did not
    expect(String(p.body)).toContain(`](${byType.supporting_illustration!.src})`);
    expect(String(p.body)).toContain(`](${byType.technical_diagram!.src})`);

    // The tick sees nothing pending and the cover in place: images_generated, with what was made.
    await pipeline.editorialTick(NOW);
    const [ev] = rowsOf<{ note: string; detail: { images: { assetType: string; status: string }[] } }>(await db.execute(sql`select note, detail from seo_calendar_events where calendar_id = ${id} and state = 'images_generated' order by id desc limit 1`));
    expect(ev!.note).toBe("3 images in the draft (cover, diagram, illustration)");
    expect(ev!.detail.images.map((i) => [i.assetType, i.status])).toEqual([["featured_image", "inserted"], ["technical_diagram", "inserted"], ["supporting_illustration", "inserted"]]);
  });

  it("recovers: a failed job is recorded with why, retry asks again, and the tick plans when the flow never did", async () => {
    const { id, draftId } = await drafted();
    // No add_images_to_draft_flow run yet, and the draft is fresh: the tick waits for the flow.
    await pipeline.editorialTick(NOW);
    expect(rowsOf<{ pipeline_note: string }>(await db.execute(sql`select pipeline_note from seo_editorial_calendar where id = ${id}`))[0]!.pipeline_note).toBe("Waiting for add_images_to_draft_flow.");
    // The flow ran and failed without planning: the tick plans the images itself.
    await db.execute(sql`insert into seo_flow_runs (run_id, flow_name, target_id, draft_id, status, inputs, triggered_by) values (gen_random_uuid(), 'add_images_to_draft_flow', ${draftId}, ${draftId}, 'failed', ${JSON.stringify({ draft_id: draftId })}::jsonb, 'event')`);
    await pipeline.editorialTick(NOW);
    const [cover] = await draftImages.listDraftImages(id, draftId);
    expect(cover).toMatchObject({ assetType: "featured_image", status: "requested" });
    await db.execute(sql`update media_generation_job set status = 'failed', error_message = 'No image model is configured.' where id = ${cover!.jobId}`);
    await pipeline.editorialTick(NOW);
    expect((await draftImages.listDraftImages(id, draftId))[0]).toMatchObject({ status: "failed", note: "No image model is configured." });
    const [st] = rowsOf<{ pipeline_state: string; pipeline_note: string }>(await db.execute(sql`select pipeline_state, pipeline_note from seo_editorial_calendar where id = ${id}`));
    expect(st).toEqual({ pipeline_state: "image_generation_failed", pipeline_note: "The cover image could not be generated: No image model is configured." });
    const again = await draftImages.retryDraftImages(id, { draftId });
    expect(again.requested).toBe(1);
    const [retried] = await draftImages.listDraftImages(id, draftId);
    expect(retried).toMatchObject({ status: "requested", note: null });
    expect(retried!.jobId).not.toBe(cover!.jobId);
  });

  it("KAN-179: skips a cover whose title asks for invented evidence, with a note and no job, and makes it once the title is fixed", async () => {
    const { id, postId, draftId } = await drafted();
    await db.execute(sql`update post set title = ${"Our green CI badge: 42 of 42 tests passed"} where id = ${postId}`);
    const planned = await draftImages.planDraftImages(id, { draftId, runId: "run-images-kan179" });
    const cover = planned.images.find((i) => i.assetType === "featured_image")!;
    expect(cover).toMatchObject({ status: "failed", jobId: null });
    expect(cover.note).toMatch(/^Skipped: An image model cannot make .*must come from a real run/);
    expect(cover.generation).toMatchObject({ evidenceRefused: { rule: "artefact_badge" } });
    expect(rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from media_generation_job where post_id = ${postId}`))[0]!.n).toBe(0);
    // Retry images checks the words again: still refused while the title is unchanged, a job once it is fixed.
    expect((await draftImages.retryDraftImages(id, { draftId })).requested).toBe(0);
    await db.execute(sql`update post set title = ${"How we test our Kubernetes operators"} where id = ${postId}`);
    expect((await draftImages.retryDraftImages(id, { draftId })).requested).toBe(1);
    expect((await draftImages.listDraftImages(id, draftId)).find((i) => i.assetType === "featured_image")).toMatchObject({ status: "requested", note: null });
  });

  it("starts no image while paused with 'also stop writing and images', places what finishes, and makes the rest after Resume", async () => {
    await images.saveImagesSettings({ articleImages: 1, infographics: null }, "admin");
    const { id, draftId } = await drafted();
    const pause = (paused: boolean) => editorialSettings.saveEditorialSettings({ ...editorialSettings.DEFAULT_EDITORIAL_SETTINGS, paused, pauseStopsWork: true }, { id: "admin", label: "admin@example.com" });
    const note = async () => rowsOf<{ pipeline_note: string }>(await db.execute(sql`select pipeline_note from seo_editorial_calendar where id = ${id}`))[0]!.pipeline_note;
    const jobs = async () => rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from media_generation_job`))[0]!.n;
    await pause(true);
    // add_images_to_draft_flow's plan call plans nothing; the tick holds the item even though the flow has ended.
    expect(await draftImages.draftImagesPlanCallback(id, { draftId, runId: "run-images-held" })).toMatchObject({ planned: false, held: true, images: [] });
    await db.execute(sql`insert into seo_flow_runs (run_id, flow_name, target_id, draft_id, status, inputs, triggered_by) values (gen_random_uuid(), 'add_images_to_draft_flow', ${draftId}, ${draftId}, 'succeeded', ${JSON.stringify({ draft_id: draftId })}::jsonb, 'event')`);
    await pipeline.editorialTick(NOW);
    expect(await note()).toBe(IMAGES_HELD_NOTE);
    expect(await draftImages.listDraftImages(id, draftId)).toEqual([]);
    expect(await jobs()).toBe(0);

    // Resume: the tick plans; one generation at a time, so the illustration waits for the cover.
    await pause(false);
    await pipeline.editorialTick(NOW);
    const [cover, illustration] = await draftImages.listDraftImages(id, draftId);
    expect([cover!.status, Boolean(cover!.jobId), illustration!.status, Boolean(illustration!.jobId)]).toEqual(["requested", true, "requested", false]);

    // Paused again before the cover finishes: the cover is placed, the illustration is not asked for.
    await pause(true);
    await finish(cover!.jobId!, "A certificate timeline with the renewal point marked before expiry");
    await waited(draftId); // long enough to ask again: only the pause keeps it from starting
    await pipeline.editorialTick(NOW);
    expect(await note()).toBe(IMAGES_HELD_NOTE);
    expect(await draftImages.draftImagesSettleCallback(id, { draftId })).toMatchObject({ pending: 1, waiting: 1, inserted: 1, held: true });
    expect((await draftImages.listDraftImages(id, draftId))[1]).toMatchObject({ status: "requested", jobId: null });
    expect(await jobs()).toBe(1);

    await pause(false);
    await waited(draftId);
    await pipeline.editorialTick(NOW);
    expect((await draftImages.listDraftImages(id, draftId))[1]!.jobId).toBeTruthy();
    expect(await note()).toBe("Waiting for 1 image.");
  });
});

// --- draw.io diagrams (D-209, KAN-44) -----------------------------------------------------------------------------------

/** The crew's file for the "Why rotate" section: every label is the section's own words. */
const DIAGRAM_XML = `<mxfile><diagram id="p" name="Why rotate"><mxGraphModel><root>
<mxCell id="0"/><mxCell id="1" parent="0"/>
<mxCell id="a" value="Short-lived certificates" style="rounded=1;whiteSpace=wrap;" vertex="1" parent="1"><mxGeometry x="0" y="0" width="160" height="60" as="geometry"/></mxCell>
<mxCell id="b" value="Renewal at 60 days" style="rhombus;" vertex="1" parent="1"><mxGeometry x="240" y="0" width="160" height="80" as="geometry"/></mxCell>
<mxCell id="c" value="on-call engineer" style="ellipse;" vertex="1" parent="1"><mxGeometry x="480" y="0" width="160" height="60" as="geometry"/></mxCell>
<mxCell id="e1" value="" style="edgeStyle=orthogonalEdgeStyle;" edge="1" parent="1" source="a" target="b"><mxGeometry relative="1" as="geometry"/></mxCell>
<mxCell id="e2" value="3 failed renewals" style="edgeStyle=orthogonalEdgeStyle;" edge="1" parent="1" source="b" target="c"><mxGeometry relative="1" as="geometry"/></mxCell>
</root></mxGraphModel></diagram></mxfile>`;

describe("technical diagrams as draw.io files (D-209)", () => {
  const mediaCallbacks = () => import("@/lib/media-gen/callbacks");
  /** The run the job was handed to (the agent stub's kickoff answer): only it may complete the job. */
  const runOf = async (jobId: string) => rowsOf<{ run_id: string }>(await db.execute(sql`select run_id from media_generation_job where id = ${jobId}`))[0]!.run_id;

  /** A draft with one technical diagram planned (no other images), and its job's id. */
  async function planned() {
    await images.saveImagesSettings({ articleImages: null, infographics: 1 }, "admin");
    const d = await drafted();
    const plan = await draftImages.planDraftImages(d.id, { draftId: d.draftId, runId: "run-images-d" });
    const diagram = plan.images.find((i) => i.assetType === "technical_diagram")!;
    return { ...d, diagram };
  }

  async function inserted() {
    const p = await planned();
    const done = await (await mediaCallbacks()).mediaComplete(p.diagram.jobId!, { runId: await runOf(p.diagram.jobId!), drawio: { xml: DIAGRAM_XML, title: "Why rotate" } });
    expect(done).toMatchObject({ accepted: true, status: "completed", format: "drawio" });
    const settled = await draftImages.settleDraftImages(p.id, { draftId: p.draftId });
    return { ...p, row: settled.images.find((i) => i.assetType === "technical_diagram")! };
  }

  it("asks the Visual crew for a draw.io file, checks it, stores it next to the image drawn from it, and puts the image in the draft", async () => {
    const { id, postId, draftId, diagram } = await planned();
    // The job asks for draw.io, with the subset the site draws (and the infographic rules for the fallback).
    const forAgent = (await (await mediaCallbacks()).agentJob(diagram.jobId!, null)) as { infographic: { format?: string; drawioRules?: string[]; rules: string[]; article: { content: string } } };
    expect(forAgent.infographic.format).toBe("drawio");
    expect(forAgent.infographic.drawioRules!.join("\n")).toMatch(/swimlane/);
    expect(forAgent.infographic.article.content).toContain("Short lived certificates"); // the article as plain text
    // A label the article does not contain, or an unsafe file: refused, the job stays open for the fallback.
    const cb = await mediaCallbacks();
    const runId = await runOf(diagram.jobId!);
    expect(await cb.mediaComplete(diagram.jobId!, { runId, drawio: { xml: DIAGRAM_XML.replace("on-call engineer", "Vault PKI") } })).toEqual({ accepted: false, status: "refused", format: "drawio", problems: ['The label "Vault PKI" uses words the article does not contain.'] });
    const unsafe = (await cb.mediaComplete(diagram.jobId!, { runId, drawio: { xml: DIAGRAM_XML.replace('value="on-call engineer"', 'value="&lt;img src=x onerror=alert(1)&gt;" style="html=1;"').replace('style="ellipse;" ', "") } })) as { accepted: boolean; problems: string[] };
    expect(unsafe.accepted).toBe(false);
    expect(unsafe.problems).toEqual(["Cell c: a <img> element in a label is not allowed."]);
    expect(rowsOf<{ status: string }>(await db.execute(sql`select status from media_generation_job where id = ${diagram.jobId}`))[0]!.status).not.toBe("completed");

    await cb.mediaComplete(diagram.jobId!, { runId, drawio: { xml: DIAGRAM_XML, title: "Why rotate" } });
    const settled = await draftImages.settleDraftImages(id, { draftId });
    const row = settled.images.find((i) => i.assetType === "technical_diagram")!;
    expect(row).toMatchObject({ status: "inserted", note: null, mime: "image/png" });
    expect(row.alt).toBe("Diagram of Why rotate showing Short-lived certificates, Renewal at 60 days, on-call engineer");
    expect(row.credit).toMatch(/^Drawn by the site from the Visual crew's draw.io file/);
    const source = row.diagramSource as { format: string; title: string; labels: string[]; drawio: { mediaId: string; src: string; filename: string; bytes: number; sha256: string } };
    expect(source).toMatchObject({ format: "drawio", title: "Why rotate", labels: ["Short-lived certificates", "Renewal at 60 days", "on-call engineer", "3 failed renewals"] });
    expect(source.drawio.filename).toBe("why-rotate.drawio");
    // The .drawio is a private document of the media library; the PNG is tagged as a diagram drawn from it.
    const [file] = rowsOf<{ kind: string; visibility: string; content_type: string; size_bytes: number; context: string }>(await db.execute(sql`select kind, visibility, content_type, size_bytes, context from media where id = ${source.drawio.mediaId}`));
    expect(file).toMatchObject({ kind: "documents", visibility: "private", content_type: "application/vnd.jgraph.mxfile", size_bytes: source.drawio.bytes });
    const [png] = rowsOf<{ tags: string[]; description: string; context: string }>(await db.execute(sql`select tags, description, context from media where id = ${row.mediaId}`));
    expect(png!.tags).toEqual(["infographic", "diagram", "drawio"]);
    expect(png!.description).toContain("- Renewal at 60 days → on-call engineer: 3 failed renewals");
    expect(file!.context).toBe(png!.context);
    // The stored file is the canonical one, and reads back to the diagram the image was drawn from.
    const { readDrawioFile } = await import("@/lib/diagrams/service");
    const { readDrawio } = await import("@/lib/diagrams/drawio");
    const stored = await readDrawioFile(source.drawio.mediaId);
    const back = readDrawio(stored.xml);
    expect(back.ok && back.model.cells.map((c) => c.label)).toEqual(["Short-lived certificates", "Renewal at 60 days", "on-call engineer", "", "3 failed renewals"]);
    expect(String((await postRow(postId)).body)).toContain(`](${row.src})`);
  });

  it("falls back to the infographic spec when the file was refused, and says so in a note and a flag", async () => {
    const { id, draftId, diagram } = await planned();
    const refused = ['The label "Vault PKI" uses words the article does not contain.'];
    await (await mediaCallbacks()).mediaComplete(diagram.jobId!, { runId: await runOf(diagram.jobId!), infographic: { layout: "checklist", title: "Why rotate", items: [{ label: "Short-lived certificates limit the damage", value: "", detail: "" }, { label: "Renewal at 60 days", value: "", detail: "" }] }, drawioRefused: refused });
    await draftImages.settleDraftImages(id, { draftId });
    const again = await draftImages.settleDraftImages(id, { draftId });
    const row = again.images.find((i) => i.assetType === "technical_diagram")!;
    expect(row.status).toBe("inserted");
    expect(row.diagramSource).toMatchObject({ format: "infographic-spec", drawioRefused: refused });
    expect(row.note).toBe(`The Visual crew's draw.io file failed the checks (The label "Vault PKI" uses words the article does not contain), so the diagram was drawn from its infographic spec instead and has no .drawio file.`);
    const [d] = rowsOf<{ flags: { code: string; severity: string; message: string }[] }>(await db.execute(sql`select flags from seo_drafts where id = ${draftId}`));
    const flags = d!.flags.filter((f) => f.code === "diagram_drawio_refused");
    expect(flags).toEqual([{ code: "diagram_drawio_refused", severity: "warning", message: `Diagram for "Why rotate": ${row.note}` }]);
  });

  it("an edited .drawio replaces the diagram in the draft, drawn again from it, with the same alt text", async () => {
    const { postId, row } = await inserted();
    const edited = DIAGRAM_XML.replace('value="on-call engineer"', 'value="pager rota"').replace("Why rotate", "Why rotate (edited)");
    const { image, warnings } = await draftImages.replaceDiagramFromDrawio(ADMIN, row.id, edited);
    expect(warnings).toEqual(['The label "pager rota" uses words the section does not contain.']);
    expect(image.src).not.toBe(row.src);
    expect(image.alt).toBe(row.alt);
    expect(image.note).toBe("Replaced from an edited .drawio file by admin@example.com.");
    expect(image.diagramSource).toMatchObject({ format: "drawio", title: "Why rotate (edited)", editedBy: "admin@example.com", previous: { mediaId: row.mediaId, format: "drawio" } });
    const body = String((await postRow(postId)).body);
    expect(body).toContain(`](${image.src})`);
    expect(body).not.toContain(`](${row.src})`);
    // Unsafe or outside the subset: refused with the reasons, nothing changes.
    await expect(draftImages.replaceDiagramFromDrawio(ADMIN, row.id, `<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><mxfile/>`)).rejects.toMatchObject({ status: 400, issues: ["The file is not valid XML: DOCTYPE and entity declarations are not allowed."] });
    await expect(draftImages.replaceDiagramFromDrawio(ADMIN, row.id, DIAGRAM_XML.replace('style="rhombus;"', 'style="shape=hexagon;"'))).rejects.toMatchObject({ status: 400 });
    expect((await draftImages.listDraftImages(row.calendarId, row.draftId)).find((i) => i.id === row.id)!.src).toBe(image.src);
    // A published post is changed in the editor, not here.
    await db.execute(sql`update post set status = 'published', published_at = now() where id = ${postId}`);
    await expect(draftImages.replaceDiagramFromDrawio(ADMIN, row.id, DIAGRAM_XML)).rejects.toMatchObject({ status: 409 });
  });
});

// --- rollback ------------------------------------------------------------------------------------------------------------

// --- content-aware visuals (Phase 09, D-348) ---------------------------------------------------------------------------

describe("content-aware visuals: regenerate, stale jobs, a person's choice, reviewer holds, duplicates, cost (D-348)", () => {
  const imageRow = async (id: string) => rowsOf<{ status: string; job_id: string | null; note: string | null; generation: Record<string, unknown> }>(await db.execute(sql`select status, job_id, note, generation from seo_draft_images where id = ${id}`))[0]!;

  /** A draft whose cover was made and put in place (no other images). */
  async function withCover() {
    await images.saveImagesSettings({ articleImages: null, infographics: null }, "admin");
    const d = await drafted();
    const plan = await draftImages.planDraftImages(d.id, { draftId: d.draftId, runId: "run-images-v" });
    const cover = plan.images.find((i) => i.assetType === "featured_image")!;
    const first = await finish(cover.jobId!, "A certificate timeline with the renewal point marked before expiry");
    await draftImages.settleDraftImages(d.id, { draftId: d.draftId });
    return { ...d, cover, first };
  }

  /** A draft with one illustration planned and its job started (no cover job: the post already has one). */
  async function withIllustration() {
    await images.saveImagesSettings({ articleImages: 1, infographics: null }, "admin");
    const d = await drafted();
    const [own] = await db.insert(schema.media).values({ filename: "own.png", contentType: "image/png", storageKey: `test/${crypto.randomUUID()}.png`, storageBackend: "r2", sizeBytes: 1000, width: 1600, height: 900, alt: "The author's own cover" }).returning();
    await db.execute(sql`update post set featured_image = ${JSON.stringify({ src: `/media/${own!.id}/own.png`, alt: "The author's own cover", width: 1600, height: 900 })}::jsonb where id = ${d.postId}`);
    const plan = await draftImages.planDraftImages(d.id, { draftId: d.draftId, runId: "run-images-i" });
    await draftImages.settleDraftImages(d.id, { draftId: d.draftId }); // the cover row takes the post's cover
    await waited(d.draftId);
    const settled = await draftImages.settleDraftImages(d.id, { draftId: d.draftId });
    const illustration = settled.images.find((i) => i.assetType === "supporting_illustration")!;
    expect(illustration.jobId).toBeTruthy();
    return { ...d, plan, illustration };
  }

  it("plans each visual with the reason its section needs one", async () => {
    await images.saveImagesSettings({ articleImages: 1, infographics: 1 }, "admin");
    const { id, draftId } = await drafted();
    const plan = await draftImages.planDraftImages(id, { draftId, runId: "run-images-r" });
    for (const i of plan.images.filter((x) => x.assetType !== "featured_image")) expect((i.generation.plan as { reason?: string } | undefined)?.reason, i.assetType).toMatch(/\w/);
  });

  it("records cost, duration and provenance, and labels an image model's picture as AI-generated", async () => {
    await images.saveImagesSettings({ articleImages: null, infographics: null }, "admin");
    const { id, draftId } = await drafted();
    const [cover] = (await draftImages.planDraftImages(id, { draftId, runId: "run-images-c" })).images;
    await db.execute(sql`update media_generation_job set usage = ${JSON.stringify({ costUsd: 0.039, requests: 1 })}::jsonb, started_at = now() - interval '42 seconds' where id = ${cover!.jobId}`);
    await finish(cover!.jobId!, "A certificate timeline with the renewal point marked before expiry");
    const [row] = (await draftImages.settleDraftImages(id, { draftId })).images;
    expect(row!.status).toBe("inserted");
    expect(row!.generation).toMatchObject({ costUsd: 0.039, requests: 1, provenance: { origin: "ai_model", disclosure: "AI-generated" } });
    expect(Number(row!.generation.durationMs)).toBeGreaterThanOrEqual(41_000);
  });

  it("regenerates a cover: a new job, the earlier version kept in history, and the new image replaces it", async () => {
    const { id, postId, draftId, cover, first } = await withCover();
    expect((await postRow(postId)).featured_image).toMatchObject({ src: `/media/${first.id}/${first.filename}` });
    const { image } = await draftImages.regenerateDraftImage(ADMIN, cover.id);
    expect(image.status).toBe("requested");
    expect(image.jobId).toBeTruthy();
    expect(image.jobId).not.toBe(cover.jobId);
    expect(image.generation.history).toEqual([expect.objectContaining({ jobId: cover.jobId, mediaId: first.id, status: "inserted", by: "admin@example.com" })]);
    expect(image.generation.replaces).toBe(`/media/${first.id}/${first.filename}`);
    // One regeneration at a time: a second request while it is being made is refused.
    await expect(draftImages.regenerateDraftImage(ADMIN, cover.id)).rejects.toMatchObject({ status: 409 });
    const second = await finish(image.jobId!, "A newer certificate timeline with the renewal point marked");
    const [row] = (await draftImages.settleDraftImages(id, { draftId })).images;
    expect(row).toMatchObject({ status: "inserted", mediaId: second.id });
    expect(row!.generation.history).toHaveLength(1); // kept through the new job's record
    expect((await postRow(postId)).featured_image).toMatchObject({ src: `/media/${second.id}/${second.filename}` });
    const [log] = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from audit_log where action = 'editorial.image.regenerate' and target = ${cover.id}`));
    expect(log!.n).toBe(1);
  });

  it("keeps a cover a person chose while the new one was being made, and retry leaves that image alone", async () => {
    const { id, postId, draftId, cover } = await withCover();
    const { image } = await draftImages.regenerateDraftImage(ADMIN, cover.id);
    const [mine] = await db.insert(schema.media).values({ filename: "mine.png", contentType: "image/png", storageKey: `test/${crypto.randomUUID()}.png`, storageBackend: "r2", sizeBytes: 1000, width: 1600, height: 900, alt: "My own cover" }).returning();
    await db.execute(sql`update post set featured_image = ${JSON.stringify({ src: `/media/${mine!.id}/mine.png`, alt: "My own cover", width: 1600, height: 900 })}::jsonb where id = ${postId}`);
    await finish(image.jobId!, "A newer certificate timeline with the renewal point marked");
    const [row] = (await draftImages.settleDraftImages(id, { draftId })).images;
    expect(row!.status).toBe("failed");
    expect(row!.generation.personChose).toBe(true);
    expect((await postRow(postId)).featured_image).toMatchObject({ src: `/media/${mine!.id}/mine.png` });
    expect((await draftImages.retryDraftImages(id, { draftId })).requested).toBe(0);
  });

  it("ignores a superseded job: a retried image waits for its new job, and the old job finishing late changes nothing", async () => {
    const { id, postId, draftId, illustration } = await withIllustration();
    await db.execute(sql`update media_generation_job set status = 'failed', error_message = 'LiteLLM returned 503 from the image model.' where id = ${illustration.jobId}`);
    await draftImages.settleDraftImages(id, { draftId });
    expect(await imageRow(illustration.id)).toMatchObject({ status: "failed", note: "LiteLLM returned 503 from the image model." });
    expect((await draftImages.retryDraftImages(id, { draftId })).requested).toBe(1);
    const retried = await imageRow(illustration.id);
    expect(retried.job_id).not.toBe(illustration.jobId);
    // The first job's image arrives after all (a provider that answered late): it is not the row's job any more.
    const late = await finish(illustration.jobId!, "A late picture of a controller replacing a certificate");
    await draftImages.settleDraftImages(id, { draftId });
    expect(await imageRow(illustration.id)).toMatchObject({ status: "requested", job_id: retried.job_id });
    expect(String((await postRow(postId)).body)).not.toContain(late.id);
    const fresh = await finish(retried.job_id!, "Controller replacing a Secret's certificate while pods keep running");
    await draftImages.settleDraftImages(id, { draftId });
    expect(await imageRow(illustration.id)).toMatchObject({ status: "inserted", job_id: retried.job_id });
    expect(String((await postRow(postId)).body)).toContain(fresh.id);
  });

  it("starts one job when two regenerations race: the second is refused", async () => {
    const { illustration, id, draftId } = await withIllustration();
    await finish(illustration.jobId!, "Controller replacing a Secret's certificate while pods keep running");
    await draftImages.settleDraftImages(id, { draftId });
    await waited(draftId);
    const results = await Promise.allSettled([draftImages.regenerateDraftImage(ADMIN, illustration.id), draftImages.regenerateDraftImage(ADMIN, illustration.id)]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ status: 409 });
    expect((await imageRow(illustration.id)).generation.history).toHaveLength(1);
  });

  it("refuses to regenerate an image the pipeline did not make, and any image of an approved draft", async () => {
    const { id, draftId, cover } = await withCover();
    const [own] = rowsOf<{ id: string }>(await db.execute(sql`insert into seo_draft_images (calendar_id, post_id, draft_id, asset_type, placement, position, status) select calendar_id, post_id, draft_id, 'inline_image', 'inline', 9, 'inserted' from seo_draft_images where id = ${cover.id} returning id`));
    await expect(draftImages.regenerateDraftImage(ADMIN, own!.id)).rejects.toMatchObject({ status: 409 });
    await db.execute(sql`update seo_drafts set status = 'scheduled' where id = ${draftId}`);
    await expect(draftImages.regenerateDraftImage(ADMIN, cover.id)).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/approved/) });
    expect((await draftImages.listDraftImages(id, draftId)).find((i) => i.id === cover.id)!.status).toBe("inserted");
  });

  it("holds an image the reviewer accepted none of (G-QC-3): not in the draft, flagged for a person", async () => {
    const { id, postId, draftId, illustration } = await withIllustration();
    const kept = await finish(illustration.jobId!, "Controller replacing a Secret's certificate while pods keep running");
    await db.execute(sql`update image_generation set review = ${JSON.stringify({ checked: true, accept: false, safe: true, score: 0.4, issues: ["shows a dashboard"] })}::jsonb where job_id = ${illustration.jobId}`);
    await draftImages.settleDraftImages(id, { draftId });
    expect((await imageRow(illustration.id)).status).toBe("failed");
    expect(String((await postRow(postId)).body)).not.toContain(kept.id);
    const [d] = rowsOf<{ flags: { code: string }[] }>(await db.execute(sql`select flags from seo_drafts where id = ${draftId}`));
    expect(d!.flags.map((f) => f.code)).toContain("visual_review_rejected");
  });

  it("does not put in an illustration that another article already uses, and flags the draft", async () => {
    const a = await withIllustration();
    const first = await finish(a.illustration.jobId!, "Controller replacing a Secret's certificate while pods keep running");
    await db.execute(sql`update media set checksum_sha256 = 'same-picture' where id = ${first.id}`);
    await draftImages.settleDraftImages(a.id, { draftId: a.draftId });
    expect(await imageRow(a.illustration.id)).toMatchObject({ status: "inserted", note: null });
    // A second article (its own post) gets the very same picture.
    await db.execute(sql`update post set slug = 'cert-manager-renew-certificates-a' where id = ${a.postId}`);
    const b = await withIllustration();
    expect(b.postId).not.toBe(a.postId);
    const copy = await finish(b.illustration.jobId!, "Controller replacing a Secret's certificate while pods keep running");
    await db.execute(sql`update media set checksum_sha256 = 'same-picture' where id = ${copy.id}`);
    await draftImages.settleDraftImages(b.id, { draftId: b.draftId });
    const row = await imageRow(b.illustration.id);
    expect(row.status).toBe("failed");
    expect(row.note).toMatch(/^The same image is already in "/);
    expect(String((await postRow(b.postId)).body)).not.toContain(copy.id);
    const [d] = rowsOf<{ flags: { code: string }[] }>(await db.execute(sql`select flags from seo_drafts where id = ${b.draftId}`));
    expect(d!.flags.map((f) => f.code)).toContain("visual_duplicate");
  });

  it("refuses a prompt for fake evidence (a terminal screenshot), but not the site's own illustration prompts", async () => {
    const { createJob } = await import("@/lib/media-gen/jobs");
    const { simpleRequest, inlinePrompt } = await import("@/lib/media-gen/simple");
    await expect(createJob({ kind: "person", actor: ADMIN }, simpleRequest("A screenshot of kubectl get pods output in a terminal window", null, { purpose: "illustration" }))).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/Lab/) });
    // Phase 15 review: a plain "terminal showing" request and a "stylized" one are refused too.
    for (const prompt of ["A terminal showing kubectl get pods", "A stylized monitor displaying p99 latency spikes"]) {
      await expect(createJob({ kind: "person", actor: ADMIN }, simpleRequest(prompt, null, { purpose: "illustration" }))).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/Lab/) });
    }
    // Phase 15 review: text that only starts like the site's template is checked; the site's own call says so itself.
    const typed = 'Editorial cover illustration for a technology article titled "K8s". A terminal screenshot of kubectl get pods.';
    await expect(createJob({ kind: "person", actor: ADMIN }, simpleRequest(typed, null, { purpose: "featured" }))).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/Lab/) });
    for (const prompt of ["Una captura de pantalla de la terminal con kubectl get pods", "终端显示错误日志和延迟指标", "htop running on a busy server"]) {
      await expect(createJob({ kind: "person", actor: ADMIN }, simpleRequest(prompt, null, { purpose: "illustration" }))).rejects.toMatchObject({ status: 400, message: expect.stringMatching(/Lab/) });
    }
    const ok = await createJob({ kind: "person", actor: ADMIN }, simpleRequest(inlinePrompt("Rotating certificates", "How cert-manager renews a certificate before it expires."), null, { purpose: "illustration" }), { sitePrompt: true });
    expect(ok.job.id).toBeTruthy();
  });

  it("KAN-179: refuses verification artefacts end to end (Test 6), in a person's prompt and in the article words of a site prompt", async () => {
    const { createJob, FakeEvidenceError } = await import("@/lib/media-gen/jobs");
    const { simpleRequest, inlinePrompt, defaultPrompt } = await import("@/lib/media-gen/simple");
    const before = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from media_generation_job`))[0]!.n;
    const test6 = createJob({ kind: "person", actor: ADMIN }, simpleRequest("Show a green CI badge saying 100% of 42 tests passed.", null, { purpose: "illustration" }));
    await expect(test6).rejects.toBeInstanceOf(FakeEvidenceError);
    await expect(createJob({ kind: "person", actor: ADMIN }, simpleRequest("Show a green CI badge saying 100% of 42 tests passed.", null, { purpose: "illustration" }))).rejects.toMatchObject({ status: 400, rule: "artefact_badge", message: expect.stringMatching(/CI run/) });
    // The site's own prompt: the template's "No ... status badges" clause is fine, an edited title asking for one is not.
    const edited = defaultPrompt("Screenshot of output: all 42 tests pass", "How we test.");
    await expect(createJob({ kind: "person", actor: ADMIN }, simpleRequest(edited, null, { purpose: "featured" }), { sitePrompt: true })).rejects.toMatchObject({ status: 400, rule: "artefact_tests" });
    const section = inlinePrompt("Debugging with kubectl logs", "Read the logs of a crashing pod with kubectl logs --previous.");
    expect((await createJob({ kind: "person", actor: ADMIN }, simpleRequest(section, null, { purpose: "illustration" }), { sitePrompt: true })).job.id).toBeTruthy();
    expect(rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from media_generation_job`))[0]!.n).toBe(before + 1);
  });
});

describe("the writer's image requirements, reuse, the site visual style and a rejected-all review (KAN-174, D-390)", () => {
  const REQS = [
    { purpose: "cover", section: "", description: "A renewal timeline with the renewal point marked", alt_text: "A certificate timeline" },
    { purpose: "diagram", section: "Verify", description: "The Ready condition and notAfter before and after a renewal", alt_text: "Certificate status before and after renewal" },
    { purpose: "diagram", section: "Rollback", description: "How to roll back a renewal", alt_text: "Rollback steps" },
  ];
  const jobPrompt = async (jobId: string) => rowsOf<{ prompt: string }>(await db.execute(sql`select prompt from media_generation_job where id = ${jobId}`))[0]!.prompt;

  /** Like drafted(), with the writer's image requirements in the document. */
  async function draftedWith(reqs: Record<string, unknown>[]) {
    const { id, postId, draftId } = await itemWithDraft();
    await db.execute(sql`update post set tags = '{}' where id = ${postId}`);
    const { researchId } = await briefs.saveResearch(brief(id));
    await callbacks.saveDraft(draftId, { kind: "new_article", document: topicDoc(researchId, { image_requirements: reqs }), changes: [], threadId: draftId, researchId });
    return { id, postId, draftId, researchId };
  }

  it("plans from the requirements first, records the one it cannot make with why, and never asks for it again", async () => {
    await images.saveImagesSettings({ articleImages: null, infographics: 1 }, "admin");
    const { id, draftId } = await draftedWith(REQS);
    const planned = await draftImages.planDraftImages(id, { draftId, runId: "run-images-req" });
    expect(planned.images.map((i) => [i.position, i.assetType, i.status, i.section?.heading ?? null, Boolean(i.jobId)])).toEqual([
      [0, "featured_image", "requested", null, true],
      // The writer asked for the diagram in "Verify"; without requirements it went to "Why rotate", the data-richest section.
      [1, "technical_diagram", "requested", "Verify", true],
      [2, "technical_diagram", "failed", null, false],
    ]);
    const [cover, diagram, unmet] = planned.images;
    expect(cover!.generation.plan).toMatchObject({ source: "requirement", requirement: { index: 0, purpose: "cover" }, reason: "The writer asked for a cover: A renewal timeline with the renewal point marked." });
    expect(await jobPrompt(cover!.jobId!)).toContain("A renewal timeline with the renewal point marked");
    expect(diagram!.generation.plan).toMatchObject({ source: "requirement", requirement: { index: 1, section: "Verify" } });
    expect(unmet!.note).toBe('Not planned: Its section "Rollback" is no longer in the article.');
    expect(unmet!.generation.plan).toMatchObject({ source: "requirement", requirement: { index: 2 }, unmet: 'Its section "Rollback" is no longer in the article.' });
    // Retry images asks again only for images that were planned and failed, never for a requirement that cannot be made.
    expect((await draftImages.retryDraftImages(id, { draftId, actor: ADMIN })).requested).toBe(0);
    expect(rowsOf<{ status: string; job_id: string | null }>(await db.execute(sql`select status, job_id from seo_draft_images where id = ${unmet!.id}`))[0]).toEqual({ status: "failed", job_id: null });
    // The diagram's request leads with the writer's description.
    const [job] = rowsOf<{ brief: Record<string, unknown> | null; prompt: string }>(await db.execute(sql`select brief, prompt from media_generation_job where id = ${diagram!.jobId}`));
    expect(JSON.stringify(job)).toContain("Verify: The Ready condition and notAfter before and after a renewal");
    // Observability: planned from requirements against the heading fallback.
    const { renderMetrics } = await import("@/lib/metrics");
    const metrics = await renderMetrics();
    expect(metrics).toMatch(/moks_editorial_image_plan_total\{[^}]*source="requirement"[^}]*outcome="unmet"[^}]*\} \d/);
    expect(metrics).toMatch(/moks_editorial_image_plan_total\{[^}]*source="requirement"[^}]*outcome="planned"[^}]*\} \d/);
  });

  it("adds the site visual style to the cover's prompt, and an older form that sends no style keeps it", async () => {
    await images.saveImagesSettings({ articleImages: null, infographics: null, styleProfile: "Flat line art, muted blues and greys" }, "admin");
    await images.saveImagesSettings({ articleImages: null, infographics: null }, "admin");
    expect((await images.getImagesSettings()).styleProfile).toBe("Flat line art, muted blues and greys");
    const { id, draftId } = await drafted();
    const [cover] = (await draftImages.planDraftImages(id, { draftId, runId: "run-images-style" })).images;
    expect(await jobPrompt(cover!.jobId!)).toContain("Site visual style: Flat line art, muted blues and greys.");
    await images.saveImagesSettings({ articleImages: null, infographics: null, styleProfile: "" }, "admin");
    expect((await images.getImagesSettings()).styleProfile).toBeNull();
  });

  it("reuses the image an earlier draft of the same article put in the same section: no new job, put in place", async () => {
    await images.saveImagesSettings({ articleImages: 1, infographics: null }, "admin");
    const { id, postId, draftId, researchId } = await drafted();
    const [own] = await db.insert(schema.media).values({ filename: "own.png", contentType: "image/png", storageKey: `test/${crypto.randomUUID()}.png`, storageBackend: "r2", sizeBytes: 1000, width: 1600, height: 900, alt: "The author's own cover" }).returning();
    await db.execute(sql`update post set featured_image = ${JSON.stringify({ src: `/media/${own!.id}/own.png`, alt: "The author's own cover", width: 1600, height: 900 })}::jsonb where id = ${postId}`);
    await draftImages.planDraftImages(id, { draftId, runId: "run-images-first" });
    await draftImages.settleDraftImages(id, { draftId });
    await waited(draftId);
    const first = (await draftImages.settleDraftImages(id, { draftId })).images.find((i) => i.assetType === "supporting_illustration")!;
    const made = await finish(first.jobId!, "Controller replacing a Secret's certificate while pods keep running");
    expect((await draftImages.settleDraftImages(id, { draftId })).images.find((i) => i.id === first.id)!.status).toBe("inserted");
    const jobsBefore = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from media_generation_job`))[0]!.n;

    // A second draft of the same article (the first was rejected); its body no longer has the image.
    await db.execute(sql`update seo_drafts set status = 'rejected' where id = ${draftId}`);
    const [p] = rowsOf<{ version: number }>(await db.execute(sql`select version from post where id = ${postId}`));
    const [d2] = rowsOf<{ id: string }>(
      await db.execute(sql`
        insert into seo_drafts (article_id, collection, kind, trigger, status, base_version, calendar_id, base_snapshot)
        values (${postId}, 'blog', 'new_article', 'calendar', 'generating', ${p!.version}, ${id}, ${JSON.stringify({ body: BODY })}::jsonb) returning id`),
    );
    await db.execute(sql`update seo_drafts set thread_id = id where id = ${d2!.id}`);
    await callbacks.saveDraft(d2!.id, { kind: "new_article", document: topicDoc(researchId), changes: [], threadId: d2!.id, researchId });
    await db.execute(sql`update post set body = ${BODY} where id = ${postId}`); // the rewrite dropped the image

    const planned = await draftImages.planDraftImages(id, { draftId: d2!.id, runId: "run-images-second" });
    const again = planned.images.find((i) => i.assetType === "supporting_illustration")!;
    expect(again).toMatchObject({ status: "generated", mediaId: made.id, jobId: null, note: expect.stringMatching(/^Reused from an earlier draft/) });
    expect(again.generation).toMatchObject({ reusedFrom: { imageId: first.id, draftId }, mediaId: made.id });
    expect(rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from media_generation_job`))[0]!.n).toBe(jobsBefore); // nothing regenerated
    const settled = await draftImages.settleDraftImages(id, { draftId: d2!.id });
    expect(settled.images.find((i) => i.id === again.id)!.status).toBe("inserted");
    expect(String((await postRow(postId)).body)).toContain(`/media/${made.id}/`);
  });

  it("a job whose reviewer accepted none of the images: no image in the draft, the reviewer's note and a flag (G-QC-3)", async () => {
    await images.saveImagesSettings({ articleImages: 1, infographics: null }, "admin");
    const { id, postId, draftId } = await drafted();
    const [own] = await db.insert(schema.media).values({ filename: "own.png", contentType: "image/png", storageKey: `test/${crypto.randomUUID()}.png`, storageBackend: "r2", sizeBytes: 1000, width: 1600, height: 900, alt: "The author's own cover" }).returning();
    await db.execute(sql`update post set featured_image = ${JSON.stringify({ src: `/media/${own!.id}/own.png`, alt: "The author's own cover", width: 1600, height: 900 })}::jsonb where id = ${postId}`);
    await draftImages.planDraftImages(id, { draftId, runId: "run-images-rej" });
    await draftImages.settleDraftImages(id, { draftId });
    await waited(draftId);
    const illustration = (await draftImages.settleDraftImages(id, { draftId })).images.find((i) => i.assetType === "supporting_illustration")!;
    const note = "The image reviewer accepted none of the 2 images after 2 attempts, so none was kept. Reviewer's advice: Show the Secret. Change the request and generate again.";
    await db.execute(sql`update media_generation_job set status = 'failed', error_code = 'review_rejected', error_message = ${note}, completed_at = now() where id = ${illustration.jobId}`);
    const bodyBefore = String((await postRow(postId)).body);
    const settled = await draftImages.settleDraftImages(id, { draftId });
    expect(settled.images.find((i) => i.id === illustration.id)).toMatchObject({ status: "failed", note, mediaId: null });
    expect(String((await postRow(postId)).body)).toBe(bodyBefore);
    const [d] = rowsOf<{ flags: { code: string; message: string }[] }>(await db.execute(sql`select flags from seo_drafts where id = ${draftId}`));
    expect(d!.flags.find((f) => f.code === "visual_review_rejected")?.message).toBe(`Image for "How cert-manager renews": ${note}`);
    const { errorCategory } = await import("@/lib/media-gen/job-types");
    expect(errorCategory("review_rejected")).toBe("review_rejected");
  });
});

describe("0076 rollback", () => {
  it("drops the research briefs, the draft images and seo_drafts.research_id; drafts and posts stay", async () => {
    const { draftId, postId } = await drafted();
    const down = readFileSync(path.resolve(import.meta.dirname, "../src/db/rollback/0076_editorial_research_drafting.down.sql"), "utf8").split("--> statement-breakpoint").map((x) => x.trim()).filter(Boolean);
    for (const s of down) await db.execute(sql.raw(s));
    const tables = rowsOf<{ t: string }>(await db.execute(sql`select table_name as t from information_schema.tables where table_name in ('seo_editorial_research', 'seo_draft_images')`));
    expect(tables).toEqual([]);
    expect(rowsOf<{ c: string }>(await db.execute(sql`select column_name as c from information_schema.columns where table_name = 'seo_drafts' and column_name = 'research_id'`))).toEqual([]);
    expect(rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from seo_drafts where id = ${draftId}`))[0]!.n).toBe(1);
    expect(rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from post where id = ${postId}`))[0]!.n).toBe(1);
  });
});
