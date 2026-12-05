import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { schema, setDbForTests, type Db } from "@/db";
import type { FetchResult } from "@/lib/seo-intel/crawler";
import type { Actor } from "@/lib/posts";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";
import { settingsInput } from "./seo-fixtures";

/**
 * Settings → AI & SEO → Robots.txt & AI crawlers (D-124): the AI crawler policy and extra robots.txt rules saved in
 * the admin over site.json's default. Precedence, the line-by-line validator, the confirmation for rules that block the
 * site or a sitemap, the live preview being the served file, robots.txt outside production, and the technical audit.
 */

vi.mock("server-only", () => ({}));
let host = "jithendar.com";
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host }), cookies: async () => ({ getAll: () => [], get: () => undefined }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
const admin: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
vi.mock("@/lib/session", () => ({ getSessionUser: async () => admin, requireRole: async () => admin, requireUser: async () => admin }));

const { AI_CRAWLERS, aiCrawlerAllowed, aiCrawlerPolicy, mergeAiCrawlerPolicy } = await import("@/lib/seo/ai-crawlers");
const { buildRobotsTxt, checkRobotsSettings, robotsTxt, ROBOTS_SITEMAPS } = await import("@/lib/seo/robots");
const { parseExtraRules } = await import("@/lib/seo/robots-rules");
const { effectiveAiCrawlerPolicy, robotsSettings, saveRobotsSettings, servedRobotsTxt } = await import("@/lib/seo/robots-settings");
const { parseRobots, robotsAllows } = await import("@/lib/seo-intel/crawler");
const { checkServedRobots, latestScan, runTechnicalScan } = await import("@/lib/seo-intel/technical");
const { GET: robotsRoute } = await import("@/app/robots.txt/route");
const { siteUrl } = await import("@/config/site");
const { broadcastInvalidate } = await import("@/lib/cache-bus");

const actor: Actor = { id: "admin", role: "admin", label: "admin@example.com" };
const ALL_ALLOW = { search: "allow", training: "allow" } as const;
const input = (o: Partial<Parameters<typeof saveRobotsSettings>[1]> = {}) => ({ search: "", training: "", overrides: {}, extraRules: "", confirmBlocking: false, ...o });
const served = async () => (await robotsRoute()).text();

let db: Db;
beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  broadcastInvalidate("integrations"); // the settings cached from the previous test's database
  host = "jithendar.com";
  vi.stubEnv("APP_ENV", "production");
});
afterEach(() => {
  vi.unstubAllEnvs();
  setDbForTests(undefined);
});

describe("precedence: site.json is the default, the admin's setting overrides it", () => {
  it("merges purpose by purpose, then per crawler; unknown tokens and values are ignored", () => {
    const siteJson = aiCrawlerPolicy({ aiCrawlers: { search: "allow", training: "block" } });
    expect(mergeAiCrawlerPolicy(siteJson, null)).toEqual({ search: "allow", training: "block" });
    expect(mergeAiCrawlerPolicy(siteJson, { search: "", training: "" })).toEqual({ search: "allow", training: "block" });
    expect(mergeAiCrawlerPolicy(siteJson, { training: "allow" })).toEqual({ search: "allow", training: "allow" });
    const p = mergeAiCrawlerPolicy(siteJson, { search: "block", overrides: { gptbot: "allow", "Claude-User": "allow", NoSuchBot: "block", CCBot: "maybe" as never } });
    expect(p).toEqual({ search: "block", training: "block", overrides: { GPTBot: "allow", "Claude-User": "allow" } });
    const byToken = (t: string) => aiCrawlerAllowed(AI_CRAWLERS.find((c) => c.token === t)!, p);
    expect([byToken("GPTBot"), byToken("ClaudeBot"), byToken("Claude-User"), byToken("OAI-SearchBot")]).toEqual([true, false, true, false]);
  });

  it("serves site.json's policy until something is saved, then the saved one, at once", async () => {
    expect(await effectiveAiCrawlerPolicy()).toEqual(aiCrawlerPolicy());
    expect(await served()).toBe(robotsTxt(true));
    await saveRobotsSettings(actor, input({ training: "block", overrides: { GPTBot: "allow" } }));
    expect(await effectiveAiCrawlerPolicy()).toEqual({ search: "allow", training: "block", overrides: { GPTBot: "allow" } });
    const r = parseRobots(await served());
    expect(robotsAllows(r, "/", "gptbot")).toBe(true);
    expect(robotsAllows(r, "/", "ccbot")).toBe(false);
    expect(robotsAllows(r, "/", "oai-searchbot")).toBe(true);
    expect(await served()).toContain("# AI crawlers: answer engines allowed, model training blocked. Exceptions: GPTBot allowed.");
    // Back to the default: empty choices.
    await saveRobotsSettings(actor, input());
    expect(await served()).toBe(robotsTxt(true));
  });

  it("purges Cloudflare's copy of /robots.txt on save (when Cloudflare is set up)", async () => {
    const { flushCdnPurge } = await import("@/lib/cdn-purge");
    await flushCdnPurge(); // nothing set up yet: drains what earlier saves queued
    vi.stubEnv("CLOUDFLARE_ZONE_ID", "0123456789abcdef0123456789abcdef");
    vi.stubEnv("CLOUDFLARE_API_TOKEN", "cf-token-secret-value-0123456789");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ success: true, errors: [], result: { id: "x" } }), { status: 200 }));
    try {
      await saveRobotsSettings(actor, input({ training: "block" }));
      expect((await flushCdnPurge())?.outcome.ok).toBe(true);
      expect(fetchSpy.mock.calls.map((c) => JSON.parse(String((c[1] as RequestInit).body)))).toEqual([{ files: [`${siteUrl()}/robots.txt`] }]);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("refuses non-admins and values that are not a choice", async () => {
    await expect(saveRobotsSettings({ ...actor, role: "author" }, input())).rejects.toMatchObject({ status: 403 });
    await expect(saveRobotsSettings(actor, input({ search: "sometimes" }))).rejects.toMatchObject({ status: 400, issues: [expect.stringMatching(/^Answer engines/)] });
    await expect(saveRobotsSettings(actor, input({ overrides: { NoSuchBot: "block" } }))).rejects.toMatchObject({ issues: ["NoSuchBot: not a known AI crawler."] });
  });
});

describe("the extra rules validator", () => {
  it("accepts the four fields in any case, comments and blank lines", () => {
    const { groups, errors } = parseExtraRules("# keep tools out of drafts\nuser-agent: *\n\nDISALLOW: /drafts/   # unpublished\nAllow: /drafts/public$\n\nUser-Agent: AhrefsBot\nUser-agent: SemrushBot\ncrawl-delay: 10\r\nDisallow:\n");
    expect(errors).toEqual([]);
    expect(groups.map((g) => [g.agents.map((a) => a.name), g.rules.map((r) => `${r.key}: ${r.value}`)])).toEqual([
      [["*"], ["Disallow: /drafts/", "Allow: /drafts/public$"]],
      [["AhrefsBot", "SemrushBot"], ["Crawl-delay: 10", "Disallow: "]],
    ]);
  });

  it("names the line of every problem", () => {
    const text = ["Disallow: /early", "User-agent: *", "Sitemap: https://x.example/s.xml", "Noindex: /x", "Disallow: drafts", "Allow:", "Crawl-delay: soon", "Crawl-delay: 5", "Crawl-delay: 6", "just words", "User-agent: bad bot!", "User-agent: Lonely"].join("\n");
    expect(parseExtraRules(text).errors.map((e) => e.message)).toEqual([
      "Line 1: Disallow must come after a User-agent line that names the crawlers it is for.",
      "Line 3: Sitemap lines are added by the site; remove this one.",
      "Line 4: “Noindex” is not allowed here. Use only User-agent, Allow, Disallow and Crawl-delay.",
      "Line 5: Disallow needs a path that starts with /, for example /drafts/, without spaces.",
      "Line 6: Allow needs a path that starts with /, for example /drafts/, without spaces.",
      "Line 7: Crawl-delay is a number of seconds, for example 10.",
      "Line 9: these crawlers already have a Crawl-delay.",
      "Line 10: write “Field: value”, for example “Disallow: /drafts/”.",
      "Line 11: “bad bot!” is not a crawler name (letters, digits, “.”, “_” and “-”, or * for every crawler).",
      "Line 12: User-agent Lonely has no Allow, Disallow or Crawl-delay line after it.",
    ]);
    expect(parseExtraRules("User-agent: *\nDisallow: /x\n".repeat(800)).errors[0]).toEqual({ line: 0, message: "The extra rules are longer than 10,000 characters." });
  });

  it("refuses an Allow for an AI crawler the policy blocks, and the save refuses any error with its line", async () => {
    const policy = mergeAiCrawlerPolicy(aiCrawlerPolicy(), { training: "block" });
    expect(checkRobotsSettings({ policy, extraRules: "User-agent: GPTBot\nAllow: /blog/" }).errors.map((e) => e.message)).toEqual([
      "Line 2: GPTBot is blocked by the AI crawler policy above, so an Allow for it would contradict the policy. Allow it there (an exception) instead.",
    ]);
    expect(checkRobotsSettings({ policy, extraRules: "User-agent: GPTBot\nDisallow: /blog/" }).errors).toEqual([]);
    await expect(saveRobotsSettings(actor, input({ extraRules: "User-agent: *\nDisalow: /x" }))).rejects.toMatchObject({ status: 400, message: "The extra robots.txt rules have errors.", issues: ["Line 2: “Disalow” is not allowed here. Use only User-agent, Allow, Disallow and Crawl-delay."] });
    expect((await robotsSettings()).extraRules).toBe("");
  });
});

describe("robots.txt with extra rules", () => {
  const build = (extraRules: string, policy = aiCrawlerPolicy()) => buildRobotsTxt({ indexable: true, origin: "https://jithendar.com", policy, extraRules });

  it("gives every crawler one group: * rules reach every allowed crawler, never a blocked one", () => {
    const policy = mergeAiCrawlerPolicy(aiCrawlerPolicy(), { training: "block" });
    const txt = build("User-agent: *\nDisallow: /drafts/\nAllow: /drafts/public\n\nUser-agent: AhrefsBot\nCrawl-delay: 10\n\nUser-agent: claudebot\nDisallow: /x/", policy);
    const agents = [...txt.matchAll(/^User-agent: (.+)$/gm)].map((m) => m[1]!.toLowerCase());
    expect(new Set(agents).size).toBe(agents.length);
    const r = parseRobots(txt);
    for (const agent of ["googlebot", "oai-searchbot", "ahrefsbot"]) {
      expect(robotsAllows(r, "/drafts/x", agent), agent).toBe(false);
      expect(robotsAllows(r, "/drafts/public", agent), agent).toBe(true);
      expect(robotsAllows(r, "/api/x", agent), agent).toBe(false);
      expect(robotsAllows(r, "/blog/x", agent), agent).toBe(true);
    }
    // A blocked crawler keeps Disallow: / and takes no Allow from the * rules.
    expect(robotsAllows(r, "/drafts/public", "gptbot")).toBe(false);
    expect(txt).toContain("User-agent: ClaudeBot\nDisallow: /\nDisallow: /x/\n");
    expect(txt).toContain("# Other crawlers\nUser-agent: AhrefsBot\nAllow: /\nDisallow: /api/\nDisallow: /drafts/\nAllow: /drafts/public\nCrawl-delay: 10\n");
    expect(txt.trimEnd().split("\n").slice(-2)).toEqual(ROBOTS_SITEMAPS.map((p) => `Sitemap: https://jithendar.com${p}`));
  });

  it("drops the generated Allow: / where a group disallows /, so the block is not cancelled by the tie rule", () => {
    const r = parseRobots(build("User-agent: *\nDisallow: /\n\nUser-agent: Googlebot\nAllow: /"));
    expect(robotsAllows(r, "/", "somebot")).toBe(false);
    expect(robotsAllows(r, "/blog/x", "oai-searchbot")).toBe(false);
    expect(robotsAllows(r, "/blog/x", "googlebot")).toBe(true); // its own Allow: / wins the tie, as written
  });

  it("with no extra rules and site.json's policy is byte for byte the file served before D-124", () => {
    const before = ["User-agent: *", "Allow: /", "Disallow: /api/", "", "# AI crawlers: answer engines allowed, model training allowed.", ...AI_CRAWLERS.flatMap((c) => [`User-agent: ${c.token}`, "Allow: /", "Disallow: /api/", ""]), ...ROBOTS_SITEMAPS.map((p) => `Sitemap: https://jithendar.com${p}`), ""].join("\n");
    expect(build("", ALL_ALLOW)).toBe(before);
  });
});

describe("rules that block the whole site or a sitemap need a confirmation", () => {
  const blocking = (extraRules: string) => checkRobotsSettings({ policy: aiCrawlerPolicy(), extraRules }).blocking.map((b) => `${b.agent} ${b.path}`);
  const xml = ROBOTS_SITEMAPS.filter((p) => p.endsWith(".xml"));
  const everything = (agent: string) => [`${agent} /`, ...ROBOTS_SITEMAPS.map((p) => `${agent} ${p}`)];

  it("finds them for * and for a search engine with its own group, judged after the merge", () => {
    expect(blocking("User-agent: *\nDisallow: /drafts/")).toEqual([]);
    expect(blocking("User-agent: *\nDisallow: /")).toEqual(everything("*"));
    expect(blocking("User-agent: *\nDisallow: /*.xml$")).toEqual(xml.map((p) => `* ${p}`));
    expect(blocking("User-agent: *\nDisallow: /news-sitemap")).toEqual(["* /news-sitemap.xml"]);
    expect(blocking("User-agent: googlebot\nDisallow: /")).toEqual(everything("Googlebot"));
    expect(blocking("User-agent: Bingbot\nDisallow: /sitemap.xml")).toEqual(["Bingbot /sitemap.xml"]);
    expect(blocking("User-agent: AhrefsBot\nDisallow: /")).toEqual([]); // not a search engine
    expect(blocking(`User-agent: *\nDisallow: /\nAllow: /$\n${ROBOTS_SITEMAPS.map((p) => `Allow: ${p}`).join("\n")}`)).toEqual([]);
  });

  it("refuses to save them without the confirmation, saves with it, and asks again only for a new block", async () => {
    const rules = "User-agent: *\nDisallow: /*.xml$";
    await expect(saveRobotsSettings(actor, input({ extraRules: rules }))).rejects.toMatchObject({ status: 400, issues: xml.map((p) => `Blocks every crawler from the sitemap ${p}.`) });
    expect(await served()).not.toContain("/*.xml$");
    await saveRobotsSettings(actor, input({ extraRules: rules, confirmBlocking: true }));
    expect(await served()).toContain("Disallow: /*.xml$");
    // Changing something else keeps a confirmed block without asking again…
    await saveRobotsSettings(actor, input({ extraRules: rules, training: "block" }));
    // …a new block asks again.
    await expect(saveRobotsSettings(actor, input({ extraRules: `${rules}\n\nUser-agent: Googlebot\nDisallow: /` }))).rejects.toMatchObject({ issues: ["Blocks Googlebot from the whole site (/).", ...ROBOTS_SITEMAPS.map((p) => `Blocks Googlebot from the sitemap ${p}.`)] });
    const entries = await db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "seo.robots"));
    expect(entries.map((e) => [e.severity, e.target])).toEqual([["warning", "/robots.txt"], ["warning", "/robots.txt"]]);
  });

  it("goes through the form's action: fields, exceptions and the checkbox", async () => {
    const { saveRobotsAction } = await import("@/app/admin/settings/sections/robots-actions");
    const form = (o: Record<string, string>) => {
      const f = new FormData();
      for (const [k, v] of Object.entries({ search: "", training: "block", extraRules: "User-agent: *\nDisallow: /", ...Object.fromEntries(AI_CRAWLERS.map((c) => [`override.${c.token}`, ""])), "override.GPTBot": "allow", ...o })) f.set(k, v);
      return f;
    };
    const refused = await saveRobotsAction({}, form({}));
    expect(refused.error).toMatch(/Tick the confirmation/);
    const ok = await saveRobotsAction({}, form({ confirmBlocking: "true" }));
    expect(ok.ok).toMatch(/^Saved/);
    expect(ok.confirmedBlocking).toEqual(["* /", ...ROBOTS_SITEMAPS.map((p) => `* ${p}`)]);
    expect(await robotsSettings()).toMatchObject({ aiCrawlers: { search: "", training: "block", overrides: { GPTBot: "allow" } }, extraRules: "User-agent: *\nDisallow: /" });
  });
});

describe("the live preview is the served file", () => {
  it("renders, for the saved settings, exactly what /robots.txt serves in production", async () => {
    const setting = { search: "block" as const, training: "" as const, overrides: { "Claude-User": "allow" as const } };
    const extraRules = "user-agent: *\nDisallow: /drafts/   \n\nUser-agent: AhrefsBot\nCrawl-delay: 10\n";
    await saveRobotsSettings(actor, input({ ...setting, extraRules }));
    const body = await served();
    // What the form computes as you type (RobotsSettings.tsx): the same pure builder, on the same inputs.
    expect(buildRobotsTxt({ indexable: true, origin: siteUrl(), policy: mergeAiCrawlerPolicy(aiCrawlerPolicy(), setting), extraRules })).toBe(body);
    // And what the section draws once saved.
    const { default: RobotsSection } = await import("@/app/admin/settings/sections/robots");
    const html = renderToStaticMarkup(await RobotsSection());
    const pre = /<pre data-testid="robots-preview"[^>]*>([\s\S]*?)<\/pre>/.exec(html)![1]!;
    const unescape = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, "&");
    expect(unescape(pre)).toBe(body);
    expect(body).toContain("User-agent: Claude-User\nAllow: /\nDisallow: /api/\nDisallow: /drafts/\n");
    expect(html).toContain("Answer engines (AI search and citations)");
    // UI polish phase 5: the exceptions table opens because one is set; the preview is folded until asked for.
    expect(html).toMatch(/<details open=""[^>]*>\s*<summary[^>]*>Per-crawler exceptions <span[^>]*>\(1 set\)/);
    expect(html).toMatch(/<details class="space-y-2"><summary id="robots-preview-title"[^>]*>Preview robots.txt/);
  });

  it("folds the per-crawler exceptions while none is set (UI polish phase 5)", async () => {
    await saveRobotsSettings(actor, input({ search: "", training: "", overrides: {}, extraRules: "" }));
    const { default: RobotsSection } = await import("@/app/admin/settings/sections/robots");
    const html = renderToStaticMarkup(await RobotsSection());
    expect(html).toMatch(/<details class="space-y-2"><summary[^>]*>Per-crawler exceptions <span[^>]*>\(none set\)/);
    expect(html).toContain('name="override.GPTBot"'); // still in the form, so saving keeps it
  });
});

describe("outside production", () => {
  it("serves the same open robots.txt as before, whatever is saved", async () => {
    await saveRobotsSettings(actor, input({ search: "block", training: "block", extraRules: "User-agent: *\nDisallow: /", confirmBlocking: true }));
    expect(await served()).toContain("Disallow: /\n");
    host = "staging.jithendar.com";
    expect(await served()).toBe("User-agent: *\nAllow: /\n");
    host = "jithendar.com";
    vi.stubEnv("APP_ENV", "staging");
    expect(await served()).toBe("User-agent: *\nAllow: /\n");
    expect(await servedRobotsTxt(false)).toBe("User-agent: *\nAllow: /\n");
    expect(robotsTxt(false)).toBe("User-agent: *\nAllow: /\n");
    expect((await robotsRoute()).headers.get("cache-control")).toBe("public, max-age=3600");
  });
});

describe("the technical audit verifies the effective policy", () => {
  const ORIGIN = "https://jithendar.com";
  const page = (title: string) => `<html><head><title>${title} page title here</title><meta name="description" content="d"><link rel="canonical" href="${ORIGIN}/"></head><body><main><h1>x</h1></main></body></html>`;
  const fetcherServing = (robots: string) => async (url: string): Promise<FetchResult> => {
    const path = new URL(url).pathname;
    const body = path === "/robots.txt" ? robots : path === "/sitemap.xml" ? `<urlset><url><loc>${ORIGIN}/</loc></url></urlset>` : path === "/" ? page("Home") : "";
    return { url, finalUrl: url, status: body ? 200 : 404, headers: { "content-type": path === "/robots.txt" ? "text/plain" : "text/html" }, body, redirects: [], truncated: false };
  };
  async function scan(robots: string, expectedRobots?: string | null) {
    const { saveSeoSettings, getSeoSettings } = await import("@/lib/seo-intel/settings");
    await saveSeoSettings(settingsInput(), "admin");
    const ctx = { db, settings: await getSeoSettings(), stats: { apiRequests: 0, retries: 0 }, correlationId: "c", payload: { type: "technical_scan" as const, trigger: "manual" as const }, now: new Date(), deps: { sleep: async () => {}, env: { SITE_URL: ORIGIN }, fetchImpl: (async () => new Response("{}")) as unknown as typeof fetch }, heartbeat: async () => {} };
    await runTechnicalScan(ctx, { fetcher: fetcherServing(robots), expectedRobots });
    return (await latestScan({ limit: 500 }))!.issues.filter((i) => i.check === "ai_crawlers" || i.check === "robots_txt");
  }

  it("checks robots.txt against the admin's policy, not only site.json's", async () => {
    await saveRobotsSettings(actor, input({ training: "block", overrides: { GPTBot: "allow" } }));
    const now = await servedRobotsTxt(true);
    const ok = await scan(now, now);
    expect(ok.filter((i) => i.severity !== "info")).toEqual([]);
    expect(ok.find((i) => i.check === "ai_crawlers")!.message).toMatch(/^AI crawler policy: answer engines allow, model training block \(exceptions: GPTBot allow\)\./);
    // The file site.json alone would produce: every training crawler but GPTBot is allowed against the policy.
    const stale = await scan(robotsTxt(true, aiCrawlerPolicy()), now);
    const wrong = stale.filter((i) => i.check === "ai_crawlers" && i.severity !== "info").map((i) => i.detail);
    expect(wrong.map((d) => (d as { token: string }).token).sort()).toEqual(AI_CRAWLERS.filter((c) => c.purpose === "training" && c.token !== "GPTBot").map((c) => c.token).sort());
    expect(stale.find((i) => i.check === "robots_txt")).toMatchObject({ severity: "warning", message: expect.stringMatching(/not the one the site's settings produce/) });
  });

  it("tells a stale or changed robots.txt from lines added in front of the site", () => {
    const want = "User-agent: *\nAllow: /\n";
    expect(checkServedRobots("User-agent: *\r\nAllow: /   \r\n", want, "u")).toEqual([]);
    expect(checkServedRobots("# Content-Signal from the CDN\nUser-agent: *\nAllow: /\n", want, "u")).toMatchObject([{ severity: "info" }]);
    expect(checkServedRobots("User-agent: *\nDisallow: /\n", want, "u")).toMatchObject([{ severity: "warning", check: "robots_txt" }]);
  });
});
