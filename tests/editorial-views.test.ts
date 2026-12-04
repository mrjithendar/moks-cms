import { sql } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import type { SessionUser } from "@/lib/session";
import { freshDb } from "./db-helpers";
import { fakeR2 } from "./fake-r2";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [] }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
const r2 = fakeR2();
vi.mock("@/lib/storage", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/storage")>()), ...r2 }));
let currentUser: SessionUser | null = null;
vi.mock("@/lib/session", () => ({ getSessionUser: async () => currentUser, requireRole: async () => currentUser, requireUser: async () => currentUser }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }), usePathname: () => "/admin/calendar/pipeline", redirect: () => {}, notFound: () => {} }));

const overview = await import("@/lib/editorial/overview");
const pipeline = await import("@/lib/editorial/pipeline");
const cal = await import("@/lib/seo-intel/calendar");
const discovery = await import("@/lib/editorial/discovery");

const ADMIN = { id: "admin", role: "admin" as const, label: "admin@example.com" };
let db: Db;
const env = { ...process.env };

beforeEach(async () => {
  db = await freshDb();
  process.env.SEO_ORCHESTRATOR = "legacy";
  currentUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() } as SessionUser;
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
  await db.insert(schema.authorProfile).values({ userId: "admin", slug: "admin", displayName: "Admin" });
});
afterEach(() => {
  setDbForTests(undefined);
  process.env = { ...env };
});

async function seed() {
  await discovery.saveCandidates({ runId: "r1", candidates: [{ title: "Kubernetes 1.36 released", sources: [{ kind: "x_trend", ref: "woeid:1" }], signals: {} }, { title: "Terraform state locking", sources: [{ kind: "gsc_gap", ref: "tf" }], signals: {} }] });
  await db.execute(sql`update seo_topic_candidates set status = 'rejected', decided_at = now() where title = 'Terraform state locking'`);
  await discovery.discoveryFinish({ runId: "r1", status: "succeeded", topics: 2, created: 2, updated: 0, counts: { x_requests: 3 } });
  const drafted = (await cal.createItemWithMeta({ title: "A drafted article about CSI migration" }, { source: "discovery", brief: { topic: { score: 0.8 } } }))!;
  const { postId } = await cal.createDraftFromItem(drafted, ADMIN);
  await pipeline.moveTo(drafted, "article_drafted", { actor: "new_article_flow", note: "Cover image requested." });
  await db.execute(sql`update seo_editorial_calendar set brief = brief || ${JSON.stringify({ images: [{ kind: "article", status: "inserted" }, { kind: "infographic", status: "failed" }] })}::jsonb where id = ${drafted}`);
  const failed = (await cal.createItemWithMeta({ title: "An article whose cover failed to generate" }, { source: "manual" }))!;
  await cal.createDraftFromItem(failed, ADMIN);
  await pipeline.moveTo(failed, "article_drafted", { actor: "test" });
  await pipeline.moveTo(failed, "image_generation_failed", { actor: "editorial-automation", note: "The cover image could not be generated: refused." });
  return { drafted, failed, postId };
}

describe("automation overview and pipeline board (D-155)", () => {
  it("counts what the pipeline did in the window from its own records", async () => {
    await seed();
    const o = await overview.automationOverview(7);
    expect(o).toMatchObject({ windowDays: 7, topicsDiscovered: 2, topicsRejected: 1, articlesGenerated: 2, imagesGenerated: 0, itemsNeedingAttention: 1, lastDiscovery: { status: "succeeded", topics: 2, created: 2 } });
    expect(o.nextDiscovery).toBeNull();
  });

  it("lists every item with its state, images, score and recent history", async () => {
    const { drafted, failed } = await seed();
    const rows = await overview.pipelineRows();
    const d = rows.find((r) => r.id === drafted)!;
    expect(d).toMatchObject({ state: "article_drafted", score: 0.8, source: "discovery", images: { inserted: 1, failed: 1, pending: 0 }, note: "Cover image requested." });
    expect(d.events.map((e) => e.state)).toEqual(["article_drafted", "calendar_created"]);
    expect(rows.find((r) => r.id === failed)).toMatchObject({ state: "image_generation_failed" });
    const runs = await overview.discoveryRuns();
    expect(runs[0]).toMatchObject({ status: "succeeded", topics: 2, runId: "r1", counts: { x_requests: 3 } });
  });

  it("renders the Pipeline and Topics views", async () => {
    await seed();
    const Pipeline = (await import("@/app/admin/(growth)/calendar/pipeline/page")).default as unknown as (p: { searchParams: Promise<Record<string, string>> }) => Promise<React.ReactElement>;
    const html = renderToStaticMarkup(await Pipeline({ searchParams: Promise.resolve({ days: "30" }) }));
    expect(html).toContain("Automation overview");
    expect(html).toContain("Needs attention");
    expect(html).toContain("Retry images");
    expect(html).toContain("images: 1 added, 1 failed");
    const Topics = (await import("@/app/admin/(growth)/calendar/topics/page")).default as unknown as (p: { searchParams: Promise<Record<string, string>> }) => Promise<React.ReactElement>;
    const t = renderToStaticMarkup(await Topics({ searchParams: Promise.resolve({ status: "rejected" }) }));
    expect(t).toContain("Terraform state locking");
    expect(t).not.toContain("Kubernetes 1.36 released");
    expect(t).toContain("Restore");
  });

  it("asks for a failed item's images again and sends it back to drafted, or says why not", async () => {
    const { failed } = await seed();
    const { POST } = await import("@/app/api/admin/editorial/items/[id]/route");
    const call = () => POST(new Request(`https://jithendar.com/api/admin/editorial/items/${failed}`, { method: "POST", headers: { origin: "https://jithendar.com", host: "jithendar.com", "content-type": "application/json" }, body: JSON.stringify({ action: "retry_images" }) }), { params: Promise.resolve({ id: failed }) });
    const stateOf = async () => rowsOf<{ pipeline_state: string }>(await db.execute(sql`select pipeline_state from seo_editorial_calendar where id = ${failed}`))[0]!.pipeline_state;

    // Without LiteLLM the cover cannot be requested: the reason comes back and the item stays failed.
    const refused = await call();
    expect(refused.status).toBe(422);
    expect(((await refused.json()) as { error: string }).error).toMatch(/^The cover could not be requested: Image and video generation need LiteLLM/);
    expect(await stateOf()).toBe("image_generation_failed");

    process.env.LITELLM_BASE_URL = "http://litellm.test:4000/v1";
    process.env.LITELLM_API_KEY = "sk-test-virtual-key-0123456789";
    vi.stubGlobal("fetch", async (url: string) => {
      const u = new URL(String(url));
      if (u.pathname.endsWith("/model/info")) return Response.json({ data: [{ model_name: "moks-cms-image", model_info: { mode: "image_generation", supported_endpoints: ["/v1/images/generations"], media_controls: { sizes: ["1024x1024", "1536x1024"], max_n: 1 } }, litellm_params: { model: "gemini/gemini-3.1-flash-image" } }] });
      return Response.json({ data: [] });
    });
    try {
      await db.execute(sql`update seo_editorial_calendar set brief = brief || '{"images":[{"kind":"article","status":"failed"}]}'::jsonb where id = ${failed}`);
      const ok = await call();
      expect(ok.status).toBe(200);
      expect(await stateOf()).toBe("article_drafted");
      const [row] = rowsOf<{ images: unknown; jobs: number }>(await db.execute(sql`select brief->'images' as images, (select count(*)::int from media_generation_job j join seo_editorial_calendar c on c.post_id = j.post_id where c.id = ${failed}) as jobs from seo_editorial_calendar where id = ${failed}`));
      expect(row).toMatchObject({ images: null, jobs: 1 });
      const audit = rowsOf<{ action: string }>(await db.execute(sql`select action from audit_log where action = 'editorial.item.retry_images'`));
      expect(audit).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("one row of calendar tabs", () => {
  type Page = (p: { searchParams: Promise<Record<string, string>> }) => Promise<React.ReactElement>;
  const tabsOf = (html: string) => {
    const nav = html.match(/<nav aria-label="Editorial calendar views"[^>]*>([\s\S]*?)<\/nav>/)![1]!;
    return {
      labels: [...nav.matchAll(/<a [^>]*>([A-Za-z]+)/g)].map((m) => m[1]),
      current: nav.match(/<a [^>]*aria-current="page"[^>]*>([A-Za-z]+)/)?.[1],
    };
  };

  it("lists Scheduled, Unscheduled, Published, All, Pipeline, Topics, Results, SEO and Settings, and opens on Scheduled", async () => {
    const dated = (await cal.createItemWithMeta({ title: "A dated article about etcd backups" }, { source: "manual" }))!;
    await db.execute(sql`update seo_editorial_calendar set target_date = (now() + interval '3 days')::date where id = ${dated}`);
    await cal.createItemWithMeta({ title: "An undated idea about Helm charts" }, { source: "manual" });
    const Calendar = (await import("@/app/admin/(growth)/calendar/page")).default as unknown as Page;

    const landing = renderToStaticMarkup(await Calendar({ searchParams: Promise.resolve({}) }));
    expect(tabsOf(landing)).toEqual({ labels: ["Scheduled", "Unscheduled", "Published", "All", "Pipeline", "Topics", "Results", "SEO", "Settings"], current: "Scheduled" });
    expect(landing).not.toContain('aria-label="Editorial calendar settings"');
    expect(landing).not.toContain('aria-label="Phase"');
    expect(landing).toContain("A dated article about etcd backups");
    expect(landing).not.toContain("An undated idea about Helm charts");

    const all = renderToStaticMarkup(await Calendar({ searchParams: Promise.resolve({ phase: "all" }) }));
    expect(tabsOf(all).current).toBe("All");
    expect(all).toContain("A dated article about etcd backups");
    expect(all).toContain("An undated idea about Helm charts");
    expect(all).toContain('name="phase" value="all"');

    const undated = renderToStaticMarkup(await Calendar({ searchParams: Promise.resolve({ phase: "unscheduled" }) }));
    expect(tabsOf(undated).current).toBe("Unscheduled");
    expect(undated).toContain("An undated idea about Helm charts");
    expect(undated).not.toContain("Calendar · ");

    const Results = (await import("@/app/admin/(growth)/calendar/results/page")).default as unknown as Page;
    expect(tabsOf(renderToStaticMarkup(await Results({ searchParams: Promise.resolve({}) }))).current).toBe("Results");
  });

  it("plans against a keyword: Keywords' query fills Add an item, the item keeps it as its target keyword and links back (D-164)", async () => {
    const id = (await cal.createItemWithMeta({ title: "Kubernetes ingress controllers compared", primaryKeyword: "ingress controller comparison" }, { source: "manual" }))!;
    const [row] = rowsOf<{ brief: { primaryKeyword?: string; source?: string } }>(await db.execute(sql`select brief from seo_editorial_calendar where id = ${id}`));
    expect(row!.brief).toMatchObject({ primaryKeyword: "ingress controller comparison", source: "manual" });
    // A person can set or change it in the item's brief; it is as long as the planning crew's (120).
    expect(cal.briefPatch.parse({ primaryKeyword: "  helm chart testing " })).toEqual({ primaryKeyword: "helm chart testing" });
    expect(() => cal.createSchema.parse({ title: "A long enough title", primaryKeyword: "x".repeat(121) })).toThrow();
    await cal.createItemWithMeta({ title: "An idea without a keyword" }, { source: "manual" });

    const Calendar = (await import("@/app/admin/(growth)/calendar/page")).default as unknown as Page;
    const html = renderToStaticMarkup(await Calendar({ searchParams: Promise.resolve({ phase: "all", keyword: "argo rollouts canary" }) }));
    expect(html).toContain('href="/admin/keywords?q=ingress%20controller%20comparison"');
    expect(html).toContain("keyword “ingress controller comparison”");
    expect(html.match(/Target keyword: /g)).toHaveLength(1); // only the item that has one
    // Plan in calendar (?keyword=) starts the form with the query as the target keyword and a title from it.
    expect(html).toContain('value="argo rollouts canary"');
    expect(html).toContain('value="Argo rollouts canary"');
    const plain = renderToStaticMarkup(await Calendar({ searchParams: Promise.resolve({}) }));
    expect(plain).not.toContain('value="argo rollouts canary"');
  });

  it("has a day view beside month and week, opened from a day's number (D-164)", async () => {
    const Calendar = (await import("@/app/admin/(growth)/calendar/page")).default as unknown as Page;
    const month = renderToStaticMarkup(await Calendar({ searchParams: Promise.resolve({ month: "2026-12" }) }));
    const opener = month.match(/<a [^>]*title="Open 2026-12-10 in the day view"[^>]*>/)?.[0];
    expect(opener).toMatch(/href="\?[^"]*view=day[^"]*"/);
    expect(opener).toContain("day=2026-12-10");
    const day = renderToStaticMarkup(await Calendar({ searchParams: Promise.resolve({ view: "day", day: "2026-12-10" }) }));
    expect(day).toContain("Calendar · 2026-12-10");
    expect(day).toMatch(/aria-current="true"[^>]*>Day</);
    expect(day).toContain("day=2026-12-09"); // ← previous
    expect(day).toContain("day=2026-12-11"); // next →
    expect(day).not.toContain(">Mon<"); // one column, no weekday header
  });

  it("Settings has its own row (Content settings, sources, topics, profiles) and SEO another (keywords and content tools)", async () => {
    const Settings = (await import("@/app/admin/(growth)/calendar/settings/page")).default as unknown as Page;
    const html = renderToStaticMarkup(await Settings({ searchParams: Promise.resolve({}) }));
    expect(tabsOf(html).current).toBe("Settings");
    const row = html.match(/<nav aria-label="Editorial calendar settings"[^>]*>([\s\S]*?)<\/nav>/)![1]!;
    expect([...row.matchAll(/<a [^>]*>([^<]+)</g)].map((m) => m[1]!.replace("&amp;", "&"))).toEqual(["Content settings", "Content sources", "Content topics", "Profiles & playground"]);
    expect(row).toMatch(/aria-current="page"[^>]*>Content settings/);
    // Inside it, everything is tabbed: the settings groups (without the SEO agent, its groups are not listed), then
    // the open group's sections, one form at a time.
    const groups = html.match(/<nav aria-label="Content settings groups"[^>]*>([\s\S]*?)<\/nav>/)![1]!;
    expect(groups).toMatch(/aria-current="page"[^>]*>Article generation/);
    expect(groups).toContain("Content &amp; publishing");
    expect(html).toMatch(/<nav aria-label="Article generation settings"/);
    const content = renderToStaticMarkup(await Settings({ searchParams: Promise.resolve({ section: "comments" }) }));
    expect(content.match(/<nav aria-label="Content settings groups"[^>]*>([\s\S]*?)<\/nav>/)![1]).toMatch(/aria-current="page"[^>]*>Content &amp; publishing/);
    expect(content).toMatch(/<nav aria-label="Content &amp; publishing settings"[\s\S]*?aria-current="page"[^>]*>Comments &amp; moderation/);
    // The only home of these settings (D-164): no link out to the Settings area.
    expect(content).not.toContain("/admin/settings/content");
    expect(content).not.toContain("Open in Settings");
    const Audit = (await import("@/app/admin/(growth)/content-audit/page")).default as unknown as Page;
    const audit = renderToStaticMarkup(await Audit({ searchParams: Promise.resolve({}) }));
    expect(tabsOf(audit).current).toBe("SEO");
    const seo = audit.match(/<nav aria-label="Editorial calendar SEO"[^>]*>([\s\S]*?)<\/nav>/)![1]!;
    expect([...seo.matchAll(/<a [^>]*>([^<]+)</g)].map((m) => m[1])).toEqual(["Keywords", "Recommendations", "Content audit", "Internal linking", "Content analytics"]);
    expect(seo).toMatch(/aria-current="page"[^>]*>Content audit/);
  });
});
