import { sql } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import type { SessionUser } from "@/lib/session";
import { DEFAULT_EDITORIAL_SETTINGS } from "@/lib/editorial/policy";
import type { StuckItem } from "@/lib/editorial/stuck-alerts";
import { freshDb } from "./db-helpers";
import { fakeR2 } from "./fake-r2";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "user-agent": "vitest" }), cookies: async () => ({ getAll: () => [] }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => {}, revalidateTag: () => {} }));
const r2 = fakeR2();
vi.mock("@/lib/storage", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/storage")>()), ...r2 }));
let currentUser: SessionUser | null = null;
vi.mock("@/lib/session", () => ({ getSessionUser: async () => currentUser, requireRole: async () => currentUser, requireUser: async () => currentUser }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }), usePathname: () => "/admin/calendar", redirect: () => {}, notFound: () => {} }));

const pipeline = await import("@/lib/editorial/pipeline");
const cal = await import("@/lib/seo-intel/calendar");
const { attentionRows, NeedsAttention } = await import("@/components/editorial/NeedsAttention");

type Page = (p: { searchParams: Promise<Record<string, string>> }) => Promise<React.ReactElement>;
let db: Db;
const env = { ...process.env };

beforeEach(async () => {
  db = await freshDb();
  process.env.SEO_ORCHESTRATOR = "legacy";
  currentUser = { id: "admin", name: "Admin", email: "admin@example.com", role: "admin", emailVerified: true, image: null, sessionCreatedAt: new Date() } as SessionUser;
  await db.insert(schema.user).values({ id: "admin", name: "Admin", email: "admin@example.com", role: "admin" });
});
afterEach(() => {
  setDbForTests(undefined);
  process.env = { ...env };
});

const base = {
  settings: { ...DEFAULT_EDITORIAL_SETTINGS, policy: "approval" as const },
  failed: 0,
  stuck: [] as StuckItem[],
  stuckAfterHours: null as number | null,
  pastDue: 0,
  pastDueHref: "?due=past",
  readyToReview: 0,
  policyHref: "/s/policy",
  stuckHref: "/s/stuck",
};

describe("Needs attention (D-212)", () => {
  it("draws nothing when nothing needs a person", () => {
    expect(attentionRows(base)).toEqual([]);
    expect(NeedsAttention(base)).toBeNull();
  });

  it("has one row per kind, each with its count and one action, in a fixed order", () => {
    const stuck = [{ id: "s1", title: "Stuck one", href: "/admin/calendar?phase=all#item-s1", step: "Research", hours: 30, kind: "stuck", reason: null }] as unknown as StuckItem[];
    const rows = attentionRows({ ...base, settings: { ...base.settings, policy: null, paused: true, pauseReason: "release freeze" }, failed: 2, stuck, stuckAfterHours: 24, pastDue: 1, readyToReview: 3 });
    expect(rows.map((r) => r.id)).toEqual(["paused", "policy", "failed", "stuck", "past", "review"]);
    const html = renderToStaticMarkup(NeedsAttention({ ...base, settings: { ...base.settings, paused: true, pauseReason: "release freeze" }, failed: 2, stuck, stuckAfterHours: 24, pastDue: 1, readyToReview: 3 })!);
    expect(html).toContain("release freeze");
    expect(html).toContain("Resume automatic publishing");
    expect(html).toContain("2 items are at a failed step.");
    expect(html).toContain('href="/admin/calendar?status=failed#list-h"');
    expect(html).toContain("Show failed items");
    expect(html).toContain("1 item has been stuck for more than 24 hours.");
    expect(html).toContain("Stuck one");
    expect(html).toContain('href="?due=past"');
    expect(html).toContain("3 drafts are ready for your review.");
    expect(html).toContain('href="/admin/calendar?status=awaiting_review#list-h"');
  });

  it("lists articles pushed from Git that have no date, since the Scheduled landing tab does not (D-219)", () => {
    const gitUndated = [
      { id: "g1", title: "Building the Self-Installing Lab", href: "?phase=unscheduled&source=git#item-g1" },
      { id: "g2", title: "Planning a Lab Sandbox", href: "?phase=unscheduled&source=git#item-g2" },
    ];
    const rows = attentionRows({ ...base, gitUndated, gitUndatedHref: "?phase=unscheduled&source=git", readyToReview: 1 });
    expect(rows.map((r) => r.id)).toEqual(["git", "review"]);
    const html = renderToStaticMarkup(NeedsAttention({ ...base, gitUndated, gitUndatedHref: "?phase=unscheduled&source=git" })!);
    expect(html).toContain("2 articles pushed from Git have no date yet");
    expect(html).toContain("Building the Self-Installing Lab");
    expect(html).toContain('href="?phase=unscheduled&amp;source=git#item-g1"');
    expect(html).toContain('href="?phase=unscheduled&amp;source=git"');
    expect(attentionRows({ ...base, gitUndated: [] })).toEqual([]);
  });

  it("leaves the stuck row out while the threshold is off", () => {
    const stuck = [{ id: "s1", title: "x", href: "#", step: "Research", hours: 30, kind: "stuck", reason: null }] as unknown as StuckItem[];
    expect(attentionRows({ ...base, stuck, stuckAfterHours: null })).toEqual([]);
  });
});

describe("the top of Editorial → Calendar (D-306)", () => {
  it("draws the header actions, the informational summary, Needs Attention, the planner panel and the list, in that order (Phase 03, D-342)", async () => {
    const soon = (await cal.createItemWithMeta({ title: "A dated article about etcd backups" }, { source: "manual" }))!;
    await db.execute(sql`update seo_editorial_calendar set target_date = (now() + interval '2 days')::date where id = ${soon}`);
    const late = (await cal.createItemWithMeta({ title: "A late article about CSI drivers" }, { source: "manual" }))!;
    // Ten days back is always in an earlier week than the dated item, whatever weekday the suite runs on.
    await db.execute(sql`update seo_editorial_calendar set target_date = (now() - interval '10 days')::date where id = ${late}`);
    const broken = (await cal.createItemWithMeta({ title: "An article whose cover failed" }, { source: "manual" }))!;
    await pipeline.moveTo(broken, "article_drafted", { actor: "test" });
    await pipeline.moveTo(broken, "image_generation_failed", { actor: "test", note: "refused" });

    const Calendar = (await import("@/app/admin/(growth)/calendar/page")).default as unknown as Page;
    // The planner opens on the dated item's week, so the test doesn't depend on the weekday it runs on.
    const week = rowsOf<{ d: string }>(await db.execute(sql`select target_date::text as d from seo_editorial_calendar where id = ${soon}`))[0]!.d;
    const html = renderToStaticMarkup(await Calendar({ searchParams: Promise.resolve({ week }) }));
    const at = (s: string) => html.indexOf(s);

    expect(html).toContain("Editorial Calendar");
    expect(html).toContain(">Add Topic<");
    expect(html).toContain("Run Automation");
    expect(html).toContain(">Editorial Settings<");

    // The summary: the seven counts, informational only (no links).
    const summary = html.slice(at("data-summary"), at('id="attention-h"'));
    for (const label of ["New", "Valid", "In Progress", "Awaiting Review", "Scheduled", "Published", "Failed"]) expect(summary).toContain(`<dt class="text-fg-muted">${label}</dt>`);
    expect(summary).toMatch(/data-count="failed"><dt[^>]*>Failed<\/dt><dd[^>]*>1<\/dd>/);
    expect(summary).not.toContain("<a ");

    // Needs attention: one row per kind, linking to the list's own filters.
    expect(html).toContain('data-attention="policy"');
    expect(html).toContain('data-attention="failed"');
    expect(html).toContain('data-attention="past"');
    expect(html).toContain("1 item is past its date and not scheduled");

    // The planner is a panel, open by default, with this week's dated item; the late one is in an earlier week.
    const planner = html.slice(at('id="panel-planner"'), at('id="list"'));
    expect(planner).toContain('data-open="true"');
    expect(planner).toContain("A dated article about etcd backups");
    expect(planner).not.toContain("A late article about CSI drivers");
    expect(planner).toContain(`open=c%3A${soon}`);
    expect(planner).toContain("No calendar is connected");

    // The list: the owner's nine columns, sortable, with type, category and source.
    const head = html.slice(at('id="calendar-list"'), at("</thead>"));
    const cols = [...head.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)].map((m) => m[1]!.replace(/<[^>]+>/g, "").replace(/[▲▼]/g, "").trim());
    expect(cols).toEqual(["Select all", "Title", "Type", "Category", "Source", "Validation", "Workflow stage", "Priority", "Scheduled date", "Actions"].map((c) => (c === "Select all" ? cols[0] : c)));
    expect(html).toContain("A dated article about etcd backups");
    expect(html).toMatch(/data-source="manual">Manual</);
    // The other panels start closed: no Discovery activity, review queue, results or promotion drawn.
    for (const p of ["review", "discovery", "results", "promotion"]) expect(html, p).toMatch(new RegExp(`id="panel-${p}"[^>]*data-open="false"`));
    expect(html).not.toContain('id="discovery-activity"');
    expect(at("data-summary")).toBeLessThan(at('id="attention-h"'));
    expect(at('id="attention-h"')).toBeLessThan(at('id="panel-planner"'));
    expect(at('id="panel-planner"')).toBeLessThan(at('aria-label="Filter the list"'));
    expect(at('aria-label="Filter the list"')).toBeLessThan(at('id="panel-review"'));
    expect(html).toContain('id="add-item"');
    // No tabs.
    expect(html).not.toContain('role="tablist"');
    expect(html).not.toContain('role="tab"');
  });

  it("opens a row's details from the address, with its workflow stages, and keeps the filters in every link", async () => {
    const broken = (await cal.createItemWithMeta({ title: "An article whose cover failed" }, { source: "manual" }))!;
    await pipeline.moveTo(broken, "article_drafted", { actor: "test" });
    await pipeline.moveTo(broken, "image_generation_failed", { actor: "test", note: "the image model refused" });
    const Calendar = (await import("@/app/admin/(growth)/calendar/page")).default as unknown as Page;
    const html = renderToStaticMarkup(await Calendar({ searchParams: Promise.resolve({ status: "failed", open: `c:${broken}` }) }));
    expect(html).toContain("Execution history (");
    expect(html).toContain("Article Writing");
    expect(html).toContain("the image model refused");
    // Closing keeps the filter.
    expect(html).toContain(`href="/admin/calendar?status=failed#row-c-${broken}"`);
  });
});
