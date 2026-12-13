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
  await discovery.discoveryFinish({ runId: "r1", status: "succeeded", topics: 2, created: 2, updated: 0, counts: { x_requests: 3 }, sources: { x: { status: "succeeded", found: 1 }, gsc: { status: "succeeded", found: 1 } } });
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
    // The built-in find-content-topics schedule (D-178) fires every hour (since migration 0082).
    expect(new Date(o.nextDiscovery!).getTime() - Date.now()).toBeLessThanOrEqual(3_600_000);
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
    // D-212: the overview moved to the Calendar; Pipeline links to it (keeping the chosen window) and keeps its groups.
    expect(html).toContain('href="/admin/calendar?days=30#overview-h"');
    expect(html).not.toContain(">Automation overview<");
    expect(html).toContain("Needs attention");
    expect(html).toContain('id="attention"');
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

describe("calendar filters and workspace navigation", () => {
  type Page = (p: { searchParams: Promise<Record<string, string>> }) => Promise<React.ReactElement>;
  const selectedOption = (html: string, name: string) =>
    html.match(new RegExp(`<select[^>]*name="${name}"[^>]*>([\\s\\S]*?)</select>`))?.[1]
      ?.match(/<option value="([^"]+)" selected="">/)?.[1];

  it("defaults to Scheduled and preserves the status filter in the URL", async () => {
    const dated = (await cal.createItemWithMeta({ title: "A dated article about etcd backups" }, { source: "manual" }))!;
    await db.execute(sql`update seo_editorial_calendar set target_date = (now() + interval '3 days')::date where id = ${dated}`);
    await cal.createItemWithMeta({ title: "An undated idea about Helm charts" }, { source: "manual" });
    const Calendar = (await import("@/app/admin/(growth)/calendar/page")).default as unknown as Page;

    const landing = renderToStaticMarkup(await Calendar({ searchParams: Promise.resolve({}) }));
    expect(selectedOption(landing, "phase")).toBe("scheduled");
    expect(landing).not.toContain('aria-label="Editorial calendar views"');
    expect(landing).not.toContain('aria-label="Editorial calendar settings"');
    expect(landing).not.toContain('aria-label="Phase"');
    expect(landing).toContain("A dated article about etcd backups");
    expect(landing).not.toContain("An undated idea about Helm charts");

    const all = renderToStaticMarkup(await Calendar({ searchParams: Promise.resolve({ phase: "all" }) }));
    expect(selectedOption(all, "phase")).toBe("all");
    expect(all).toContain("A dated article about etcd backups");
    expect(all).toContain("An undated idea about Helm charts");

    const undated = renderToStaticMarkup(await Calendar({ searchParams: Promise.resolve({ phase: "unscheduled" }) }));
    expect(selectedOption(undated, "phase")).toBe("unscheduled");
    expect(undated).toContain("An undated idea about Helm charts");
    expect(undated).not.toContain("Calendar · ");

    const Results = (await import("@/app/admin/(growth)/calendar/results/page")).default as unknown as Page;
    expect(renderToStaticMarkup(await Results({ searchParams: Promise.resolve({}) }))).not.toContain('aria-label="Editorial calendar views"');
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

  it("has no month, week or day grid: a Calendar section says where the dates live (D-186)", async () => {
    const Calendar = (await import("@/app/admin/(growth)/calendar/page")).default as unknown as Page;
    const none = renderToStaticMarkup(await Calendar({ searchParams: Promise.resolve({ month: "2026-12", view: "day", day: "2026-12-10" }) }));
    expect(none).not.toContain("in the day view");
    expect(none).not.toContain(">Mon<");
    expect(selectedOption(none, "view")).toBeUndefined();
    expect(none).toContain('href="/admin/calendar/connect"');
    expect(none).toContain("No calendar is connected");

    await db.execute(sql`insert into calendar_connection (provider, label, account, calendar_id, calendar_name, credentials, active)
      values ('caldav', 'Work calendar', 'me@example.com', 'https://dav.example.com/cal/', 'Launch plan', '{}'::jsonb, true)`);
    const connected = renderToStaticMarkup(await Calendar({ searchParams: Promise.resolve({}) }));
    expect(connected).toContain("Dates live in <strong");
    expect(connected).toContain("Launch plan");
    expect(connected).not.toContain("No calendar is connected");
  });

  it("Settings is one workspace: a vertical list of groups beside the open group's sections, no rows of tabs (D-166)", async () => {
    const Settings = (await import("@/app/admin/(growth)/calendar/settings/page")).default as unknown as Page;
    const nav = (html: string) => html.match(/<nav aria-label="Content settings"[^>]*>([\s\S]*?)<\/nav>/)![1]!;
    const listed = (html: string) => [...nav(html).split('lg:block')[1]!.matchAll(/<a [^>]*href="([^"]+)"[^>]*>[\s\S]*?<span class="min-w-0[^"]*">([^<]+)<\/span>/g)].map((m) => m[2]!.replace("&amp;", "&"));
    const html = renderToStaticMarkup(await Settings({ searchParams: Promise.resolve({}) }));
    expect(html).not.toContain('aria-label="Editorial calendar views"');
    expect(html).not.toContain('aria-label="Editorial calendar settings"');
    expect(html).not.toContain('aria-label="Content settings groups"');
    expect(html.match(/<nav /g)).toHaveLength(1); // the content settings list
    expect(listed(html)).toEqual(["Topic discovery", "Editorial planning", "Article generation", "Publishing & scheduling", "Promotion", "Reports & history", "Content & publishing", "Content sources", "Content topics", "Profiles & playground"]);
    // On a phone: one select with the same groups.
    expect(nav(html).match(/<option /g)).toHaveLength(10);
    // Without the SEO agent its own groups have nothing to show, so the page opens on the first group that has.
    expect(nav(html)).toMatch(/aria-current="page"[^>]*>[\s\S]*?Article generation/);
    expect(html).toContain("<h2");
    expect(html).toMatch(/<h2[^>]*>Article generation<\/h2>/);
    for (const label of ["Image &amp; video generation", "Generation limits", "AI image labels", "AI alt text"]) expect(html, label).toContain(label);
    // The open group's sections are listed under it, as links to where each is drawn.
    expect(nav(html)).toContain('href="#section-media-limits"');
    expect(html).toContain('id="section-media-limits"');
    // An agent-only group says why it is empty.
    const discovery = renderToStaticMarkup(await Settings({ searchParams: Promise.resolve({ group: "discovery" }) }));
    expect(discovery).toContain("Every setting of this group belongs to the SEO agent, which is not set up.");
    // ?tab= (the D-159 address) still opens a group; ?section= opens its group and shows a saved form's message there.
    const old = renderToStaticMarkup(await Settings({ searchParams: Promise.resolve({ tab: "publishing" }) }));
    expect(nav(old)).toMatch(/aria-current="page"[^>]*>[\s\S]*?Publishing &amp; scheduling/);
    const content = renderToStaticMarkup(await Settings({ searchParams: Promise.resolve({ section: "comments", ok: "Comments saved." }) }));
    expect(nav(content)).toMatch(/aria-current="page"[^>]*>[\s\S]*?Content &amp; publishing/);
    expect(nav(content)).toMatch(/aria-current="location"[^>]*>Comments &amp; moderation/);
    const comments = content.match(/<section id="section-comments"[\s\S]*?<\/section>/)![0];
    expect(comments).toContain("Comments saved.");
    expect(content.split("Comments saved.")).toHaveLength(2); // shown once, in its section
    // Every section of the group is drawn, each title once (a section that draws its own heading gets no second one).
    for (const label of ["Content types &amp; defaults", "Members-only articles", "Comments &amp; moderation", "Titles &amp; meta templates"]) {
      expect(content.match(new RegExp(`<h[23][^>]*>${label}</h[23]>`, "g")), label).toHaveLength(1);
    }
    // The only home of these settings (D-164): no link out to the Settings area.
    expect(content).not.toContain("/admin/settings/content");
    expect(content).not.toContain("Open in Settings");
    // No element id twice on a page that stacks sections.
    for (const page of [html, content, old]) {
      const ids = [...page.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]!);
      expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
    }
  });

  it("Content sources, Content topics and Profiles & playground are groups of the same workspace (D-166)", async () => {
    const pages = [
      ["sources", "Content sources"],
      ["topics", "Content topics"],
      ["profiles", "Profiles &amp; playground"],
    ] as const;
    for (const [dir, label] of pages) {
      const P = (await import(/* @vite-ignore */ `@/app/admin/(growth)/content/${dir}/page`)).default as unknown as () => Promise<React.ReactElement>;
      const html = renderToStaticMarkup(await P());
      expect(html, dir).not.toContain('aria-label="Editorial calendar views"');
      expect(html, dir).not.toContain('aria-label="Editorial calendar settings"');
      expect(html.match(/<nav aria-label="Content settings"[^>]*>([\s\S]*?)<\/nav>/)![1], dir).toMatch(new RegExp(`aria-current="page"[^>]*>[\\s\\S]*?${label}`));
      expect(html, dir).toMatch(new RegExp(`<h2[^>]*>${label}</h2>`));
    }
    // Profiles: writing and image profiles one after the other, no tabs.
    const Profiles = (await import("@/app/admin/(growth)/content/profiles/page")).default as unknown as () => Promise<React.ReactElement>;
    const profiles = renderToStaticMarkup(await Profiles());
    expect(profiles).not.toContain('role="tablist"');
    expect(profiles).toMatch(/<h3[^>]*>Writing profiles<\/h3>[\s\S]*<h3[^>]*>Image profiles<\/h3>/);
    expect(profiles.match(/Playground \(A\/B\)/g)).toHaveLength(1); // writing profiles only, as before
  });

  it("SEO is one workspace: a vertical list of keyword views and content tools, filters above each list, no rows of tabs (D-168)", async () => {
    const nav = (html: string) => html.match(/<nav aria-label="SEO"[^>]*>([\s\S]*?)<\/nav>/)![1]!;
    const listed = (html: string) => [...nav(html).split("lg:block")[1]!.matchAll(/<a [^>]*href="([^"]+)"[^>]*>[\s\S]*?<span class="min-w-0[^"]*">([^<]+)<\/span>/g)].map((m) => [m[2]!.replace("&amp;", "&"), m[1]!.replace(/&amp;/g, "&")]);
    const current = (html: string) => nav(html).match(/aria-current="page"[^>]*>[\s\S]*?<span class="min-w-0[^"]*">([^<]+)</)?.[1];
    const noRows = (html: string, name: string) => {
      expect(html, name).not.toContain('aria-label="Editorial calendar views"');
      expect(html, name).not.toContain('aria-label="Editorial calendar SEO"');
      expect(html, name).not.toContain('aria-label="Opportunity views"');
      expect(html, name).not.toContain('aria-label="Content tabs"');
      expect(html.match(/<nav /g), name).toHaveLength(1); // the SEO workspace list
    };

    // Keywords: the views are the list; the open one heads the page; switching keeps the filters, drops page and sort.
    const Keywords = (await import("@/app/admin/(growth)/keywords/page")).default as unknown as Page;
    const kw = renderToStaticMarkup(await Keywords({ searchParams: Promise.resolve({ view: "striking", days: "90", q: "kubernetes", offset: "50", sort: "gap:asc" }) }));
    noRows(kw, "keywords");
    expect(listed(kw).map(([l]) => l)).toEqual(["All queries", "Striking distance", "Low CTR", "Rising", "New", "Lost / declining", "Cannibalization", "Content gaps", "Tracked keywords", "Recommendations", "Content audit", "Internal linking", "Content analytics"]);
    expect(current(kw)).toBe("Striking distance");
    expect(kw).toMatch(/<h2[^>]*>Striking distance<\/h2>/);
    expect(kw).toContain("Positions 4–20, sorted by click gap");
    const hrefs = Object.fromEntries(listed(kw));
    expect(hrefs["All queries"]).toBe("/admin/keywords?days=90&q=kubernetes");
    expect(hrefs["Content gaps"]).toBe("/admin/keywords?days=90&q=kubernetes&view=gaps");
    expect(hrefs["Recommendations"]).toBe("/admin/recommendations");
    // Every filter, Apply, Saved views and Export CSV are still there; on a phone the list is a select.
    for (const f of ["Period", "Contains", "Position", "Impr. ≥", "Intent", "Cluster", "Device", "Country", "Brand", ">Apply<", "Export CSV"]) expect(kw, f).toContain(f);
    expect(kw).toContain('name="view" value="striking"');
    expect(nav(kw).match(/<option /g)).toHaveLength(13);

    // Recommendations: status and category as a filter bar of chips, Generate now kept.
    const Recs = (await import("@/app/admin/(growth)/recommendations/page")).default as unknown as Page;
    const recs = renderToStaticMarkup(await Recs({ searchParams: Promise.resolve({ status: "approved", category: "low_ctr" }) }));
    noRows(recs, "recommendations");
    expect(current(recs)).toBe("Recommendations");
    expect(recs).toContain("Generate now");
    const bar = recs.match(/<div role="group" aria-label="Filter recommendations"[\s\S]*?<\/ul><\/div><\/div>/)![0];
    expect([...bar.matchAll(/<ul aria-label="([^"]+)"/g)].map((m) => m[1])).toEqual(["Status", "Category"]);
    expect([...bar.matchAll(/<span class="min-w-0 truncate">([^<]+)<\/span>/g)].map((m) => m[1]).slice(0, 6)).toEqual(["Pending", "Approved", "Rejected", "All", "All", "Low CTR"]);
    expect(bar).toMatch(/href="\?status=approved&amp;category=low_ctr"[^>]*aria-current="true"|aria-current="true"[^>]*>[\s\S]*?Approved/);
    expect((bar.match(/aria-current="true"/g) ?? []).length).toBe(2); // one status, one category

    // Content audit: articles or news as a filter, not tabs.
    const Audit = (await import("@/app/admin/(growth)/content-audit/page")).default as unknown as Page;
    const audit = renderToStaticMarkup(await Audit({ searchParams: Promise.resolve({ tab: "news" }) }));
    noRows(audit, "audit");
    expect(current(audit)).toBe("Content audit");
    expect(audit).toMatch(/aria-label="Filter the content audit"[\s\S]*?aria-current="true"[^>]*><span class="min-w-0 truncate">News</);

    // The other pages sit in the same workspace.
    for (const [mod, name] of [["keywords/tracked", "Tracked keywords"], ["links", "Internal linking"], ["content/analytics", "Content analytics"]] as const) {
      const P = (await import(/* @vite-ignore */ `@/app/admin/(growth)/${mod}/page`)).default as unknown as Page;
      const html = renderToStaticMarkup(await P({ searchParams: Promise.resolve({}) }));
      expect(html, mod).not.toContain('aria-label="Editorial calendar views"');
      expect(current(html), mod).toBe(name);
      expect(html, mod).not.toContain('aria-label="Editorial calendar SEO"');
    }
  });
});
