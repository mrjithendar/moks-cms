// @vitest-environment happy-dom
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NavItem } from "@/lib/admin-menu";

/**
 * AI & automation sub-items (D-317): Overview → Configuration; Flows → Editorial workflows, Schedules; Crews →
 * Categories; Skills → Your skills; AI settings → SEO rules, Search engines, ML & retrieval, ML models, Article index.
 * Every sub-item is a page of its own that marks itself current; the "AI settings" page picker is gone; the old
 * addresses (the Flows page's #editorial-workflows, an AI & SEO section asked on the category's page) still open them.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("server-only", () => ({}));
let pathname = "/admin/crewai";
const push = vi.fn();
vi.mock("next/navigation", () => ({ usePathname: () => pathname, useSearchParams: () => new URLSearchParams(), useRouter: () => ({ push, replace: push }) }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a> }));

const { AdminSidebar } = await import("@/components/admin/AdminNav");
const { arrangeMenu, currentOf, MENU_HOMES, MENU_PLACES } = await import("@/lib/admin-menu");
const { menuForModules, moduleOfPath } = await import("@/lib/modules");
const { VIEW_GROUPS } = await import("@/lib/page-views");
const areas = await import("@/lib/settings-areas");
const { oldWorkflowsAnchorTarget } = await import("@/lib/legacy-ai-addresses");

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (f: string) => readFileSync(path.join(ROOT, f), "utf8");
/** Every .ts/.tsx file under `dir`, relative to the repository. */
function files(dir: string): string[] {
  return readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = path.join(dir, e.name);
    return e.isDirectory() ? files(rel) : /\.tsx?$/.test(e.name) ? [rel] : [];
  });
}
const layout = read("src/app/admin/layout.tsx");
/** What the layout lists for an admin with the SEO agent set up, plus AI settings (from the settings categories). */
const ITEMS: NavItem[] = [
  ...[...layout.matchAll(/href: "(\/admin[^"]*)", label: "([^"]+)"/g)].map((m) => ({ href: m[1]!, label: m[2]!, section: "" })),
  { href: "/admin/settings/ai-seo", label: "AI & SEO settings", section: "Settings" },
];

/** The AI & automation group, in menu order: [href, title, parent]. */
const AI_MENU: [string, string, string | undefined][] = [
  ["/admin/crewai", "Overview", undefined],
  ["/admin/crewai/config", "Configuration", "/admin/crewai"],
  ["/admin/crewai/flows", "Flows", undefined],
  ["/admin/crewai/workflows", "Editorial workflows", "/admin/crewai/flows"],
  ["/admin/crewai/schedules", "Schedules", "/admin/crewai/flows"],
  ["/admin/crewai/crews", "Crews", undefined],
  ["/admin/crewai/categories", "Categories", "/admin/crewai/crews"],
  ["/admin/crewai/agents", "Agents", undefined],
  ["/admin/automation/skills", "Skills", undefined],
  ["/admin/automation/skills/custom", "Your skills", "/admin/automation/skills"],
  ["/admin/crewai/runs", "Executions", undefined],
  ["/admin/settings/ai-seo", "AI settings", undefined],
  ["/admin/settings/ai-seo/lab", "Lab settings", "/admin/settings/ai-seo"],
  ["/admin/settings/ai-seo/seo-rules", "SEO rules", "/admin/settings/ai-seo"],
  ["/admin/settings/ai-seo/search-engines", "Search engines", "/admin/settings/ai-seo"],
  ["/admin/settings/ai-seo/ml-retrieval", "ML & retrieval", "/admin/settings/ai-seo"],
  ["/admin/models", "ML models", "/admin/settings/ai-seo"],
  ["/admin/article-index", "Article index", "/admin/settings/ai-seo"],
];
const SUB_PAGES = AI_MENU.filter(([, , parent]) => parent).map(([href]) => href);

/** Whether an admin address is a page of the app (route groups and the settings' dynamic pages aside). */
function pageFile(href: string): string | undefined {
  const route = href.replace(/^\/admin\/?/, "");
  if (/^settings\/[a-z-]+\/[a-z-]+$/.test(route)) return "src/app/admin/settings/[category]/[part]/page.tsx";
  if (/^settings\/[a-z-]+$/.test(route)) return "src/app/admin/settings/[category]/page.tsx";
  return [`src/app/admin/${route}/page.tsx`, `src/app/admin/(growth)/${route}/page.tsx`].find((f) => existsSync(path.join(ROOT, f)));
}

describe("the AI & automation menu (D-317)", () => {
  it("lists each entry with its sub-items right under it, in order", () => {
    expect(MENU_PLACES.filter(([, p]) => p.group === "ai").map(([href, p]) => [href, p.title, p.parent])).toEqual(AI_MENU);
    const ai = arrangeMenu(ITEMS).groups.find((g) => g.id === "ai")!;
    expect(ai.items.map((i) => [i.href, i.title, i.parent])).toEqual(AI_MENU);
  });

  it("makes every sub-item a page of its own that exists, with no query or anchor", () => {
    for (const [href] of AI_MENU) {
      expect(href, href).not.toMatch(/[?#]/);
      expect(pageFile(href), href).toBeDefined();
    }
    // Your skills is a page next to the versioned skills' pages, not one of them.
    expect(existsSync(path.join(ROOT, "src/app/admin/(growth)/automation/skills/custom/page.tsx"))).toBe(true);
    expect(existsSync(path.join(ROOT, "src/app/admin/(growth)/automation/skills/registry/[name]/page.tsx"))).toBe(true);
  });

  it("marks each sub-page as current, and a page inside one marks it", () => {
    for (const href of SUB_PAGES) expect(currentOf(ITEMS, href)?.href, href).toBe(href);
    expect(currentOf(ITEMS, "/admin/models/labels")?.href).toBe("/admin/models");
    expect(currentOf(ITEMS, "/admin/automation/skills/registry/fact-checking")?.href).toBe("/admin/automation/skills");
    expect(currentOf(ITEMS, "/admin/settings/ai-seo", new URLSearchParams("section=mcp"))?.href).toBe("/admin/settings/ai-seo");
    expect(currentOf(ITEMS, "/admin/crewai/flows/new")?.href).toBe("/admin/crewai/flows");
    expect(currentOf(ITEMS, "/admin/crewai")?.href).toBe("/admin/crewai");
  });

  it("homes none of them on another entry any more, and keeps them the SEO agent's", () => {
    for (const href of SUB_PAGES) expect(MENU_HOMES.some(([p]) => p === href || (href.startsWith(`${p}/`) && p !== "/admin/settings")), href).toBe(false);
    for (const href of [...SUB_PAGES, "/admin/models/labels"]) expect(moduleOfPath(href), href).toBe("seo-agent");
    // Without the SEO agent the whole group, sub-items included, is not drawn.
    const off = menuForModules(ITEMS, [{ id: "seo-agent", label: "SEO agent", installed: false, available: false, version: null, reason: "", menuGroups: ["seo", "ai"], setupHref: "" }]);
    expect(off.filter((i) => AI_MENU.some(([h]) => h === i.href))).toEqual([]);
  });

  it("has no AI settings page picker any more: its pages are sub-items", () => {
    expect(VIEW_GROUPS as readonly string[]).not.toContain("ai-settings");
    for (const href of [...SUB_PAGES, "/admin/settings/ai-seo"]) {
      const file = pageFile(href)!;
      expect(read(file), file).not.toContain("PageViewPicker");
    }
    expect(read("src/app/admin/settings/category-view.tsx")).not.toContain("PageViewPicker");
  });
});

describe("the sidebar draws them", () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("indented under their entries, the open sub-page current and its group open", () => {
    pathname = "/admin/settings/ai-seo/search-engines";
    act(() => root.render(<AdminSidebar items={ITEMS} role="admin" prefs={{ rail: false, pins: [], group: "editorial" }} />));
    const group = container.querySelector('[data-group="ai"]')!;
    expect(group.querySelector(":scope > button")!.getAttribute("aria-expanded")).toBe("true");
    expect([...group.querySelectorAll("a[data-nav-sub]")].map((a) => a.getAttribute("href"))).toEqual(SUB_PAGES);
    expect(container.querySelector('a[aria-current="page"]')?.getAttribute("href")).toBe("/admin/settings/ai-seo/search-engines");
  });

  it("sends a bookmark of Flows' old Editorial workflows anchor to the page, in the browser", async () => {
    const { OldWorkflowsAnchor } = await import("@/components/crewai/OldWorkflowsAnchor");
    push.mockClear();
    window.history.replaceState(null, "", "/admin/crewai/flows?flow=draft_topic_flow#editorial-workflows");
    act(() => root.render(<OldWorkflowsAnchor />));
    expect(push).toHaveBeenCalledWith("/admin/crewai/workflows?flow=draft_topic_flow");
    push.mockClear();
    window.history.replaceState(null, "", "/admin/crewai/flows?category=seo");
    act(() => root.render(<div><OldWorkflowsAnchor /></div>));
    expect(push).not.toHaveBeenCalled();
  });
});

describe("Flows, Editorial workflows and Schedules", () => {
  it("draws the workflow board on its own page, and only the catalog on Flows", () => {
    const flows = read("src/app/admin/crewai/flows/page.tsx");
    expect(flows).not.toContain("WorkflowBoard");
    expect(flows).not.toContain('id="editorial-workflows"');
    expect(flows).toContain("All flows");
    expect(read("src/app/admin/crewai/workflows/page.tsx")).toContain("<WorkflowBoard board={board} />");
    expect(read("src/app/admin/crewai/workflows/page.tsx")).not.toContain("redirect(");
  });

  it("sends the old anchor of Flows to the page, query kept, and nothing else", () => {
    expect(oldWorkflowsAnchorTarget("#editorial-workflows", "")).toBe("/admin/crewai/workflows");
    expect(oldWorkflowsAnchorTarget("#editorial-workflows", "?flow=draft_topic_flow")).toBe("/admin/crewai/workflows?flow=draft_topic_flow");
    expect(oldWorkflowsAnchorTarget("", "?category=seo")).toBeNull();
    expect(oldWorkflowsAnchorTarget("#content-switch", "")).toBeNull();
  });

  it("links to the page, not to the old anchor, anywhere in the app and the guide", () => {
    // Only the redirect's own code names the old anchor.
    const named = files("src").filter((f) => read(f).includes("flows#editorial-workflows"));
    expect(named.sort()).toEqual(["src/components/crewai/OldWorkflowsAnchor.tsx", "src/lib/legacy-ai-addresses.ts"]);
    expect(read("src/lib/legacy-ai-addresses.ts")).toContain('OLD_WORKFLOWS_ANCHOR = "#editorial-workflows"');
    expect(read("src/app/admin/crewai/flows/page.tsx")).toContain("<OldWorkflowsAnchor />");
  });
});

describe("Skills and Your skills", () => {
  it("keeps the versioned skills on Skills and moves your own skills to their page", () => {
    const skills = read("src/app/admin/(growth)/automation/skills/page.tsx");
    expect(skills).toContain("Versioned skills");
    expect(skills).not.toContain("SkillsManager");
    expect(skills).toContain('href="/admin/automation/skills/custom"');
    expect(read("src/app/admin/(growth)/automation/skills/custom/page.tsx")).toContain("<SkillsManager");
  });
});

describe("AI settings' pages of their own (lib/settings-areas.ts SETTINGS_PARTS)", () => {
  it("puts each AI & SEO section on one page: the AI configuration on AI settings, the others on their heading's page", () => {
    const where = (id: string) => areas.settingsPartOf(areas.settingsSection(id)!)?.id ?? "";
    expect(["agent-limits", "runs", "ask-the-blog", "mcp"].map(where)).toEqual(["", "", "", ""]);
    // MOKS-Labs has a page of its own, so its settings are one menu click away (D-436).
    expect(["lab", "lab-switches", "lab-limits", "lab-publishing"].map(where)).toEqual(["lab", "lab", "lab", "lab"]);
    expect(["scoring", "content", "crawler", "schedules"].map(where)).toEqual(["seo-rules", "seo-rules", "seo-rules", "seo-rules"]);
    expect(["robots", "verification", "indexnow"].map(where)).toEqual(["search-engines", "search-engines", "search-engines"]);
    expect(["ml", "rag"].map(where)).toEqual(["ml-retrieval", "ml-retrieval"]);
    // Every heading but the AI configuration has a page; no other category has pages of its own.
    expect(areas.settingsPartsOf("ai-seo").flatMap((p) => p.subgroups)).toEqual(areas.SETTINGS_SUBGROUPS["ai-seo"].map((g) => g.id).filter((g) => g !== "ai"));
    for (const c of areas.SETTINGS_CATEGORIES.filter((x) => x.id !== "ai-seo")) expect(areas.settingsPartsOf(c.id), c.id).toEqual([]);
  });

  it("gives each section's address its page, and keeps a saved form's message when sending one there", () => {
    expect(areas.settingsHref("scoring")).toBe("/admin/settings/ai-seo/seo-rules?section=scoring");
    expect(areas.settingsHref("robots", "robots-extra")).toBe("/admin/settings/ai-seo/search-engines?section=robots#robots-extra");
    expect(areas.settingsHref("rag")).toBe("/admin/settings/ai-seo/ml-retrieval?section=rag");
    expect(areas.settingsHref("mcp")).toBe("/admin/settings/ai-seo?section=mcp");
    expect(areas.settingsSectionTarget("indexnow", { section: "indexnow", ok: "Saved.", q: "bing" })).toBe("/admin/settings/ai-seo/search-engines?section=indexnow&ok=Saved.&q=bing");
    expect(areas.settingsSectionTarget("crawler", { error: "Failed." })).toBe("/admin/settings/ai-seo/seo-rules?section=crawler&error=Failed.");
    // Old addresses of the settings that moved (before 2026-11-26 and the old category names) open the page at once.
    expect(areas.movedTo("/admin/automation", { section: "scoring" })).toBe("/admin/settings/ai-seo/seo-rules?section=scoring");
    expect(areas.movedTo("/admin/integrations", { section: "verification" })).toBe("/admin/settings/ai-seo/search-engines?section=verification");
    expect(areas.aliasedCategoryHref("agent", { section: "ml" })).toBe("/admin/settings/ai-seo/ml-retrieval?section=ml");
  });

  it("lets the search find every section at its page, also without the SEO agent", () => {
    for (const seoAgent of [true, false]) {
      const listed = areas.visibleCategories({ seoAgent }).find((c) => c.id === "ai-seo")!.sections;
      expect(listed.map((s) => s.id), String(seoAgent)).toEqual(seoAgent ? areas.SETTINGS_SECTIONS.filter((s) => s.category === "ai-seo").map((s) => s.id) : ["lab-switches", "lab-limits", "lab-publishing", "seo-intel-pauses", "robots", "verification", "indexnow", "indexing-settings", "rag", "claim-verification-pilot"]);
    }
    const found = areas.searchSettings(areas.SETTINGS_SECTIONS, "indexnow").map((s) => areas.settingsHref(s.id));
    expect(found).toContain("/admin/settings/ai-seo/search-engines?section=indexnow");
  });
});
