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
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }), usePathname: () => "/admin/calendar/pipeline", redirect: (url: string) => { throw Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${url};307;` }); }, notFound: () => {} }));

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

  it("shows each item's pipeline in its Calendar row, and Topics and Pipeline addresses open the Calendar list (D-313)", async () => {
    const { drafted, failed } = await seed();
    const Calendar = (await import("@/app/admin/(growth)/calendar/page")).default as unknown as (p: { searchParams: Promise<Record<string, string>> }) => Promise<React.ReactElement>;
    const open = async (id: string) => renderToStaticMarkup(await Calendar({ searchParams: Promise.resolve({ open: `c:${id}`, status: "all" }) }));
    const d = await open(drafted);
    expect(d).toContain("Drafts and images: ");
    expect(d).toContain("images: 1 added, 1 failed");
    expect(d).toMatch(/Topic: [^·]+ · Validation: /);
    expect(await open(failed)).toContain("Retry images");

    // The rejected topic is in the list's Closed filter; the open one is not.
    const closed = renderToStaticMarkup(await Calendar({ searchParams: Promise.resolve({ status: "closed" }) }));
    expect(closed).toContain("Terraform state locking");
    expect(closed).not.toContain("Kubernetes 1.36 released");

    const redirectOf = async (p: Promise<unknown>) => {
      try {
        await p;
      } catch (e) {
        return String((e as { digest?: string }).digest ?? "").split(";")[2];
      }
      return null;
    };
    const Topics = (await import("@/app/admin/(growth)/calendar/topics/page")).default as unknown as (p: { searchParams: Promise<Record<string, string>> }) => Promise<unknown>;
    expect(await redirectOf(Topics({ searchParams: Promise.resolve({ status: "rejected", q: "terraform", sort: "score" }) }))).toBe("/admin/calendar?status=closed&q=terraform&sort=score");
    expect(await redirectOf(Topics({ searchParams: Promise.resolve({ status: "invalid" }) }))).toBe("/admin/calendar?status=invalid&validation=invalid"); // KAN-239: Invalid topics
    expect(await redirectOf(Topics({ searchParams: Promise.resolve({}) }))).toBe("/admin/calendar?status=all");
    const Pipeline = (await import("@/app/admin/(growth)/calendar/pipeline/page")).default as unknown as () => unknown;
    expect(await redirectOf(Promise.resolve().then(() => Pipeline()))).toBe("/admin/calendar");
    const Results = (await import("@/app/admin/(growth)/calendar/results/page")).default as unknown as (p: { searchParams: Promise<Record<string, string>> }) => Promise<unknown>;
    // Results is the Calendar's Performance summary panel (Phase 03, D-342): an old filter moves to its own keys, and
    // the old page opens the Calendar with the panel open and the query kept.
    expect(await redirectOf(Results({ searchParams: Promise.resolve({ metric: "impressions", period: "30" }) }))).toBe("/admin/calendar?rperiod=30&rmetric=impressions&panels=planner%2Cresults#results");
    expect(await redirectOf(Results({ searchParams: Promise.resolve({ rperiod: "30" }) }))).toBe("/admin/calendar?rperiod=30&panels=planner%2Cresults#results");
    // A Calendar address with a section's own keys opens that section's panel on the Calendar itself.
    expect(await redirectOf(Calendar({ searchParams: Promise.resolve({ status: "published", rperiod: "30" }) }))).toBeNull();
    const withResults = renderToStaticMarkup(await Calendar({ searchParams: Promise.resolve({ status: "published", rperiod: "30" }) }));
    expect(withResults).toMatch(/id="panel-results"[^>]*data-open="true"/);
    expect(withResults).toContain('<section id="results"');
    // Older Discovery keys move to the one period's, on the Calendar with the Discovery panel open.
    expect(await redirectOf(Calendar({ searchParams: Promise.resolve({ ddays: "7", drun: "run-f" }) }))).toBe("/admin/calendar?dperiod=this_week&drun=run-f&panels=planner%2Cdiscovery#run");
    // The planner's week and view stay on the Calendar (the planner is its panel).
    expect(await redirectOf(Calendar({ searchParams: Promise.resolve({ week: "2027-01-04", view: "month" }) }))).toBeNull();
    expect(await redirectOf(Calendar({ searchParams: Promise.resolve({ status: "all" }) }))).toBeNull();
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

  it("lists every open item by default and keeps the status filter in the URL; old ?phase= links still work (D-306)", async () => {
    const dated = (await cal.createItemWithMeta({ title: "A dated article about etcd backups" }, { source: "manual" }))!;
    await db.execute(sql`update seo_editorial_calendar set target_date = (now() + interval '3 days')::date where id = ${dated}`);
    await cal.createItemWithMeta({ title: "An undated idea about Helm charts" }, { source: "manual" });
    const Calendar = (await import("@/app/admin/(growth)/calendar/page")).default as unknown as Page;

    const landing = renderToStaticMarkup(await Calendar({ searchParams: Promise.resolve({}) }));
    expect(selectedOption(landing, "status")).toBe("active");
    expect(landing).not.toContain('aria-label="Editorial calendar views"');
    expect(landing).not.toContain('role="tab"');
    expect(landing).toContain("A dated article about etcd backups");
    expect(landing).toContain("An undated idea about Helm charts");

    const scheduled = renderToStaticMarkup(await Calendar({ searchParams: Promise.resolve({ status: "scheduled" }) }));
    expect(selectedOption(scheduled, "status")).toBe("scheduled");
    expect(scheduled).toContain("A dated article about etcd backups");
    expect(scheduled).not.toContain("An undated idea about Helm charts");
    // The summary is informational: the Status filter chooses the status.
    expect(scheduled).not.toMatch(/<a[^>]*data-count=/);

    // Links from before the workspace: ?phase=unscheduled lists the undated items, ?phase=scheduled the dated ones.
    const undated = renderToStaticMarkup(await Calendar({ searchParams: Promise.resolve({ phase: "unscheduled" }) }));
    expect(selectedOption(undated, "status")).toBe("validated");
    expect(undated).toContain("An undated idea about Helm charts");
    expect(renderToStaticMarkup(await Calendar({ searchParams: Promise.resolve({ phase: "scheduled" }) }))).not.toContain("An undated idea about Helm charts");

  });

  it("plans against a keyword: Keywords' query fills Add Topic, the item keeps it as its target keyword and links back (D-164)", async () => {
    const id = (await cal.createItemWithMeta({ title: "Kubernetes ingress controllers compared", primaryKeyword: "ingress controller comparison" }, { source: "manual" }))!;
    const [row] = rowsOf<{ brief: { primaryKeyword?: string; source?: string } }>(await db.execute(sql`select brief from seo_editorial_calendar where id = ${id}`));
    expect(row!.brief).toMatchObject({ primaryKeyword: "ingress controller comparison", source: "manual" });
    // A person can set or change it in the item's brief; it is as long as the planning crew's (120).
    expect(cal.briefPatch.parse({ primaryKeyword: "  helm chart testing " })).toEqual({ primaryKeyword: "helm chart testing" });
    expect(() => cal.createSchema.parse({ title: "A long enough title", primaryKeyword: "x".repeat(121) })).toThrow();
    await cal.createItemWithMeta({ title: "An idea without a keyword" }, { source: "manual" });

    const Calendar = (await import("@/app/admin/(growth)/calendar/page")).default as unknown as Page;
    // The item's details (opened by its address) show its target keyword with a link to Keywords.
    const html = renderToStaticMarkup(await Calendar({ searchParams: Promise.resolve({ status: "all", open: `c:${id}`, keyword: "argo rollouts canary" }) }));
    expect(html).toContain('href="/admin/keywords?q=ingress%20controller%20comparison"');
    expect(html.match(/Target keyword: /g)).toHaveLength(1); // only the open item
    // Plan in calendar (?keyword=) opens Add Topic with the query as the target keyword and a title from it.
    expect(html).toMatch(/<details id="add-item" open=""/);
    expect(html).toContain('value="argo rollouts canary"');
    expect(html).toContain('value="Argo rollouts canary"');
    const plain = renderToStaticMarkup(await Calendar({ searchParams: Promise.resolve({}) }));
    expect(plain).not.toContain('value="argo rollouts canary"');
    expect(plain).not.toMatch(/<details id="add-item" open=""/);
  });

  it("the planner says where the dates also live: the connected calendar, or how to connect one (D-186, D-306, D-315)", async () => {
    const Calendar = (await import("@/app/admin/(growth)/calendar/page")).default as unknown as Page;
    const none = renderToStaticMarkup(await Calendar({ searchParams: Promise.resolve({}) }));
    const planner = none.slice(none.indexOf('id="panel-planner"'), none.indexOf('id="list"'));
    expect(planner).toContain('href="/admin/settings/integrations?section=calendars"');
    expect(planner).toContain("No calendar is connected");
    expect(planner).not.toContain('id="add-item"'); // Add Topic is the page's, not the planner's

    await db.execute(sql`insert into calendar_connection (provider, label, account, calendar_id, calendar_name, credentials, active)
      values ('caldav', 'Work calendar', 'me@example.com', 'https://dav.example.com/cal/', 'Launch plan', '{}'::jsonb, true)`);
    const connected = renderToStaticMarkup(await Calendar({ searchParams: Promise.resolve({ view: "month" }) }));
    expect(connected).toContain("Dates live in <strong");
    expect(connected).toContain("Launch plan");
    expect(connected).not.toContain("No calendar is connected");
    // The old Plan page opens the Calendar with the planner, keeping the query (Phase 03, D-342).
    const Planner = (await import("@/app/admin/(growth)/calendar/planner/page")).default as unknown as Page;
    await expect(Planner({ searchParams: Promise.resolve({ week: "2027-01-04", view: "month" }) })).rejects.toMatchObject({ digest: "NEXT_REDIRECT;replace;/admin/calendar?week=2027-01-04&view=month#planner;307;" });
  });

  it("Editorial settings is one page of expandable sections with one search box: no area select, side list or tabs (D-310, Phase 03 D-342)", async () => {
    const Settings = (await import("@/app/admin/(growth)/calendar/settings/page")).default as unknown as Page;
    const Writing = (await import("@/app/admin/(growth)/calendar/settings/writing/page")).default as unknown as Page;
    const sectionsOf = (page: string) => [...page.matchAll(/<section id="editorial-settings-([^"]+)"[^>]*><button type="button" aria-expanded="(true|false)"/g)].map((m) => [m[1]!, m[2]!] as const);
    const html = renderToStaticMarkup(await Settings({ searchParams: Promise.resolve({}) }));
    expect(html).not.toContain('aria-label="Editorial calendar views"');
    expect(html).not.toContain('aria-label="Content settings"');
    expect(html).not.toContain('aria-label="Settings area"');
    expect(html).not.toContain('role="tablist"');
    expect(html.match(/<nav /g) ?? []).toHaveLength(1); // the breadcrumbs only
    expect(html).toMatch(/<h1[^>]*>Editorial Settings<\/h1>/);
    expect(html.match(/type="search"/g)).toHaveLength(1); // one search box for the page
    // Every section, in the brief's order, closed when the address names none; General holds the calendar and time zone.
    // (Without the SEO agent, a section holding only the agent's settings is left out.)
    const order = ["general", "content-types", "content-sources", "topic-discovery", "topic-validation", "ranking-scheduling", "content-writing", "research", "images", "quality", "publishing", "comments", "notifications"];
    const drawn = sectionsOf(html);
    expect(drawn.map(([id]) => id)).toEqual(order.filter((id) => drawn.some(([d]) => d === id)));
    for (const id of ["general", "content-types", "ranking-scheduling", "content-sources", "images", "content-writing", "publishing", "comments"]) expect(drawn.map(([d]) => d), id).toContain(id);
    expect(drawn.every(([, open]) => open === "false")).toBe(true);
    expect(html).toMatch(/id="editorial-time-zone"[\s\S]*id="editorial-connected-calendar"/);
    for (const label of ["Image &amp; video generation", "Generation limits", "AI image labels", "AI alt text"]) expect(html, label).toContain(label);
    // Agent-only sections are left out with one notice when the agent is not set up.
    expect(html.match(/which is not set up/g)).toHaveLength(1);
    // An old area address opens its section on the page; D-319's Writing page sends its query here.
    const media = renderToStaticMarkup(await Settings({ searchParams: Promise.resolve({ group: "media" }) }));
    expect(media).toMatch(/<section id="editorial-settings-images"[^>]*><button type="button" aria-expanded="true"/);
    expect(await Writing({ searchParams: Promise.resolve({ group: "media" }) }).then(() => null, (e: { digest?: string }) => e.digest)).toBe("NEXT_REDIRECT;replace;/admin/calendar/settings?group=media;307;");
    // ?section= opens its section and shows a saved form's message under that form, once.
    const content = renderToStaticMarkup(await Settings({ searchParams: Promise.resolve({ group: "content", section: "comments", ok: "Comments saved." }) }));
    const comments = content.match(/<section id="editorial-settings-comments"[\s\S]*?<\/section>/)![0];
    expect(comments).toMatch(/aria-expanded="true"/);
    expect(comments).toContain("Comments saved.");
    expect(content.split("Comments saved.")).toHaveLength(2);
    const defaults = renderToStaticMarkup(await Settings({ searchParams: Promise.resolve({ group: "content" }) }));
    expect(sectionsOf(defaults)).toContainEqual(["content-types", "true"]);
    for (const label of ["Content types &amp; defaults"]) expect(defaults.match(new RegExp(`<h[23][^>]*>${label}</h[23]>`, "g")) ?? [], label).toHaveLength(1);
    for (const label of ["Members-only articles", "Titles &amp; meta templates"]) expect(content.match(new RegExp(`<h[23][^>]*>${label}</h[23]>`, "g")) ?? [], label).toHaveLength(1);
    expect(content.match(/<h[23][^>]*>Comments &amp; moderation<\/h[23]>/g) ?? []).toHaveLength(1);
    // The only home of these settings (D-164): no link out to the Settings area.
    for (const page of [content, defaults]) {
      expect(page).not.toContain("/admin/settings/content");
      expect(page).not.toContain("Open in Settings");
    }
    for (const page of [html, media, content, defaults]) {
      const ids = [...page.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]!);
      expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
    }
  });

  it("Content sources, Topic categories and the writing and image profiles are record pages under Editorial settings (D-211, D-319, D-322)", async () => {
    const pages = [
      ["sources", "Content sources"],
      ["topics", "Topic categories"],
      ["profiles", "Writing profiles"],
    ] as const;
    for (const [dir, label] of pages) {
      const P = (await import(/* @vite-ignore */ `@/app/admin/(growth)/content/${dir}/page`)).default as unknown as (p: { searchParams: Promise<{ kind?: string }> }) => Promise<React.ReactElement>;
      const html = renderToStaticMarkup(await P({ searchParams: Promise.resolve({ kind: "writing" }) }));
      expect(html, dir).not.toContain('aria-label="Content settings"');
      expect(html, dir).toMatch(new RegExp(`<h1[^>]*>${label}</h1>`));
      // A sub-entry of Editorial settings (D-319): Editorial → Editorial Settings → the page in the breadcrumbs.
      const own = dir === "profiles" ? "/admin/content/profiles\\?kind=writing" : `/admin/content/${dir}`;
      expect(html, dir).toMatch(new RegExp(`href="/admin/calendar/settings">Editorial Settings</a>[\\s\\S]*href="${own}">${label}</a>`));
    }
    // Profiles: since D-322 the writing and the image profiles are two menu entries, each this page with `kind`; no tabs.
    const Profiles = (await import("@/app/admin/(growth)/content/profiles/page")).default as unknown as (p: { searchParams: Promise<{ kind?: string }> }) => Promise<React.ReactElement>;
    const writing = renderToStaticMarkup(await Profiles({ searchParams: Promise.resolve({ kind: "writing" }) }));
    const image = renderToStaticMarkup(await Profiles({ searchParams: Promise.resolve({ kind: "image" }) }));
    for (const profiles of [writing, image]) expect(profiles).not.toContain('role="tablist"');
    expect(writing).toMatch(/<h3[^>]*>Writing profiles<\/h3>/);
    expect(writing).not.toMatch(/<h3[^>]*>Image profiles<\/h3>/);
    expect(image).toMatch(/<h3[^>]*>Image profiles<\/h3>/);
    expect(writing.match(/Playground \(A\/B\)/g)).toHaveLength(1); // writing profiles only, as before
    expect(image).not.toContain("Playground (A/B)");
    await expect(Profiles({ searchParams: Promise.resolve({}) })).rejects.toThrow();
  });

  it("SEO pages that show one resource in different ways are views of one menu entry, picked in one select above the page; no tabs, no second sidebar (D-312, D-318)", async () => {
    /** The view select of a page: its label, its options (label → address) and the selected one. */
    const picker = (html: string) => {
      const m = html.match(/<nav aria-label="([^"]+)" class="mb-6 min-w-0">([\s\S]*?)<\/nav>/);
      if (!m) return null;
      const options = [...m[2]!.matchAll(/<option ([^>]*)>([^<]+)<\/option>/g)].map((o) => ({ attrs: o[1]!, label: o[2]!.replace(/&amp;/g, "&") }));
      return {
        label: m[1]!,
        options: options.map((o) => [o.label, o.attrs.match(/data-href="([^"]+)"/)![1]!.replace(/&amp;/g, "&")] as const),
        current: options.find((o) => o.attrs.includes("selected"))?.label,
      };
    };
    const noRows = (html: string, name: string) => {
      for (const label of ["Editorial calendar views", "Editorial calendar SEO", "Opportunity views", "Content tabs", "SEO"]) expect(html, name).not.toContain(`aria-label="${label}"`);
      expect(html, name).not.toContain('role="tablist"');
      expect(html, name).not.toContain("lg:grid-cols-[13rem_minmax(0,1fr)]"); // no side list beside the page
    };

    // Keywords: its seven views in the select; the open one heads the page; switching keeps the filters, drops page and sort.
    const Keywords = (await import("@/app/admin/(growth)/keywords/page")).default as unknown as Page;
    const kw = renderToStaticMarkup(await Keywords({ searchParams: Promise.resolve({ view: "striking", days: "90", q: "kubernetes", offset: "50", sort: "gap:asc" }) }));
    noRows(kw, "keywords");
    const kp = picker(kw)!;
    expect(kp.label).toBe("Keywords");
    expect(kp.options.map(([l]) => l)).toEqual(["All queries", "Striking distance", "Low CTR", "Rising", "New", "Lost / declining", "Cannibalization"]);
    expect(kp.current).toBe("Striking distance");
    expect(kw).toMatch(/<h2[^>]*>Striking distance<\/h2>/);
    expect(kw).toContain("Positions 4–20, sorted by click gap");
    expect(Object.fromEntries(kp.options)["All queries"]).toBe("/admin/keywords?days=90&q=kubernetes");
    for (const f of ["Period", "Contains", "Position", "Impr. ≥", "Intent", "Cluster", "Device", "Country", "Brand", ">Apply<", "Export CSV"]) expect(kw, f).toContain(f);
    expect(kw).toContain('name="view" value="striking"');

    // Content gaps is a sub-page of Content opportunities (D-318): its old address redirects there, the filters kept.
    await expect(Keywords({ searchParams: Promise.resolve({ view: "gaps", days: "90" }) })).rejects.toMatchObject({ digest: "NEXT_REDIRECT;replace;/admin/recommendations/gaps?days=90;307;" });

    // Recommendations: status and category as a filter bar of chips, Generate now kept.
    const Recs = (await import("@/app/admin/(growth)/recommendations/page")).default as unknown as Page;
    const recs = renderToStaticMarkup(await Recs({ searchParams: Promise.resolve({ status: "approved", category: "low_ctr" }) }));
    noRows(recs, "recommendations");
    expect(picker(recs)).toBeNull(); // Content gaps is its sub-entry in the menu (D-318)
    expect(recs).toContain("Generate now");
    const bar = recs.match(/<div role="group" aria-label="Filter recommendations"[\s\S]*?<\/ul><\/div><\/div>/)![0];
    expect([...bar.matchAll(/<ul aria-label="([^"]+)"/g)].map((m) => m[1])).toEqual(["Status", "Category"]);
    expect([...bar.matchAll(/<span class="min-w-0 truncate">([^<]+)<\/span>/g)].map((m) => m[1]).slice(0, 6)).toEqual(["Pending", "Approved", "Rejected", "All", "All", "Low CTR"]);
    expect(bar).toMatch(/href="\?status=approved&amp;category=low_ctr"[^>]*aria-current="true"|aria-current="true"[^>]*>[\s\S]*?Approved/);
    expect((bar.match(/aria-current="true"/g) ?? []).length).toBe(2); // one status, one category

    // Content audit: a sub-entry of Site audit (D-318), no select; articles or news as a filter, not tabs.
    const Audit = (await import("@/app/admin/(growth)/content-audit/page")).default as unknown as Page;
    const audit = renderToStaticMarkup(await Audit({ searchParams: Promise.resolve({ tab: "news" }) }));
    noRows(audit, "audit");
    expect(picker(audit)).toBeNull();
    expect(audit).toMatch(/aria-label="Filter the content audit"[\s\S]*?aria-current="true"[^>]*><span class="min-w-0 truncate">News</);

    // Content analytics, Rank tracking, Content gaps and Internal links and its parts are menu entries of their own (no select, D-318).
    const Analytics = (await import("@/app/admin/(growth)/content/analytics/page")).default as unknown as Page;
    expect(picker(renderToStaticMarkup(await Analytics({ searchParams: Promise.resolve({}) })))).toBeNull();
    for (const mod of ["keywords/tracked", "recommendations/gaps", "links", "links/broken", "links/keywords", "links/suggestions"] as const) {
      const P = (await import(/* @vite-ignore */ `@/app/admin/(growth)/${mod}/page`)).default as unknown as Page;
      const html = renderToStaticMarkup(await P({ searchParams: Promise.resolve({}) }));
      noRows(html, mod);
      expect(picker(html), mod).toBeNull();
    }
  });
});

describe("Discovery activity, a panel of the Calendar (D-304, D-314, Phase 03 D-342)", () => {
  it("shows each run's funnel, where its topics went, and the stages with no source yet; the old address opens it", async () => {
    await discovery.saveCandidates({ runId: "run-f", candidates: [{ title: "Kubernetes in-place pod resize in production", sources: [{ kind: "news", ref: "c1" }], signals: {} }] });
    await discovery.discoveryFinish({ runId: "run-f", status: "succeeded", topics: 1, created: 1, sources: { news: { status: "succeeded", found: 3 } }, funnel: { raw: 3, exactDuplicates: 1, alreadyCovered: 1, created: 1, stored: 2, drops: [{ title: "An old post", reason: "repeats a published article" }] } });
    const { DiscoverySection, loadDiscoverySection } = await import("@/components/editorial/workspace/DiscoverySection");
    const raw = { dperiod: "this_week", drun: "run-f", status: "all" };
    const html = renderToStaticMarkup(DiscoverySection({ data: await loadDiscoverySection(raw), raw, timeZone: "UTC" }));
    expect(html).toContain('<section id="discovery"');
    expect(html).toContain("Discovery funnel");
    expect(html).toContain("Exact duplicates");
    expect(html).toContain("Waiting for validation");
    expect(html).toContain("An old post");
    expect(html).toContain("Competitor intelligence");
    expect(html).toContain('href="/admin/calendar?dperiod=this_week&amp;status=all&amp;drun=run-f&amp;panels=planner%2Cdiscovery#run"');
    const badRaw = { dperiod: "999", drun: "<script>" };
    const bad = renderToStaticMarkup(DiscoverySection({ data: await loadDiscoverySection(badRaw), raw: badRaw, timeZone: "UTC" }));
    expect(bad).not.toContain("<script>");
    // The old Discovery page: an old address (days and run, ddays, Discovery activity's period) moves to the one
    // period's keys on the Calendar, with the Discovery panel open; the panel shows the period filter, Discovery
    // activity and the funnel, Latest 10 by default.
    const Discovery = (await import("@/app/admin/(growth)/calendar/discovery/page")).default as unknown as (p: { searchParams: Promise<Record<string, string>> }) => Promise<unknown>;
    const D = "panels=planner%2Cdiscovery";
    await expect(Discovery({ searchParams: Promise.resolve({ days: "30", run: "run-f" }) })).rejects.toMatchObject({ digest: `NEXT_REDIRECT;replace;/admin/calendar?dperiod=this_month&drun=run-f&${D}#run;307;` });
    await expect(Discovery({ searchParams: Promise.resolve({ ddays: "7" }) })).rejects.toMatchObject({ digest: `NEXT_REDIRECT;replace;/admin/calendar?dperiod=this_week&${D}#discovery-activity;307;` });
    await expect(Discovery({ searchParams: Promise.resolve({}) })).rejects.toMatchObject({ digest: `NEXT_REDIRECT;replace;/admin/calendar?${D}#discovery-activity;307;` });
    const Calendar = (await import("@/app/admin/(growth)/calendar/page")).default as unknown as (p: { searchParams: Promise<Record<string, string>> }) => Promise<React.ReactElement>;
    const page = renderToStaticMarkup(await Calendar({ searchParams: Promise.resolve({ panels: "discovery" }) }));
    expect(page).toMatch(/id="panel-discovery"[^>]*data-open="true"/);
    expect(page).toMatch(/id="panel-planner"[^>]*data-open="false"/);
    expect(page).toContain("Discovery funnel");
    expect(page).toContain("Discovery activity");
    expect(page).toMatch(/aria-current="page"[^>]*>Latest 10</);
    expect(page.match(/Custom range/g)).toHaveLength(1);
  });

  it("lists every candidate of a run with its decision and reason, grouped and paged on the server, titles as text (KAN-169)", async () => {
    const decisions = [
      ...Array.from({ length: 27 }, (_, i) => ({ candidateKey: `dataforseo:k${String(i).padStart(2, "0")}`, title: `keyword ${String(i).padStart(2, "0")}`, source: "dataforseo", decision: "no_demand" as const, rule: "search_volume", detail: { metric: "dfs_search_volume", value: 0 } })),
      { candidateKey: "x:a|<b>", title: "<img src=x onerror=alert(1)>", source: "x", decision: "unusable" as const, rule: "title_under_3_characters" },
    ];
    const ledger = { unaccounted: 0, decisions: { no_demand: 27, unusable: 1 }, accounting: { ok: true, problems: [] }, zeroResult: { dataforseo: "Found 27 candidates, all filtered: 27 no demand.", x: "Provider limit: x_rate_limited" } };
    await discovery.discoveryFinish({ runId: "run-z", status: "succeeded", topics: 0, sources: { dataforseo: { status: "empty", found: 0 }, x: { status: "failed", found: 0, error: "x_rate_limited" } }, funnel: { raw: 28, unusable: 1, noDemand: 27, drops: [] }, ledger, decisions });
    const { DiscoverySection, loadDiscoverySection } = await import("@/components/editorial/workspace/DiscoverySection");
    const raw = { dperiod: "this_week", drun: "run-z" };
    const html = renderToStaticMarkup(DiscoverySection({ data: await loadDiscoverySection(raw), raw, timeZone: "UTC" }));
    expect(html).toContain("Why no new topic");
    expect(html).toContain("DataForSEO: Found 27 candidates, all filtered: 27 no demand.");
    expect(html).toContain("X: Provider limit: x_rate_limited");
    expect(html).toContain("Every candidate (28)");
    expect(html).toContain("Page 1 of 2");
    expect(html).toContain('href="/admin/calendar?dperiod=this_week&amp;drun=run-z&amp;dpage=2&amp;panels=planner%2Cdiscovery#run"');
    const page2Raw = { ...raw, dpage: "2" };
    const p2 = renderToStaticMarkup(DiscoverySection({ data: await loadDiscoverySection(page2Raw), raw: page2Raw, timeZone: "UTC" }));
    expect(p2).toContain("keyword 26");
    expect(p2).not.toContain("keyword 00");
    expect(p2).toContain("&lt;img src=x onerror=alert(1)&gt;"); // a title is text, never HTML
    expect(p2).not.toContain("<img src=x");
    const onlyRaw = { ...raw, ddec: "unusable" };
    const only = await loadDiscoverySection(onlyRaw);
    expect(only.decisions?.list).toMatchObject({ total: 1, pages: 1 });
    expect((await loadDiscoverySection({ ...raw, ddec: "<script>" })).decisions?.decision).toBeNull();
  });
});

describe("Review queue and Promotion are panels of the Calendar; the quality report is part of a row (D-314, Phase 03 D-342)", () => {
  const redirectOf = async (load: () => Promise<{ default: unknown }>, sp: Record<string, string>) => {
    const Page = (await load()).default as (p: { searchParams: Promise<Record<string, string>> }) => Promise<unknown>;
    return Page({ searchParams: Promise.resolve(sp) }).then(
      () => null,
      (e: { digest?: string }) => e.digest,
    );
  };

  it("moves the old review queue and Promotion filters to the pages' own keys, and the quality report to its row", async () => {
    const review = () => import("@/app/admin/(growth)/review/page");
    const promotion = () => import("@/app/admin/(growth)/promotion/page");
    // The old pages open the Calendar with their panel open, keeping the query; old filters move to the panel's keys first.
    expect(await redirectOf(review, {})).toBe("NEXT_REDIRECT;replace;/admin/calendar?panels=planner%2Creview#review-queue;307;");
    expect(await redirectOf(review, { vshow: "news" })).toBe("NEXT_REDIRECT;replace;/admin/calendar?vshow=news&panels=planner%2Creview#review-queue;307;");
    expect(await redirectOf(review, { tab: "news", q: "k8s", sort: "date" })).toBe("NEXT_REDIRECT;replace;/admin/calendar?vshow=news&vq=k8s&vsort=date&panels=planner%2Creview#review-queue;307;");
    expect(await redirectOf(review, { tab: "<script>" })).toBe("NEXT_REDIRECT;replace;/admin/calendar?vshow=articles&panels=planner%2Creview#review-queue;307;");
    expect(await redirectOf(promotion, {})).toBe("NEXT_REDIRECT;replace;/admin/calendar?panels=planner%2Cpromotion#promotion;307;");
    expect(await redirectOf(promotion, { pshow: "ideas" })).toBe("NEXT_REDIRECT;replace;/admin/calendar?pshow=ideas&panels=planner%2Cpromotion#promotion;307;");
    expect(await redirectOf(promotion, { tab: "ideas", show: "dismissed" })).toBe("NEXT_REDIRECT;replace;/admin/calendar?pshow=ideas&pideas=dismissed&panels=planner%2Cpromotion#promotion;307;");
    expect(await redirectOf(promotion, { tab: "settings" })).toMatch(/^NEXT_REDIRECT;replace;\/admin\/calendar\/settings\?section=promotion/);
    const Quality = (await import("@/app/admin/(growth)/calendar/pipeline/[id]/page")).default as unknown as (p: { params: Promise<{ id: string }> }) => Promise<unknown>;
    const id = "4878b96b-c485-4654-93a3-76761d68c8aa";
    await expect(Quality({ params: Promise.resolve({ id }) })).rejects.toMatchObject({ digest: `NEXT_REDIRECT;replace;/admin/calendar?open=c:${id}#row-c-${id};307;` });
  });

  it("draws the Review queue and Promotion as whole sections with a Show filter and no tabs", async () => {
    const { ReviewSection, loadReview } = await import("@/components/editorial/workspace/ReviewSection");
    const { PromotionSection, loadPromotion } = await import("@/components/editorial/workspace/PromotionSection");
    const plain = renderToStaticMarkup(ReviewSection({ data: await loadReview({}), raw: {} }));
    expect(plain).toContain('<section id="review-queue"');
    expect(plain).toContain('action="/admin/calendar#review-queue"');
    const raw = { vshow: "unreviewed", status: "all" };
    const open = renderToStaticMarkup(ReviewSection({ data: await loadReview(raw), raw }));
    expect(open).toContain('<section id="review-queue"');
    expect(open).toMatch(/<select name="vshow"[^>]*>/);
    expect(open).toContain('<input type="hidden" name="status" value="all"/>');
    expect(open).not.toContain('role="tab"');
    const promo = renderToStaticMarkup(PromotionSection({ data: await loadPromotion({ pshow: "ideas" }), raw: { pshow: "ideas" } }));
    expect(promo).toContain('<section id="promotion"');
    // Promotion's views are chosen with its Show drop-down (Phase 03, D-342: no menu sub-items), never tabs.
    expect(promo).toContain('aria-label="Promotion view"');
    expect(promo).not.toContain('role="tab"');
    expect(renderToStaticMarkup(PromotionSection({ data: await loadPromotion({}), raw: {} }))).not.toContain("<details id=\"promotion\"");
  });
});
