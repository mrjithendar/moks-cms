import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDbForTests } from "@/db";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));

const areas = await import("@/lib/settings-areas");
const integrations = await import("@/lib/editorial/integrations");

describe("Editorial calendar, AI & SEO and Integrations (D-149, regrouped by D-154)", () => {
  const ids = (c: string) => areas.SETTINGS_SECTIONS.filter((s) => s.category === c).map((s) => s.id);

  it("Editorial calendar holds the editorial workflow under its six headings, in order, and no credential", () => {
    const sections = areas.SETTINGS_SECTIONS.filter((s) => s.category === "editorial");
    for (const id of ["topic-discovery", "x-topic-spikes", "content-fetching", "topics", "ai", "media-generation", "media-limits", "media-ai-label", "media-alt-text", "editorial-publishing", "promotion", "reports", "editorial-history"]) expect(ids("editorial"), id).toContain(id);
    for (const s of sections) expect(s.subgroup, s.id).toBeTruthy();
    const order = areas.EDITORIAL_SUBGROUPS.map((g) => g.id) as string[];
    const seen = sections.map((s) => order.indexOf(s.subgroup!));
    expect(seen).toEqual([...seen].sort((a, b) => a - b)); // listed heading by heading
    expect(new Set(sections.map((s) => s.subgroup))).toEqual(new Set(order)); // every heading has something
    for (const id of ["x-api", "llm", "seo-agent", "search-console", "rag-connection", "crewai-repository", "dataforseo"]) expect(ids("editorial"), id).not.toContain(id);
  });

  it("AI & SEO holds the product-level AI and SEO settings, Integrations their connections", () => {
    for (const id of ["agent-limits", "runs", "ask-the-blog", "mcp", "scoring", "content", "crawler", "schedules", "robots", "verification", "indexnow", "ml", "rag"]) expect(ids("ai-seo"), id).toContain(id);
    for (const id of ["llm", "seo-agent", "x-api", "search-console", "dataforseo", "rag-connection", "embeddings", "crewai-repository"]) expect(ids("integrations"), id).toContain(id);
    // Every section of a category with headings has one of that category's headings.
    for (const s of areas.SETTINGS_SECTIONS) if (s.subgroup) expect(areas.subgroupsOf(s.category).map((g) => g.id), s.id).toContain(s.subgroup);
  });

  it("sends old category addresses to the category that has their settings now, with their query, so the section opens", () => {
    expect(areas.aliasedCategoryHref("agent", { section: "runs" })).toBe("/admin/settings/ai-seo?section=runs");
    // The alias keeps the query; the category page then sends ?section=llm on to Integrations (its own category).
    expect(areas.aliasedCategoryHref("ai", { section: "llm", scope: "day" })).toBe(`${areas.settingsCategoryHref("ai-seo")}?section=llm&scope=day`);
    expect(areas.aliasedCategoryHref("seo", {})).toBe("/admin/settings/ai-seo");
    expect(areas.aliasedCategoryHref("publishing", {})).toBe("/admin/calendar/settings?group=content"); // Content & publishing is the calendar's (D-164)
    expect(areas.aliasedCategoryHref("publishing", { section: "comments" })).toBe("/admin/calendar/settings?group=content&section=comments");
    expect(areas.aliasedCategoryHref("general", {})).toBeNull();
    for (const gone of ["ai", "agent", "assistants", "seo", "publishing"]) expect(areas.settingsCategory(gone), gone).toBeUndefined();
    expect(areas.settingsHref("mcp", "mcp-clients-h")).toBe("/admin/settings/ai-seo?section=mcp#mcp-clients-h");
    // Hybrid RAG is on AI & SEO's ML & retrieval page (D-317), and an old category address opens a section there at once.
    expect(areas.movedTo("/admin/integrations", { section: "rag" })).toBe("/admin/settings/ai-seo/ml-retrieval?section=rag");
    expect(areas.aliasedCategoryHref("seo", { section: "robots", ok: "Saved." })).toBe("/admin/settings/ai-seo/search-engines?section=robots&ok=Saved.");
  });
});

describe("service status and tests", () => {
  const env = { ...process.env };
  beforeEach(async () => {
    await freshDb();
    for (const k of ["LITELLM_BASE_URL", "LITELLM_API_KEY", "SEO_AGENT_URL", "DATAFORSEO_LOGIN", "DATAFORSEO_PASSWORD", "RAG_BEARER_TOKEN", "REDDIT_CLIENT_ID", "REDDIT_CLIENT_SECRET", "X_BEARER_TOKEN", "GOOGLE_SEO_SERVICE_ACCOUNT_JSON"]) delete process.env[k];
    process.env.SEO_ORCHESTRATOR = "legacy";
  });
  afterEach(() => {
    setDbForTests(undefined);
    process.env = { ...env };
    vi.unstubAllGlobals();
  });

  it("lists every service, says what is not configured, and offers Test only where a free live check exists", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 404 }));
    const rows = await integrations.integrationStatuses();
    expect(rows.map((r) => r.id)).toEqual([...integrations.INTEGRATIONS].filter((id) => rows.some((r) => r.id === id)));
    expect(new Set(rows.map((r) => r.id))).toEqual(new Set(integrations.INTEGRATIONS));
    for (const id of ["litellm", "dataforseo", "rag", "reddit", "x-api"] as const) expect(rows.find((r) => r.id === id)!.state, id).toBe("not configured");
    expect(rows.find((r) => r.id === "x-api")!.testable).toBe(false);
    expect(rows.find((r) => r.id === "dataforseo")!.testable).toBe(false);
    // Each is configured in Integrations (D-154); Reddit's credentials are the deployment's, its use is Promotion's.
    for (const r of rows) expect(areas.settingsSection(r.section)?.category, r.id).toBe(r.id === "reddit" ? "editorial" : "integrations");
  });

  it("tests DataForSEO with the free account endpoint, keeps the result, and never returns the login", async () => {
    process.env.DATAFORSEO_LOGIN = "me@example.com";
    process.env.DATAFORSEO_PASSWORD = "secret-password-123";
    const urls: string[] = [];
    const auths = new Set<string>();
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      urls.push(String(url));
      auths.add(String((init?.headers as Record<string, string>).Authorization));
      return String(url).endsWith("/appendix/user_data")
        ? Response.json({ status_code: 20000, tasks: [{ result: [{ money: { balance: 12.5 } }] }] })
        : Response.json({ status_code: 20000, tasks: [] });
    }) as typeof fetch;
    const r = await integrations.testIntegration("dataforseo", null, { fetchImpl });
    expect(r).toEqual({ ok: true, detail: "Login works; balance $12.50; data requests are accepted." });
    expect(urls).toEqual(["https://api.dataforseo.com/v3/appendix/user_data", "https://api.dataforseo.com/v3/appendix/status"]);
    expect([...auths]).toHaveLength(1);
    expect([...auths][0]!.startsWith("Basic ")).toBe(true);
    expect(JSON.stringify(r)).not.toContain("secret-password-123");
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 404 }));
    const row = (await integrations.integrationStatuses()).find((x) => x.id === "dataforseo")!;
    expect(row.lastTest).toMatchObject({ ok: true, detail: "Login works; balance $12.50; data requests are accepted." });
    expect(row.testable).toBe(true);

    const refused = await integrations.testIntegration("dataforseo", null, { fetchImpl: (async () => new Response("", { status: 401 })) as typeof fetch });
    expect(refused).toEqual({ ok: false, detail: "DataForSEO refused the credentials (DATAFORSEO_LOGIN / DATAFORSEO_PASSWORD)." });
  });

  it("fails the DataForSEO test for an account DataForSEO has not verified, although the login works", async () => {
    process.env.DATAFORSEO_LOGIN = "me@example.com";
    process.env.DATAFORSEO_PASSWORD = "secret-password-123";
    const verify = "Please verify your account before using the API. You can complete verification in the user panel: https://app.dataforseo.com/ .";
    const fetchImpl = (async (url: string) =>
      String(url).endsWith("/appendix/user_data")
        ? Response.json({ status_code: 20000, tasks: [{ result: [{ money: { balance: 56 } }] }] })
        : Response.json({ status_code: 40104, status_message: verify }, { status: 403 })) as typeof fetch;
    const r = await integrations.testIntegration("dataforseo", null, { fetchImpl });
    expect(r).toEqual({ ok: false, detail: `Login works; balance $56.00, but data requests are refused: DataForSEO 40104: ${verify}` });
  });
});
