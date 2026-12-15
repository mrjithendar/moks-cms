import { readFileSync } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import type { SessionUser } from "@/lib/session";
import { createPost, publishPost, updatePost, type Actor } from "@/lib/posts";
import { listRevisions } from "@/lib/revisions";
import { DESCRIPTION_LENGTH, metaDescriptionCount, SEO_TITLE_MAX, seoTitleCount, summaryCount } from "@/lib/seo/field-limits";
import { DESCRIPTION_CHARS } from "@/lib/seo-intel/technical";
import { freshDb } from "./db-helpers";

/** Bulk SEO editing (D-123): admin/posts/seo and bulkSeoAction in admin/posts/actions.ts. */

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
// The page carries the Posts view picker (Phase 03, D-342), a client component that reads the router.
vi.mock("next/navigation", async (orig) => ({ ...(await orig<typeof import("next/navigation")>()), useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }) }));
const session = vi.hoisted(() => ({ user: null as SessionUser | null }));
vi.mock("@/lib/session", async (orig) => ({
  ...(await orig<typeof import("@/lib/session")>()),
  getSessionUser: async () => session.user,
  requireRole: async () => session.user,
}));

const admin: Actor = { id: "admin", role: "admin", label: "admin@example.com" };
const author: Actor = { id: "author", role: "author", label: "a@example.com" };
const other: Actor = { id: "other", role: "author", label: "o@example.com" };
const signIn = (a: Actor, extra: Partial<SessionUser> = {}) => {
  session.user = { id: a.id, name: a.id, email: a.label, role: a.role, emailVerified: true, image: null, sessionCreatedAt: new Date(), ...extra };
};

const base = {
  collection: "blog",
  title: "A post whose search fields are edited in bulk",
  description: "A description that is comfortably longer than fifty characters for the schema.",
  body: "## Hello\n\nBody text.",
  category: "kubernetes",
  tags: ["GitOps"],
  contentType: "tutorial",
  status: "draft",
};
const post = (a: Actor, slug: string, extra: Record<string, unknown> = {}) => createPost(a, { ...base, slug, ...extra });
const edit = (row: { id: string; version: number }, values: { seoTitle?: string | null; seoDescription?: string | null; noindex?: boolean }) => ({
  id: row.id,
  version: row.version,
  seoTitle: values.seoTitle ?? null,
  seoDescription: values.seoDescription ?? null,
  noindex: values.noindex ?? false,
});
const GOOD_DESCRIPTION = "A meta description written for search results, between fifty and one hundred sixty characters.";

let db: Db;
beforeEach(async () => {
  vi.stubEnv("CONTENT_DIR", "");
  delete process.env.CONTENT_DIR;
  db = await freshDb();
  for (const a of [admin, author, other]) await db.insert(schema.user).values({ id: a.id, name: a.id, email: a.label, role: a.role });
  await db.insert(schema.authorProfile).values([
    { userId: "admin", slug: "jithendar-dharmapuri", displayName: "Admin" },
    { userId: "author", slug: "writer", displayName: "Writer" },
    { userId: "other", slug: "other-writer", displayName: "Other" },
  ]);
  signIn(admin);
});
afterEach(() => {
  vi.unstubAllEnvs();
  setDbForTests(undefined);
  session.user = null;
});

describe("bulkSeoAction", () => {
  it("saves the other rows of a batch and reports the one with a stale version", async () => {
    const { bulkSeoAction } = await import("@/app/admin/posts/actions");
    const a = await post(admin, "bulk-a");
    const b = await post(admin, "bulk-b");
    const c = await post(admin, "bulk-c");
    // Someone saves b in the editor after the bulk view loaded it.
    await updatePost(admin, b.id, { title: "Retitled in the editor meanwhile" }, { baseVersion: b.version });

    const result = await bulkSeoAction([
      edit(a, { seoTitle: "Search title for post A", seoDescription: GOOD_DESCRIPTION }),
      edit(b, { seoTitle: "Search title for post B" }),
      edit(c, { noindex: true }),
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const byId = new Map(result.rows.map((r) => [r.id, r]));
    expect(byId.get(a.id)).toMatchObject({ ok: true, version: 2, seoTitle: "Search title for post A", seoDescription: GOOD_DESCRIPTION, noindex: false });
    expect(byId.get(c.id)).toMatchObject({ ok: true, version: 2, noindex: true });
    expect(byId.get(b.id)).toMatchObject({ ok: false, conflict: { version: 2 } });

    const rows = new Map((await db.select().from(schema.post)).map((r) => [r.id, r]));
    expect(rows.get(a.id)!.seoTitle).toBe("Search title for post A");
    expect(rows.get(c.id)!.noindex).toBe(true);
    // The stale row changed nothing: the editor's save stands.
    expect(rows.get(b.id)).toMatchObject({ seoTitle: null, title: "Retitled in the editor meanwhile", version: 2 });

    // Each saved row has its own revision and audit entry, like an editor save.
    expect((await listRevisions("post", a.id)).map((r) => r.reason)).toEqual(["save", "create"]);
    expect((await listRevisions("post", b.id)).map((r) => r.version)).toEqual([2, 1]);
    const audits = await db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "post.update"));
    expect(audits.map((x) => x.target).sort()).toEqual([a.id, b.id, c.id].sort());

    // Overwriting deliberately: based on the newer version, only the SEO fields change.
    const again = await bulkSeoAction([edit({ id: b.id, version: 2 }, { seoTitle: "Search title for post B" })]);
    expect(again.ok && again.rows[0]).toMatchObject({ ok: true, version: 3 });
    const [bAfter] = await db.select().from(schema.post).where(eq(schema.post.id, b.id));
    expect(bAfter).toMatchObject({ seoTitle: "Search title for post B", title: "Retitled in the editor meanwhile" });
  });

  it("applies the editor's validation and permissions to each row", async () => {
    const { bulkSeoAction } = await import("@/app/admin/posts/actions");
    const live = await publishPost(author, (await post(author, "bulk-live")).id, {});
    const draft = await post(author, "bulk-draft");
    const theirs = await post(other, "bulk-theirs");
    const fine = await post(author, "bulk-fine");
    signIn(author);

    const result = await bulkSeoAction([
      edit(live, { seoTitle: "Too short" }), // under the schema's 10 characters: a published post refuses it
      edit(draft, { seoTitle: "Too short" }), // an incomplete draft is saved, with what to fix before publishing
      edit(theirs, { seoTitle: "Someone else's post title" }), // authors edit their own posts only
      edit(fine, { seoDescription: GOOD_DESCRIPTION }),
    ]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const byId = new Map(result.rows.map((r) => [r.id, r]));
    const refused = byId.get(live.id)!;
    expect(refused.ok).toBe(false);
    expect(!refused.ok && refused.issues?.some((i) => i.startsWith("seoTitle:"))).toBe(true);
    expect(byId.get(draft.id)).toMatchObject({ ok: true, seoTitle: "Too short" });
    expect(byId.get(draft.id)!.ok && (byId.get(draft.id) as { warnings?: string[] }).warnings?.some((w) => w.startsWith("seoTitle:"))).toBe(true);
    expect(byId.get(theirs.id)).toMatchObject({ ok: false, error: "Post not found." });
    expect(byId.get(fine.id)).toMatchObject({ ok: true, seoDescription: GOOD_DESCRIPTION });

    const rows = new Map((await db.select().from(schema.post)).map((r) => [r.id, r]));
    expect(rows.get(live.id)).toMatchObject({ seoTitle: null, version: live.version });
    expect(rows.get(theirs.id)).toMatchObject({ seoTitle: null, version: 1 });
  });

  it("clears a field sent empty, so the post title or summary is used again", async () => {
    const { bulkSeoAction } = await import("@/app/admin/posts/actions");
    const p = await post(admin, "bulk-clear", { seoTitle: "An old search title", seoDescription: GOOD_DESCRIPTION, noindex: true });
    const result = await bulkSeoAction([edit(p, { seoTitle: null, seoDescription: null, noindex: false })]);
    expect(result.ok && result.rows[0]).toMatchObject({ ok: true, seoTitle: null, seoDescription: null, noindex: false });
  });

  it("refuses the whole batch without a session that may edit, or with malformed rows", async () => {
    const { bulkSeoAction } = await import("@/app/admin/posts/actions");
    const p = await post(admin, "bulk-session");
    session.user = null;
    expect(await bulkSeoAction([edit(p, { seoTitle: "A title from nowhere" })])).toMatchObject({ ok: false });
    signIn(admin, { demo: true });
    expect(await bulkSeoAction([edit(p, { seoTitle: "A title from a demo" })])).toMatchObject({ ok: false });
    signIn(admin);
    expect(await bulkSeoAction([{ ...edit(p, {}), version: "1" as unknown as number }])).toMatchObject({ ok: false });
    expect(await bulkSeoAction(Array.from({ length: 201 }, () => edit(p, {})))).toMatchObject({ ok: false, error: "Save at most 200 posts at a time." });
    const [row] = await db.select().from(schema.post).where(eq(schema.post.id, p.id));
    expect(row).toMatchObject({ seoTitle: null, version: 1 });
  });
});

/** The BulkSeo element the page renders, and its props. */
function bulkProps(node: ReactNode): { rows: { id: string; slug: string }[]; total: number; shortBelow: number } {
  const found: unknown[] = [];
  const walk = (n: ReactNode) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!isValidElement(n)) return;
    const el = n as ReactElement<{ children?: ReactNode; rows?: unknown }>;
    if (el.props.rows) found.push(el.props);
    walk(el.props.children);
  };
  walk(node);
  return found[0] as ReturnType<typeof bulkProps>;
}

describe("the bulk SEO page's filters", () => {
  it("narrows by missing SEO title, missing or short description, noindex, section and category; authors see their own", async () => {
    const { default: BulkSeoPage } = await import("@/app/admin/posts/seo/page");
    await post(admin, "has-everything", { seoTitle: "A complete search title", seoDescription: GOOD_DESCRIPTION });
    await post(admin, "no-title", { seoDescription: GOOD_DESCRIPTION });
    await post(admin, "short-description", { seoTitle: "A complete search title", seoDescription: "x".repeat(DESCRIPTION_CHARS.min - 1) });
    await post(admin, "hidden", { seoTitle: "A complete search title", seoDescription: GOOD_DESCRIPTION, noindex: true });
    await post(admin, "other-category", { category: "cybersecurity", seoTitle: "A complete search title", seoDescription: GOOD_DESCRIPTION });
    await post(admin, "a-news-item", { collection: "news", contentType: "news", sources: [{ title: "Source", url: "https://example.com", publisher: "Example" }], seoTitle: "A complete search title", seoDescription: GOOD_DESCRIPTION });
    await post(author, "authors-own", { seoDescription: GOOD_DESCRIPTION });
    const trashed = await post(admin, "trashed");
    await db.update(schema.post).set({ deletedAt: new Date() }).where(eq(schema.post.id, trashed.id));

    const slugs = async (sp: Record<string, string>) =>
      bulkProps(await BulkSeoPage({ searchParams: Promise.resolve(sp) })).rows.map((r) => r.slug).sort();

    expect(await slugs({})).toHaveLength(7);
    expect(await slugs({ missingTitle: "1" })).toEqual(["authors-own", "no-title"]);
    // Missing (the summary is used) or under the SEO checks' minimum.
    expect(await slugs({ missingDescription: "1" })).toEqual(["short-description"]);
    expect(await slugs({ noindex: "1" })).toEqual(["hidden"]);
    expect(await slugs({ collection: "news" })).toEqual(["a-news-item"]);
    expect(await slugs({ category: "cybersecurity" })).toEqual(["other-category"]);
    expect(await slugs({ missingTitle: "1", collection: "news" })).toEqual([]);
    // Unknown values are ignored rather than matching nothing.
    expect(await slugs({ collection: "nope", category: "nope" })).toHaveLength(7);

    signIn(author);
    expect(await slugs({})).toEqual(["authors-own"]);
    expect(bulkProps(await BulkSeoPage({ searchParams: Promise.resolve({}) })).shortBelow).toBe(DESCRIPTION_CHARS.min);
  });

  it("renders each row's fields with the editor's limits and counters", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { default: BulkSeoPage } = await import("@/app/admin/posts/seo/page");
    await post(admin, "rendered", { seoDescription: "x".repeat(60) });
    const html = renderToStaticMarkup(await BulkSeoPage({ searchParams: Promise.resolve({ missingTitle: "1" }) }));
    expect(html).toContain("Bulk SEO editing");
    expect(html).toMatch(/<input[^>]*id="seo-title-[^"]+"[^>]*maxLength="110"|<input[^>]*maxLength="110"[^>]*id="seo-title-/);
    expect(html).toMatch(/<textarea[^>]*maxLength="160"/);
    expect(html).toContain("0 characters. Empty: the post title is used.");
    expect(html).toContain("60/160 (50–160).");
    expect(html).toContain(`Short: under ${DESCRIPTION_CHARS.min} characters in search results.`);
    expect(html).toContain(`placeholder="${base.title}"`);
    expect(html).toMatch(/name="missingTitle"[^>]*checked=""/);
  });
});

describe("one set of character limits", () => {
  it("counts like the editor did, with the content schema's numbers", () => {
    expect(SEO_TITLE_MAX).toBe(110);
    expect(DESCRIPTION_LENGTH).toEqual({ min: 50, max: 160 });
    expect(seoTitleCount(null)).toBe("0 characters");
    expect(seoTitleCount("Twelve chars")).toBe("12 characters");
    expect(metaDescriptionCount("abc")).toBe("3/160 (50–160)");
    expect(summaryCount("abcd")).toBe("4/160 (at least 50)");
  });

  it("is what both the editor and the bulk view read (no copies of the numbers)", () => {
    const read = (p: string) => readFileSync(path.resolve(import.meta.dirname, "..", p), "utf8");
    for (const file of ["src/app/admin/posts/PostEditor.tsx", "src/app/admin/posts/seo/BulkSeo.tsx"]) {
      const src = read(file);
      expect(src, file).toContain('from "@/lib/seo/field-limits"');
      expect(src, file).not.toMatch(/id="seo(Title|Description)"[^\n]*maxLength=\{\d/);
      expect(src, file).not.toMatch(/\/160 \(/);
    }
  });
});
