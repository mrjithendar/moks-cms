import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { migrationsDir } from "@/db/migrate";
import { rowsOf } from "@/db/rows";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";
import { settingsInput } from "./seo-fixtures";

/**
 * KAN-223 (D-428, migration 0137): measured AI search visibility and reviewed GEO / AEO suggestions. Labelled fixtures
 * only (invented answers from fake LiteLLM and DataForSEO endpoints; no provider is called): ambiguous brands,
 * redirected URLs, duplicate links, no citation, unavailable providers and invented citations; the visibility recompute
 * with transparent denominators, sample counts and dates where an outage is never zero; suggestions with evidence and no
 * ranking promise, never drafted or published; budget approval and editorial review before paid queries; per-provider
 * collection switches, restorable query sets, and rollback that keeps dated observations and decisions.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [], get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
let currentUser: SessionUser | null = null;
vi.mock("@/lib/session", () => ({ getSessionUser: async () => currentUser, requireRole: async () => currentUser, requireUser: async () => currentUser }));

await import("@/lib/seo-intel/handlers");
const { runSeoJob } = await import("@/lib/seo-intel/jobs");
const { DEFAULT_SEO_SETTINGS, saveSeoSettings, getSeoSettings } = await import("@/lib/seo-intel/settings");
const { addPrompt, providerReadiness } = await import("@/lib/seo-intel/ai-visibility");
const { classifyAnswer, checkManualObservation, mentionOf } = await import("@/lib/seo-intel/ai-geo/classify");
const { computeVisibility, describeRate } = await import("@/lib/seo-intel/ai-geo/visibility");
const { assertNoRankingPromise, geoCandidates, pageSignals, RankingPromiseError } = await import("@/lib/seo-intel/ai-geo/recommend");
const geo = await import("@/lib/seo-intel/ai-geo/store");
const { getGeoSettings, updateGeoSettings } = await import("@/lib/seo-intel/ai-geo/settings");
const { categoriesFor } = await import("@/lib/seo-intel/drafts");
const route = await import("@/app/api/admin/seo/ai-visibility/geo/route");
type ObservationRow = import("@/lib/seo-intel/ai-geo/visibility").ObservationRow;
type BrandConfig = import("@/lib/seo-intel/ai-geo/classify").BrandConfig;

const ORIGIN = "https://jithendar.com";
const BRAND: BrandConfig = { host: "jithendar.com", origin: ORIGIN, names: ["Jithendar.com"], ambiguous: [{ name: "Jithendar", context: ["Dharmapuri", "Kubernetes"] }] };
const REDIRECTS = new Map([["/blog/old-argo", "/blog/argo-cd-sync-waves"]]);
const NOW = new Date("2026-12-17T08:00:00Z");
const TODAY = "2026-12-17";
const LITELLM = { LITELLM_BASE_URL: "http://litellm.test:4000/v1", LITELLM_API_KEY: "sk-test-not-real" };
const ENV = { SITE_URL: ORIGIN, ...LITELLM, DATAFORSEO_LOGIN: "l", DATAFORSEO_PASSWORD: "p" };
const AV = DEFAULT_SEO_SETTINGS.aiVisibility;
const ADMIN: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
const AUTHOR: SessionUser = { ...ADMIN, id: "author", email: "author@example.com", role: "author" };
const req = (body?: unknown, method = body === undefined ? "GET" : "POST") =>
  new Request(`${ORIGIN}/api/admin/seo/ai-visibility/geo`, { method, headers: { origin: ORIGIN, host: "jithendar.com", "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const post = async (body: unknown) => {
  const res = await route.POST(req(body));
  return { status: res.status, body: (await res.json()) as Record<string, unknown> & { issues?: string[] } };
};

// --- Labelled fixtures (pure) ------------------------------------------------------------------------------------

describe("classifying an answer from what the provider returned (labelled fixtures)", () => {
  const classify = (text: string, sources: { url: string; domain?: string; title?: string }[], error: string | null = null) => classifyAnswer({ text, sources, error, brand: BRAND, redirects: REDIRECTS, noAnswerCode: "no_ai_overview" });

  it("redirected URL and duplicate links: one canonical citation", () => {
    const c = classify("See the guide.", [
      { url: "https://www.jithendar.com/blog/argo-cd-sync-waves/?utm_source=chatgpt" },
      { url: "http://jithendar.com/blog/argo-cd-sync-waves#waves" },
      { url: "https://jithendar.com/blog/old-argo" },
      { url: "https://argo-cd.readthedocs.io/en/stable/" },
    ]);
    expect(c.mentionType).toBe("linked_citation");
    expect(c.canonicalCitedUrls).toEqual(["https://jithendar.com/blog/argo-cd-sync-waves"]);
    expect(c.citedUrlsRaw).toHaveLength(3);
  });

  it("ambiguous brand: a shared name alone is not a mention, with a context term it is", () => {
    expect(classify("Jithendar is a common first name; use the docs.", []).mentionType).toBe("absent");
    expect(mentionOf("Jithendar is a common first name.", BRAND).ambiguous).toEqual([{ name: "Jithendar", confirmedBy: null }]);
    expect(classify("Jithendar explains Kubernetes operators clearly.", []).mentionType).toBe("unlinked_mention");
    expect(classify("As Jithendar.com shows, operators reconcile.", []).mentionType).toBe("unlinked_mention");
    expect(classify("notjithendar.comx", []).mentionType).toBe("absent");
  });

  it("no citation: absent; no AI answer shown: absent and flagged", () => {
    expect(classify("Use the official docs.", [{ url: "https://kubernetes.io/docs/" }])).toMatchObject({ mentionType: "absent", canonicalCitedUrls: [], noAnswer: false });
    expect(classify("", [], "no_ai_overview")).toMatchObject({ mentionType: "absent", noAnswer: true });
  });

  it("unavailable provider: never absent", () => {
    expect(classify("", [], "LiteLLM: upstream 503 Service Unavailable")).toMatchObject({ mentionType: "unavailable", unavailableReason: "LiteLLM: upstream 503 Service Unavailable" });
  });

  it("an invented citation (a site URL only in the text) is rejected, not counted", () => {
    const c = classify("Read https://jithendar.com/blog/made-up-page for details.", [{ url: "https://kubernetes.io/docs/" }]);
    expect(c.rejected).toEqual([{ url: "https://jithendar.com/blog/made-up-page", reason: "not_in_returned_sources" }]);
    expect(c.canonicalCitedUrls).toEqual([]);
    expect(c.mentionType).toBe("absent"); // a URL in the text is neither a citation nor a mention
  });

  it("a grounding redirect naming only the site's domain is a citation whose page is unknown", () => {
    const c = classify("…", [{ url: "https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc", domain: "jithendar.com" }]);
    expect(c).toMatchObject({ mentionType: "linked_citation", canonicalCitedUrls: [], unresolvedSiteSources: 1 });
  });

  it("manual observations: refuses invented citations, future dates and contradictions", () => {
    const base = { provider: "perplexity", observedOn: "2026-12-16", evidence: "perplexity.ai, signed out, Singapore, screenshot in the shared drive", answerExcerpt: null, unavailableReason: null } as const;
    const ok = checkManualObservation({ ...base, mentionType: "linked_citation", sources: ["https://www.jithendar.com/blog/old-argo/", "https://kubernetes.io/docs/"], citedUrls: ["https://jithendar.com/blog/old-argo"] }, BRAND, REDIRECTS, TODAY);
    expect(ok).toMatchObject({ ok: true, canonicalCitedUrls: ["https://jithendar.com/blog/argo-cd-sync-waves"] });
    const invented = checkManualObservation({ ...base, mentionType: "linked_citation", sources: ["https://kubernetes.io/docs/"], citedUrls: ["https://jithendar.com/blog/argo-cd-sync-waves"] }, BRAND, REDIRECTS, TODAY);
    expect(invented.ok).toBe(false);
    if (!invented.ok) expect(invented.errors.join(" ")).toMatch(/Citations refused: .*not in returned sources/);
    const future = checkManualObservation({ ...base, observedOn: "2026-12-18", mentionType: "absent", sources: [], citedUrls: [] }, BRAND, REDIRECTS, TODAY);
    expect(future.ok).toBe(false);
    const contradiction = checkManualObservation({ ...base, mentionType: "absent", sources: ["https://jithendar.com/blog/argo-cd-sync-waves"], citedUrls: [] }, BRAND, REDIRECTS, TODAY);
    expect(contradiction.ok).toBe(false);
    const mention = checkManualObservation({ ...base, mentionType: "unlinked_mention", sources: [], citedUrls: [], answerExcerpt: "Jithendar is a name" }, BRAND, REDIRECTS, TODAY);
    expect(mention.ok).toBe(false); // ambiguous name without its context
    const down = checkManualObservation({ ...base, mentionType: "unavailable", sources: [], citedUrls: [] }, BRAND, REDIRECTS, TODAY);
    expect(down.ok).toBe(false);
  });
});

describe("visibility recompute (transparent denominators, outage never zero)", () => {
  const o = (observedOn: string, provider: string, mentionType: ObservationRow["mentionType"], extra: Partial<ObservationRow> = {}): ObservationRow => ({ observedOn, provider, mentionType, method: "api", reviewState: "accepted", queryVersion: 1, ...extra });
  const rows: ObservationRow[] = [
    o("2026-12-03", "claude", "linked_citation"),
    o("2026-12-03", "claude", "absent"),
    o("2026-12-10", "claude", "unlinked_mention"),
    o("2026-12-10", "claude", "unavailable"),
    o("2026-12-10", "perplexity", "unavailable"),
    o("2026-12-10", "perplexity", "unavailable"),
    o("2026-12-11", "perplexity", "linked_citation", { method: "manual", reviewState: "pending_review" }),
    o("2026-12-11", "chatgpt", "linked_citation", { method: "manual", reviewState: "rejected" }),
    o("2026-12-12", "google_ai_overview", "absent", { noAnswer: true }),
    o("2026-10-01", "claude", "linked_citation"),
    o("2026-12-12", "claude", "linked_citation", { queryVersion: 2 }),
  ];
  const runs = [
    { runOn: "2026-12-03", planned: 4, collected: 4, unavailable: 0, status: "succeeded" },
    { runOn: "2026-12-10", planned: 6, collected: 3, unavailable: 3, status: "partial" },
  ];

  it("counts answered observations only, with numerators, denominators, samples and dates", () => {
    const r = computeVisibility(rows, runs, { from: "2026-11-20", to: TODAY, queryVersion: 1 });
    const claude = r.byProvider.find((g) => g.key === "claude")!;
    expect(claude).toMatchObject({ samples: 4, linked: 1, unlinked: 1, absent: 1, unavailable: 1, answered: 3, firstObserved: "2026-12-03", lastObserved: "2026-12-10" });
    expect(claude.citationRate).toEqual({ numerator: 1, denominator: 3, value: 1 / 3 });
    expect(claude.presenceRate).toEqual({ numerator: 2, denominator: 3, value: 2 / 3 });
    expect(describeRate(claude.citationRate)).toBe("1 of 3 answered (33%)");
    expect(r.overall).toMatchObject({ samples: 7, answered: 4, unavailable: 3, noAnswer: 1 });
    expect(r.excluded).toEqual({ pendingReview: 1, rejected: 1, outsideRange: 1 }); // version 2 is out of scope, not out of range
    expect(r.coverage).toEqual({ runs: 2, planned: 10, collected: 7, unavailable: 3, missing: 3, share: { numerator: 4, denominator: 10, value: 0.4 } });
    expect(r.queryVersions).toEqual([1]);
  });

  it("an outage is not zero visibility: no answered observation gives no rate", () => {
    const r = computeVisibility(rows, runs, { from: "2026-11-20", to: TODAY, queryVersion: 1 });
    const pplx = r.byProvider.find((g) => g.key === "perplexity")!;
    expect(pplx).toMatchObject({ answered: 0, unavailable: 2, status: "unavailable_only" });
    expect(pplx.citationRate.value).toBeNull();
    expect(describeRate(pplx.citationRate)).toBe("no answered observation");
    expect(computeVisibility([], [], { from: "2026-12-01", to: TODAY }).overall).toMatchObject({ status: "no_data", citationRate: { value: null } });
  });
});

describe("suggestions: evidence-backed, no ranking promise, for review only", () => {
  const body = `${"This long opening paragraph explains Argo CD and its history in some detail before it gets anywhere near the question. ".repeat(6)}\n\n## Installing Argo CD\n\nSteps.\n`;
  const page = { path: "/blog/argo-cd-sync-waves", url: `${ORIGIN}/blog/argo-cd-sync-waves`, articleId: "00000000-0000-4000-8000-000000000001", title: "Argo CD", body, updatedAt: null };
  const item = { id: "i1", query: "How do Argo CD sync waves work?", intent: "how_to", locale: "en", market: "global", targetPath: page.path };
  const obs = (mentionType: "absent" | "linked_citation" | "unavailable", observedOn = "2026-12-10") => ({ observedOn, provider: "claude", mentionType, canonicalCitedUrls: mentionType === "linked_citation" ? [page.url] : [], sourceDomains: ["argo-cd.readthedocs.io"] });
  const input = (observations: ReturnType<typeof obs>[], sd = [] as { check: string; severity: string; message: string; scannedOn: string }[]) => ({ item, page, observations, sdIssues: sd, window: { from: "2026-10-23", to: TODAY }, minSamples: 3, siteHost: "jithendar.com" });

  it("refuses unsupported ranking promises", () => {
    for (const t of ["This guarantees a citation.", "Your page will rank #1.", "Get the top spot in AI answers.", "This will be cited by ChatGPT.", "Boost your rankings fast."]) expect(() => assertNoRankingPromise(t)).toThrow(RankingPromiseError);
    expect(() => assertNoRankingPromise("Not a forecast. No assistant or search engine commits to citing a page.")).not.toThrow();
  });

  it("needs enough answered observations, and a gap; unavailable ones do not count", () => {
    expect(geoCandidates(input([obs("absent"), obs("absent"), obs("unavailable"), obs("unavailable")])).evaluation.verdict).toBe("insufficient_data");
    expect(geoCandidates(input([obs("linked_citation"), obs("linked_citation"), obs("absent")])).evaluation.verdict).toBe("no_gap");
  });

  it("suggests each measured shortcoming with the page's and the observations' evidence", () => {
    const sd = [{ check: "faq_schema", severity: "error", message: 'FAQPage question "Q" is not shown on the page.', scannedOn: "2026-12-14" }];
    const r = geoCandidates(input([obs("absent", "2026-12-03"), obs("absent"), obs("linked_citation"), obs("absent", "2026-12-16")], sd));
    expect(r.evaluation).toMatchObject({ verdict: "gap", answered: 4, targetCited: 1 });
    expect(r.candidates.map((c) => c.ruleKey).sort()).toEqual(["ai_answer.concise_answer", "ai_answer.original_findings", "ai_answer.provenance", "ai_answer.question_heading", "ai_answer.structured_data"]);
    for (const c of r.candidates) {
      expect(c.category).toBe("ai_answer");
      expect(c.evidence.find((e) => e.metric === "target_cited")).toMatchObject({ value: 1, valueText: expect.stringContaining("cited in 1 of 4") });
      expect(c.evidence.find((e) => e.metric === "ai_answers_observed")!.detail).toMatchObject({ first: "2026-12-03", last: "2026-12-16" });
      expect(c.expectedImpact).toMatch(/^Not a forecast/);
      expect(() => assertNoRankingPromise(c.problem, c.proposedAction, c.expectedImpact)).not.toThrow();
    }
    expect(r.candidates.find((c) => c.ruleKey === "ai_answer.concise_answer")!.evidence.find((e) => e.metric === "lead_paragraph_words")!.value).toBe(pageSignals(body, item.query).leadWords);
    expect(r.candidates.find((c) => c.ruleKey === "ai_answer.structured_data")!.evidence.some((e) => e.source === "crawl" && /FAQPage/.test(e.valueText ?? ""))).toBe(true);
    // A page that already answers well gets nothing from the page rules.
    const good = `Sync waves order resources: lower waves apply first, and Argo CD waits for each wave to be healthy.\n\n## How do Argo CD sync waves work?\n\n| Wave | Applies |\n|---|---|\n| -1 | first |\n\nSee [the docs](https://argo-cd.readthedocs.io/).\n`;
    expect(geoCandidates({ ...input([obs("absent"), obs("absent"), obs("absent")]), page: { ...page, body: good, updatedAt: "2026-12-01" } }).candidates).toEqual([]);
  });

  it("no drafting automation acts on them", () => {
    expect(categoriesFor({ category: "ai_answer" })).toEqual([]);
  });
});

// --- Database: query sets, budgets, collection, observations, suggestions ---------------------------------------

/** Fake LiteLLM and DataForSEO (labelled answers). `down`: providers answering 503. */
function vendors(opts: { down?: string[] } = {}) {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    calls.push(String(body.model ?? new URL(url).host));
    if (url === "http://litellm.test:4000/v1/chat/completions") {
      const prompt = String((body.messages as { content: string }[]).at(-1)!.content);
      const head = { headers: { "x-litellm-response-cost": "0.05", "x-litellm-model-name": "anthropic/claude-opus-5-5" } };
      if (body.model === "moks-cms-visibility-perplexity" && opts.down?.includes("perplexity")) return Response.json({ error: { message: "upstream unavailable", type: "service_unavailable" } }, { status: 503 });
      if (body.model === "moks-cms-visibility-claude" && opts.down?.includes("claude")) return Response.json({ error: { message: "upstream unavailable", type: "service_unavailable" } }, { status: 503 });
      if (/argo/i.test(prompt)) {
        const message = {
          role: "assistant",
          content: "Waves order resources. More at https://jithendar.com/blog/made-up-page",
          provider_specific_fields: { citations: [[{ type: "web_search_result_location", url: "https://www.jithendar.com/blog/old-argo/?utm_source=x", title: "Sync waves" }, { type: "web_search_result_location", url: "https://jithendar.com/blog/argo-cd-sync-waves#top", title: "Sync waves" }]] },
        };
        return Response.json({ id: "c1", model: body.model, choices: [{ index: 0, message, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } }, head);
      }
      const message = { role: "assistant", content: "Jithendar is a common name; see the Kubernetes docs.", provider_specific_fields: { citations: [[{ type: "web_search_result_location", url: "https://kubernetes.io/docs/concepts/extend-kubernetes/operator/", title: "Operator" }]] } };
      return Response.json({ id: "c2", model: body.model, choices: [{ index: 0, message, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } }, head);
    }
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

let db: Db;
const run = () => runSeoJob({ type: "ai_visibility", trigger: "manual" }, { env: ENV, fetchImpl: current.fetchImpl, now: () => NOW });
let current = vendors();

async function reviewedSet(): Promise<string> {
  const r = await post({ action: "set_create", label: "Reader questions v1", lines: "How do Argo CD sync waves work? | how_to | en | global | /blog/argo-cd-sync-waves\nWhat is a Kubernetes operator? | informational | en-IN | in" });
  expect(r.status).toBe(201);
  expect((await post({ action: "set_activate", id: r.body.id })).status).toBe(200);
  return String(r.body.id);
}
async function approvedBudget(setId: string, maxUsd = 1, providers = ["claude"]): Promise<string> {
  const r = await post({ action: "budget_request", querySetId: setId, providers, runs: 2, validDays: 30, maxUsd, assumedUnitUsd: { claude: 0.05, perplexity: 0.05 } });
  expect(r.status).toBe(201);
  expect((await post({ action: "budget_decide", id: r.body.id, decision: "approve" })).status).toBe(200);
  return String(r.body.id);
}

describe("measured AI visibility in the database (KAN-223)", () => {
  beforeEach(async () => {
    // Routes use the clock (budget validity, manual dates, the suggestion window): pin only Date to the fixtures' day.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    db = await freshDb();
    currentUser = ADMIN;
    current = vendors();
    vi.stubEnv("SITE_URL", ORIGIN);
    await db.insert(schema.user).values([
      { id: "admin", name: "Admin", email: "admin@example.com", role: "admin" },
      { id: "author", name: "Author", email: "author@example.com", role: "author" },
    ]);
    await saveSeoSettings(settingsInput({ aiVisibility: { ...AV, enabled: true, providers: { ...AV.providers, claude: true, perplexity: true } } }), "admin");
    await db.insert(schema.redirect).values({ fromPath: "/blog/old-argo", toPath: "/blog/argo-cd-sync-waves" });
    await updateGeoSettings(db, "admin", { ambiguousNames: [{ name: "Jithendar", context: ["Dharmapuri", "Kubernetes operator guide"] }] });
  });
  afterEach(() => {
    setDbForTests(undefined);
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it("asks nothing without a reviewed query set, nor without an approved budget, nor over it", async () => {
    await addPrompt(db, "How do Argo CD sync waves work?", "manual", "admin");
    expect(await run()).toMatchObject({ status: "skipped", errorCode: "no_query_set" });
    const setId = await reviewedSet();
    expect(await run()).toMatchObject({ status: "skipped", errorCode: "budget_approval_required" });
    // A request alone is not an approval; a rejected one neither.
    const r = await post({ action: "budget_request", querySetId: setId, providers: ["claude"], runs: 1, validDays: 7, maxUsd: 1, assumedUnitUsd: { claude: 0.05 } });
    expect(await run()).toMatchObject({ errorCode: "budget_approval_required" });
    await post({ action: "budget_decide", id: r.body.id, decision: "reject" });
    expect(await run()).toMatchObject({ errorCode: "budget_approval_required" });
    // An approved cap below the run's estimate (2 queries × $0.05) is refused before any call.
    await approvedBudget(setId, 0.06);
    expect(await run()).toMatchObject({ status: "skipped", errorCode: "budget_approval_exceeded" });
    expect(current.calls).toEqual([]);
    expect(rowsOf(await db.execute(sql`select 1 from seo_ai_answers`))).toHaveLength(0);
  });

  it("refuses a budget for an unreviewed draft or without a stated cost, and records who approved", async () => {
    const draft = await post({ action: "set_create", label: "Draft", lines: "How do Argo CD sync waves work? | how_to" });
    expect((await post({ action: "budget_request", querySetId: draft.body.id, providers: ["claude"], runs: 1, validDays: 7, maxUsd: 1 })).status).toBe(409);
    await post({ action: "set_activate", id: draft.body.id });
    const missing = await post({ action: "budget_request", querySetId: draft.body.id, providers: ["claude"], runs: 1, validDays: 7, maxUsd: 1 });
    expect(missing).toMatchObject({ status: 400, body: { issues: ["Enter an assumed cost per answer for claude."] } });
    const id = await approvedBudget(String(draft.body.id));
    const a = (await geo.approvalById(db, id))!;
    expect(a).toMatchObject({ status: "approved", decided_by: "admin@example.com", requested_by: "admin@example.com", estimate_usd: 0.1, max_usd: 1 });
    expect(a.unit_costs.claude).toMatchObject({ usd: 0.05, basis: "assumed", answersPerRun: 1 });
    expect((await post({ action: "budget_decide", id, decision: "approve" })).status).toBe(409);
    const audits = (await db.select().from(schema.auditLog)).map((x) => x.action);
    expect(audits).toEqual(expect.arrayContaining(["seo.ai_visibility.query_set.create", "seo.ai_visibility.query_set.approve", "seo.ai_visibility.budget.request", "seo.ai_visibility.budget.approve"]));
  });

  it("collects dated observations with model, version, canonical citations, mention type and coverage, within the budget", async () => {
    const setId = await reviewedSet();
    const approvalId = await approvedBudget(setId, 1, ["claude", "perplexity"]);
    current = vendors({ down: ["perplexity"] });
    const out = await run();
    expect(out).toMatchObject({ status: "partial", rows: 4, detail: { querySetVersion: 1, planned: 4, collected: 4, unavailable: 2, estimateUsd: 0.2 } });
    const obs = rowsOf<{ query: string; provider: string; model: string; observed_on: string; query_version: number; intent: string; market: string; mention_type: string; canonical_cited_urls: string[]; rejected_citations: { url: string }[]; mention: { ambiguous: { confirmedBy: string | null }[] } }>(
      await db.execute(sql`select query, provider, model, observed_on::text, query_version, intent, market, mention_type, canonical_cited_urls, rejected_citations, mention from seo_ai_observation order by query, provider`),
    );
    const argo = obs.find((o) => o.query.startsWith("How do") && o.provider === "claude")!;
    expect(argo).toMatchObject({ observed_on: TODAY, query_version: 1, intent: "how_to", mention_type: "linked_citation", canonical_cited_urls: [`${ORIGIN}/blog/argo-cd-sync-waves`] });
    expect(argo.model).toBeTruthy();
    expect(argo.rejected_citations.map((x) => x.url)).toEqual(["https://jithendar.com/blog/made-up-page"]);
    const operator = obs.find((o) => o.query.startsWith("What is") && o.provider === "claude")!;
    expect(operator).toMatchObject({ mention_type: "absent", market: "in" });
    expect(operator.mention.ambiguous).toEqual([{ name: "Jithendar", confirmedBy: null }]);
    expect(obs.filter((o) => o.provider === "perplexity").map((o) => o.mention_type)).toEqual(["unavailable", "unavailable"]);
    const [runRow] = rowsOf<{ planned: number; collected: number; unavailable: number; spent_usd: number; approval_id: string }>(await db.execute(sql`select planned, collected, unavailable, spent_usd, approval_id from seo_ai_collection_run`));
    expect(runRow).toMatchObject({ planned: 4, collected: 4, unavailable: 2, approval_id: approvalId });
    expect(runRow!.spent_usd).toBeCloseTo(0.1, 6);
    expect((await geo.approvalById(db, approvalId))!.spent_usd).toBeCloseTo(0.1, 6);

    // The outage is shown apart, never as zero visibility.
    const r = await geo.visibilityReport(db, { now: NOW });
    expect(r.byProvider.find((g) => g.key === "perplexity")).toMatchObject({ answered: 0, unavailable: 2, status: "unavailable_only", citationRate: { value: null } });
    expect(r.byProvider.find((g) => g.key === "claude")).toMatchObject({ answered: 2, linked: 1, citationRate: { numerator: 1, denominator: 2 } });
    expect(r.coverage).toMatchObject({ runs: 1, planned: 4, collected: 4, unavailable: 2 });

    // Same day again: the answered ones are not bought again; only the failed ones are retried.
    current = vendors();
    await run();
    expect(current.calls).toEqual(["moks-cms-visibility-perplexity", "moks-cms-visibility-perplexity"]);
    expect(rowsOf(await db.execute(sql`select 1 from seo_ai_observation`))).toHaveLength(4);
  });

  it("switches collection off per provider (settings and deployment) without losing observations", async () => {
    const setId = await reviewedSet();
    await approvedBudget(setId, 1, ["claude", "perplexity"]);
    await run();
    const s = await getSeoSettings();
    expect(providerReadiness(s, { ...ENV, SEO_AI_VISIBILITY_DISABLED_PROVIDERS: "perplexity" }).find((p) => p.id === "perplexity")).toMatchObject({ ready: false, reason: expect.stringMatching(/SEO_AI_VISIBILITY_DISABLED_PROVIDERS/) });
    current = vendors();
    const out = await runSeoJob({ type: "ai_visibility", trigger: "manual" }, { env: { ...ENV, SEO_AI_VISIBILITY_DISABLED_PROVIDERS: "perplexity" }, fetchImpl: current.fetchImpl, now: () => new Date("2026-12-24T08:00:00Z") });
    expect(out.detail).toMatchObject({ providers: ["claude"] });
    expect(current.calls).toEqual(["moks-cms-visibility-claude", "moks-cms-visibility-claude"]);
    expect(rowsOf(await db.execute(sql`select 1 from seo_ai_observation where observed_on = ${TODAY}`))).toHaveLength(4);
  });

  it("versions query sets, refuses duplicates, and restores an earlier version (approvals stay with their version)", async () => {
    const dup = await post({ action: "set_create", label: "Dup", lines: "How do Argo CD sync waves work?\nhow do argo cd SYNC waves work?" });
    expect(dup.status).toBe(400);
    const bad = await post({ action: "set_create", label: "Bad", lines: "What is GitOps? | vibes" });
    expect(bad).toMatchObject({ status: 400, body: { issues: [expect.stringMatching(/^Line 1:/)] } });
    const v1 = await reviewedSet();
    await approvedBudget(v1);
    const v2 = await post({ action: "set_create", label: "Reader questions v2", lines: "What is GitOps? | informational | en | global" });
    await post({ action: "set_activate", id: v2.body.id });
    expect(await run()).toMatchObject({ errorCode: "budget_approval_required" }); // v1's approval does not cover v2
    expect((await post({ action: "set_discard", id: v1 })).status).toBe(409); // reviewed versions are history
    const restored = await post({ action: "set_activate", id: v1 });
    expect(restored.body).toMatchObject({ version: 1, restored: true, retired: 2 });
    const sets = await geo.listQuerySets(db);
    expect(sets.map((s) => [s.version, s.status, s.restored_from])).toEqual([
      [2, "retired", null],
      [1, "active", 2],
    ]);
    expect((await geo.activeQuerySet(db))!.items.map((i) => i.query)).toEqual(["How do Argo CD sync waves work?", "What is a Kubernetes operator?"]);
    expect((await run()).status).toBe("succeeded"); // v1's approval applies again
    expect((await db.select().from(schema.auditLog)).map((a) => a.action)).toContain("seo.ai_visibility.query_set.restore");
  });

  it("manual observations: invented citations refused, counted only once reviewed", async () => {
    const setId = await reviewedSet();
    const [item] = await geo.setItems(db, setId);
    const base = { action: "observation_add", itemId: item!.id, provider: "chatgpt", model: "shown as GPT", observedOn: "2026-12-16", evidence: "chatgpt.com signed out from Singapore; screenshot kept" };
    const invented = await post({ ...base, mentionType: "linked_citation", sources: ["https://kubernetes.io/docs/"], citedUrls: ["https://jithendar.com/blog/argo-cd-sync-waves"] });
    expect(invented.status).toBe(400);
    expect(invented.body.issues!.join(" ")).toMatch(/Citations refused/);
    const ok = await post({ ...base, mentionType: "linked_citation", sources: ["https://jithendar.com/blog/old-argo", "https://kubernetes.io/docs/"], citedUrls: ["https://jithendar.com/blog/old-argo"] });
    expect(ok.status).toBe(201);
    expect((await geo.visibilityReport(db, { now: NOW })).overall).toMatchObject({ samples: 0 });
    expect((await geo.visibilityReport(db, { now: NOW })).excluded.pendingReview).toBe(1);
    expect((await post({ action: "observation_review", id: ok.body.id, decision: "accept" })).status).toBe(200);
    const r = await geo.visibilityReport(db, { now: NOW });
    expect(r.overall).toMatchObject({ samples: 1, manual: 1, linked: 1 });
    expect((await post({ action: "observation_review", id: ok.body.id, decision: "reject" })).status).toBe(409);
    const [stored] = rowsOf<{ canonical_cited_urls: string[]; reviewed_by: string; entered_by: string }>(await db.execute(sql`select canonical_cited_urls, reviewed_by, entered_by from seo_ai_observation`));
    expect(stored).toEqual({ canonical_cited_urls: [`${ORIGIN}/blog/argo-cd-sync-waves`], reviewed_by: "admin@example.com", entered_by: "admin@example.com" });
  });

  it("suggests improvements for a verified page with evidence, for review only; never edits, drafts or publishes", async () => {
    const body = `${"A long opening that circles the topic for a while before reaching any answer to the question at all. ".repeat(6)}\n\n## Installing\n\nSteps.\n`;
    const [p] = await db
      .insert(schema.post)
      .values({ collection: "blog", slug: "argo-cd-sync-waves", title: "Argo CD sync waves", description: "A fixture description that is comfortably longer than seventy characters for tests.", body, category: "kubernetes", tags: ["kubernetes"], contentType: "tutorial", status: "published", publishedAt: new Date("2026-01-10T00:00:00Z"), authorId: "admin" })
      .returning();
    const setId = await reviewedSet();
    const items = await geo.setItems(db, setId);
    for (const d of ["2026-12-01", "2026-12-08", "2026-12-15"])
      await db.insert(schema.seoAiObservation).values({ observedOn: d, method: "api", provider: "claude", model: "m", querySetId: setId, queryVersion: 1, itemId: items[0]!.id, query: items[0]!.query, mentionType: "absent", sources: [{ url: "https://argo-cd.readthedocs.io/", domain: "argo-cd.readthedocs.io" }] });
    await db.insert(schema.seoAiObservation).values({ observedOn: "2026-12-15", method: "api", provider: "perplexity", query: items[0]!.query, mentionType: "unavailable", unavailableReason: "503" });
    const before = rowsOf<{ body: string; version: number; status: string }>(await db.execute(sql`select body, version, status from post`));
    const r = await post({ action: "recommend" });
    expect(r.body).toMatchObject({ created: 4, refreshed: 0, reviewed: 0 });
    const recs = rowsOf<{ rule_key: string; category: string; review_status: string; article_id: string; problem: string; proposed_action: string; expected_impact: string }>(await db.execute(sql`select rule_key, category, review_status, article_id, problem, proposed_action, expected_impact from seo_recommendations order by rule_key`));
    expect(recs.map((x) => x.rule_key)).toEqual(["ai_answer.concise_answer", "ai_answer.original_findings", "ai_answer.provenance", "ai_answer.question_heading"]);
    for (const x of recs) {
      expect(x).toMatchObject({ category: "ai_answer", review_status: "pending", article_id: p!.id });
      expect(() => assertNoRankingPromise(x.problem, x.proposed_action, x.expected_impact)).not.toThrow();
    }
    const [ev] = rowsOf<{ value_text: string }>(await db.execute(sql`select value_text from seo_recommendation_evidence where metric = 'ai_answers_observed' limit 1`));
    expect(ev!.value_text).toMatch(/3 answered observation\(s\).*1 unavailable, not counted/);
    // A decision stays; a second run refreshes pending ones and makes no duplicate.
    await db.execute(sql`update seo_recommendations set review_status = 'rejected' where rule_key = 'ai_answer.provenance'`);
    expect((await post({ action: "recommend" })).body).toMatchObject({ created: 0, refreshed: 3, reviewed: 1 });
    expect(rowsOf(await db.execute(sql`select 1 from seo_recommendations`))).toHaveLength(4);
    expect(rowsOf<{ body: string; version: number; status: string }>(await db.execute(sql`select body, version, status from post`))).toEqual(before);
    expect(rowsOf(await db.execute(sql`select 1 from seo_drafts`))).toHaveLength(0);
    // Paused (setting, or the deployment's switch): nothing new; decisions and observations stay.
    await post({ action: "settings", patch: { recommendationsPaused: true } });
    expect((await post({ action: "recommend" })).body).toMatchObject({ paused: true });
    await post({ action: "settings", patch: { recommendationsPaused: false } });
    vi.stubEnv("SEO_AI_GEO_RECOMMENDATIONS_PAUSED", "on");
    expect(await getGeoSettings(db)).toMatchObject({ recommendationsPaused: true, pausedBy: "environment" });
    expect((await post({ action: "recommend" })).body).toMatchObject({ paused: true });
    expect(rowsOf(await db.execute(sql`select 1 from seo_recommendations where review_status = 'rejected'`))).toHaveLength(1);
  });

  it("skips a target page that is not verified (draft, redirected or missing)", async () => {
    const setId = await reviewedSet();
    const items = await geo.setItems(db, setId);
    for (const d of ["2026-12-01", "2026-12-08", "2026-12-15"]) await db.insert(schema.seoAiObservation).values({ observedOn: d, method: "api", provider: "claude", query: items[0]!.query, mentionType: "absent" });
    const r = await geo.generateGeoRecommendations(db, await getSeoSettings(), { now: NOW });
    expect(r.paused).toBe(false);
    if (!r.paused) {
      expect(r.evaluations.find((e) => e.query.startsWith("How do"))).toMatchObject({ verdict: "not_verified" });
      expect(r.evaluations.find((e) => e.query.startsWith("What is"))).toMatchObject({ verdict: "no_target" });
      expect(r.created).toBe(0);
    }
  });

  it("is for admins only", async () => {
    currentUser = AUTHOR;
    expect((await route.GET(req())).status).toBe(403);
    expect((await route.POST(req({ action: "recommend" }))).status).toBe(403);
    currentUser = ADMIN;
    const res = await route.GET(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ sets: [], approvals: [], report: { overall: { samples: 0, status: "no_data" } } });
  });
});

describe("migration 0137 (KAN-223)", () => {
  beforeEach(async () => {
    db = await freshDb();
  });
  afterEach(() => setDbForTests(undefined));
  const statements = (file: string) =>
    readFileSync(file, "utf8")
      .split("--> statement-breakpoint")
      .map((x) => x.trim())
      .filter(Boolean);
  const UP = path.resolve(migrationsDir(), "0137_seo_ai_geo.sql");
  const DOWN = path.resolve(migrationsDir(), "..", "rollback", "0137_seo_ai_geo.down.sql");
  const exec = async (file: string) => {
    for (const s of statements(file)) await db.execute(sql.raw(s));
  };
  const hasTable = async (n: string) => rowsOf(await db.execute(sql`select 1 from information_schema.tables where table_name = ${n}`)).length > 0;

  it("checks its values, applies twice, rolls back keeping dated observations and decisions, and applies again", async () => {
    await expect(db.execute(sql`insert into seo_ai_observation (observed_on, method, provider, query, mention_type) values ('2026-12-01', 'api', 'claude', 'q', 'zero')`)).rejects.toThrow();
    await expect(db.execute(sql`insert into seo_ai_observation (observed_on, method, provider, query, mention_type) values ('2026-12-01', 'api', 'claude', 'q', 'unavailable')`)).rejects.toThrow(); // needs a reason
    await expect(db.execute(sql`insert into seo_ai_query_set_item (set_id, query, intent) select gen_random_uuid(), 'q', 'vibes'`)).rejects.toThrow();
    await db.execute(sql`insert into seo_ai_query_set (version, label, status) values (1, 'v1', 'active')`);
    await expect(db.execute(sql`insert into seo_ai_query_set (version, label, status) values (2, 'v2', 'active')`)).rejects.toThrow(); // one active
    await db.execute(sql`insert into seo_ai_observation (observed_on, method, provider, query, mention_type, query_version) values ('2026-12-01', 'api', 'claude', 'q', 'absent', 1)`);
    await db.execute(sql`insert into seo_recommendations (fingerprint, category, rule_key, problem, proposed_action, analysis_date, priority_score, priority_band, confidence, expected_impact, review_status) values ('fp', 'ai_answer', 'ai_answer.provenance', 'p', 'a', '2026-12-10', 0.5, 'medium', 'low', 'e', 'rejected')`);
    await exec(UP);
    await exec(DOWN);
    for (const t of ["seo_ai_query_set", "seo_ai_query_set_item", "seo_ai_budget_approval", "seo_ai_collection_run"]) expect(await hasTable(t)).toBe(false);
    expect(rowsOf(await db.execute(sql`select query_version from seo_ai_observation`))).toEqual([{ query_version: 1 }]);
    expect(rowsOf(await db.execute(sql`select review_status from seo_recommendations`))).toEqual([{ review_status: "rejected" }]);
    expect(rowsOf(await db.execute(sql`select 1 from schema_migrations where name = '0137_seo_ai_geo.sql'`))).toHaveLength(0);
    await exec(UP);
    expect(await hasTable("seo_ai_query_set")).toBe(true);
    expect(rowsOf(await db.execute(sql`select count(*)::int as n from seo_ai_observation`))).toEqual([{ n: 1 }]);
  });
});
