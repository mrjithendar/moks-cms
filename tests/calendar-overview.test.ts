import { sql } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schema, setDbForTests, type Db } from "@/db";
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
    expect(html).toContain('href="/admin/calendar/pipeline#attention"');
    expect(html).toContain("1 item has been stuck for more than 24 hours.");
    expect(html).toContain("Stuck one");
    expect(html).toContain('href="?due=past"');
    expect(html).toContain("3 drafts are ready for your review.");
    expect(html).toContain('href="/admin/calendar/pipeline#review"');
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

describe("the top of Editorial → Calendar (D-212)", () => {
  it("shows the automation overview, what needs attention, this week and the quick actions above the unchanged calendar", async () => {
    const soon = (await cal.createItemWithMeta({ title: "A dated article about etcd backups" }, { source: "manual" }))!;
    await db.execute(sql`update seo_editorial_calendar set target_date = (now() + interval '2 days')::date where id = ${soon}`);
    const late = (await cal.createItemWithMeta({ title: "A late article about CSI drivers" }, { source: "manual" }))!;
    await db.execute(sql`update seo_editorial_calendar set target_date = (now() - interval '3 days')::date where id = ${late}`);
    const broken = (await cal.createItemWithMeta({ title: "An article whose cover failed" }, { source: "manual" }))!;
    await pipeline.moveTo(broken, "article_drafted", { actor: "test" });
    await pipeline.moveTo(broken, "image_generation_failed", { actor: "test", note: "refused" });

    const Calendar = (await import("@/app/admin/(growth)/calendar/page")).default as unknown as Page;
    const html = renderToStaticMarkup(await Calendar({ searchParams: Promise.resolve({}) }));
    const at = (s: string) => html.indexOf(s);

    // Overview: every number opens the list it counts; the 7-day window is the default.
    expect(html).toContain('id="overview-h"');
    expect(html).toContain('href="/admin/calendar/topics?status=all"');
    expect(html).toContain('href="/admin/calendar/topics?status=scheduled"');
    expect(html).toContain('href="/admin/calendar?phase=published"');
    expect(html).toMatch(/aria-current="true"[^>]*>last 7 days/);
    expect(html).toContain("Publishing policy: not chosen");

    // Needs attention: the old banners' facts, one row each.
    expect(html).toContain('data-attention="policy"');
    expect(html).toContain('data-attention="failed"');
    expect(html).toContain('data-attention="past"');
    expect(html).toContain("1 item is past its date and not scheduled");

    // This week: the next dated item (not the late one), and where the dates live.
    const week = html.slice(at('id="week-h"'), at('aria-label="Quick actions"'));
    expect(week).toContain("A dated article about etcd backups");
    expect(week).toContain(`#item-${soon}`);
    expect(week).not.toContain("A late article about CSI drivers");
    expect(week).toContain("1 overdue");
    expect(week).toContain("No calendar is connected");

    // Quick actions, then the calendar as before (filters, items, Add an item).
    expect(html).toContain("Run discovery");
    expect(html).toContain("Run scheduling");
    expect(html).toContain('href="#add-item-h"');
    expect(html).toContain('id="add-item-h"');
    expect(at('id="overview-h"')).toBeLessThan(at('id="attention-h"'));
    expect(at('id="attention-h"')).toBeLessThan(at('id="week-h"'));
    expect(at('id="week-h"')).toBeLessThan(at('aria-label="Filter the calendar"'));
    expect(html).toContain("A dated article about etcd backups");
  });

  it("keeps the chosen window across the filters", async () => {
    const Calendar = (await import("@/app/admin/(growth)/calendar/page")).default as unknown as Page;
    const html = renderToStaticMarkup(await Calendar({ searchParams: Promise.resolve({ days: "30" }) }));
    expect(html).toMatch(/aria-current="true"[^>]*>last 30 days/);
    expect(html).toContain('<input type="hidden" name="days" value="30"/>');
    expect(html).toContain('href="?phase=all&amp;draft=ready&amp;days=30"');
  });
});
