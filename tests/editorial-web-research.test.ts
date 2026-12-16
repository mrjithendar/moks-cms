/**
 * D-191 web research, the web app's side: the researcher's live Google searches (DataForSEO SERP), the official-site
 * check, the hosts a run may fetch, the spend, and the research gate counting only official pages found on the web.
 *
 * Mocked vs live:
 * - REAL: PGlite Postgres with every migration, the settings, the job rows, saveResearch and its gate.
 * - MOCKED: DataForSEO (a fetch stub passed as fetchImpl). The SEO agent is not running (its extra documentation hosts
 *   are read as none).
 * - NOT COVERED HERE: the agent's tools (seo-agent/tests/test_web_research.py), a real Google search.
 */
import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

const web = await import("@/lib/editorial/web-research");
const briefs = await import("@/lib/editorial/research-briefs");
const research = await import("@/lib/editorial/research");
const cal = await import("@/lib/seo-intel/calendar");
const { getSeoSettings, saveSeoSettings } = await import("@/lib/seo-intel/settings");
const { monthSpend } = await import("@/lib/seo-intel/dataforseo");

const RUN = "11111111-2222-4333-8444-555555555555";
const CREDS = { DATAFORSEO_LOGIN: "test", DATAFORSEO_PASSWORD: "test" };
let db: Db;
let requests: { keyword: string; engine: string }[] = [];

/** A DataForSEO SERP answer with these organic results (and one paid result, which is never kept); `bing` answers Bing's. */
function serp(urls: string[], cost = 0.002, bing?: string[]): typeof fetch {
  return (async (u: string | URL, init?: RequestInit) => {
    const engine = String(u).includes("/serp/bing/") ? "bing" : "google";
    requests.push({ ...(JSON.parse(String(init?.body)) as { keyword: string }[])[0]!, engine });
    const list = engine === "bing" && bing ? bing : urls;
    const items = [{ type: "paid", url: "https://ads.example.com/" }, ...list.map((url, i) => ({ type: "organic", rank_group: i + 1, url, domain: new URL(url).hostname, title: `Result ${i + 1}`, description: "about it" }))];
    return new Response(JSON.stringify({ status_code: 20000, status_message: "Ok.", cost, tasks: [{ status_code: 20000, status_message: "Ok.", cost, result: [{ items }] }] }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}

async function enable(over: Partial<Awaited<ReturnType<typeof research.getResearchSettings>>> = {}) {
  await research.saveResearchSettings({ webSearch: true, ...over }, "admin");
  const seo = await getSeoSettings();
  await saveSeoSettings({ ...seo, dataforseo: { ...seo.dataforseo, enabled: true, monthlyBudgetUsd: 5 } } as never, "admin");
}

beforeEach(async () => {
  db = await freshDb();
  setDbForTests(db);
  requests = [];
});

describe("web research helpers (pure)", () => {
  it("count a site once however many of its hosts were read", () => {
    expect(web.siteOf("developers.openai.com")).toBe("openai.com");
    expect(web.siteOf("www.openai.com")).toBe("openai.com");
    expect(web.siteOf("docs.aws.amazon.com")).toBe("amazon.com");
    expect(web.siteOf("www.gov.uk")).toBe("gov.uk");
    expect(web.siteOf("news.bbc.co.uk")).toBe("bbc.co.uk");
  });

  it("keep https organic results only and never take Wikipedia or social media for an official site", () => {
    const results = web.organicResults([
      { type: "paid", url: "https://ads.example.com/" },
      { type: "organic", rank_group: 1, url: "https://en.wikipedia.org/wiki/OpenAI", title: "OpenAI - Wikipedia" },
      { type: "organic", rank_group: 2, url: "http://insecure.example.com/" },
      { type: "organic", rank_group: 3, url: "https://openai.com/", title: "OpenAI" },
    ]);
    expect(results.map((r) => r.domain)).toEqual(["en.wikipedia.org", "openai.com"]);
    expect(web.officialFrom(results)?.domain).toBe("openai.com");
    expect(web.officialFrom([])).toBeNull();
  });

  it("count a page found on the web only when it is official; given and earlier sources count as before", () => {
    const found = { hosts: ["blog.example.com", "openai.com"], officialSites: ["openai.com"] };
    const docs = ["kubernetes.io"];
    expect(web.countsAsIndependent("https://blog.example.com/gpt", found, docs, [])).toBe(false);
    expect(web.countsAsIndependent("https://blog.example.com/gpt", found, docs, ["blog.example.com"])).toBe(true); // the topic's own source
    expect(web.countsAsIndependent("https://openai.com/index/x", found, docs, [])).toBe(true);
    expect(web.countsAsIndependent("https://developers.openai.com/api/docs/models", found, docs, [])).toBe(true);
    expect(web.countsAsIndependent("https://www.bleepingcomputer.com/x", found, docs, [])).toBe(true); // not from web search
  });

  it("treat this site's own full URL as its path, and count subdomains of one site once", () => {
    expect(briefs.ownPath("https://jithendar.com/news/october-2026-tech-roundup", "jithendar.com")).toBe("/news/october-2026-tech-roundup");
    expect(briefs.ownPath("https://www.jithendar.com/news/x/", "jithendar.com")).toBe("/news/x");
    expect(briefs.ownPath("https://openai.com/x", "jithendar.com")).toBe("https://openai.com/x");
    const sources = [
      { id: "s1", url: "https://openai.com/index/introducing-gpt-6-3-astra" },
      { id: "s2", url: "https://developers.openai.com/api/docs/models" },
      { id: "s3", url: "https://blog.example.com/gpt" },
      { id: "s4", url: "/news/october-2026-tech-roundup" },
    ] as never[];
    const claims = [{ verified: true, sourceIds: ["s1", "s2"] }, { verified: true, sourceIds: ["s3"] }, { verified: true, sourceIds: ["s4"] }] as never[];
    // Hosts, as since D-152 (D-193): the docs host and the announcement host are two sources.
    expect(briefs.independentSources(claims, sources)).toBe(4);
    expect(briefs.independentSources(claims, sources, (u) => !u.includes("blog.example.com"))).toBe(3);
  });
});

describe("web search and official sites (D-191)", () => {
  it("is refused while the switch is off, or DataForSEO is off or has no credentials", async () => {
    await expect(web.webSearchCallback({ runId: RUN, query: "GPT-6.3 Astra" }, { env: CREDS, fetchImpl: serp([]) })).rejects.toMatchObject({ status: 409, code: "disabled" });
    await research.saveResearchSettings({ webSearch: true }, "admin");
    await expect(web.webSearchCallback({ runId: RUN, query: "GPT-6.3 Astra" }, { env: CREDS, fetchImpl: serp([]) })).rejects.toMatchObject({ status: 409, code: "disabled" });
    await enable();
    await expect(web.webSearchCallback({ runId: RUN, query: "GPT-6.3 Astra" }, { env: {}, fetchImpl: serp([]) })).rejects.toMatchObject({ status: 409, code: "not_configured" });
    expect(requests).toEqual([]);
  });

  it("searches Google, records the run's results and cost, and opens only their hosts to the run", async () => {
    await enable();
    const r = await web.webSearchCallback({ runId: RUN, query: "GPT-6.3 Astra announcement" }, { env: CREDS, fetchImpl: serp(["https://openai.com/index/introducing-gpt-6-3-astra", "https://blog.example.com/gpt", "https://news.example.org/astra"]) });
    expect(r.results.map((x) => x.url)).toEqual(["https://openai.com/index/introducing-gpt-6-3-astra", "https://blog.example.com/gpt", "https://news.example.org/astra"]);
    expect(requests).toEqual([expect.objectContaining({ keyword: "GPT-6.3 Astra announcement", depth: 10, engine: "google" })]); // enough results: no Bing
    const [job] = rowsOf<{ job_type: string; correlation_id: string; status: string; detail: { kind: string; costUsd: number } }>(await db.execute(sql`select job_type, correlation_id, status, detail from seo_sync_jobs`));
    expect(job).toMatchObject({ job_type: "dataforseo_research", correlation_id: RUN, status: "succeeded", detail: { kind: "search", costUsd: 0.002 } });
    expect(await monthSpend(db)).toBeCloseTo(0.002);
    expect(await web.runWebFindings(RUN, db)).toEqual({ hosts: ["openai.com", "blog.example.com", "news.example.org"], officialSites: [] });
    expect(await web.runWebFindings("another-run", db)).toEqual({ hosts: [], officialSites: [] });
  });

  it("confirms a vendor's official site from Google's first usable result", async () => {
    await enable();
    const r = await web.officialSiteCallback({ runId: RUN, name: "OpenAI" }, { env: CREDS, fetchImpl: serp(["https://en.wikipedia.org/wiki/OpenAI", "https://www.openai.com/"]) });
    expect(r).toMatchObject({ name: "OpenAI", site: "openai.com" });
    expect((await web.runWebFindings(RUN, db)).officialSites).toEqual(["openai.com"]);
    const none = await web.officialSiteCallback({ runId: RUN, name: "Nobody" }, { env: CREDS, fetchImpl: serp(["https://en.wikipedia.org/wiki/Nobody"]) });
    expect(none.site).toBeNull();
  });

  it("stops at the owner's searches-per-research cap", async () => {
    await enable({ webSearchMaxPerRun: 1 });
    await web.webSearchCallback({ runId: RUN, query: "first" }, { env: CREDS, fetchImpl: serp(["https://openai.com/"]) });
    await expect(web.webSearchCallback({ runId: RUN, query: "second" }, { env: CREDS, fetchImpl: serp(["https://openai.com/"]) })).rejects.toMatchObject({ status: 429, code: "limit" });
    await web.webSearchCallback({ runId: "other-run", query: "first" }, { env: CREDS, fetchImpl: serp(["https://openai.com/"]) });
    expect(requests.map((r) => r.engine)).toEqual(["google", "bing", "google", "bing"]); // one result each: Bing asked too
  });

  it("lets a run fetch the site its topic was created from, and only that run (D-303)", async () => {
    // The KWOK topic came from a CNCF blog post; cncf.io is no documentation site, so the researcher could not read it.
    const id = (await cal.createItemWithMeta({ title: "KWOK: Simulate Thousands of Nodes", category: "kubernetes" }, { source: "discovery", brief: { collection: "news", sources: [{ url: "https://www.cncf.io/blog/2026/12/10/kwok" }, { url: "/blog/own-article" }, { url: "http://plain.example.com/x" }] } }))!;
    await db.execute(sql`insert into seo_flow_runs (run_id, flow_name, target_id, status, triggered_by, calendar_ids) values (${RUN}, 'content_research_agent_flow', ${id}, 'running', 'manual', ${sql`array[${id}]::text[]`})`);
    expect(await web.runTopicSourceHosts(RUN, db)).toEqual(["cncf.io"]); // https only; this site's paths left out
    expect(await web.runTopicSourceHosts("22222222-2222-4333-8444-555555555555", db)).toEqual([]);
  });

  it("counts only official pages found on the web towards the research minimum", async () => {
    await enable({ minSourcesNews: 2 });
    const id = (await cal.createItemWithMeta({ title: "GPT-6.3 Astra: What to Check Before You Switch", category: "ai" }, { source: "discovery", brief: { collection: "news", sources: [{ url: "https://openai.com/index/introducing-gpt-6-3-astra" }] } }))!;
    await web.webSearchCallback({ runId: RUN, query: "GPT-6.3 Astra" }, { env: CREDS, fetchImpl: serp(["https://blog.example.com/gpt", "https://news.example.org/astra"]) });
    const body = (sources: { id: string; url: string }[], claims: { id: string; sourceIds: string[] }[]) => ({
      calendarId: id,
      runId: RUN,
      status: "complete",
      sources: sources.map((s) => ({ ...s, title: s.url })),
      claims: claims.map((c) => ({ ...c, claim: `claim ${c.id}`, verified: true, support: "supported" })),
    });
    const blogsOnly = await briefs.saveResearch(body([{ id: "s1", url: "https://blog.example.com/gpt" }, { id: "s2", url: "https://news.example.org/astra" }], [{ id: "c1", sourceIds: ["s1"] }, { id: "c2", sourceIds: ["s2"] }]));
    expect(blogsOnly).toMatchObject({ status: "insufficient", independent: 0, required: 2 });
    expect(blogsOnly.error).toContain("not official, so not counted: blog.example.com, news.example.org");

    await web.officialSiteCallback({ runId: RUN, name: "OpenAI" }, { env: CREDS, fetchImpl: serp(["https://openai.com/"]) });
    const withVendor = await briefs.saveResearch(
      body(
        [{ id: "s1", url: "https://openai.com/index/introducing-gpt-6-3-astra" }, { id: "s2", url: "https://developers.openai.com/api/docs/models" }, { id: "s3", url: "https://blog.example.com/gpt" }, { id: "s4", url: "https://jithendar.com/news/does-not-exist" }],
        [{ id: "c1", sourceIds: ["s1"] }, { id: "c2", sourceIds: ["s2"] }, { id: "c3", sourceIds: ["s3"] }, { id: "c4", sourceIds: ["s4"] }],
      ),
    );
    // openai.com and developers.openai.com (two official hosts); the blog is not official; the site's own unpublished URL
    // is dropped as a path.
    expect(withVendor).toMatchObject({ status: "complete", independent: 2 });
    expect(withVendor.attribution.dropped.sources.map((s) => s.url)).toEqual(["/news/does-not-exist"]);
  });

  it("follows Google's redirect links to the page, and asks Bing when Google leaves too few results (D-193)", async () => {
    await enable();
    const goto = (n: number) => `https://google.com/goto?url=CAES${n}&gsessionid=x`;
    const hops: string[] = [];
    const redirectFetch = (async (u: string | URL) => {
      const url = String(u);
      hops.push(url);
      if (url === goto(1)) return new Response(null, { status: 301, headers: { location: `https://www.google.com/goto?url=CAES1` } });
      if (url === "https://www.google.com/goto?url=CAES1") return new Response(null, { status: 302, headers: { location: "https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_accounts_invites.html" } });
      if (url === goto(2)) return new Response(null, { status: 302, headers: { location: "javascript:alert(1)" } });
      return new Response("no", { status: 200 });
    }) as typeof fetch;
    const r = await web.webSearchCallback(
      { runId: RUN, query: "AWS Organizations one-time passcode" },
      { env: CREDS, redirectFetch, fetchImpl: serp([goto(1), goto(2), goto(3)], 0.002, ["https://aws.amazon.com/about-aws/whats-new/2026/12/aws-orgs-otp", "https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_accounts_invites.html"]) },
    );
    expect(r.results.map((x) => x.url)).toEqual(["https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_accounts_invites.html", "https://aws.amazon.com/about-aws/whats-new/2026/12/aws-orgs-otp"]);
    expect(requests.map((x) => x.engine)).toEqual(["google", "bing"]);
    expect((await web.runWebFindings(RUN, db)).hosts).toEqual(["docs.aws.amazon.com", "aws.amazon.com"]);
    expect(hops).toContain("https://www.google.com/goto?url=CAES1");
    expect(await web.resolveRedirectLink("https://openai.com/x")).toBe("https://openai.com/x"); // not a redirect link
  });

  it("confirms an official site only where Google and Bing agree", async () => {
    await enable();
    // Google's order was unreliable (a trading site first for "OpenAI"): Bing must show the same site.
    const r = await web.officialSiteCallback({ runId: RUN, name: "OpenAI" }, { env: CREDS, fetchImpl: serp(["https://www.mql5.com/en/market", "https://openai.com/"], 0.002, ["https://openai.com/", "https://x.com/OpenAI"]) });
    expect(r).toMatchObject({ site: "openai.com" });
    const none = await web.officialSiteCallback({ runId: RUN, name: "Odd" }, { env: CREDS, fetchImpl: serp(["https://www.mql5.com/en/market"], 0.002, ["https://odd.example.com/"]) });
    expect(none.site).toBeNull();
    const bingOnly = await web.officialSiteCallback({ runId: RUN, name: "AWS" }, { env: CREDS, fetchImpl: serp([], 0.002, ["https://aws.amazon.com/"]) });
    expect(bingOnly).toMatchObject({ site: "amazon.com" });
  });
});

describe("an official site must be about the name (2026-12-14, KWOK)", () => {
  const r = (domain: string, title: string, description = "") => ({ position: 1, url: `https://${domain}/`, domain, title, description });
  it("skips a site that never mentions the name", async () => {
    const { officialFromBoth } = await import("@/lib/editorial/web-research");
    const pinball = r("store.american-pinball.com", "News – American Pinball");
    const kwok = r("kwok.sigs.k8s.io", "KWOK", "Kubernetes WithOut Kubelet");
    expect(officialFromBoth([pinball, kwok], [pinball, kwok], "KWOK")?.domain).toBe("kwok.sigs.k8s.io");
    expect(officialFromBoth([pinball], [pinball], "KWOK")).toBeNull();
    expect(officialFromBoth([r("openai.com", "OpenAI")], [r("openai.com", "OpenAI")], "OpenAI")?.domain).toBe("openai.com");
  });
});
