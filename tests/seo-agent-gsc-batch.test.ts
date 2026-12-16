import { sql } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { freshDb } from "./db-helpers";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));

const cb = await import("@/lib/seo-agent/callbacks");
const { siteOrigin } = await import("@/lib/seo-intel/urls");

let db: Db;
const ids: Record<string, string> = {};

async function addPost(slug: string) {
  const [row] = await db.insert(schema.post).values({ collection: "blog", slug, title: slug, description: `About ${slug} for testing.`, body: "Body.", category: "kubernetes", tags: [], contentType: "tutorial", status: "published", publishedAt: new Date("2026-11-01"), authorId: "admin" }).returning({ id: schema.post.id });
  ids[slug] = row!.id;
}

async function gsc(slug: string, query: string, impressions: number, clicks = 1, position = 5) {
  await db.execute(sql`insert into seo_gsc_query_daily (date, page, query, search_type, device, country, clicks, impressions, ctr, position)
    values ('2026-12-10', ${`${siteOrigin().origin}/blog/${slug}`}, ${query}, 'web', 'DESKTOP', 'ind', ${clicks}, ${impressions}, ${clicks / impressions}, ${position})`);
}

beforeEach(async () => {
  db = await freshDb();
  setDbForTests(db);
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
  await addPost("ingress-tls");
  await addPost("cert-manager");
  await addPost("no-data");
  await gsc("ingress-tls", "kubernetes ingress tls", 900, 30, 6);
  await gsc("ingress-tls", "ingress nginx", 400);
  await gsc("ingress-tls", "tls termination", 100);
  await gsc("cert-manager", "cert-manager troubleshooting", 300);
});

describe("gscQueriesForArticles (Phase 01 row 29, G-PERF-4)", () => {
  it("returns each article's queries in one call, capped per article, and the same rows as the single-article call", async () => {
    const r = await cb.gscQueriesForArticles({ articleIds: [ids["ingress-tls"], ids["cert-manager"], ids["no-data"]], limit: 2 });
    expect(r.byArticle[ids["ingress-tls"]!]!.map((q) => q.query)).toEqual(["kubernetes ingress tls", "ingress nginx"]);
    expect(r.byArticle[ids["cert-manager"]!]!.map((q) => q.query)).toEqual(["cert-manager troubleshooting"]);
    expect(r.byArticle[ids["no-data"]!]).toEqual([]);
    const single = await cb.gscQueries(new URLSearchParams({ articleId: ids["ingress-tls"]!, limit: "2" }));
    expect(r.byArticle[ids["ingress-tls"]!]).toEqual(single.queries);
  });

  it("answers an empty list for no ids and refuses a bad id or more than 100", async () => {
    expect(await cb.gscQueriesForArticles({ articleIds: [] })).toEqual({ byArticle: {} });
    await expect(cb.gscQueriesForArticles({ articleIds: ["not-a-uuid"] })).rejects.toMatchObject({ status: 400 });
    const many = Array.from({ length: 101 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    await expect(cb.gscQueriesForArticles({ articleIds: many })).rejects.toMatchObject({ status: 400 });
  });

  it("is routed on the internal agent API", async () => {
    const src = (await import("node:fs")).readFileSync("src/lib/seo-agent/internal-server.ts", "utf8");
    expect(src).toContain("/^\\/gsc\\/queries\\/articles$/");
  });
});
