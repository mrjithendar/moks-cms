import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDbForTests } from "@/db";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));

const areas = await import("@/lib/settings-areas");
const integrations = await import("@/lib/editorial/integrations");

describe("Settings → Editorial calendar holds every AI & SEO setting (D-149)", () => {
  it("has every former AI & models, SEO agent, Assistants, Search & SEO and Content & publishing section, under the nine headings in order", () => {
    const sections = areas.SETTINGS_SECTIONS.filter((s) => s.category === "editorial");
    for (const id of ["llm", "ai", "ml", "media-generation", "seo-agent", "agent-limits", "runs", "content-fetching", "crewai-repository", "ask-the-blog", "mcp", "verification", "search-console", "robots", "data", "schedules", "scoring", "content", "crawler", "reports", "promotion", "indexnow", "rag", "x-api", "editorial-publishing"]) {
      expect(sections.map((s) => s.id), id).toContain(id);
    }
    for (const s of sections) expect(s.subgroup, s.id).toBeTruthy();
    const order = areas.EDITORIAL_SUBGROUPS.map((g) => g.id);
    const seen = sections.map((s) => order.indexOf(s.subgroup!));
    expect(seen).toEqual([...seen].sort((a, b) => a - b)); // listed heading by heading
    expect(new Set(sections.map((s) => s.subgroup))).toEqual(new Set(order)); // every heading has something
    for (const gone of ["ai", "agent", "assistants", "seo", "publishing"]) expect(areas.settingsCategory(gone), gone).toBeUndefined();
  });

  it("sends old category addresses to Editorial calendar with their query, so the section opens", () => {
    expect(areas.aliasedCategoryHref("agent", { section: "runs" })).toBe("/admin/settings/editorial?section=runs");
    expect(areas.aliasedCategoryHref("ai", { section: "llm", scope: "day" })).toBe("/admin/settings/editorial?section=llm&scope=day");
    expect(areas.aliasedCategoryHref("seo", {})).toBe("/admin/settings/editorial");
    expect(areas.aliasedCategoryHref("general", {})).toBeNull();
    expect(areas.settingsHref("mcp", "mcp-clients-h")).toBe("/admin/settings/editorial?section=mcp#mcp-clients-h");
    expect(areas.movedTo("/admin/integrations", { section: "rag" })).toBe("/admin/settings/editorial?section=rag");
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
    for (const r of rows) expect(areas.settingsSection(r.section)?.category, r.id).toBe("editorial");
  });

  it("tests DataForSEO with the free account endpoint, keeps the result, and never returns the login", async () => {
    process.env.DATAFORSEO_LOGIN = "me@example.com";
    process.env.DATAFORSEO_PASSWORD = "secret-password-123";
    let auth = "";
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      expect(String(url)).toBe("https://api.dataforseo.com/v3/appendix/user_data");
      auth = String((init?.headers as Record<string, string>).Authorization);
      return Response.json({ status_code: 20000, tasks: [{ result: [{ money: { balance: 12.5 } }] }] });
    }) as typeof fetch;
    const r = await integrations.testIntegration("dataforseo", null, { fetchImpl });
    expect(r).toEqual({ ok: true, detail: "Login works; balance $12.50." });
    expect(auth.startsWith("Basic ")).toBe(true);
    expect(JSON.stringify(r)).not.toContain("secret-password-123");
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 404 }));
    const row = (await integrations.integrationStatuses()).find((x) => x.id === "dataforseo")!;
    expect(row.lastTest).toMatchObject({ ok: true, detail: "Login works; balance $12.50." });
    expect(row.testable).toBe(true);

    const refused = await integrations.testIntegration("dataforseo", null, { fetchImpl: (async () => new Response("", { status: 401 })) as typeof fetch });
    expect(refused).toEqual({ ok: false, detail: "DataForSEO refused the login (401)." });
  });
});
