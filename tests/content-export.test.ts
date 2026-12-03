import { randomUUID } from "node:crypto";
import { BlobWriter, TextReader, Uint8ArrayReader, Uint8ArrayWriter, ZipReader, ZipWriter, type FileEntry } from "@zip.js/zip.js";
import { getTableColumns, sql } from "drizzle-orm";
import { boolean, pgTable, text as textColumn } from "drizzle-orm/pg-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import type { SessionUser } from "@/lib/session";
import type { Actor } from "@/lib/posts";
import { freshDb } from "./db-helpers";
import { fakeBuckets } from "./fake-backup-store";

/**
 * The portable content export and its import (D-138, docs/CONTENT_EXPORT.md) against a real (PGlite) database and an
 * in-memory bucket: what the files hold (every post and page column, or a stated reason), what they never hold (emails,
 * password hashes, tokens, who did what), the filters, the background job with media files and its expiring link, and
 * the import: drafts only, pages in the trash, slugs that are taken renamed, categories created, no accounts created.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }) }));

const fake = fakeBuckets();
vi.mock("@/lib/backup/store", async (orig) => ({
  ...(await orig<typeof import("@/lib/backup/store")>()),
  backupStore: async (b: string) => fake.store(b || "media"),
  mediaStore: async () => fake.store("media"),
}));
const storage = { ready: true, presigned: [] as unknown[][] };
vi.mock("@/lib/storage", async (orig) => ({
  ...(await orig<typeof import("@/lib/storage")>()),
  storageReady: async () => storage.ready,
  presignGet: async (...args: unknown[]) => {
    storage.presigned.push(args);
    return `https://bucket.example/${String(args[0])}?X-Amz-Expires=${String(args[2])}`;
  },
}));
let currentUser: SessionUser | null = null;
vi.mock("@/lib/session", () => ({ getSessionUser: async () => currentUser, requireRole: async () => currentUser, requireUser: async () => currentUser }));

const format = await import("@/lib/content-export/format");
const { buildExport, streamExport } = await import("@/lib/content-export/export");
const { importContent } = await import("@/lib/content-export/import");
const jobs = await import("@/lib/content-export/jobs");
const { invalidateCategories } = await import("@/lib/categories");

const admin: Actor = { id: "admin", role: "admin", label: "admin@example.com" };
const EMAILS = ["admin@example.com", "author@example.com", "reader@example.com"];
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
const MEDIA = randomUUID();
const mediaKey = `jithendar/www/media/images/2026/05/${MEDIA}.png`;
const INTRO = "Pipelines, releases and the platforms that run them, explained from practice.";
const DESCRIPTION = "A long enough description of this post for the search result snippet, over fifty.";

let db: Db;

async function seed() {
  await db.insert(schema.user).values([
    { id: admin.id, name: "Admin", email: admin.label, role: "admin" },
    { id: "author-1", name: "Jane", email: "author@example.com", role: "author" },
    { id: "reader-1", name: "Reader", email: "reader@example.com", role: "user" },
  ]);
  await db.insert(schema.account).values([
    { id: "acc-admin", accountId: admin.id, providerId: "credential", userId: admin.id, password: "scrypt$secret-hash-admin" },
    { id: "acc-author", accountId: "author-1", providerId: "credential", userId: "author-1", password: "scrypt$secret-hash-author" },
  ]);
  await db.insert(schema.session).values({ id: "s1", token: "session-token-secret", userId: admin.id, expiresAt: new Date(Date.now() + 86_400_000) });
  await db.insert(schema.authorProfile).values([
    { userId: admin.id, slug: "site-admin", displayName: "Site Admin", bio: "Runs the site." },
    { userId: "author-1", slug: "jane-doe", displayName: "Jane Doe", jobTitle: "Platform engineer", bio: "Writes about DevOps.", sameAs: ["https://github.com/jane"] },
  ]);
  await db.insert(schema.category).values([
    { slug: "devops", label: "DevOps", intro: INTRO, icon: "layers", tone: "slate", sort: 10 },
    { slug: "news-desk", label: "News desk", intro: INTRO, icon: "layers", tone: "slate", sort: 20 },
  ]);
  const cover = { src: `/media/${MEDIA}/cover.png`, alt: "A pipeline diagram", width: 1, height: 1 };
  await db.insert(schema.post).values([
    {
      collection: "blog",
      slug: "first",
      title: "First post about pipelines",
      description: DESCRIPTION,
      body: `# Hello\n\n![A pipeline diagram](/media/${MEDIA}/cover.png)\n\nSee [the second](/blog/second).\n`,
      category: "devops",
      tags: ["ci", "gitops"],
      contentType: "tutorial",
      status: "published",
      publishedAt: new Date("2026-05-01T10:00:00+05:30"),
      featuredImage: cover,
      sources: [{ title: "Docs", url: "https://example.org/docs", publisher: "Example" }],
      seoTitle: "Pipelines, the SEO title of the first post",
      seoDescription: "An SEO description that is long enough to be accepted by the schema, over fifty.",
      socialTitle: "Pipelines for social cards",
      related: ["blog/second"],
      cornerstone: true,
      discussion: "locked",
      pinnedAt: new Date("2026-05-02T00:00:00Z"),
      authorId: "author-1",
    },
    { collection: "blog", slug: "second", title: "Second post, still a draft", description: DESCRIPTION, body: "Body two", category: "devops", tags: ["ci"], contentType: "tutorial", status: "draft", authorId: admin.id, createdAt: new Date("2026-11-01T00:00:00Z") },
    { collection: "news", slug: "old-news", title: "Old news from last year", description: DESCRIPTION, body: "Old", category: "news-desk", tags: ["archive"], contentType: "news", status: "published", publishedAt: new Date("2025-01-01T00:00:00Z"), sources: [{ title: "Wire", url: "https://example.org/wire", publisher: "Wire" }], authorId: "author-1" },
    { collection: "blog", slug: "trashed", title: "A post in the trash", description: DESCRIPTION, body: "gone", category: "devops", contentType: "tutorial", status: "draft", authorId: admin.id, deletedAt: new Date() },
  ]);
  await db.insert(schema.page).values({ slug: "about", title: "About this site", description: "What this site is about, in more than fifty characters of text.", body: "About text", sortOrder: 5 });
  await db.insert(schema.redirect).values([
    { fromPath: "/blog/old-first", toPath: "/blog/first", createdBy: admin.label },
    { fromPath: "/blog/removed", toPath: "", gone: true, createdBy: admin.label },
  ]);
  await db.insert(schema.media).values({ id: MEDIA, filename: "cover.png", contentType: "image/png", storageKey: mediaKey, storageBackend: "r2", sizeBytes: PNG.length, width: 1, height: 1, alt: "A pipeline diagram", checksumSha256: "ab".repeat(32), uploadedBy: "author-1" });
  await fake.store("media").put(mediaKey, PNG, "image/png");
}

beforeEach(async () => {
  db = await freshDb();
  invalidateCategories();
  storage.ready = true;
  storage.presigned = [];
  currentUser = null;
  await seed();
});
afterEach(() => setDbForTests(undefined));

const allOptions = (o: Partial<import("@/lib/content-export/format").ExportOptions> = {}) => format.exportOptions.parse(o);

async function bytesOf(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Every file of a zip, by its path inside the export's folder. */
async function unzip(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  const zip = new ZipReader(new Uint8ArrayReader(bytes));
  const out = new Map<string, Uint8Array>();
  for (const e of await zip.getEntries()) {
    if (e.directory) continue;
    out.set(e.filename.replace(/^[^/]+\//, ""), await (e as FileEntry).getData(new Uint8ArrayWriter()));
  }
  await zip.close();
  return out;
}
const text = (files: Map<string, Uint8Array>, path: string) => new TextDecoder().decode(files.get(path)!);

async function exportZip(o: Partial<import("@/lib/content-export/format").ExportOptions> = {}) {
  return bytesOf(streamExport(await buildExport(allOptions(o))));
}

describe("the files", () => {
  it("exports every post and page column, or names why not (the test fails when a new column is neither)", async () => {
    const [post] = await db.select().from(schema.post).where(sql`slug = 'first'`);
    const fields = format.postFields(post!, "jane-doe");
    const excluded = format.excludedColumns(schema.post, format.POST_EXCLUDED);
    const missing = Object.keys(getTableColumns(schema.post)).filter((k) => !(k in fields) && !(k in excluded));
    expect(missing, "post columns neither exported nor excluded (list them in POST_EXCLUDED with a reason)").toEqual([]);
    for (const k of Object.keys(format.POST_EXCLUDED)) expect(Object.keys(getTableColumns(schema.post)), `POST_EXCLUDED.${k} is not a column`).toContain(k);
    expect(fields.author).toBe("jane-doe");
    expect(fields.cornerstone).toBe(true);
    expect(fields.pinnedAt).toBe("2026-05-02T00:00:00.000Z");
    expect(fields.seoTitle).toBe("Pipelines, the SEO title of the first post");
    expect(fields.publishedAt).toBe("2026-05-01T04:30:00.000Z");

    const [page] = await db.select().from(schema.page);
    const pf = format.pageFields(page!);
    const pageExcluded = format.excludedColumns(schema.page, format.PAGE_EXCLUDED);
    expect(Object.keys(getTableColumns(schema.page)).filter((k) => !(k in pf) && !(k in pageExcluded))).toEqual([]);
    for (const k of Object.keys(format.PAGE_EXCLUDED)) expect(Object.keys(getTableColumns(schema.page))).toContain(k);
  });

  it("exports a column added later on its own, but never one that holds a secret or names a person", () => {
    const later = pgTable("later", { slug: textColumn("slug"), pinned: boolean("pinned"), passwordHash: textColumn("password_hash"), accessToken: textColumn("access_token"), createdBy: textColumn("created_by"), lockedById: textColumn("locked_by_id"), body: textColumn("body") });
    const f = format.fieldsOf(later, { slug: "x", pinned: true, passwordHash: "h", accessToken: "t", createdBy: "a@example.com", lockedById: "u1", body: "b" }, { body: "the body" });
    expect(f).toEqual({ slug: "x", pinned: true });
    expect(Object.keys(format.excludedColumns(later, { body: "the body" })).sort()).toEqual(["accessToken", "body", "createdBy", "lockedById", "passwordHash"]);
  });

  it("writes a Markdown file per post and page that reads back to the same fields and body", async () => {
    const files = await unzip(await exportZip());
    const paths = [...files.keys()].sort();
    expect(paths).toEqual(
      ["README.txt", "authors.json", "categories.json", "manifest.json", "media/manifest.json", "pages/about.md", "posts/blog/first.md", "posts/blog/second.md", "posts/news/old-news.md", "redirects.json", "tags.json"].sort(),
    );
    const { fields, body } = format.parseMarkdownFile(text(files, "posts/blog/first.md"));
    expect(body).toBe(`# Hello\n\n![A pipeline diagram](/media/${MEDIA}/cover.png)\n\nSee [the second](/blog/second).\n`);
    expect(fields).toMatchObject({ collection: "blog", slug: "first", author: "jane-doe", status: "published", tags: ["ci", "gitops"], cornerstone: true, socialTitle: "Pipelines for social cards", related: ["blog/second"], publishedAt: "2026-05-01T04:30:00.000Z" });
    expect(fields).not.toHaveProperty("authorId");
    expect(fields).not.toHaveProperty("deletedAt");

    const manifest = JSON.parse(text(files, "manifest.json")) as import("@/lib/content-export/format").ExportManifest;
    expect(manifest).toMatchObject({ format: "moks-cms-content-export", version: 1, variant: "markdown", includesMediaFiles: false, counts: { posts: 3, pages: 1, categories: 2, authors: 2, redirects: 2, media: 1, mediaFiles: 0 } });
    expect(manifest.fields.post).toContain("cornerstone");
    expect(manifest.excluded.post.authorId).toMatch(/author/);

    const redirects = JSON.parse(text(files, "redirects.json")) as Record<string, unknown>[];
    expect(redirects).toContainEqual(expect.objectContaining({ fromPath: "/blog/removed", toPath: "", gone: true }));
    expect(redirects.every((r) => !("createdBy" in r))).toBe(true);
    const authors = JSON.parse(text(files, "authors.json")) as Record<string, unknown>[];
    expect(authors.map((a) => a.slug).sort()).toEqual(["jane-doe", "site-admin"]);
    expect(authors.every((a) => !("userId" in a))).toBe(true);
    expect(JSON.parse(text(files, "tags.json"))).toEqual([{ tag: "archive", posts: 1 }, { tag: "ci", posts: 2 }, { tag: "gitops", posts: 1 }]);
    const media = JSON.parse(text(files, "media/manifest.json")) as { media: Record<string, unknown>[] };
    expect(media.media[0]).toMatchObject({ id: MEDIA, filename: "cover.png", url: `https://jithendar.com/media/${MEDIA}/cover.png`, file: null, usedBy: ["posts/blog/first.md"] });
    expect(media.media[0]).not.toHaveProperty("storageKey");
    expect(media.media[0]).not.toHaveProperty("uploadedBy");
  });

  it("writes the JSON variant: one object per post and page, body included", async () => {
    const files = await unzip(await exportZip({ variant: "json" }));
    const first = format.parseJsonFile(text(files, "posts/blog/first.json"));
    expect(first.body.startsWith("# Hello")).toBe(true);
    expect(first.fields).toMatchObject({ slug: "first", author: "jane-doe", cornerstone: true });
    expect(files.has("pages/about.json")).toBe(true);
    expect(JSON.parse(text(files, "manifest.json")).variant).toBe("json");
  });

  it("never holds an email address, a password hash, a session token or a secret-looking field", async () => {
    for (const variant of ["markdown", "json"] as const) {
      const files = await unzip(await exportZip({ variant }));
      const all = [...files.values()].map((b) => new TextDecoder().decode(b)).join("\n");
      // The content files (manifest.json names the excluded columns, with the reason, under "excluded").
      const content = [...files].filter(([p]) => p !== "manifest.json").map(([, b]) => new TextDecoder().decode(b)).join("\n");
      for (const email of EMAILS) expect(all, email).not.toContain(email);
      expect(all).not.toMatch(/@example\.com/);
      expect(all).not.toContain("scrypt$");
      expect(all).not.toContain("secret-hash");
      expect(all).not.toContain("session-token-secret");
      // No field named like a credential or a person's account, in any JSON file or front matter.
      const keys = [...content.matchAll(/^\s*"?([A-Za-z_]+)"?\s*:/gm)].map((m) => m[1]!);
      expect(keys.filter((k) => /password|hash|token|secret|email|^userId$|^authorId$|createdBy|uploadedBy/i.test(k))).toEqual([]);
    }
  });

  it("filters by collection, status and date range (editorial days), and never exports the trash", async () => {
    const names = async (o: Partial<import("@/lib/content-export/format").ExportOptions>) => [...(await unzip(await exportZip(o))).keys()].filter((k) => /^(posts|pages)\//.test(k)).sort();
    expect(await names({ statuses: ["published"] })).toEqual(["pages/about.md", "posts/blog/first.md", "posts/news/old-news.md"]);
    expect(await names({ scopes: ["news"] })).toEqual(["posts/news/old-news.md"]);
    expect(await names({ scopes: ["pages"] })).toEqual(["pages/about.md"]);
    // 2026-05-01 10:00 IST is in the day 2026-05-01; the draft counts from its creation (2026-11-01).
    expect(await names({ scopes: ["blog", "news"], from: "2026-05-01", to: "2026-05-01" })).toEqual(["posts/blog/first.md"]);
    expect(await names({ scopes: ["blog"], from: "2026-06-01" })).toEqual(["posts/blog/second.md"]);
    expect(() => format.exportOptions.parse({ from: "2026-06-02", to: "2026-06-01" })).toThrow();
    expect(() => format.optionsFromParams(() => ["nonsense"])).toThrow(format.ExportOptionsError);
  });
});

describe("the download route", () => {
  const get = async (query = "") => {
    const { GET } = await import("@/app/api/admin/content-export/route");
    return GET(new Request(`https://jithendar.com/api/admin/content-export${query}`));
  };
  const as = (role: "admin" | "author", demo = false): SessionUser => ({ id: role === "admin" ? admin.id : "author-1", name: role, email: `${role}@example.com`, role, emailVerified: true, image: null, sessionCreatedAt: new Date(), ...(demo ? { demo: true as const } : {}) });

  it("streams the zip to an admin and audits it; refuses authors, demo accounts and bad options", async () => {
    currentUser = as("admin");
    const res = await get("?scopes=blog&statuses=published,draft&variant=json");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toMatch(/attachment; filename="jithendar\.com-content-\d{8}-\d{4}\.zip"/);
    const files = await unzip(new Uint8Array(await res.arrayBuffer()));
    expect([...files.keys()].filter((k) => k.startsWith("posts/")).sort()).toEqual(["posts/blog/first.json", "posts/blog/second.json"]);
    const [entry] = rowsOf<{ action: string; detail: { counts: { posts: number } } }>(await db.execute(sql`select action, detail from audit_log where action = 'content.export'`));
    expect(entry!.detail.counts.posts).toBe(2);
    expect((await get("?from=yesterday")).status).toBe(400);
    currentUser = as("author");
    expect((await get()).status).toBe(403);
    currentUser = as("admin", true);
    expect((await get()).status).toBe(403);
  });
});

describe("an export with media files (background job)", () => {
  it("is built into the bucket, downloaded through a 15-minute link, and deleted after a day", async () => {
    const run = await jobs.requestExport(admin, { scopes: ["blog"], statuses: ["published"] });
    expect(run.status).toBe("pending");
    await expect(jobs.requestExport(admin, {})).rejects.toThrow(/Another export/);
    expect((await jobs.activeExport())?.id).toBe(run.id);

    await jobs.contentExportTick(new Date());
    const done = (await jobs.exportRun(run.id))!;
    expect(done.status).toBe("completed");
    expect(done.objectKey).toMatch(/^jithendar\/www\/tmp\/exports\/[0-9a-f-]{36}\/jithendar\.com-content-\d{8}-\d{4}\.zip$/);
    expect(done.expiresAt!.getTime() - done.finishedAt!.getTime()).toBe(jobs.ARCHIVE_KEEP_MS);
    expect(jobs.exportView(done).counts).toMatchObject({ posts: 1, mediaFiles: 1 });
    expect(jobs.exportView(done)).not.toHaveProperty("objectKey");

    const stored = await fake.store("media").read(done.objectKey!);
    const files = await unzip(await bytesOf(stored!.body));
    expect(Buffer.from(files.get(`media/files/${MEDIA}/cover.png`)!)).toEqual(PNG);
    const media = JSON.parse(text(files, "media/manifest.json")) as { media: { file: string }[] };
    expect(media.media[0]!.file).toBe(`media/files/${MEDIA}/cover.png`);
    expect(JSON.parse(text(files, "manifest.json")).includesMediaFiles).toBe(true);

    const url = await jobs.exportDownloadUrl(admin, run.id);
    expect(url).toContain("X-Amz-Expires=900");
    expect(storage.presigned.at(-1)).toEqual([done.objectKey, done.filename, 900, "attachment"]);
    const actions = rowsOf<{ action: string }>(await db.execute(sql`select action from audit_log where action like 'content.export%' order by created_at`)).map((r) => r.action);
    expect(actions).toEqual(["content.export.request", "content.export.download"]);

    // A day later the archive is gone and so is the link.
    expect(await jobs.cleanupExports(new Date(Date.now() + jobs.ARCHIVE_KEEP_MS + 60_000))).toBe(1);
    expect(await fake.store("media").head(done.objectKey!)).toBeNull();
    expect((await jobs.exportRun(run.id))!.status).toBe("expired");
    await expect(jobs.exportDownloadUrl(admin, run.id)).rejects.toThrow(/expired/);
  });

  it("is refused without media storage, can be cancelled before it starts, and only by an admin", async () => {
    storage.ready = false;
    await expect(jobs.requestExport(admin, {})).rejects.toThrow(jobs.MEDIA_UNAVAILABLE);
    storage.ready = true;
    await expect(jobs.requestExport({ id: "author-1", role: "author", label: "author" }, {})).rejects.toThrow(/Only admins/);
    const run = await jobs.requestExport(admin, {});
    expect(await jobs.cancelExport(admin, run.id)).toBe("cancelled");
    expect((await jobs.exportRun(run.id))!.status).toBe("cancelled");
    // The queue is free again.
    const next = await jobs.requestExport(admin, {});
    await db.update(schema.contentExport).set({ cancelRequested: true }).where(sql`id = ${next.id}`);
    await jobs.contentExportTick(new Date());
    expect((await jobs.exportRun(next.id))!.status).toBe("cancelled");
    await expect(jobs.exportDownloadUrl(admin, next.id)).rejects.toThrow(/not ready/);
    // An export whose pod stopped twice while making it is not started a third time.
    const third = await jobs.requestExport(admin, {});
    await db.update(schema.contentExport).set({ status: "running", attempts: 2 }).where(sql`id = ${third.id}`);
    await jobs.contentExportJobHandler({ exportId: third.id });
    expect((await jobs.exportRun(third.id))!).toMatchObject({ status: "failed", error: expect.stringMatching(/Interrupted 2 times/) });
  });
});

describe("the import", () => {
  /** A zip with the given files under one folder (an export as another tool might write it). */
  async function zipOf(files: Record<string, string>): Promise<Uint8Array> {
    const writer = new ZipWriter(new BlobWriter("application/zip"));
    for (const [path, body] of Object.entries(files)) await writer.add(`site-content/${path}`, new TextReader(body));
    return new Uint8Array(await (await writer.close()).arrayBuffer());
  }
  const manifest = (o: Record<string, unknown> = {}) => JSON.stringify({ format: "moks-cms-content-export", version: 1, variant: "markdown", ...o });

  it("imports an export of this site as new drafts beside the originals: slugs renamed, pages to the trash", async () => {
    const zips = { markdown: await exportZip(), json: await exportZip({ variant: "json" }) };
    for (const variant of ["markdown", "json"] as const) {
      const report = await importContent(admin, zips[variant], `export.${variant}.zip`);
      expect(report.failed, JSON.stringify(report.items.filter((i) => i.status === "failed"))).toBe(0);
      expect(report.created).toBe(4);
      expect(report.renamed).toBe(4);
      expect(report.notImported.join(" ")).toMatch(/Redirects/);
    }
    const copies = await db.select().from(schema.post).where(sql`slug like 'first-imported%'`).orderBy(schema.post.slug);
    expect(copies.map((p) => p.slug)).toEqual(["first-imported", "first-imported-2"]);
    const [copy] = copies;
    const [original] = await db.select().from(schema.post).where(sql`slug = 'first'`);
    expect(copy).toMatchObject({ status: "draft", publishedAt: null, updatedAt: null, deletedAt: null, authorId: "author-1", title: original!.title, description: original!.description, body: original!.body, tags: original!.tags, seoTitle: original!.seoTitle, seoDescription: original!.seoDescription, socialTitle: original!.socialTitle, featuredImage: original!.featuredImage, sources: original!.sources, cornerstone: true, discussion: "locked", pinnedAt: null, pinnedUntil: null });
    expect(copy!.id).not.toBe(original!.id);
    // Related posts follow the copy that this import made.
    expect(copy!.related).toEqual(["blog/second-imported"]);
    // The originals are untouched; nothing was published.
    expect(original!.status).toBe("published");
    expect(rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from post where status <> 'draft' and slug like '%-imported%'`))[0]!.n).toBe(0);
    const pages = await db.select().from(schema.page).orderBy(schema.page.slug);
    expect(pages.map((p) => [p.slug, Boolean(p.deletedAt)])).toEqual([["about", false], ["about-imported", true], ["about-imported-2", true]]);
    const audits = rowsOf<{ action: string }>(await db.execute(sql`select action from audit_log where action in ('content.import', 'page.import', 'post.create')`)).map((r) => r.action);
    expect(audits.filter((a) => a === "content.import")).toHaveLength(2);
    expect(audits.filter((a) => a === "post.create")).toHaveLength(6);
  });

  it("on another site: creates the missing categories, keeps slugs, gives unknown bylines to the importing admin, creates no account", async () => {
    const zip = await exportZip();
    db = await freshDb();
    invalidateCategories();
    await db.insert(schema.user).values({ id: "other-admin", name: "Other", email: "other@example.org", role: "admin" });
    await db.insert(schema.authorProfile).values({ userId: "other-admin", slug: "other-admin", displayName: "Other Admin" });
    const other: Actor = { id: "other-admin", role: "admin", label: "other@example.org" };
    const report = await importContent(other, zip, "export.zip");
    expect(report.failed).toBe(0);
    expect(report.renamed).toBe(0);
    expect(report.categoriesCreated).toEqual(["devops", "news-desk"]);
    expect(report.newTags).toEqual(["archive", "ci", "gitops"]);
    expect(report.authors).toEqual([
      { slug: "jane-doe", mappedTo: expect.stringMatching(/^you \(the importing admin\): no author with this slug here \(Jane Doe on the exporting site\)$/) },
      { slug: "site-admin", mappedTo: expect.stringMatching(/^you/) },
    ]);
    expect(rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from "user"`))[0]!.n).toBe(1);
    const posts = await db.select().from(schema.post).orderBy(schema.post.slug);
    expect(posts.map((p) => [p.collection, p.slug, p.status, p.authorId])).toEqual([["blog", "first", "draft", "other-admin"], ["news", "old-news", "draft", "other-admin"], ["blog", "second", "draft", "other-admin"]].sort((a, b) => a[1]!.localeCompare(b[1]!)));
    const [cat] = await db.select().from(schema.category).where(sql`slug = 'devops'`);
    expect(cat).toMatchObject({ label: "DevOps", intro: INTRO });
    // Its cover and inline image are not on this site: the draft says so.
    const first = report.items.find((i) => i.slug === "first")!;
    expect(first.warnings.join(" ")).toMatch(/not found/);
    expect(report.notImported.join(" ")).toMatch(/Media files are not imported/);
    expect(rowsOf(await db.execute(sql`select 1 from redirect`))).toHaveLength(0);
  });

  it("reports each bad file and goes on; refuses what is not an export, a newer version and a non-admin", async () => {
    const good = format.toMarkdownFile({ collection: "blog", slug: "fine-post", title: "A fine imported post title", description: DESCRIPTION, category: "devops", tags: ["x"], contentType: "tutorial", author: "jane-doe", status: "published", publishedAt: "2026-01-01T00:00:00.000Z" }, "Body");
    const report = await importContent(
      admin,
      await zipOf({
        "manifest.json": manifest(),
        "posts/blog/fine-post.md": good,
        "posts/blog/no-front-matter.md": "just text",
        "posts/blog/bad-collection.md": format.toMarkdownFile({ collection: "videos", slug: "bad-collection", title: "x" }, ""),
        "posts/blog/script-link.md": format.toMarkdownFile({ collection: "blog", slug: "script-link", title: "A post with a script link", description: DESCRIPTION, category: "devops", contentType: "tutorial" }, "[click](javascript:alert(1))"),
        "posts/blog/bad-tags.json": JSON.stringify({ collection: "blog", slug: "bad-tags", title: "Tags are not a list here", tags: "nope", contentType: "tutorial", category: "devops", description: DESCRIPTION, body: "" }),
        "pages/bad-page.md": format.toMarkdownFile({ slug: "Bad Slug", title: "x" }, ""),
        "pages/admin.md": format.toMarkdownFile({ slug: "admin", title: "A page whose slug is reserved", description: "d" }, "Hi"),
        "notes.txt": "ignored",
      }),
      "hand-made.zip",
    );
    const by = Object.fromEntries(report.items.map((i) => [i.file, i]));
    expect(by["posts/blog/fine-post.md"]).toMatchObject({ status: "created", slug: "fine-post", author: "Jane Doe (jane-doe)" });
    expect(by["posts/blog/no-front-matter.md"]).toMatchObject({ status: "failed", error: expect.stringMatching(/front matter/) });
    expect(by["posts/blog/bad-collection.md"]!.status).toBe("failed");
    expect(by["posts/blog/script-link.md"]).toMatchObject({ status: "failed", issues: [expect.stringMatching(/scheme that is not allowed/)] });
    expect(by["posts/blog/bad-tags.json"]!.status).toBe("failed");
    expect(by["pages/bad-page.md"]!.status).toBe("failed");
    expect(by["pages/admin.md"]).toMatchObject({ status: "renamed", slug: "admin-imported" });
    const [fine] = await db.select().from(schema.post).where(sql`slug = 'fine-post'`);
    expect(fine).toMatchObject({ status: "draft", publishedAt: null, authorId: "author-1" });

    await expect(importContent(admin, await zipOf({ "posts/blog/x.md": good }), "x.zip")).rejects.toThrow(/No manifest\.json/);
    await expect(importContent(admin, await zipOf({ "manifest.json": manifest({ version: 99 }) }), "x.zip")).rejects.toThrow(/version 99/);
    await expect(importContent(admin, await zipOf({ "manifest.json": JSON.stringify({ format: "something-else", version: 1, variant: "markdown" }) }), "x.zip")).rejects.toThrow(/not the manifest/);
    await expect(importContent(admin, new TextEncoder().encode("not a zip"), "x.zip")).rejects.toThrow(/not a zip/);
    await expect(importContent({ id: "author-1", role: "author", label: "author" }, await zipOf({ "manifest.json": manifest() }), "x.zip")).rejects.toThrow(/Only admins/);
  });
});
