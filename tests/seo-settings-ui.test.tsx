import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { schema, type Db } from "@/db";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ getAll: () => [] }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }), usePathname: () => "/admin/settings/editorial", useSearchParams: () => new URLSearchParams(), redirect: () => {}, notFound: () => {} }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
const admin: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
vi.mock("@/lib/session", () => ({ getSessionUser: async () => admin, requireRole: async () => admin, requireUser: async () => admin }));
// The SEO agent's sections of Settings are listed only while the agent is set up (lib/modules.ts): here it is.
vi.mock("@/lib/modules", async (orig) => ({
  ...(await orig<typeof import("@/lib/modules")>()),
  moduleState: async () => ({ id: "seo-agent", label: "SEO agent", installed: true, available: false, version: null, reason: "Not reachable in tests.", menuGroups: ["ai"], setupHref: "" }),
}));

const meta = await import("@/lib/seo-intel/settings-meta");
const { DEFAULT_SEO_SETTINGS, publicSettings } = await import("@/lib/seo-intel/settings");

let db: Db;
beforeAll(async () => {
  db = await freshDb();
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
});
afterEach(() => vi.unstubAllEnvs());

describe("settings metadata", () => {
  const d = publicSettings(DEFAULT_SEO_SETTINGS) as unknown as Parameters<typeof meta.leafPaths>[0];

  it("every settings section has a tab and every help text points at a real field", () => {
    const sections = Object.keys(DEFAULT_SEO_SETTINGS).filter((k) => k !== "llmKey");
    for (const s of sections) expect(meta.tabOf(s), s).not.toBe("other");
    for (const p of Object.keys(meta.FIELD_HELP)) expect(meta.getIn(d, p), p).not.toBeUndefined();
  });

  it("changedPaths finds leaf differences, arrays as leaves", () => {
    const changed = { ...(d as object), thresholds: { ...DEFAULT_SEO_SETTINGS.thresholds, lowCtrRatio: 0.5, brandTerms: ["jithendar", "jd"] } } as never;
    expect(meta.changedPaths(d, changed)).toEqual(["thresholds.brandTerms", "thresholds.lowCtrRatio"]);
    expect(meta.changedPaths(d, d)).toEqual([]);
  });

  it("issuesByPath maps server validation issues to fields", () => {
    expect(meta.issuesByPath(["thresholds.lowCtrRatio: Number must be greater than or equal to 0.05", "something general"])).toEqual({
      "thresholds.lowCtrRatio": ["Number must be greater than or equal to 0.05"],
      "": ["something general"],
    });
  });
});

describe("the SEO agent's sections of Settings (AI & SEO → Settings until 2026-11-26)", () => {
  type PageFn = (props: { params: Promise<{ category: string }>; searchParams: Promise<Record<string, string>> }) => Promise<React.ReactElement>;
  const page = async (category: string, section?: string) => {
    const Page = (await import("@/app/admin/settings/[category]/page")).default as unknown as PageFn;
    return renderToStaticMarkup(await Page({ params: Promise.resolve({ category }), searchParams: Promise.resolve<Record<string, string>>(section ? { section } : {}) }));
  };

  it("SEO agent opens on Connection: the agent's endpoint and the connections; every section of the category is listed; no secret values", async () => {
    vi.stubEnv("PAGESPEED_API_KEY", "pk-secret-value");
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-secret-value");
    // Integrations → SEO agent (D-154; Editorial calendar → Connection before).
    const html = await page("integrations", "seo-agent");
    expect(html).toContain("SEO agent (CrewAI runtime)"); // its status card
    expect(html).toContain("Connections");
    expect(html).toContain("PageSpeed Insights / CrUX");
    // Its form is open under its row (D-169); the other integrations' rows open theirs.
    for (const id of ["crewai-repository", "dataforseo", "llm", "x-api"]) expect(html, id).toContain(`href="/admin/settings/integrations?section=${id}"`);
    expect(html).toContain('aria-label="Configure SEO agent"');
    expect(html).toMatch(/<option [^>]*selected=""[^>]*>Integrations<\/option>/);
    expect(html).not.toContain("All changes saved"); // no settings form: that is another section
    expect(html).not.toContain("pk-secret-value");
    expect(html).not.toContain("sk-ant-secret-value");
  });

  it("shows one area of the SEO settings as a section of its own, without the tab strip", async () => {
    const html = await page("system", "data");
    expect(html).toContain("Sync and retention");
    expect(html).toContain("All changes saved");
    expect(html).not.toContain('role="tablist"');
    expect(html).not.toContain("Scoring weights"); // another area's card
    expect(html).not.toContain(">Google properties<"); // its own section since D-154
    expect(html).toMatch(/<option [^>]*selected=""[^>]*>Data sync</);
    // An unknown section opens its group from the top.
    const unknown = await page("ai-seo", "no-such-section");
    expect(unknown).toMatch(/<option [^>]*selected=""[^>]*>AI &amp; SEO<\/option>/);
    expect(unknown).toContain('id="section-agent-limits"');
    expect(unknown).toMatch(/<option value=""[^>]*selected=""[^>]*>Go to a section…<\/option>/); // no section picked
    // The Google properties are the Search Console & GA4 integration's, drawn with or without the SEO agent (D-154).
    const google = await page("integrations", "search-console");
    expect(google).toContain("Google properties");
    expect(google).toContain("All changes saved");
    expect(google).not.toContain('role="tablist"');
    expect(google).not.toContain("Sync and retention");
  });

  it("the form on its own shows every area one after the other, with no tabs (D-332)", async () => {
    const { SettingsForm } = await import("@/components/seo/SettingsForm");
    const html = renderToStaticMarkup(<SettingsForm initial={publicSettings(DEFAULT_SEO_SETTINGS)} />);
    expect(html).not.toContain('role="tab');
    for (const t of meta.SETTINGS_TABS) expect(html).toContain(`>${t.label.replace("&", "&amp;")}`);
    expect(html).toContain("Google properties");
    expect(html).toContain("Sync and retention"); // another area, drawn too
  });

  it("every section has its own file, the SEO areas are the settings tabs, and each is a section of Settings owned by the agent", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const { AI_SEO_RENDERS } = await import("@/app/admin/(growth)/automation/sections");
    const { settingsSection } = await import("@/lib/settings-areas");
    const ids = Object.keys(AI_SEO_RENDERS);
    for (const id of ["agent-limits", "ask-the-blog", "ml", "mcp"]) expect(ids).toContain(id);
    // D-110: LiteLLM's section is the web app's own (it shows the web app's keys too), shown with or without the agent.
    expect(ids).not.toContain("llm");
    expect(settingsSection("llm")).toMatchObject({ label: "LiteLLM", category: "integrations", subgroup: "ai" });
    expect(settingsSection("llm")?.module).toBeUndefined();
    for (const old of ["overview", "llm-providers", "llm-budget", "mcp-access"]) expect(ids, old).not.toContain(old); // merged; lib/settings-areas.ts OLD_ADDRESSES
    // Each tab is drawn by the Settings section of the same id (an old #tab-<id> link maps onto ?section=<id>): the agent's
    // here, the two that work without the agent (Google properties, DataForSEO) by app/admin/settings/sections.
    const { SECTION_RENDERS } = await import("@/app/admin/settings/sections");
    for (const t of meta.SETTINGS_TABS) expect(Object.keys(SECTION_RENDERS), t.id).toContain(t.id);
    for (const id of ["search-console", "dataforseo"]) expect(settingsSection(id)?.module, id).toBeUndefined();
    for (const id of ids) expect(settingsSection(id)?.module, id).toBe("seo-agent");
    const dir = path.resolve(import.meta.dirname, "../src/app/admin/(growth)/automation/sections");
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".tsx") && f !== "seo-area.tsx").map((f) => f.replace(/\.tsx$/, ""));
    expect(files.sort()).toEqual(ids.map((id) => (meta.SETTINGS_TABS.some((t) => t.id === id) ? `seo-${id}` : id)).sort());
  });

  it("an old address, or an id from before a merge, is sent on to the section that has it now", async () => {
    const { movedTo } = await import("@/lib/settings-areas");
    expect(movedTo("/admin/automation", { section: "llm-budget", scope: "day" })).toBe("/admin/settings/integrations?section=llm&scope=day");
    expect(movedTo("/admin/automation", { section: "llm-providers" })).toBe("/admin/settings/integrations?section=llm");
    expect(movedTo("/admin/automation", { section: "mcp-access" })).toBe("/admin/settings/ai-seo?section=mcp#mcp-clients-h");
    expect(movedTo("/admin/automation", { section: "overview" })).toBe("/admin/settings/integrations?section=seo-agent");
    expect(movedTo("/admin/automation", {})).toBe("/admin/settings/integrations?section=seo-agent");
    expect(movedTo("/admin/automation", { section: "data" })).toBe("/admin/settings/integrations?section=search-console");
  });

  it("LiteLLM shows each side's connection and says what to set; no budget, provider or key form is left; MCP has the servers, the clients and their settings", async () => {
    const llm = await page("integrations", "llm");
    expect(llm).toContain('aria-label="Configure LiteLLM"');
    expect(llm).toContain("Web app");
    expect(llm).toContain("SEO agent");
    expect(llm).toContain("Not configured");
    expect(llm).toContain("LITELLM_BASE_URL");
    for (const gone of ['id="llm-budget"', 'id="llm-providers"', "LLM usage this month", 'type="password"']) expect(llm, gone).not.toContain(gone);
    const mcp = await page("ai-seo", "mcp");
    expect(mcp).toMatch(/<option [^>]*selected=""[^>]*>MCP</);
    expect(mcp).toContain("Admin server");
    expect(mcp).toContain('id="mcp-clients-h"');
    expect(mcp).toContain("No clients connected.");
    expect(mcp).not.toContain("Open MCP access"); // no link to a page that is now the same section
  });

  it("an area saved on its own is laid over the stored document; the rest is not touched", async () => {
    const { saveSeoSettings, getSeoSettings } = await import("@/lib/seo-intel/settings");
    const { saveBody } = await import("@/components/seo/SettingsForm");
    const { llmKeySet: _k, ...doc } = publicSettings(DEFAULT_SEO_SETTINGS) as unknown as Record<string, unknown>;
    void _k;
    await saveSeoSettings({ ...doc, crawler: { ...DEFAULT_SEO_SETTINGS.crawler, maxPages: 123 } }, "admin");
    // Another admin's page was loaded before that save: its copy of the crawler section is stale, and is not sent.
    const stale = { ...doc, reports: { ...DEFAULT_SEO_SETTINGS.reports, emailEnabled: !DEFAULT_SEO_SETTINGS.reports.emailEnabled } } as never;
    const body = saveBody(stale, ["reports"]);
    expect(Object.keys(body).sort()).toEqual(["only", "reports"]);
    await saveSeoSettings(body, "admin");
    const now = await getSeoSettings();
    expect(now.crawler.maxPages).toBe(123);
    expect(now.reports.emailEnabled).toBe(!DEFAULT_SEO_SETTINGS.reports.emailEnabled);
    // The whole-document body is unchanged; no section carries a key (D-110: no LLM key is stored here).
    expect(saveBody(stale, null)).toMatchObject({ crawler: doc.crawler });
    expect(saveBody(stale, null)).not.toHaveProperty("llmApiKey");
    expect(saveBody(stale, ["llm"])).toEqual({ only: ["llm"], llm: doc.llm });
    for (const bad of [{ only: [] }, { only: ["nope"], nope: {} }, { only: ["reports", 7], reports: doc.reports }]) await expect(saveSeoSettings(bad, "admin")).rejects.toThrow(/not valid/);
    await expect(saveSeoSettings({ only: ["reports"] }, "admin")).rejects.toThrow(/not valid/); // the named section must be sent
  });

  it("connection rows reflect configuration (PageSpeed on with a key = ok; agent without token = down)", async () => {
    const { saveSeoSettings } = await import("@/lib/seo-intel/settings");
    const { loadConnections } = await import("@/components/seo/IntegrationStatus");
    const base = publicSettings(DEFAULT_SEO_SETTINGS) as unknown as Record<string, unknown> & { google: typeof DEFAULT_SEO_SETTINGS.google };
    const { llmKeySet: _k, ...doc } = base;
    void _k;
    await saveSeoSettings({ ...doc, google: { ...base.google, pageSpeed: { enabled: true } } }, "admin");
    const rows = await loadConnections({ PAGESPEED_API_KEY: "k", SEO_ORCHESTRATOR: "crewai" });
    const by = Object.fromEntries(rows.map((r) => [r.key, r]));
    expect(by.pagespeed!.status).toBe("ok");
    expect(by.agent!.status).toBe("down");
    expect(by.litellm!.status).toBe("not configured");
    expect(by).not.toHaveProperty("claude");
    const noKey = Object.fromEntries((await loadConnections({ SEO_ORCHESTRATOR: "legacy" })).map((r) => [r.key, r]));
    expect(noKey.pagespeed!.status).toBe("degraded");
    expect(noKey.agent!.status).toBe("not configured");
  });
});
