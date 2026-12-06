import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { changedDuplicateFields, duplicateIssues, duplicatesAmong, normalizeText, onlyFields } from "@/lib/post-duplicates";
import type { Actor } from "@/lib/posts";
import { fakeR2 } from "./fake-r2";
import { freshDb } from "./db-helpers";

/**
 * Duplicate posts: three pairs of posts on one subject went live with the same title or meta description under two
 * addresses (a copy pushed from the site's repository and one made in the admin). A post that is created or goes live
 * must not repeat a live post's title or meta description, in any collection: the API and file pushes are refused with
 * the address to update instead, automation holds the post, and only an admin can publish it anyway.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
const r2 = fakeR2();
vi.mock("@/lib/storage", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/storage")>()), ...r2 }));

const { createPost, createPublishedPost, DuplicatePostError, publishDuePosts, publishIssues, publishPost, updatePost } = await import("@/lib/posts");
const { createApiKey } = await import("@/lib/api-keys");
const { invalidateContent } = await import("@/lib/content");

const admin: Actor = { id: "admin", role: "admin", label: "admin@example.com" };
const author: Actor = { id: "author", role: "author", label: "author@example.com" };
const site = "https://jithendar.com";

const TITLE = "CrewAI as the Only Job Engine: Flows and Crews Behind jithendar.com";
const DESCRIPTION = "How jithendar.com runs every AI workflow and scheduled SEO job as a CrewAI Flow: Postgres state and one kickoff path.";
const post = (over: Record<string, unknown> = {}) => ({
  collection: "blog",
  slug: "crewai-flows-crews-jithendar-com-seo-agent",
  title: TITLE,
  description: DESCRIPTION,
  body: "## Flows\n\nEvery job is a flow.",
  category: "ai-engineering",
  tags: ["crewai"],
  contentType: "tutorial",
  status: "draft",
  ...over,
});
const sources = [{ title: "CrewAI documentation", url: "https://docs.crewai.com/", publisher: "CrewAI" }];
const other = { title: "Kubernetes ingress controllers compared for small clusters", description: "Which ingress controller fits a small Kubernetes cluster, compared on memory, features and the effort to run it." };

let db: Db;
beforeEach(async () => {
  db = await freshDb();
  await db.insert(schema.user).values([
    { id: "admin", name: "Admin", email: "admin@example.com", role: "admin" },
    { id: "author", name: "Author", email: "author@example.com", role: "author" },
  ]);
  await db.insert(schema.authorProfile).values([
    { userId: "admin", slug: "jithendar-dharmapuri", displayName: "Admin" },
    { userId: "author", slug: "second-writer", displayName: "Author" },
  ]);
  invalidateContent();
});
afterEach(() => {
  setDbForTests(undefined);
  vi.unstubAllGlobals();
});

const live = () => createPublishedPost(admin, post({ status: "published" }));
const rows = () => db.select({ id: schema.post.id, slug: schema.post.slug, status: schema.post.status }).from(schema.post);
async function refusal(p: Promise<unknown>) {
  const error = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(DuplicatePostError);
  return error as InstanceType<typeof DuplicatePostError>;
}

describe("what counts as the same title or meta description", () => {
  it("ignores case, accents, punctuation and spacing", () => {
    expect(normalizeText("  CrewAI as the Only Job Engine: Flows & Crews (jithendar.com) ")).toBe("crewai as the only job engine flows crews jithendar com");
    expect(normalizeText("Café — Résumé")).toBe(normalizeText("cafe resume"));
    expect(normalizeText(null)).toBe("");
    expect(normalizeText("?!")).toBe("");
  });

  it("compares the title with the other post's title and search title, and the descriptions likewise; empty texts never match", () => {
    const existing = { id: "1", collection: "news", slug: "100-ai-startups-india", status: "published", title: "Top 100 AI Startups in India", seoTitle: "Top 100 AI startups in India (2026)", description: "A list of startups.", seoDescription: null };
    expect(duplicatesAmong({ title: "Top 100 AI startups in India 2026", description: "Something else entirely." }, [existing])).toEqual([{ id: "1", path: "/news/100-ai-startups-india", status: "published", fields: ["title"] }]);
    expect(duplicatesAmong({ title: "A new title", seoTitle: "", description: "Something else.", seoDescription: "A list of startups" }, [existing])).toEqual([{ id: "1", path: "/news/100-ai-startups-india", status: "published", fields: ["description"] }]);
    expect(duplicatesAmong({ title: "top 100 ai startups in india", description: "a list of startups!" }, [existing])[0]!.fields).toEqual(["title", "description"]);
    expect(duplicatesAmong({ title: "Top 100 AI Startups in India, part two", description: "" }, [{ ...existing, description: "" }])).toEqual([]);
  });

  it("notices a change of title, search title or description, and not of punctuation, and narrows matches to it", () => {
    const before = { title: "A title", seoTitle: null, description: "A description.", seoDescription: null };
    expect(changedDuplicateFields(before, { ...before, title: "a title!" })).toEqual([]);
    expect(changedDuplicateFields(before, { ...before, seoTitle: "Another title" })).toEqual(["title"]);
    expect(changedDuplicateFields(before, { ...before, title: "New", description: "Another description." })).toEqual(["title", "description"]);
    const found = [{ id: "1", path: "/blog/a", status: "published", fields: ["title", "description"] as ("title" | "description")[] }, { id: "2", path: "/blog/b", status: "published", fields: ["description"] as ("title" | "description")[] }];
    expect(onlyFields(found, ["title"])).toEqual([{ id: "1", path: "/blog/a", status: "published", fields: ["title"] }]);
  });

  it("names the existing post's address and what to do", () => {
    expect(duplicateIssues([{ id: "1", path: "/blog/a", status: "published", fields: ["title"] }])).toEqual([
      "title: /blog/a (published) already has this title. Update that post instead of adding a second copy, or give this post a title of its own.",
    ]);
    expect(duplicateIssues([{ id: "1", path: "/news/b", status: "scheduled", fields: ["title", "description"] }])[0]).toBe("title: /news/b (scheduled) already has this title and meta description. Update that post instead of adding a second copy.");
  });
});

describe("creating a post", () => {
  /** What the API's POST /api/v1/posts and file pushes ask for: a machine-made second copy is refused, even as a draft. */
  const machine = { refuseDuplicates: true };

  it("refuses a new post for the API, in any collection and even as a draft, with the title of a live post, naming its address", async () => {
    const first = await live();
    const error = await refusal(createPost(admin, post({ collection: "news", slug: "crewai-flows-crews-jithendar-com", contentType: "news", sources, description: other.description }), machine));
    expect(error.status).toBe(409);
    expect(error.duplicates).toEqual([{ id: first.id, path: "/blog/crewai-flows-crews-jithendar-com-seo-agent", status: "published", fields: ["title"] }]);
    expect(error.issues[0]).toMatch(/^title: \/blog\/crewai-flows-crews-jithendar-com-seo-agent \(published\) already has this title/);
    expect(await rows()).toHaveLength(1);
  });

  it("refuses the same meta description (or search description) under another title", async () => {
    await createPublishedPost(admin, post({ status: "published", seoDescription: "The search description of the first post, long enough for the schema to accept." }));
    const error = await refusal(createPost(admin, post({ slug: "second", title: other.title, description: other.description, seoDescription: "The search description of the first post, long enough for the schema to accept." }), machine));
    expect(error.issues[0]).toMatch(/^description: \/blog\/crewai-flows-crews-jithendar-com-seo-agent \(published\) already has this meta description/);
  });

  it("refuses a new post that is published straight away, whoever makes it", async () => {
    await live();
    await refusal(createPublishedPost(admin, post({ slug: "second-copy", status: "published" })));
    await refusal(createPost(author, post({ slug: "an-authors-copy", status: "scheduled", publishedAt: "2099-01-01T10:00:00+05:30" })));
    expect(await rows()).toHaveLength(1);
  });

  it("counts scheduled posts, and not drafts, archived posts or posts in the trash", async () => {
    const draft = await createPost(admin, post());
    expect((await createPost(admin, post({ slug: "second-draft" }), machine)).id).toBeTruthy();
    await updatePost(admin, draft.id, { status: "scheduled", publishedAt: "2099-01-01T10:00:00+05:30" });
    await refusal(createPost(admin, post({ slug: "third" }), machine));
    await updatePost(admin, draft.id, { status: "archived" });
    expect((await createPost(admin, post({ slug: "fourth" }), machine)).slug).toBe("fourth");
    await db.update(schema.post).set({ status: "published", deletedAt: new Date() }).where(eq(schema.post.id, draft.id));
    expect((await createPost(admin, post({ slug: "fifth" }), machine)).slug).toBe("fifth");
  });

  it("saves a draft a person or a crew makes, with a warning naming the live post (publishing is the gate)", async () => {
    await live();
    const warning = "title: /blog/crewai-flows-crews-jithendar-com-seo-agent (published) already has this title and meta description. Update that post instead of adding a second copy.";
    const inEditor = await createPost(admin, post({ slug: "copy-in-the-editor" }), { incompleteDrafts: true });
    expect(inEditor.status).toBe("draft");
    expect(inEditor.warnings).toContain(warning);
    const byHand = await createPost(author, post({ slug: "copy-by-an-author" }));
    expect(byHand.warnings).toContain(warning);
    // Saving the draft again keeps the warning; it is never refused while it stays a draft.
    expect((await updatePost(author, byHand.id, { body: "## Flows\n\nStill a draft." })).warnings).toContain(warning);
  });
});

describe("publishing", () => {
  it("refuses to publish or schedule a draft that repeats a live post; an admin can publish it anyway, and it is audited", async () => {
    const first = await live();
    const draft = await createPost(admin, post({ slug: "copy-in-the-editor" }), { incompleteDrafts: true });
    await refusal(publishPost(admin, draft.id, {}));
    await refusal(publishPost(admin, draft.id, { publishedAt: "2099-01-01T10:00:00+05:30" }));
    expect((await rows()).find((r) => r.id === draft.id)!.status).toBe("draft");

    const published = await publishPost(admin, draft.id, {}, { allowDuplicate: true });
    expect(published.status).toBe("published");
    const [entry] = rowsOf<{ detail: Record<string, unknown> }>(await db.execute(sql`select detail from audit_log where action = 'post.update' and target = ${draft.id} order by created_at desc limit 1`));
    expect(entry!.detail).toMatchObject({ status: "published", duplicateOf: ["/blog/crewai-flows-crews-jithendar-com-seo-agent"] });
    expect(first.id).not.toBe(draft.id);
  });

  it("ignores the override from anyone but an admin", async () => {
    await live();
    const draft = await createPost(author, post({ slug: "an-authors-copy" }), { incompleteDrafts: true });
    await refusal(publishPost(author, draft.id, {}, { allowDuplicate: true }));
    await refusal(createPublishedPost(author, post({ slug: "another-authors-copy", status: "published" }), new Date(), { allowDuplicate: true }));
  });

  it("never counts a post as its own duplicate: a live post is updated and republished freely", async () => {
    const first = await live();
    const updated = await updatePost(admin, first.id, { body: "## Flows\n\nEvery job is a flow, and every flow has a run log." });
    expect(updated.version).toBe(first.version + 1);
    const renamed = await updatePost(admin, first.id, { slug: "crewai-flows-crews", title: `${TITLE}!` });
    expect(renamed.slug).toBe("crewai-flows-crews");
    await updatePost(admin, first.id, { status: "draft" });
    expect((await publishPost(admin, first.id, {})).status).toBe("published");
  });

  it("lets posts that were duplicates before the check be edited, unpublished and archived, but not given another live post's title", async () => {
    const first = await live();
    const [copy] = await db
      .insert(schema.post)
      .values({ ...post({ slug: "crewai-flows-crews-jithendar-com", status: "published" }), publishedAt: new Date("2026-11-16T10:00:00Z"), authorId: "admin" } as unknown as typeof schema.post.$inferInsert)
      .returning();
    const edited = await updatePost(admin, copy!.id, { body: "## Flows\n\nAn edited copy." });
    expect(edited.status).toBe("published");
    expect((await updatePost(admin, copy!.id, { status: "archived" })).status).toBe("archived");
    await refusal(publishPost(admin, copy!.id, {}));

    const third = await createPublishedPost(admin, post({ slug: "ingress", status: "published", ...other }));
    const error = await refusal(updatePost(admin, third.id, { title: `${TITLE.toUpperCase()}` }));
    expect(error.issues[0]).toMatch(/^title: \/blog\/crewai-flows-crews-jithendar-com-seo-agent \(published\)/);
    expect(first.id).toBeTruthy();
  });

  it("checks an edit of a live post only for the field it changes, so an old duplicate never blocks it", async () => {
    await live();
    const [copy] = await db
      .insert(schema.post)
      .values({ ...post({ slug: "same-description", title: other.title, status: "published" }), publishedAt: new Date("2026-11-16T10:00:00Z"), authorId: "admin" } as unknown as typeof schema.post.$inferInsert)
      .returning();
    // It shares the first post's description (from before the check); a new search title is checked as a title only.
    expect((await updatePost(admin, copy!.id, { seoTitle: "Ingress controllers for small Kubernetes clusters" })).seoTitle).toBe("Ingress controllers for small Kubernetes clusters");
    const error = await refusal(updatePost(admin, copy!.id, { seoTitle: TITLE }));
    expect(error.duplicates.map((d) => d.fields)).toEqual([["title"]]);
  });

  it("lists the duplicate among the publishing issues the editorial automation checks", async () => {
    await live();
    const draft = await createPost(admin, post({ slug: "crew-copy" }), { incompleteDrafts: true });
    expect(await publishIssues(draft.id)).toContain(
      "title: /blog/crewai-flows-crews-jithendar-com-seo-agent (published) already has this title and meta description. Update that post instead of adding a second copy.",
    );
    const unrelated = await createPost(admin, post({ slug: "ingress", ...other }), { incompleteDrafts: true });
    expect(await publishIssues(unrelated.id)).toEqual([]);
  });
});

describe("automated publishing holds a duplicate for review", () => {
  const ADMIN = { id: "admin", role: "admin" as const, label: "admin@example.com" };
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });

  it("an automation-scheduled post that a live post now duplicates goes back to draft with validation_failed and the address", async () => {
    process.env.SEO_ORCHESTRATOR = "crewai";
    process.env.SEO_AGENT_URL = "http://agent.test";
    process.env.SEO_AGENT_TOKEN = "test-token";
    vi.stubGlobal("fetch", async (url: string) =>
      String(url).includes("/editorial/publications/")
        ? new Response(JSON.stringify({ error: "agent down" }), { status: 503, headers: { "Content-Type": "application/json" } })
        : new Response(JSON.stringify({ run_id: crypto.randomUUID(), status: "queued", existing: false }), { status: 202, headers: { "Content-Type": "application/json" } }),
    );
    const pipeline = await import("@/lib/editorial/pipeline");
    const settingsLib = await import("@/lib/editorial/settings");
    const cal = await import("@/lib/seo-intel/calendar");
    await settingsLib.saveEditorialSettings({ ...settingsLib.DEFAULT_EDITORIAL_SETTINGS, policy: "auto", requireApproval: false }, { id: "admin", label: "admin@example.com" });

    const title = "Debugging Kubernetes DNS timeouts in EKS clusters";
    const id = (await cal.createItemWithMeta({ title, category: "kubernetes", targetDate: "2027-07-01", targetTime: "11:00" }, { source: "manual", brief: {} }))!;
    const { postId } = await cal.createDraftFromItem(id, ADMIN);
    const [m] = await db.insert(schema.media).values({ filename: "cover.png", contentType: "image/png", storageKey: `test/${crypto.randomUUID()}.png`, storageBackend: "r2", sizeBytes: 1000, width: 1376, height: 768, alt: "Abstract cover" }).returning();
    const cover = { src: `/media/${m!.id}/cover.png`, alt: "Abstract isometric illustration of a Kubernetes cluster", width: 1376, height: 768 };
    await db.execute(sql`
      update post set body = ${"## Why DNS times out\n\nCoreDNS answers slowly when ndots is high.\n\n## Fix it\n\nLower ndots."},
        description = ${"Why DNS lookups time out in EKS clusters, and how lowering ndots and checking CoreDNS fixes it for good."},
        featured_image = ${JSON.stringify(cover)}::jsonb
      where id = ${postId}`);
    await pipeline.moveTo(id, "article_drafted", { actor: "test" });
    // D-181: the topic is validated (a person's override); the web app publishes (the agent does not take the attempt).
    await (await import("@/lib/editorial/publication")).markTopicValidated(id, ADMIN, "Checked by the editor in the test.");
    await pipeline.editorialTick(new Date("2027-06-15T04:30:00Z"));
    const state = async () => rowsOf<{ pipeline_state: string; pipeline_note: string | null }>(await db.execute(sql`select pipeline_state, pipeline_note from seo_editorial_calendar where id = ${id}`))[0]!;
    expect((await state()).pipeline_state).toBe("scheduled");

    // Meanwhile the same article goes live from another source (here: inserted as it was before this check existed).
    await db.insert(schema.post).values({ ...post({ slug: "kubernetes-dns-timeouts-eks", title, description: other.description, status: "published" }), publishedAt: new Date("2027-06-20T10:00:00Z"), authorId: "admin" } as unknown as typeof schema.post.$inferInsert);

    expect(await publishDuePosts(new Date("2027-07-01T05:31:00Z"))).toEqual([]);
    const [p] = rowsOf<{ status: string }>(await db.execute(sql`select status from post where id = ${postId}`));
    expect(p!.status).toBe("draft");
    const s = await state();
    expect(s.pipeline_state).toBe("validation_failed");
    expect(s.pipeline_note).toContain("/blog/kubernetes-dns-timeouts-eks (published) already has this title");
  });
});

describe("pushing a post file (PUT /api/v1/posts/by-path) and the posts API", () => {
  const mdx = (slug: string, title = TITLE, description = DESCRIPTION) =>
    `---\ntitle: "${title}"\nslug: ${slug}\ndescription: "${description}"\nauthor: jithendar-dharmapuri\ncategory: ai-engineering\ncontentType: tutorial\nstatus: published\npublishedAt: 2026-11-16T18:00:00+05:30\n---\nBody text.\n`;
  async function put(key: string, path: string, source: string) {
    const { PUT } = await import("@/app/api/v1/posts/by-path/[collection]/[slug]/route");
    const [collection, slug] = path.split("/") as [string, string];
    const res = await PUT(new Request(`${site}/api/v1/posts/by-path/${path}`, { method: "PUT", headers: { authorization: `Bearer ${key}` }, body: source }), { params: Promise.resolve({ collection, slug }) });
    return { status: res.status, body: (await res.json()) as { data?: { action: string; id: string }; error?: { message: string; issues?: string[] } } };
  }

  it("answers 409 naming the live post when a file under another slug repeats its title, and creates nothing", async () => {
    const key = (await createApiKey(admin, { name: "ci", scopes: ["posts:draft"] })).key;
    await live();
    const res = await put(key, "blog/crewai-flows-crews-jithendar-com.mdx", mdx("crewai-flows-crews-jithendar-com"));
    expect(res.status).toBe(409);
    expect(res.body.error!.message).toBe("Another post already has this title or meta description.");
    expect(res.body.error!.issues![0]).toMatch(/^title: \/blog\/crewai-flows-crews-jithendar-com-seo-agent \(published\)/);
    expect(await rows()).toHaveLength(1);
    // The file of the live post itself is not a duplicate of it.
    expect((await put(key, "blog/crewai-flows-crews-jithendar-com-seo-agent.mdx", mdx("crewai-flows-crews-jithendar-com-seo-agent"))).body.data!.action).toBe("skipped");
  });

  it("refuses a file pushed again under the address of a post that was moved in the admin, even with a new title", async () => {
    const key = (await createApiKey(admin, { name: "ci", scopes: ["posts:draft"] })).key;
    const first = await live();
    // In the admin: moved to news under a shorter slug, retitled and with a new description (records a redirect).
    await updatePost(admin, first.id, { collection: "news", slug: "crewai-flows-crews", contentType: "news", sources, title: "How I Run Every AI Job on jithendar.com with CrewAI", description: other.description });
    const res = await put(key, "blog/crewai-flows-crews-jithendar-com-seo-agent.mdx", mdx("crewai-flows-crews-jithendar-com-seo-agent"));
    expect(res.status).toBe(409);
    expect(res.body.error!.message).toBe("/blog/crewai-flows-crews-jithendar-com-seo-agent was moved to /news/crewai-flows-crews; this file was not made into a new post.");
    expect(await rows()).toHaveLength(1);
    // Once the redirect is deleted (Admin → Redirects) the address is free for a new post.
    await db.delete(schema.redirect);
    expect((await put(key, "blog/crewai-flows-crews-jithendar-com-seo-agent.mdx", mdx("crewai-flows-crews-jithendar-com-seo-agent"))).body.data!.action).toBe("created");
  });

  it("POST /api/v1/posts answers 409 with the address too", async () => {
    const key = (await createApiKey(admin, { name: "rw", scopes: ["posts:write"] })).key;
    await live();
    const { POST } = await import("@/app/api/v1/posts/route");
    const res = await POST(new Request(`${site}/api/v1/posts`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(post({ collection: "news", slug: "100-ai-startups-india", contentType: "news", sources, status: "published", publishedAt: "2026-11-13T10:00:00+05:30" })) }));
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: { issues: string[] } };
    expect(body.error.issues[0]).toMatch(/^title: \/blog\/crewai-flows-crews-jithendar-com-seo-agent \(published\) already has this title and meta description/);
  });
});
