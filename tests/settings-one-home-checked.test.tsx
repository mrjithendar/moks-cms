import { execFileSync } from "node:child_process";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { schema } from "@/db";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";

/**
 * Three settings the Phase 1 plan listed as duplicates already have one editable home (owner spec, 15 Dec: every
 * setting lives in exactly one place). This pins it, so a second editable copy fails here:
 * - comments: Appearance → General (Settings → Content → Comments & moderation is a read-only overview);
 * - title templates: Appearance → SEO (Settings → Content → Titles & meta templates is a read-only overview);
 * - the Search Console and GA4 properties: Settings → Integrations → Search Console & GA4 (the "search-console" area
 *   of the SEO settings, drawn nowhere else);
 * - the knowledge base (Hybrid RAG): Settings → AI & SEO → Hybrid RAG (the Article index page and the ML section
 *   only show its state; the connection itself is an integration, Settings → Integrations → MOKS RAG).
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ getAll: () => [], get: () => undefined }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }), usePathname: () => "/admin/settings/content", useSearchParams: () => new URLSearchParams(), redirect: () => {}, notFound: () => {} }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
const admin: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
vi.mock("@/lib/session", () => ({ getSessionUser: async () => admin, requireRole: async () => admin, requireUser: async () => admin }));

beforeAll(async () => {
  const db = await freshDb();
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
});

/** The markup of one Settings section, drawn by the component Settings draws for it. */
const settingsSection = async (id: string) => {
  const { SECTION_RENDERS } = await import("@/app/admin/settings/sections");
  const render = SECTION_RENDERS[id]?.render as unknown as (() => Promise<React.ReactElement>) | undefined;
  expect(render, id).toBeDefined();
  return renderToStaticMarkup(await render!());
};
const controls = /<(input|select|textarea)\b(?![^>]*type="hidden")/;

describe("settings that already have one editable home", () => {
  it("comments: Settings shows them read only and links to Appearance → General", async () => {
    const part = await settingsSection("comments");
    expect(part).not.toMatch(controls);
    expect(part).toContain("/admin/appearance?section=general");
  });

  it("title templates: Settings shows them read only and links to Appearance → SEO", async () => {
    const part = await settingsSection("title-templates");
    expect(part).not.toMatch(controls);
    expect(part).toContain("/admin/appearance?section=seo");
  });

  it("the knowledge base: the Article index page only shows its state and links to the one settings home", async () => {
    const { settingsHref } = await import("@/lib/settings-areas");
    expect(settingsHref("rag")).toContain("/admin/settings/ai-seo");
    const Page = (await import("@/app/admin/article-index/page")).default as unknown as () => Promise<React.ReactElement>;
    const html = renderToStaticMarkup(await Page());
    // Its one select is the page-view drop-down (D-312: Article index is a view of AI settings), not a setting.
    expect(html).not.toMatch(/<form\b|<textarea\b|<input\b(?![^>]*type="hidden")/);
    expect(html).toContain(settingsHref("rag").replaceAll("&", "&amp;"));
  });

  it("the Search Console and GA4 properties: one area of the SEO settings, drawn only in Integrations", async () => {
    const { SETTINGS_TABS } = await import("@/lib/seo-intel/settings-meta");
    expect(SETTINGS_TABS.filter((t) => t.sections.includes("google")).map((t) => t.id)).toEqual(["search-console"]);
    const uses = execFileSync("grep", ["-rlE", 'area: "search-console"|only="search-console"|area="search-console"', "src"], { encoding: "utf8" }).trim().split("\n");
    expect(uses).toEqual(["src/app/admin/settings/sections/search-console.tsx"]);
    // Every SettingsForm is one area on its own (`only`): no page draws the whole document, which would repeat them.
    const forms = execFileSync("grep", ["-rn", "<SettingsForm", "src"], { encoding: "utf8" }).trim().split("\n");
    for (const f of forms) expect(f, f).toContain("only=");
  });
});
