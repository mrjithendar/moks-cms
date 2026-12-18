import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { schema } from "@/db";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";

/**
 * The Settings area (owner, 2026-11-26: "reorganize all CMS settings into one centralized settings experience"):
 * lib/settings-areas.ts says where every section lives, app/admin/settings/sections what each draws, and
 * app/admin/settings/[category]/page.tsx draws one at a time. These tests keep the three in step, keep every form in one
 * place, and check the old addresses.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ getAll: () => [], get: () => undefined }) }));
const redirects: string[] = [];
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  usePathname: () => "/admin/settings",
  useSearchParams: () => new URLSearchParams(),
  redirect: (to: string) => {
    redirects.push(to);
    throw Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${to};307;` });
  },
  notFound: () => {
    throw Object.assign(new Error("NEXT_NOT_FOUND"), { digest: "NEXT_HTTP_ERROR_FALLBACK;404" });
  },
}));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
const admin: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
vi.mock("@/lib/session", () => ({ getSessionUser: async () => admin, requireRole: async () => admin, requireUser: async () => admin }));
let agentInstalled = true;
vi.mock("@/lib/modules", async (orig) => ({
  ...(await orig<typeof import("@/lib/modules")>()),
  moduleState: async () => ({ id: "seo-agent", label: "SEO agent", installed: agentInstalled, available: false, version: null, reason: "Not reachable in tests.", menuGroups: ["ai"], setupHref: "" }),
}));

const areas = await import("@/lib/settings-areas");
const { SETTINGS_CATEGORIES, SETTINGS_SECTIONS, settingsHref, movedTo, OLD_ADDRESSES, visibleCategories, settingsMenuItems, searchSettings, settingsKeptInCalendar, sectionsOf } = areas;
/** The categories the Settings area lists: all but the content ones, which are the Editorial calendar's (D-164). */
const IN_SETTINGS = SETTINGS_CATEGORIES.filter((c) => !settingsKeptInCalendar(c.id));

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (f: string) => readFileSync(path.join(ROOT, f), "utf8");
function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(path.join(ROOT, dir))) {
    const rel = path.join(dir, name);
    if (statSync(path.join(ROOT, rel)).isDirectory()) files(rel, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(rel);
  }
  return out;
}

type PageFn = (props: { params: Promise<{ category: string }>; searchParams: Promise<Record<string, string>> }) => Promise<React.ReactElement>;
async function page(category: string, section?: string) {
  const Page = (await import("@/app/admin/settings/[category]/page")).default as unknown as PageFn;
  return renderToStaticMarkup(await Page({ params: Promise.resolve({ category }), searchParams: Promise.resolve<Record<string, string>>(section ? { section } : {}) }));
}
type PartPageFn = (props: { params: Promise<{ category: string; part: string }>; searchParams: Promise<Record<string, string>> }) => Promise<React.ReactElement>;
/** A category's page of its own (D-317: AI & SEO's SEO rules, Search engines, ML & retrieval). */
async function partPage(category: string, part: string, query: Record<string, string> = {}) {
  const Page = (await import("@/app/admin/settings/[category]/[part]/page")).default as unknown as PartPageFn;
  return renderToStaticMarkup(await Page({ params: Promise.resolve({ category, part }), searchParams: Promise.resolve(query) }));
}

beforeAll(async () => {
  const db = await freshDb();
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
});
beforeEach(() => {
  redirects.length = 0;
  agentInstalled = true;
});

describe("where every setting lives (lib/settings-areas.ts)", () => {
  it("has unique section ids, known categories, and no empty category", () => {
    const ids = SETTINGS_SECTIONS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    const cats = new Set(SETTINGS_CATEGORIES.map((c) => c.id));
    for (const s of SETTINGS_SECTIONS) expect(cats.has(s.category), s.id).toBe(true);
    for (const c of SETTINGS_CATEGORIES) expect(SETTINGS_SECTIONS.some((s) => s.category === c.id), c.id).toBe(true);
    // Sections of one category are next to each other, in the order the menu lists the categories.
    const order = SETTINGS_SECTIONS.map((s) => s.category).filter((c, i, a) => a[i - 1] !== c);
    expect(order).toEqual(SETTINGS_CATEGORIES.map((c) => c.id));
  });

  it("draws every section and nothing else (app/admin/settings/sections)", async () => {
    const { SECTION_RENDERS } = await import("@/app/admin/settings/sections");
    expect(Object.keys(SECTION_RENDERS).sort()).toEqual(SETTINGS_SECTIONS.map((s) => s.id).sort());
  });

  it("gives every runtime-settings group its own section, and saving one returns to it", async () => {
    const { GROUPS, settingHref } = await import("@/lib/runtime-settings");
    for (const g of GROUPS) expect(settingHref(g.id), g.id).toBe(settingsHref(g.id));
    expect(settingHref("razorpay")).toBe("/admin/settings/integrations?section=razorpay");
    expect(settingHref("calcom")).toBe("/admin/settings/integrations?section=calcom");
    expect(read("src/app/admin/_actions/runtime-settings.ts")).toContain("flash(group ? settingHref(group.id)");
  });

  it("makes an address for a section and refuses an unknown one", () => {
    expect(settingsHref("social")).toBe("/admin/settings/integrations?section=social");
    // The content settings open in the Editorial calendar (D-164), on the one Editorial settings page (Phase 03, D-342).
    expect(settingsHref("topics")).toBe("/admin/calendar/settings?section=topics");
    expect(settingsHref("comments")).toBe("/admin/calendar/settings?section=comments");
    expect(settingsHref("media-generation")).toBe("/admin/calendar/settings?section=media-generation");
    expect(settingsHref("content-structure")).toBe("/admin/calendar/settings?section=content-structure");
    expect(areas.settingsCategoryHref("editorial")).toBe("/admin/calendar/settings");
    expect(areas.settingsCategoryHref("content")).toBe("/admin/calendar/settings?group=content");
    expect(settingsHref("llm", "llm-budget")).toBe("/admin/settings/integrations?section=llm#llm-budget");
    expect(() => settingsHref("nope")).toThrow(/Unknown settings section/);
  });

  it("hides the SEO agent's sections while the agent is not set up (each category keeps the web app's own)", () => {
    const without = visibleCategories({ seoAgent: false });
    const ids = (c: string) => without.find((x) => x.id === c)!.sections.map((s) => s.id);
    // Image generation, the publishing policy, stuck items (D-192), promotion and the history pages are the web app's
    // own (D-149, D-154).
    // Editorial calendar is the calendar's (D-164): not in the Settings area's list, drawn by the calendar's page.
    expect(without.some((c) => c.id === "editorial" || c.id === "content")).toBe(false);
    expect(sectionsOf("editorial", { seoAgent: false }).map((s) => s.id)).toEqual(["media-generation", "media-limits", "media-ai-label", "media-alt-text", "editorial-publishing", "stuck-alerts", "promotion", "editorial-history"]);
    // Robots, verification, IndexNow and the Hybrid RAG collection work without the agent.
    // So do the Lab switches, limits and publishing and the SEO intelligence pauses: the web app reads them (D-435).
    expect(ids("ai-seo")).toEqual(["lab-switches", "lab-limits", "lab-publishing", "seo-intel-pauses", "robots", "verification", "indexnow", "indexing-settings", "rag", "claim-verification-pilot"]);
    // Every connection is set up without the agent, the agent's own included; only its embeddings and repository wait.
    expect(ids("integrations")).not.toContain("embeddings");
    expect(ids("integrations")).not.toContain("crewai-repository");
    for (const id of ["integration-directory", "search-console", "dataforseo", "llm", "seo-agent", "x-api", "rag-connection"]) expect(ids("integrations"), id).toContain(id);
    expect(visibleCategories({ seoAgent: true }).map((c) => c.id)).toEqual(IN_SETTINGS.map((c) => c.id));
    expect(settingsMenuItems({ seoAgent: false }).map((i) => i.href)).toContain("/admin/settings/integrations");
    expect(settingsMenuItems({ seoAgent: true }).map((i) => i.href).filter((h) => /editorial|content|calendar/.test(h))).toEqual([]);
    // No overview entry since D-169: /admin/settings opens General, the first group.
    expect(settingsMenuItems({ seoAgent: true })[0]).toEqual({ href: "/admin/settings/general", label: "General settings", section: "Settings" });
  });

  it("finds a section by its name, category, keywords or the fields in it", () => {
    const ids = (q: string, extra?: Record<string, string[]>) => searchSettings(SETTINGS_SECTIONS, q, extra).map((s) => s.id);
    expect(ids("adsense")).toEqual(["analytics"]);
    expect(ids("smtp")).toEqual(["email"]);
    expect(ids("razorpay")).toContain("razorpay");
    expect(ids("payments webhook")).toEqual(["razorpay"]);
    expect(ids("webhook")).toEqual(expect.arrayContaining(["razorpay", "calcom"]));
    expect(ids("ollama")).toEqual(expect.arrayContaining(["llm", "embeddings"]));
    expect(ids("Largest side", { avatars: ["Largest side (px)"] })).toEqual(["avatars"]);
    expect(ids("  ")).toEqual([]);
  });
});

describe("two separate workspaces (D-164, D-166, D-169)", () => {
  it("draws each section in one workspace only: content settings in the calendar, the rest in Admin settings", async () => {
    const { CONTENT_SETTINGS_GROUPS, sectionsOfGroup } = await import("@/lib/content-settings");
    const calendar = new Set(CONTENT_SETTINGS_GROUPS.flatMap((g) => sectionsOfGroup(g).map((x) => x.id)));
    const admin = new Set(visibleCategories({ seoAgent: true }).flatMap((c) => c.sections.map((x) => x.id)));
    expect([...calendar].filter((id) => admin.has(id))).toEqual([]);
    // Together they are every section, each once.
    expect([...calendar, ...admin].sort()).toEqual(SETTINGS_SECTIONS.map((x) => x.id).sort());
    for (const id of admin) expect(settingsHref(id), id).toMatch(/^\/admin\/settings\//);
    for (const id of calendar) expect(settingsHref(id), id).toMatch(/^\/admin\/calendar\/settings(\/(discovery|writing|publishing))?\?/);
  });

  it("shows on Security & privacy the sign-in limits the site enforces, and links to where each thing is changed", async () => {
    // lib/auth.ts takes its session and rate-limit values from lib/auth-policy.ts, which the section reads too.
    const auth = read("src/lib/auth.ts");
    expect(auth).toContain("expiresIn: SESSION_EXPIRES_SECONDS");
    expect(auth).toContain("customRules: { ...AUTH_RATE_LIMIT_RULES }");
    expect(auth).not.toMatch(/"\/sign-in\/email": \{ window/);
    const html = await page("security");
    expect(html).toContain("5 per minute"); // email sign-in
    expect(html).toContain("7 days");
    for (const href of [settingsHref("turnstile"), settingsHref("sign-in"), settingsHref("mcp"), settingsHref("runs"), settingsHref("data"), settingsHref("backups"), settingsHref("practice"), "/admin/audit", "/admin/api-keys", "/admin/privacy"]) expect(html, href).toContain(`href="${href}"`);
    expect(html).not.toContain("<form"); // read only
  });
});

describe("one home per form", () => {
  it("draws runtime-settings groups and the moved forms only in Settings", () => {
    const outside = files("src/app").filter((f) => !f.startsWith(path.join("src", "app", "admin", "settings")));
    for (const f of outside) {
      const src = read(f);
      expect(src, f).not.toContain("<RuntimeSettings");
      expect(src, f).not.toContain("PromotionSettingsForm settings=");
      expect(src, f).not.toContain("<RepoSettingsForm");
      expect(src, f).not.toContain('JobSettingsCard group="fetching"');
      expect(src, f).not.toContain("savePracticeSettings(");
      expect(src, f).not.toContain("saveInvoiceSettings(");
      expect(src, f).not.toMatch(/\bsaveGeneral\(|\bsaveDestination\(/);
    }
  });

  it("links every settings address in the code to a section of its own category", () => {
    const bad: string[] = [];
    for (const f of [...files("src"), ...files("tests")]) {
      for (const m of read(f).matchAll(/\/admin\/settings\/([a-z-]+)\?section=([a-z0-9-]+)/g)) {
        const s = areas.settingsSection(m[2]!);
        if (!s || s.category !== m[1]) bad.push(`${f}: ${m[0]}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it("lists only the settings categories named in SETTINGS_IN_MENU, and Editorial settings once (D-305)", async () => {
    const { MENU_PLACES, SETTINGS_IN_MENU } = await import("@/lib/admin-menu");
    const categoryPages = MENU_PLACES.filter(([href]) => /^\/admin\/settings\/[a-z-]+$/.test(href)).map(([href]) => href);
    expect(categoryPages.sort()).toEqual(SETTINGS_IN_MENU.map((id) => `/admin/settings/${id}`).sort());
    // Integrations, Notifications and Security are sub-entries of Settings (D-316).
    expect(MENU_PLACES.filter(([, p]) => p.parent === "/admin/settings/general").map(([href]) => href)).toEqual(["/admin/settings/integrations", "/admin/settings/email", "/admin/settings/security"]);
    // AI & SEO's pages of their own are sub-entries of AI settings (D-317).
    expect(MENU_PLACES.filter(([href, p]) => href.startsWith("/admin/settings/ai-seo/") && p.parent).map(([href, p]) => [href, p.parent])).toEqual(areas.settingsPartsOf("ai-seo").map((x) => [`/admin/settings/ai-seo/${x.id}`, "/admin/settings/ai-seo"]));
    for (const id of SETTINGS_IN_MENU) expect(IN_SETTINGS.some((c) => c.id === id), id).toBe(true);
    // The content settings: one page in Editorial (Phase 03, D-342) with its Discovery, Writing and Publishing sections
    // as sub-entries that open that section (D-448).
    expect(MENU_PLACES.filter(([href]) => href.startsWith("/admin/calendar/settings")).map(([href, p]) => [href, p.group, p.parent])).toEqual([
      ["/admin/calendar/settings", "editorial", undefined],
      ["/admin/calendar/settings?open=topic-discovery", "editorial", "/admin/calendar/settings"],
      ["/admin/calendar/settings?open=content-writing", "editorial", "/admin/calendar/settings"],
      ["/admin/calendar/settings?open=publishing", "editorial", "/admin/calendar/settings"],
    ]);
  });
});

describe("the Settings pages (one workspace, D-169)", () => {
  const esc = (t: string) => t.replace("&", "&amp;").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const dupIds = (html: string) => {
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]!);
    return ids.filter((id, i) => ids.indexOf(id) !== i);
  };

  it("draw each group with all its sections one after the other, each heading once, the group marked in the navigation", async () => {
    const { SECTION_RENDERS } = await import("@/app/admin/settings/sections");
    // A category with pages of their own (D-317) is drawn page by page, each with only its sections.
    const pages = IN_SETTINGS.filter((x) => x.id !== "integrations").flatMap((c) => [{ c, part: undefined as string | undefined }, ...areas.settingsPartsOf(c.id).map((p) => ({ c, part: p.id }))]);
    expect(pages.filter((x) => x.part).map((x) => `${x.c.id}/${x.part}`)).toEqual(["ai-seo/lab", "ai-seo/seo-rules", "ai-seo/search-engines", "ai-seo/ml-retrieval"]);
    for (const { c, part } of pages) {
      const html = part ? await partPage(c.id, part) : await page(c.id);
      const where = part ? `${c.id}/${part}` : c.id;
      // The group is the open one in the list, every group is listed, and none of the calendar's.
      expect(html, where).toMatch(new RegExp(`<option [^>]*selected=""[^>]*>${esc(c.label)}</option>`));
      for (const other of IN_SETTINGS) expect(html, `${where} lists ${other.id}`).toContain(`href="/admin/settings/${other.id}"`);
      expect(html, where).not.toContain('href="/admin/settings/editorial"');
      expect(html, where).toContain('href="/admin/calendar/settings"'); // the pointer to the calendar's settings
      // Every section of the page is drawn (Move media only while media is on the old bucket), and no other.
      const sections = SETTINGS_SECTIONS.filter((x) => x.category === c.id && x.id !== "move-media" && areas.settingsPartOf(x)?.id === part);
      expect(sections.length, where).toBeGreaterThan(0);
      for (const s of sections) expect(html, `${where} draws ${s.id}`).toContain(`id="section-${s.id}"`);
      for (const s of SETTINGS_SECTIONS.filter((x) => x.category === c.id && !sections.includes(x))) expect(html, `${where} does not draw ${s.id}`).not.toContain(`id="section-${s.id}"`);
      // The page's title once (the page header's since D-337, or the one section's own); a section's title from the page
      // only when it has none of its own and is not alone.
      const title = part ? areas.settingsPart(c.id, part)!.label : c.label;
      expect(html.match(new RegExp(`<h[12][^>]*>${esc(title)}</h[12]>`, "g")) ?? [], where).toHaveLength(1);
      const headings = [...html.matchAll(/<h[23][^>]*>([^<]+)<\/h[23]>/g)].map((m) => m[1]!);
      expect(headings.filter((t, i) => headings.indexOf(t) !== i), `${where}: headings drawn twice`).toEqual([]);
      for (const s of sections) {
        const own = Boolean(SECTION_RENDERS[s.id]!.ownHeading);
        expect(html.match(new RegExp(`<h3 class="text-lg font-semibold text-fg[^"]*">${esc(s.label)}</h3>`, "g")) ?? [], `${s.id}: the page's heading`).toHaveLength(own || sections.length === 1 ? 0 : 1);
      }
      // No row of tabs, no element id twice.
      expect(html, where).not.toContain('role="tablist"');
      expect(dupIds(html), `${where}: element ids used twice`).toEqual([]);
    }
    expect(await page("storage", "move-media")).toContain("Move existing media from S3 to R2");
  }, 120_000);

  it("scroll to the section an address asks for, show a saved form's message there, and list the group's sections as links", async () => {
    const Page = (await import("@/app/admin/settings/[category]/page")).default as unknown as PageFn;
    const html = renderToStaticMarkup(await Page({ params: Promise.resolve({ category: "email" }), searchParams: Promise.resolve({ section: "email-test", ok: "Sent." }) }));
    expect(html).toMatch(/<option [^>]*selected=""[^>]*>Test message</);
    expect(html).toContain('href="#section-email-sender"');
    // The message is inside the section it came from.
    const test = html.slice(html.indexOf('id="section-email-test"'));
    expect(test.slice(0, test.indexOf("</section>"))).toContain("Sent.");
    // D-396: the test alert sits in the same Test message section, off until the deployment sets the webhook token.
    expect(test.slice(0, test.indexOf("</section>"))).toContain("Send test alert");
    expect(test.slice(0, test.indexOf("</section>"))).toContain("Webhook off");
    expect(html.slice(0, html.indexOf('id="section-email-test"'))).not.toContain("Sent.");
  });

  it("draw AI & SEO's headings as pages of their own, each listing every section of the category in its Section select (D-317)", async () => {
    const main = await page("ai-seo");
    const seo = await partPage("ai-seo", "seo-rules");
    // One heading per page, so no heading is drawn above its sections.
    for (const h of ["AI configuration", "SEO intelligence", "Search engine controls", "ML &amp; retrieval"]) expect(main).not.toContain(`>${h}</p>`);
    // The select: this page's sections scroll, the others open their page, under the page's name.
    expect(main).toContain('<option value="mcp" data-href="#section-mcp">MCP</option>');
    expect(main).toContain('<option value="robots" data-href="/admin/settings/ai-seo/search-engines?section=robots">');
    expect(main).toMatch(/<optgroup label="SEO rules"><option value="scoring" data-href="\/admin\/settings\/ai-seo\/seo-rules\?section=scoring">/);
    expect(seo).toContain('<option value="scoring" data-href="#section-scoring">');
    expect(seo).toContain('<option value="mcp" data-href="/admin/settings/ai-seo?section=mcp">');
    // The page's own name and what it holds, under a link to the category (the page header, D-337).
    expect(seo).toMatch(/href="\/admin\/settings\/ai-seo"[^>]*>AI &amp; SEO<\/a>.*<h1[^>]*>SEO rules<\/h1>/s);
  });

  it("send a section of AI & SEO asked on another of its pages to its own page, keeping a saved form's message (D-317)", async () => {
    const Page = (await import("@/app/admin/settings/[category]/page")).default as unknown as PageFn;
    await expect(Page({ params: Promise.resolve({ category: "ai-seo" }), searchParams: Promise.resolve({ section: "robots", ok: "Saved." }) })).rejects.toThrow("NEXT_REDIRECT");
    expect(redirects).toEqual(["/admin/settings/ai-seo/search-engines?section=robots&ok=Saved."]);
    redirects.length = 0;
    await expect(partPage("ai-seo", "seo-rules", { section: "rag", error: "Failed." })).rejects.toThrow("NEXT_REDIRECT");
    expect(redirects).toEqual(["/admin/settings/ai-seo/ml-retrieval?section=rag&error=Failed."]);
    redirects.length = 0;
    await expect(partPage("ai-seo", "search-engines", { section: "mcp" })).rejects.toThrow("NEXT_REDIRECT");
    expect(redirects).toEqual(["/admin/settings/ai-seo?section=mcp"]);
    // An unknown page opens the category (or the section asked), a page under a category without pages too.
    redirects.length = 0;
    await expect(partPage("ai-seo", "nope", { q: "robots" })).rejects.toThrow("NEXT_REDIRECT");
    await expect(partPage("ai-seo", "nope", { section: "indexnow" })).rejects.toThrow("NEXT_REDIRECT");
    await expect(partPage("email", "seo-rules")).rejects.toThrow("NEXT_REDIRECT");
    expect(redirects).toEqual(["/admin/settings/ai-seo?q=robots", "/admin/settings/ai-seo/search-engines?section=indexnow", "/admin/settings/email"]);
    // A page's own section opens there, with the message in it.
    const html = await partPage("ai-seo", "search-engines", { section: "indexnow", ok: "Saved." });
    const box = html.slice(html.indexOf('id="section-indexnow"'));
    expect(box.slice(0, box.indexOf("</section>"))).toContain("Saved.");
  });

  it("open Integrations as a directory, and an integration's form under its row (only that form)", async () => {
    const list = await page("integrations");
    expect(list).toContain('id="integration-cloudflare"');
    expect(list).not.toContain('id="section-cloudflare"');
    expect(list).toContain('href="/admin/settings/integrations?section=cloudflare"');
    // No Section select of the groups (D-337): the directory's own Group select, in the same picker box, lists them.
    expect(list).not.toContain("Go to a section");
    for (const g of areas.SETTINGS_SUBGROUPS.integrations) expect(list, g.id).toContain(`<option value="${g.id}">`);
    const cf = await page("integrations", "cloudflare");
    const row = cf.slice(cf.indexOf('id="integration-cloudflare"'));
    expect(row.indexOf('id="section-cloudflare"')).toBeGreaterThan(0);
    expect(row.indexOf('id="section-cloudflare"')).toBeLessThan(row.indexOf("</article>"));
    expect(cf).toContain('href="/admin/settings/integrations"'); // Close
    expect(cf).not.toContain('id="section-mux"');
    // A section that configures several integrations opens under the first of them.
    const gsc = await page("integrations", "search-console");
    const gscRow = gsc.slice(gsc.indexOf('id="integration-gsc"'));
    expect(gscRow.indexOf('id="section-search-console"')).toBeLessThan(gscRow.indexOf("</article>"));
  });

  it("open a group by its address, send a section asked under another group to its own address, and anything unknown to General", async () => {
    expect(await page("access")).toMatch(/<option [^>]*selected=""[^>]*>Users &amp; access<\/option>/);
    await expect(page("access", "smtp-nope")).resolves.toMatch(/<option [^>]*selected=""[^>]*>Users &amp; access<\/option>/);
    await expect(page("access", "razorpay")).rejects.toThrow("NEXT_REDIRECT");
    expect(redirects).toEqual(["/admin/settings/integrations?section=razorpay"]);
    redirects.length = 0;
    await expect(page("nope")).rejects.toThrow("NEXT_REDIRECT");
    expect(redirects).toEqual(["/admin/settings/general"]);
    // An old category's address still opens its new one (D-149, D-154).
    redirects.length = 0;
    await expect(page("seo", "robots")).rejects.toThrow("NEXT_REDIRECT");
    expect(redirects).toEqual(["/admin/settings/ai-seo/search-engines?section=robots"]);
  });

  it("say how to set up the SEO agent when a group's settings wait for it", async () => {
    agentInstalled = false;
    const html = await page("ai-seo", "mcp");
    // The agent's sections wait for it; the Lab's own switches are on Lab settings, which works without it (D-435, D-436).
    expect(html).toContain("Every setting of this page belongs to the SEO agent, which is not set up.");
    expect(html).not.toContain('id="section-lab-switches"');
    expect(html).toContain('href="/admin/settings/ai-seo/lab"');
    const lab = await partPage("ai-seo", "lab");
    expect(lab).toContain("1 more setting of this page belongs to the SEO agent, which is not set up.");
    for (const id of ["lab-switches", "lab-limits", "lab-publishing"]) expect(lab).toContain(`id="section-${id}"`);
    expect(lab).not.toContain('id="section-lab"');
    expect(html).toContain(`href="${settingsHref("seo-agent")}"`);
    expect(html).not.toContain('id="section-mcp"');
    // What works without the agent stays one choice away (D-317): the category's other pages, which the menu does not
    // list then, in the Section select and in a list of its own.
    expect(html).toContain('data-href="/admin/settings/ai-seo/search-engines?section=robots"');
    expect(html).toContain('href="/admin/settings/ai-seo/search-engines"');
    expect(html).toContain('href="/admin/settings/ai-seo/ml-retrieval"');
    expect(html).toContain('href="/admin/settings/ai-seo/seo-rules"');
    const ml = await partPage("ai-seo", "ml-retrieval");
    expect(ml).toContain("1 more setting of this page belongs to the SEO agent, which is not set up.");
    expect(ml).toContain('id="section-rag"');
    expect(ml).not.toContain('id="section-ml"');
    expect(await partPage("ai-seo", "search-engines")).not.toContain("belong");
    const rules = await partPage("ai-seo", "seo-rules");
    expect(rules).toMatch(/\d+ more settings? of this page belongs? to the SEO agent/);
    expect(rules).toContain('id="section-seo-intel-pauses"');
    // An Integrations section of the agent's says so under its row.
    const emb = await page("integrations", "embeddings");
    expect(emb).toContain("The SEO agent is not set up");
  });

  it("open General at /admin/settings, keeping a search", async () => {
    const Overview = (await import("@/app/admin/settings/page")).default as unknown as (p: { searchParams: Promise<{ q?: string }> }) => Promise<void>;
    await expect(Overview({ searchParams: Promise.resolve({}) })).rejects.toThrow("NEXT_REDIRECT");
    expect(redirects).toEqual(["/admin/settings/general"]);
    redirects.length = 0;
    await expect(Overview({ searchParams: Promise.resolve({ q: "smtp host" }) })).rejects.toThrow("NEXT_REDIRECT");
    expect(redirects).toEqual(["/admin/settings/general?q=smtp%20host"]);
  });

  it("send the content settings' addresses to Editorial → Settings, with their query (D-164, D-211)", async () => {
    await expect(page("editorial", "topics")).rejects.toThrow("NEXT_REDIRECT");
    expect(redirects).toEqual(["/admin/calendar/settings?section=topics"]);
    redirects.length = 0;
    await expect(page("content")).rejects.toThrow("NEXT_REDIRECT");
    expect(redirects).toEqual(["/admin/calendar/settings?group=content"]);
    // A form's redirect after saving (flash) keeps its message.
    expect(areas.calendarSettingsTarget("editorial", { section: "editorial-publishing", ok: "Saved." })).toBe("/admin/calendar/settings?section=editorial-publishing&ok=Saved.");
    expect(areas.calendarSettingsTarget("content", { section: "content-structure" })).toBe("/admin/calendar/settings?section=content-structure");
    expect(areas.calendarSettingsTarget("content", { tab: "x" })).toBe("/admin/calendar/settings?group=content&tab=x");
    expect(areas.calendarSettingsTarget("integrations", {})).toBeNull();
    // Editorial Settings (D-310; one page again since Phase 03, D-342): every content section is drawn once, in the
    // section that holds it; the asked one's section is open, its title once (a form that draws its own heading keeps
    // it, the entry's title is then no heading), and no heading or element id is drawn twice on the page.
    type SettingsPage = (p: { searchParams: Promise<Record<string, string>> }) => Promise<React.ReactElement>;
    const PAGES: Record<string, SettingsPage> = {
      "/admin/calendar/settings": (await import("@/app/admin/(growth)/calendar/settings/page")).default as unknown as SettingsPage,
    };
    const Calendar = PAGES["/admin/calendar/settings"]!;
    const { SECTION_RENDERS } = await import("@/app/admin/settings/sections");
    const { sectionOfSetting, editorialSectionAnchor, SPLIT_SECTIONS } = await import("@/lib/editorial-settings");
    const esc = (t: string) => t.replace("&", "&amp;").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const drawn: Record<string, string> = {};
    for (const [path, P] of Object.entries(PAGES)) {
      const html = renderToStaticMarkup(await P({ searchParams: Promise.resolve({}) }));
      drawn[path] = html;
      // (Per level: the page's section "Images" holds the image model list's own "Images" column, one level down.)
      for (const level of ["h2", "h3"]) {
        const headings = [...html.matchAll(new RegExp(`<${level}[^>]*>([^<]+)</${level}>`, "g"))].map((m) => m[1]!);
        expect(headings.filter((t, i) => headings.indexOf(t) !== i), `${path}: ${level} headings drawn twice`).toEqual([]);
      }
      const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]!);
      expect(ids.filter((id, i) => ids.indexOf(id) !== i), `${path}: element ids used twice`).toEqual([]);
      expect(html).not.toContain('role="tablist"');
      // Nothing named: every section starts closed, all thirteen on the one page.
      const open = [...html.matchAll(/<section id="editorial-settings-[^"]+"[^>]*><button type="button" aria-expanded="(true|false)"/g)].map((m) => m[1]);
      expect(open, path).toHaveLength(13);
      expect(open.every((x) => x === "false"), path).toBe(true);
    }
    const whole = Object.values(drawn).join("");
    for (const s of SETTINGS_SECTIONS.filter((x) => settingsKeptInCalendar(x.category) && !(x.id in SPLIT_SECTIONS))) {
      const own = Boolean(SECTION_RENDERS[s.id]!.ownHeading);
      expect(whole.match(new RegExp(`<h3 class="text-sm font-semibold text-fg[^"]*">${esc(s.label)}</h3>`, "g")) ?? [], `${s.id}: the entry's heading`).toHaveLength(own ? 0 : 1);
      expect(whole.match(new RegExp(`id="section-${s.id}"`, "g")), s.id).toHaveLength(1);
      // On the page settingsHref names.
      expect(drawn[settingsHref(s.id).split("?")[0]!], s.id).toContain(`id="section-${s.id}"`);
    }
    for (const s of SETTINGS_SECTIONS.filter((x) => settingsKeptInCalendar(x.category))) {
      const path = settingsHref(s.id).split("?")[0]!;
      const html = renderToStaticMarkup(await PAGES[path]!({ searchParams: Promise.resolve({ section: s.id, ok: "Saved." }) }));
      const anchor = editorialSectionAnchor(sectionOfSetting(s.id)!.id);
      expect(html, s.id).toMatch(new RegExp(`<section id="${anchor}"[^>]*><button type="button" aria-expanded="true"`));
      expect(html.match(/Saved\./g), `${s.id}: the saved message once`).toHaveLength(1);
      expect(path, s.id).toBe("/admin/calendar/settings");
    }
    // An old area address opens the section its settings are in now, and the record pages are linked.
    const discovery = renderToStaticMarkup(await Calendar({ searchParams: Promise.resolve({ group: "discovery" }) }));
    expect(discovery).toMatch(/<section id="editorial-settings-topic-discovery"[^>]*><button type="button" aria-expanded="true"/);
    expect(discovery).toMatch(/<section id="editorial-settings-general"[^>]*><button type="button" aria-expanded="false"/);
    // D-319's sub-pages send their saved message to the one page.
    const Writing = (await import("@/app/admin/(growth)/calendar/settings/writing/page")).default as unknown as SettingsPage;
    redirects.length = 0;
    await expect(Writing({ searchParams: Promise.resolve({ section: "comments", ok: "Saved." }) })).rejects.toThrow("NEXT_REDIRECT");
    expect(redirects).toEqual(["/admin/calendar/settings?section=comments&ok=Saved."]);
    // The old Calendar & connections area still opens General, which shows the calendar in use and links to
    // Integrations → Connected calendars, where calendars are connected; it holds no calendar credential form.
    const calendar = renderToStaticMarkup(await Calendar({ searchParams: Promise.resolve({ group: "calendar" }) }));
    expect(calendar).toContain('id="editorial-connected-calendar"');
    expect(calendar).toContain('id="editorial-time-zone"');
    expect(calendar).toContain(`href="${areas.settingsHref("calendars").replace(/&/g, "&amp;")}"`);
    expect(calendar).not.toContain('type="password"');
    expect(calendar).not.toContain("App password");
    for (const href of ["/admin/content/sources", "/admin/content/topics", "/admin/content/profiles"]) expect(whole).toContain(`href="${href}"`);
    // A section of another category opens in Admin settings.
    redirects.length = 0;
    await expect(Calendar({ searchParams: Promise.resolve({ section: "llm" }) })).rejects.toThrow("NEXT_REDIRECT");
    expect(redirects[0]).toContain("/admin/settings/");
    // The old Connected calendar page sends its query to Integrations → Connected calendars.
    redirects.length = 0;
    const Connect = (await import("@/app/admin/(growth)/calendar/connect/page")).default as unknown as (p: { searchParams: Promise<Record<string, string>> }) => Promise<React.ReactElement>;
    await expect(Connect({ searchParams: Promise.resolve({ ok: "Connected." }) })).rejects.toThrow("NEXT_REDIRECT");
    expect(redirects).toEqual(["/admin/settings/integrations?section=calendars&ok=Connected."]);
  }, 120_000);
});

describe("old addresses", () => {
  it("send every old section to the section that has it now, keeping the rest of the query", () => {
    for (const [old, map] of Object.entries(OLD_ADDRESSES)) for (const id of Object.values(map)) expect(areas.settingsSection(id), `${old} → ${id}`).toBeDefined();
    expect(movedTo("/admin/integrations", {})).toBe("/admin/settings/integrations?section=integration-directory");
    expect(movedTo("/admin/integrations", { section: "rag", q: "kubernetes ingress" })).toBe("/admin/settings/ai-seo/ml-retrieval?section=rag&q=kubernetes+ingress");
    expect(movedTo("/admin/integrations", { section: "gemini-title" })).toBe("/admin/calendar/settings?section=media-generation");
    expect(movedTo("/admin/storage", { section: "move", plan: "1" })).toBe("/admin/settings/storage?section=move-media&plan=1");
    expect(movedTo("/admin/email", { section: "test", ok: "Sent." })).toBe("/admin/settings/email?section=email-test&ok=Sent.");
    expect(movedTo("/admin/invoices/settings", {})).toBe("/admin/settings/payments?section=invoices");
    expect(movedTo("/admin/integrations", { section: "unknown" })).toBe("/admin/settings/integrations?section=integration-directory");
    // "Data sources" opened on the Google properties, which are Search Console & GA4's now (D-154).
    expect(movedTo("/admin/automation", { section: "data" })).toBe("/admin/settings/integrations?section=search-console");
    expect(() => movedTo("/admin/nope", {})).toThrow();
  });

  it("redirect from the old pages", async () => {
    const pages: [string, string, Record<string, string>, string][] = [
      ["/admin/integrations", "@/app/admin/integrations/page", { section: "analytics" }, "/admin/settings/integrations?section=analytics"],
      ["/admin/storage", "@/app/admin/storage/page", {}, "/admin/settings/integrations?section=media-storage"],
      ["/admin/email", "@/app/admin/email/page", { section: "provider" }, "/admin/settings/integrations?section=email"],
      ["/admin/invoices/settings", "@/app/admin/invoices/settings/page", {}, "/admin/settings/payments?section=invoices"],
      ["/admin/automation", "@/app/admin/(growth)/automation/page", { section: "llm-budget", scope: "day" }, "/admin/settings/integrations?section=llm&scope=day"], // D-110: the budget card is gone, so no anchor
    ];
    for (const [old, mod, query, to] of pages) {
      redirects.length = 0;
      const Page = (await import(/* @vite-ignore */ mod)).default as (p: { searchParams: Promise<Record<string, string>> }) => Promise<void>;
      await expect(Page({ searchParams: Promise.resolve(query) }), old).rejects.toThrow("NEXT_REDIRECT");
      expect(redirects, old).toEqual([to]);
    }
    redirects.length = 0;
    const Mcp = (await import("@/app/admin/(growth)/automation/mcp/page")).default as () => void;
    expect(() => Mcp()).toThrow("NEXT_REDIRECT");
    expect(redirects).toEqual(["/admin/settings/ai-seo?section=mcp#mcp-clients-h"]);
    const Advanced = (await import("@/app/admin/advanced/page")).default as () => void;
    expect(() => Advanced()).toThrow("NEXT_REDIRECT");
    expect(redirects.at(-1)).toBe("/admin/settings");
  });
});
