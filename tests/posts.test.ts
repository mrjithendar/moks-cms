import path from "node:path";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { onInvalidate } from "@/lib/cache-bus";
import { invalidateContent } from "@/lib/content";
import { importFromFiles } from "@/lib/content/import";
import { createPost, deletePostPermanently, PostError, trashPost, updatePost, type Actor } from "@/lib/posts";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));

const admin: Actor = { id: "admin", role: "admin", label: "admin@example.com" };
const author: Actor = { id: "author", role: "author", label: "author@example.com" };
const reader: Actor = { id: "reader", role: "user", label: "reader@example.com" };

const valid = {
  collection: "blog",
  slug: "a-fresh-post",
  title: "A fresh post written in the admin",
  description: "A description that is comfortably longer than fifty characters for the schema.",
  body: "## Hello\n\nBody text.",
  category: "kubernetes",
  tags: ["GitOps"],
  contentType: "tutorial",
  status: "draft",
};

let db: Db;
beforeEach(async () => {
  vi.stubEnv("CONTENT_DIR", "");
  delete process.env.CONTENT_DIR;
  db = await freshDb();
  for (const [id, role] of [["admin", "admin"], ["author", "author"], ["reader", "user"]] as const) {
    await db.insert(schema.user).values({ id, name: id, email: `${id}@example.com`, role });
  }
  await db.insert(schema.authorProfile).values([
    { userId: "admin", slug: "jithendar-dharmapuri", displayName: "Admin" },
    { userId: "author", slug: "writer", displayName: "Writer" },
  ]);
  invalidateContent();
});
afterEach(() => {
  vi.unstubAllEnvs();
  setDbForTests(undefined);
});

describe("post saves and the public caches (2026-12-15)", () => {
  it("clears the content and page caches only for changes readers can be shown", async () => {
    let clears = 0;
    onInvalidate("content", () => clears++);
    const created = await createPost(admin, valid);
    await updatePost(admin, created.id, { title: "A fresh post written in the admin, edited" });
    await trashPost(admin, created.id);
    expect(clears).toBe(0); // a draft's life never touches the public site
    const other = await createPost(admin, { ...valid, slug: "a-second-post" });
    await updatePost(admin, other.id, { status: "published", publishedAt: "2026-10-27T18:00:00+05:30" });
    expect(clears).toBe(1);
    await updatePost(admin, other.id, { status: "draft" });
    expect(clears).toBe(2); // unpublishing clears too
  });
});

describe("post service", () => {
  it("creates a draft and publishes it", async () => {
    const created = await createPost(admin, valid);
    expect(created.status).toBe("draft");
    const published = await updatePost(admin, created.id, { status: "published", publishedAt: "2026-10-27T18:00:00+05:30" });
    expect(published.status).toBe("published");
    expect(published.body).toBe(valid.body);
  });

  it("publishes the imported drafts (the bulk Publish path)", async () => {
    await importFromFiles(db, path.resolve(import.meta.dirname, "../content"), new Map([["jithendar-dharmapuri", "admin"]]));
    const drafts = await db.select().from(schema.post);
    expect(drafts.length).toBeGreaterThan(0);
    for (const row of drafts) {
      const out = await updatePost(admin, row.id, { status: "published", publishedAt: new Date().toISOString() });
      expect(out.status).toBe("published");
    }
  });

  it("imports the files' SEO title and meta description, and leaves them empty for a file without them", async () => {
    await importFromFiles(db, path.resolve(import.meta.dirname, "../content"), new Map([["jithendar-dharmapuri", "admin"]]));
    const [withSeo] = await db.select().from(schema.post).where(eq(schema.post.slug, "ssg-isr-nextjs-jithendar-com"));
    expect(withSeo).toMatchObject({
      seoTitle: "SSG and ISR in Next.js: Implementation and Benefits",
      seoDescription: "What static site generation and incremental static regeneration are, and how jithendar.com moved to ISR with a cross-replica page cache in Next.js 16.",
    });
    const [without] = await db.select().from(schema.post).where(eq(schema.post.slug, "roboshop-ai-microservices"));
    expect(without).toMatchObject({ seoTitle: null, seoDescription: null });
  });

  it("lets authors publish their own posts but not touch others'", async () => {
    const mine = await createPost(author, { ...valid, slug: "authors-post" });
    expect((await updatePost(author, mine.id, { status: "published", publishedAt: "2026-10-27T18:00:00+05:30" })).status).toBe("published");
    const theirs = await createPost(admin, valid);
    await expect(updatePost(author, theirs.id, { title: "Hijacked title for a test" })).rejects.toBeInstanceOf(PostError);
    await expect(createPost(reader, valid)).rejects.toMatchObject({ status: 403 });
  });

  it("reports invalid fields, duplicate slugs and unknown categories clearly", async () => {
    // Enforced for the API and from review onwards; an editor draft is saved and gets the same messages as warnings.
    await expect(createPost(admin, { ...valid, title: "Short" })).rejects.toMatchObject({ status: 400 });
    await expect(createPost(admin, { ...valid, status: "review", title: "Short" }, { incompleteDrafts: true })).rejects.toMatchObject({ issues: expect.arrayContaining([expect.stringMatching(/^title:/)]) });
    await expect(createPost(admin, { ...valid, status: "review", category: "gardening" })).rejects.toMatchObject({ issues: expect.arrayContaining([expect.stringMatching(/category/)]) });
    expect((await createPost(admin, { ...valid, slug: "short-draft", title: "Short" }, { incompleteDrafts: true })).warnings).toEqual(expect.arrayContaining([expect.stringMatching(/^title:/)]));
    await createPost(admin, valid);
    await expect(createPost(admin, valid)).rejects.toMatchObject({ status: 409 });
  });

  it("records a redirect when a slug changes, and deletes", async () => {
    const p = await createPost(admin, valid);
    await updatePost(admin, p.id, { slug: "a-renamed-post" });
    const [r] = await db.select().from(schema.redirect).where(eq(schema.redirect.fromPath, "/blog/a-fresh-post"));
    expect(r?.toPath).toBe("/blog/a-renamed-post");
    await trashPost(admin, p.id);
    await deletePostPermanently(admin, p.id);
    expect(await db.select().from(schema.post)).toHaveLength(0);
  });
});

describe("drafts and related posts", () => {
  it("saves an incomplete draft with warnings, but refuses to publish it", async () => {
    const { createPost, publishPost } = await import("@/lib/posts");
    const draft = await createPost(admin, { ...valid, slug: "half-written", description: "Too short", related: ["blog/no-such-post"] }, { incompleteDrafts: true });
    expect(draft.status).toBe("draft");
    expect(draft.warnings).toEqual(expect.arrayContaining([expect.stringMatching(/^description/), expect.stringMatching(/related: "blog\/no-such-post" does not exist/)]));
    await expect(publishPost(admin, draft.id, {})).rejects.toMatchObject({ status: 400, issues: expect.arrayContaining([expect.stringMatching(/^description/)]) });
    // The URL and unsafe links block even a draft.
    await expect(createPost(admin, { ...valid, slug: "Not A Slug!" }, { incompleteDrafts: true })).rejects.toMatchObject({ issues: [expect.stringMatching(/^slug/)] });
    await expect(createPost(admin, { ...valid, slug: "unsafe-link", body: "[x](javascript:alert(1))" }, { incompleteDrafts: true })).rejects.toMatchObject({ issues: [expect.stringMatching(/scheme that is not allowed/)] });
  });

  it("accepts related links to posts still waiting in content/, never to itself", async () => {
    const { createPost, publishPost, updatePost } = await import("@/lib/posts");
    const post = await createPost(admin, { ...valid, related: ["blog/github-actions-authenticate-minikube"] });
    expect(post.warnings).toEqual([]);
    expect((await publishPost(admin, post.id, {})).status).toBe("published");
    await expect(updatePost(admin, post.id, { related: [`blog/${valid.slug}`] })).rejects.toMatchObject({ issues: [expect.stringMatching(/cannot be related to itself/)] });
  });

  it("drops a related post that is gone from a published post instead of refusing every later edit", async () => {
    const { createPost, publishPost, updatePost } = await import("@/lib/posts");
    const post = await createPost(admin, { ...valid, related: ["blog/github-actions-authenticate-minikube"] });
    await publishPost(admin, post.id, {});
    // The related post was deleted or renamed outside this post (the state six live posts were in).
    await db.update(schema.post).set({ related: ["blog/github-actions-authenticate-minikube", "blog/deleted-long-ago"] }).where(eq(schema.post.id, post.id));
    const edited = await updatePost(admin, post.id, { title: "A fresh post, edited after its related post was deleted" });
    expect(edited.related).toEqual(["blog/github-actions-authenticate-minikube"]);
    expect(edited.warnings).toEqual([expect.stringMatching(/"blog\/deleted-long-ago" no longer exists and was removed/)]);
    // A new reference to a post that does not exist is still refused.
    await expect(updatePost(admin, post.id, { related: ["blog/invented-slug"] })).rejects.toMatchObject({ issues: [expect.stringMatching(/"blog\/invented-slug" does not exist/)] });
  });

  it("keeps related links pointing at a post when it is renamed, and drops them when it is deleted", async () => {
    const { createPost, deletePostPermanently, publishPost, trashPost, updatePost } = await import("@/lib/posts");
    const target = await createPost(admin, { ...valid, slug: "target-post" });
    const other = await createPost(admin, { ...valid, slug: "other-post", related: ["blog/target-post"] });
    await publishPost(admin, other.id, {});
    await updatePost(admin, target.id, { slug: "renamed-target" });
    const [afterRename] = await db.select({ related: schema.post.related }).from(schema.post).where(eq(schema.post.id, other.id));
    expect(afterRename!.related).toEqual(["blog/renamed-target"]);
    await trashPost(admin, target.id);
    await deletePostPermanently(admin, target.id);
    const [afterDelete] = await db.select({ related: schema.post.related }).from(schema.post).where(eq(schema.post.id, other.id));
    expect(afterDelete!.related).toEqual([]);
  });
});
