import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { migrateDb, migrationsDir } from "@/db/migrate";
import type { Actor } from "@/lib/posts";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";

/**
 * The redirect manager (Admin → AI & SEO → Redirects, D-122): what a save accepts and refuses, how it re-points to
 * avoid chains, the audit entries, how the proxy answers database rows (308, 410, live content first, the site folder's
 * rules before them), the hit counter, the read-only site-folder rows and the helper the 404 log uses.
 */

vi.mock("server-only", () => ({}));
// The site folder's redirects for these tests (the fixture's config/redirects.json is empty); config/gone.json is the
// fixture's own (it has /sample-page).
vi.mock("@/config/redirects", () => {
  const redirects = [{ source: "/from-file", destination: "/blog/file-target" }];
  return { redirects, redirectFor: (p: string) => redirects.find((r) => r.source === (p.length > 1 ? p.replace(/\/+$/, "") : p))?.destination };
});
vi.mock("@/lib/site-config/maintenance", async (orig) => ({
  ...(await orig<typeof import("@/lib/site-config/maintenance")>()),
  maintenanceState: async () => ({ enabled: false, message: "", retryAfterMinutes: 30 }),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${to};307;` });
  },
}));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
const sessionAdmin: SessionUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() };
vi.mock("@/lib/session", () => ({ getSessionUser: async () => sessionAdmin, requireRole: async () => sessionAdmin, requireUser: async () => sessionAdmin }));

const manager = await import("@/lib/redirect-manager");
const { saveRedirect, deleteRedirect, normalizeSource, normalizeTarget, fileRules, searchFileRules, redirectCovering, pathsCoveredByRedirects, redirectManagerHref } = manager;
const { databaseRedirect, findRedirect, flushRedirectHits, recordRedirect, resetRedirectRules } = await import("@/lib/redirects");
const { APP_SEGMENTS, liveReason } = await import("@/lib/live-paths");
const { invalidateContent } = await import("@/lib/content");
const { proxy } = await import("@/proxy");

const ADMIN: Actor = { id: "admin", role: "admin", label: "admin@example.com" };
const AUTHOR: Actor = { id: "w", role: "author", label: "w@example.com" };
const ROOT = path.resolve(import.meta.dirname, "..");

let db: Db;

async function seed() {
  db = await freshDb();
  await db.insert(schema.user).values({ id: "u1", name: "Writer", email: "w@example.com", role: "author" });
  await db.insert(schema.authorProfile).values({ userId: "u1", slug: "writer", displayName: "Writer" });
  const base = { collection: "blog", description: "A description that is comfortably longer than fifty characters for the schema.", category: "kubernetes", contentType: "tutorial", authorId: "u1", body: "## Hello\n\nBody" };
  await db.insert(schema.post).values([
    { ...base, slug: "live-post", title: "A live published post", status: "published", publishedAt: new Date("2026-10-20T03:30:00Z"), tags: ["GitOps"] },
    { ...base, slug: "new-home", title: "Where things moved to", status: "published", publishedAt: new Date("2026-10-21T03:30:00Z") },
    { ...base, slug: "draft-post", title: "A draft", status: "draft" },
  ]);
  await db.insert(schema.page).values({ slug: "about", title: "About", description: "A description that is comfortably longer than fifty characters for pages.", body: "Hi" });
  invalidateContent();
  resetRedirectRules();
}

const rows = () => db.select().from(schema.redirect).orderBy(schema.redirect.fromPath);
const row = async (from: string) => (await db.select().from(schema.redirect).where(eq(schema.redirect.fromPath, from)))[0];
const auditRows = () => db.select().from(schema.auditLog).where(sql`${schema.auditLog.action} like 'redirect.%'`).orderBy(schema.auditLog.createdAt);
const request = (url: string, init: { cookie?: string } = {}) => new NextRequest(url, { headers: { host: new URL(url).host, ...(init.cookie ? { cookie: init.cookie } : {}) } });
const add = (from: string, to: string, extra: Record<string, unknown> = {}) => saveRedirect(ADMIN, null, { from, to, ...extra });

beforeEach(async () => {
  vi.stubEnv("CONTENT_DIR", "");
  delete process.env.CONTENT_DIR;
  await seed();
});
afterEach(async () => {
  await flushRedirectHits(db).catch(() => 0);
  vi.unstubAllEnvs();
  setDbForTests(undefined);
  invalidateContent();
  resetRedirectRules();
});

describe("paths and targets", () => {
  it("normalises the old path and refuses what can never match a request", () => {
    expect(normalizeSource("/old-post/")).toBe("/old-post");
    expect(normalizeSource("https://jithendar.com/2019/05/old/")).toBe("/2019/05/old");
    expect(normalizeSource("https://www.jithendar.com/x")).toBe("/x");
    expect(normalizeSource("/café")).toBe("/caf%C3%A9");
    expect(() => normalizeSource("https://example.com/x")).toThrow(/on this site/);
    expect(() => normalizeSource("old-post")).toThrow(/start with \//);
    expect(() => normalizeSource("/old?x=1")).toThrow(/query string/);
    expect(() => normalizeSource("")).toThrow(/old path/);
  });

  it("accepts internal paths, and another site only when External target is ticked", () => {
    expect(normalizeTarget("/blog/new-home/?ref=x#top", false)).toBe("/blog/new-home?ref=x#top");
    expect(normalizeTarget("https://jithendar.com/blog/new-home", false)).toBe("/blog/new-home");
    expect(normalizeTarget("https://jithendar.com/blog/new-home", true)).toBe("/blog/new-home");
    expect(() => normalizeTarget("https://example.com/docs", false)).toThrow(/Tick “External target”/);
    expect(normalizeTarget("https://example.com/docs", true)).toBe("https://example.com/docs");
    expect(() => normalizeTarget("/blog/new-home", true)).toThrow(/not a full address/);
    expect(() => normalizeTarget("javascript:alert(1)", true)).toThrow(/https:\/\/ or http:\/\//);
    expect(() => normalizeTarget("https://user:pw@example.com/", true)).toThrow(/user name or password/);
    expect(() => normalizeTarget("", false)).toThrow(/Enter where/);
  });
});

describe("saving a redirect", () => {
  it("adds one, writes the audit log, and is admin-only", async () => {
    const { message } = await add("/old-post", "/blog/new-home");
    expect(message).toBe("/old-post now redirects to /blog/new-home.");
    expect(await row("/old-post")).toMatchObject({ toPath: "/blog/new-home", gone: false, hits: 0, createdBy: "admin@example.com" });
    const [entry] = await auditRows();
    expect(entry).toMatchObject({ action: "redirect.create", target: "/old-post", actor: "admin@example.com", severity: "notice", detail: { after: "/blog/new-home" } });
    await expect(saveRedirect(AUTHOR, null, { from: "/x", to: "/blog/new-home" })).rejects.toMatchObject({ status: 403 });
    await expect(add("/old-post", "/blog/live-post")).rejects.toThrow(/already exists/);
  });

  it("refuses a redirect from a live address", async () => {
    await expect(add("/blog/live-post", "/blog/new-home")).rejects.toThrow(/live: a published post is there/);
    await expect(add("/about", "/blog/new-home")).rejects.toThrow(/a page \(Admin → Pages\)/);
    await expect(add("/category/kubernetes", "/blog/new-home")).rejects.toThrow(/category “kubernetes” exists/);
    await expect(add("/tag/gitops", "/blog/new-home")).rejects.toThrow(/tagged “gitops”/);
    await expect(add("/authors/writer", "/blog/new-home")).rejects.toThrow(/author “writer”/);
    await expect(add("/blog", "/blog/new-home")).rejects.toThrow(/listing/);
    await expect(add("/", "/blog/new-home")).rejects.toThrow(/home page/);
    await expect(add("/admin/posts", "/blog/new-home")).rejects.toThrow(/site itself serves \/admin/);
    await expect(add("/search", "/blog/new-home")).rejects.toThrow(/site itself serves/);
    await expect(add("/favicon.ico", "/blog/new-home")).rejects.toThrow(/site itself serves|public/);
    // Not live: a draft's address, a trashed or unknown page, a tag nobody uses.
    await expect(add("/blog/draft-post", "/blog/new-home")).resolves.toBeTruthy();
    await expect(add("/tag/unused", "/blog/new-home")).resolves.toBeTruthy();
    await expect(add("/2019/05/old", "/blog/new-home")).resolves.toBeTruthy();
  });

  it("on a fresh installation, treats the bundled content the site serves as live", async () => {
    db = await freshDb(); // no post, page or author yet: the site shows the bundled content
    invalidateContent();
    expect(await liveReason("/terms")).toMatch(/a page/);
    expect(await liveReason("/authors/jithendar-dharmapuri")).toMatch(/has a profile/);
    // The bundled posts are all in review: not published, so not live.
    expect(await liveReason("/blog/github-actions-authenticate-minikube")).toBeNull();
    expect(await liveReason("/blog/never-existed")).toBeNull();
  });

  it("refuses a path the site folder already answers", async () => {
    await expect(add("/sample-page", "/blog/new-home")).rejects.toThrow(/config\/gone.json .* answers 410 Gone/);
    await expect(add("/from-file", "/blog/new-home")).rejects.toThrow(/config\/redirects.json .* redirects/);
  });

  it("refuses loops, and follows a target that already redirects to its end (no chains)", async () => {
    await add("/b", "/blog/new-home");
    await expect(add("/a", "/a")).rejects.toThrow(/loop: \/a → \/a/);
    await expect(add("/blog/new-home-old", "/b")).resolves.toMatchObject({ row: { toPath: "/blog/new-home" } });
    await add("/c", "/d");
    await expect(add("/d", "/c")).rejects.toThrow(/loop: \/d → \/c → \/d/);
    // Through the site folder's rule too, keeping the typed query string.
    const viaFile = await add("/e", "/from-file?utm=1");
    expect(viaFile.row.toPath).toBe("/blog/file-target?utm=1");
    expect(viaFile.message).toMatch(/points straight to \/blog\/file-target\?utm=1 \(no chain\)/);
  });

  it("re-points redirects that ended at the new source, as a slug change does", async () => {
    await add("/x1", "/m");
    await add("/x2", "/m?ref=2");
    const saved = await add("/m", "/blog/new-home");
    expect(saved.plan.repoint.map((r) => r.from).sort()).toEqual(["/x1", "/x2"]);
    expect((await row("/x1"))!.toPath).toBe("/blog/new-home");
    expect((await row("/x2"))!.toPath).toBe("/blog/new-home?ref=2");
    const entries = await auditRows();
    expect(entries.at(-1)!.detail).toMatchObject({ repointed: expect.arrayContaining(["/x1", "/x2"]) });
  });

  it("stores external targets only when ticked", async () => {
    await expect(add("/docs", "https://example.com/docs")).rejects.toThrow(/External target/);
    const { row: r } = await add("/docs", "https://example.com/docs", { external: "on" });
    expect(r.toPath).toBe("https://example.com/docs");
    // An external row is never followed as a chain, and is not re-pointed.
    await expect(add("/docs-2", "/docs")).resolves.toMatchObject({ row: { toPath: "https://example.com/docs" } });
  });

  it("marks a path 410 Gone, never with a redirect ending there", async () => {
    const { row: r, message } = await add("/spam-page", "/ignored", { gone: "on" });
    expect(r).toMatchObject({ gone: true, toPath: "" });
    expect(message).toBe("/spam-page now answers 410 Gone.");
    await expect(add("/to-spam", "/spam-page")).rejects.toThrow(/marked 410 Gone/);
    await expect(add("/to-file-gone", "/sample-page")).rejects.toThrow(/config\/gone.json/);
    await add("/into", "/target-of-into");
    await expect(add("/target-of-into", "", { gone: true })).rejects.toThrow(/Other redirects send visitors to \/target-of-into: \/into/);
  });

  it("edits a row in place, or as a new row when its source changes, and audits both", async () => {
    await add("/old", "/blog/new-home");
    await db.update(schema.redirect).set({ hits: 7 }).where(eq(schema.redirect.fromPath, "/old"));
    await saveRedirect(ADMIN, "/old", { from: "/old", to: "/blog/live-post" });
    expect(await row("/old")).toMatchObject({ toPath: "/blog/live-post", hits: 7 });
    expect((await row("/old"))!.updatedAt).toBeInstanceOf(Date);
    await saveRedirect(ADMIN, "/old", { from: "/older", to: "/blog/live-post" });
    expect(await row("/old")).toBeUndefined();
    expect(await row("/older")).toMatchObject({ hits: 0 });
    const [, update, move] = await auditRows();
    expect(update).toMatchObject({ action: "redirect.update", target: "/old", detail: { before: "/blog/new-home", after: "/blog/live-post" } });
    expect(move).toMatchObject({ action: "redirect.update", target: "/older", detail: { previousFrom: "/old" } });
    await expect(saveRedirect(ADMIN, "/nope", { from: "/nope", to: "/blog/live-post" })).rejects.toMatchObject({ status: 404 });
  });

  it("deletes a row and audits it", async () => {
    await add("/old", "/blog/new-home");
    await deleteRedirect(ADMIN, "/old");
    expect(await rows()).toEqual([]);
    expect((await auditRows()).at(-1)).toMatchObject({ action: "redirect.delete", target: "/old", detail: { before: "/blog/new-home", hits: 0, recordedBy: "admin@example.com" } });
    await expect(deleteRedirect(ADMIN, "/old")).rejects.toMatchObject({ status: 404 });
    await expect(deleteRedirect(AUTHOR, "/old")).rejects.toMatchObject({ status: 403 });
  });

  it("keeps the slug-change rows working: a rename drops a 410 row at the new path", async () => {
    await add("/blog/renamed", "", { gone: true });
    await recordRedirect("/blog/live-post", "/blog/renamed", db);
    expect(await row("/blog/renamed")).toBeUndefined();
    expect(await row("/blog/live-post")).toMatchObject({ toPath: "/blog/renamed", gone: false, createdBy: null });
    // The pages' own lookup never returns a 410 row.
    await add("/gone-here", "", { gone: true });
    expect(await findRedirect("/gone-here")).toBeUndefined();
    expect(await findRedirect("/blog/live-post")).toBe("/blog/renamed");
  });
});

describe("the proxy", () => {
  it("answers a database redirect with a 308 in one hop, keeping the query string", async () => {
    await add("/old-post", "/blog/new-home");
    const res = await proxy(request("https://jithendar.com/old-post/?utm_source=x"));
    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe("https://jithendar.com/blog/new-home?utm_source=x");
    const ext = await add("/docs", "https://example.com/docs", { external: true });
    expect(ext.row.toPath).toBe("https://example.com/docs");
    expect((await proxy(request("https://jithendar.com/docs"))).headers.get("location")).toBe("https://example.com/docs");
  });

  it("answers a 410 row like config/gone.json: 410, plain text, noindex", async () => {
    await add("/spam-page", "", { gone: true });
    const res = await proxy(request("https://jithendar.com/spam-page"));
    const file = await proxy(request("https://jithendar.com/sample-page"));
    for (const r of [res, file]) {
      expect(r.status).toBe(410);
      expect(r.headers.get("x-robots-tag")).toBe("noindex, nofollow");
      expect(r.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    }
    expect(await res.text()).toBe("410 Gone\n");
  });

  it("puts the site folder's rules first, and live content before a database row", async () => {
    // Rows the manager would refuse, written straight to the table (as an old row or another tool might).
    await db.insert(schema.redirect).values([
      { fromPath: "/sample-page", toPath: "/blog/new-home" },
      { fromPath: "/from-file", toPath: "/blog/new-home" },
      { fromPath: "/blog/live-post", toPath: "/blog/new-home" },
      { fromPath: "/admin/posts", toPath: "/blog/new-home" },
    ]);
    resetRedirectRules();
    expect((await proxy(request("https://jithendar.com/sample-page"))).status).toBe(410);
    expect((await proxy(request("https://jithendar.com/from-file"))).headers.get("location")).toBe("https://jithendar.com/blog/file-target");
    const live = await proxy(request("https://jithendar.com/blog/live-post"));
    expect(live.headers.has("x-middleware-next")).toBe(true);
    expect((await proxy(request("https://jithendar.com/admin/posts"))).headers.has("x-middleware-next")).toBe(true);
    expect(await databaseRedirect("/blog/live-post")).toBeNull();
  });

  it("leaves a draft preview to the pages, and follows changes at once on this server", async () => {
    await add("/blog/draft-post", "/blog/new-home");
    expect((await proxy(request("https://jithendar.com/blog/draft-post", { cookie: "site_preview=1" }))).headers.has("x-middleware-next")).toBe(true);
    expect((await proxy(request("https://jithendar.com/blog/draft-post"))).status).toBe(308);
    await deleteRedirect(ADMIN, "/blog/draft-post");
    expect((await proxy(request("https://jithendar.com/blog/draft-post"))).headers.has("x-middleware-next")).toBe(true);
  });

  it("counts hits in memory and writes them in one update per row", async () => {
    await add("/old-post", "/blog/new-home");
    await add("/spam-page", "", { gone: true });
    for (let i = 0; i < 3; i++) await proxy(request("https://jithendar.com/old-post"));
    await proxy(request("https://jithendar.com/spam-page"));
    await proxy(request("https://jithendar.com/blog/live-post")); // no rule: nothing counted
    expect((await row("/old-post"))!.hits).toBe(0); // nothing written per request
    expect(await flushRedirectHits(db)).toBe(2);
    expect(await row("/old-post")).toMatchObject({ hits: 3, lastHitAt: expect.any(Date) });
    expect((await row("/spam-page"))!.hits).toBe(1);
    expect(await flushRedirectHits(db)).toBe(0);
  });

  it("still answers when the hits cannot be written", async () => {
    await add("/old-post", "/blog/new-home");
    expect((await proxy(request("https://jithendar.com/old-post"))).status).toBe(308);
    const broken = { update: () => { throw new Error("database down"); } } as unknown as Db;
    expect(await flushRedirectHits(broken)).toBe(1);
    expect((await row("/old-post"))!.hits).toBe(0);
  });
});

describe("site folder rows and helpers", () => {
  it("lists the site folder's rules with their file, read-only", () => {
    const all = fileRules();
    expect(all).toContainEqual({ from: "/sample-page", to: null, gone: true, file: "config/gone.json" });
    expect(all).toContainEqual({ from: "/from-file", to: "/blog/file-target", gone: false, file: "config/redirects.json" });
    expect(searchFileRules("file-target")).toEqual([{ from: "/from-file", to: "/blog/file-target", gone: false, file: "config/redirects.json" }]);
  });

  it("tells the 404 log which paths a rule answers", async () => {
    await add("/old-post", "/blog/new-home");
    expect(await redirectCovering("/old-post/?x=1")).toEqual({ source: "database", gone: false, to: "/blog/new-home" });
    expect(await redirectCovering("/sample-page")).toEqual({ source: "config/gone.json", gone: true, to: null });
    expect(await redirectCovering("/from-file")).toMatchObject({ source: "config/redirects.json" });
    expect(await redirectCovering("/nothing")).toBeNull();
    expect(await pathsCoveredByRedirects(["/old-post", "/sample-page", "/nothing", "/from-file/"])).toEqual(new Set(["/old-post", "/sample-page", "/from-file/"]));
    expect(redirectManagerHref({ from: "/a b" })).toBe("/admin/redirects?from=%2Fa+b#add");
    expect(redirectManagerHref()).toBe("/admin/redirects");
  });

  it("knows every top-level route of the app (a new one must be added to APP_SEGMENTS)", async () => {
    const app = path.join(ROOT, "src/app");
    const NOT_ROUTES = new Set(["error.tsx", "global-error.tsx", "globals.css", "layout.tsx", "not-found.tsx", "page.tsx", "theme-tokens.css"]);
    const FILE_ROUTES: Record<string, string> = { "sitemap.ts": "sitemap.xml", "manifest.ts": "manifest.webmanifest", "icon.svg": "icon.svg", "opengraph-image.tsx": "opengraph-image" };
    const missing: string[] = [];
    for (const name of readdirSync(app)) {
      if (statSync(path.join(app, name)).isDirectory()) {
        if (/^[[_(]/.test(name)) continue;
        if (!APP_SEGMENTS.has(name) && !["blog", "news", "projects", "category", "tag", "authors"].includes(name)) missing.push(name);
      } else if (!NOT_ROUTES.has(name)) {
        const segment = FILE_ROUTES[name];
        if (!segment || !APP_SEGMENTS.has(segment)) missing.push(name);
      }
    }
    expect(missing, "src/app routes missing from APP_SEGMENTS in src/lib/live-paths.ts (or from this test's lists)").toEqual([]);
    expect(await liveReason("/robots.txt")).toMatch(/site itself/);
  });
});

describe("the admin page", () => {
  type PageFn = (props: { searchParams: Promise<Record<string, string>> }) => Promise<React.ReactElement>;
  const render = async (sp: Record<string, string> = {}) => {
    const Page = (await import("@/app/admin/(growth)/redirects/page")).default as unknown as PageFn;
    return renderToStaticMarkup(await Page({ searchParams: Promise.resolve(sp) }));
  };

  it("lists database rows with hits and actions, and the site folder's rows read-only with their source", async () => {
    await add("/old-post", "/blog/new-home");
    await db.update(schema.redirect).set({ hits: 12 }).where(eq(schema.redirect.fromPath, "/old-post"));
    const html = await render();
    expect(html).toContain("<code class=\"text-xs text-fg\">/old-post</code>");
    expect(html).toContain(">12<");
    expect(html).toContain('aria-label="Edit the redirect from /old-post"');
    expect(html).toContain('aria-label="Delete the redirect from /old-post"');
    expect(html).toContain("config/gone.json");
    expect(html).toContain("config/redirects.json");
    // The site folder's rows have no edit or delete controls.
    expect(html).not.toContain("redirect from /sample-page");
    expect(html).not.toContain("redirect from /from-file");
  });

  it("prefills the add form from ?from= (the 404 log's Create redirect) and the edit form from ?edit=", async () => {
    expect(await render({ from: "/missing-page" })).toMatch(/id="redirect-from"[^>]*value="\/missing-page"/);
    await add("/spam-page", "", { gone: true });
    const html = await render({ edit: "/spam-page" });
    expect(html).toContain("Edit the redirect from /spam-page");
    expect(html).toContain('name="original" value="/spam-page"');
    expect(html).toMatch(/name="gone" checked=""/);
  });
});

describe("migration 0049", () => {
  it("adds the columns to existing rows and rolls back, dropping 410 rows", async () => {
    const pg = new PGlite();
    const local = drizzle(pg, { schema }) as unknown as Db;
    try {
      await migrateDb(local);
      const statements = (file: string) => readFileSync(path.resolve(migrationsDir(), file), "utf8").split("--> statement-breakpoint").map((x) => x.trim()).filter(Boolean);
      for (const s of statements("../rollback/0049_redirect_manager.down.sql")) await local.execute(sql.raw(s));
      await local.execute(sql`insert into redirect (from_path, to_path) values ('/old', '/new')`);
      for (const s of statements("0049_redirect_manager.sql")) await local.execute(sql.raw(s));
      expect(rowsOf(await local.execute(sql`select from_path, to_path, gone, hits, last_hit_at, created_by from redirect`))).toEqual([{ from_path: "/old", to_path: "/new", gone: false, hits: 0, last_hit_at: null, created_by: null }]);
      await local.execute(sql`insert into redirect (from_path, to_path, gone) values ('/spam', '', true)`);
      for (const s of statements("../rollback/0049_redirect_manager.down.sql")) await local.execute(sql.raw(s));
      expect(rowsOf(await local.execute(sql`select from_path, to_path from redirect`))).toEqual([{ from_path: "/old", to_path: "/new" }]);
      expect(rowsOf(await local.execute(sql`select column_name from information_schema.columns where table_name = 'redirect' order by column_name`)).map((r) => (r as { column_name: string }).column_name)).toEqual(["created_at", "from_path", "to_path"]);
    } finally {
      await pg.close();
    }
  });
});
