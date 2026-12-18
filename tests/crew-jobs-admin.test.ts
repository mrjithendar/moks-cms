import { describe, expect, it } from "vitest";
import { MENU_GROUPS, MENU_PLACES } from "@/lib/admin-menu";
import { CONTENT_SWITCH, crewJobsTarget, newsroomTarget } from "@/lib/news/old-addresses";
import { newsSettingsSchema, qualitySchema } from "@/lib/news/schema";
import { groupValues, JOB_SETTING_GROUPS } from "@/lib/news/settings-fields";

/**
 * There is no Newsroom since 2026-11-21 and no jobs since 2026-11-23: AI & SEO has flows and crews only. A crew job is a
 * content flow (AI & SEO → Flows), its runs are flow runs, and the system jobs are Flows → Schedules. Old addresses
 * redirect, and every value of the news settings page has a home on the page that owns its subject.
 */
describe("old Newsroom addresses", () => {
  const UUID = "0b6e6a0e-6f3c-4c55-9f0e-3c1d2a9f8b11";
  it("send each page to where it lives now, keeping the run filters", () => {
    expect(newsroomTarget([])).toBe("/admin/crewai/flows");
    expect(newsroomTarget(["jobs", "new"])).toBe("/admin/crewai/flows/content/new");
    expect(newsroomTarget(["jobs", UUID])).toBe(`/admin/crewai/flows/content/${UUID}`);
    expect(newsroomTarget(["runs"], new URLSearchParams({ job: UUID, status: "failed" }))).toBe(`/admin/crewai/runs?content=${UUID}&status=failed`);
    expect(newsroomTarget(["runs", UUID])).toBe(`/admin/crewai/runs/${UUID}`);
    for (const p of ["sources", "topics", "profiles"]) expect(newsroomTarget([p])).toBe(`/admin/content/${p}`);
    expect(newsroomTarget(["analytics"])).toBe("/admin/content/analytics");
    expect(newsroomTarget(["settings"])).toBe(CONTENT_SWITCH);
    expect(CONTENT_SWITCH).toBe("/admin/crewai/flows#content-switch");
  });

  it("never builds an address from an odd segment", () => {
    expect(newsroomTarget(["jobs", "../../evil"])).toBe("/admin/crewai/flows");
    expect(newsroomTarget(["runs", "x?y=1"])).toBe("/admin/crewai/runs?flow=news_job_flow");
    expect(newsroomTarget(["somewhere"])).toBe("/admin/crewai/flows");
  });
});

describe("old crew jobs addresses", () => {
  const UUID = "0b6e6a0e-6f3c-4c55-9f0e-3c1d2a9f8b11";
  const q = (o: Record<string, string>) => new URLSearchParams(o);
  it("the Jobs list goes to Flows; its system jobs to Schedules", () => {
    expect(crewJobsTarget([])).toBe("/admin/crewai/flows");
    expect(crewJobsTarget([], q({ kind: "content" }))).toBe("/admin/crewai/flows?kind=content");
    expect(crewJobsTarget([], q({ kind: "system" }))).toBe("/admin/crewai/schedules");
    expect(crewJobsTarget([], q({ kind: "system", flow: "report_flow" }))).toBe("/admin/crewai/schedules?flow=report_flow");
    expect(crewJobsTarget([], q({ kind: "system", flow: "x&y=1" }))).toBe("/admin/crewai/schedules");
  });

  it("a job is a content flow; its runs are flow runs with the same id", () => {
    expect(crewJobsTarget(["new"])).toBe("/admin/crewai/flows/content/new");
    expect(crewJobsTarget([UUID])).toBe(`/admin/crewai/flows/content/${UUID}`);
    expect(crewJobsTarget(["runs"])).toBe("/admin/crewai/runs?flow=news_job_flow");
    expect(crewJobsTarget(["runs"], q({ job: UUID }))).toBe(`/admin/crewai/runs?content=${UUID}`);
    expect(crewJobsTarget(["runs"], q({ job: UUID, status: "paused_budget" }))).toBe(`/admin/crewai/runs?content=${UUID}&status=paused_budget`);
    expect(crewJobsTarget(["runs", UUID])).toBe(`/admin/crewai/runs/${UUID}`);
  });

  it("never builds an address from an odd segment", () => {
    expect(crewJobsTarget(["../../evil"])).toBe("/admin/crewai/flows");
    expect(crewJobsTarget(["runs", "x?y=1"])).toBe("/admin/crewai/runs");
    expect(crewJobsTarget(["runs"], q({ job: "not-a-uuid", status: "a b" }))).toBe("/admin/crewai/runs?flow=news_job_flow");
  });
});

describe("the menu", () => {
  it("has no Newsroom group and no jobs; flows, runs and crews sit under AI & automation", () => {
    expect(MENU_GROUPS.map((g) => g.id)).not.toContain("newsroom");
    const place = new Map(MENU_PLACES);
    for (const href of ["/admin/crewai/flows", "/admin/crewai/runs", "/admin/crewai/crews"]) expect(place.get(href)?.group, href).toBe("ai");
    // The Library's record pages (D-211) are Editorial settings' sub-entries (D-319, again since D-446); the profiles'
    // kinds are chosen on their page.
    for (const [href, title] of [["/admin/content/sources", "Content sources"], ["/admin/content/topics", "Topic categories"], ["/admin/content/profiles", "Writing & image profiles"]]) expect(place.get(href!), href).toEqual({ group: "editorial", title, parent: "/admin/calendar/settings" });
    for (const href of ["/admin/content/profiles?kind=writing", "/admin/content/profiles?kind=image"]) expect(place.get(href), href).toBeUndefined();
    // Content analytics is in SEO intelligence (D-305), a sub-entry of Reports (D-318).
    expect(place.get("/admin/content/analytics")).toMatchObject({ group: "seo", parent: "/admin/reports" });
    expect(MENU_PLACES.some(([href]) => href.startsWith("/admin/news") || href.startsWith("/admin/crewai/jobs"))).toBe(false);
    expect(MENU_PLACES.some(([, p]) => /\bjobs?\b/i.test(p.title ?? ""))).toBe(false);
  });

  it("lists Schedules as part of Flows: a sub-item under it (D-317)", () => {
    expect(MENU_PLACES.find(([href]) => href === "/admin/crewai/schedules")?.[1]).toEqual({ group: "ai", title: "Schedules", parent: "/admin/crewai/flows" });
  });

  it("has five groups and no parts (D-305)", () => {
    expect(MENU_GROUPS.map((g) => g.label)).toEqual(["Overview", "Editorial", "SEO intelligence", "AI & automation", "Administration"]);
  });
});

describe("crew job settings (setting row news)", () => {
  // What the news settings page edited before it was removed; `enabled` is the switch on the Jobs page.
  const EDITED = ["image_daily_usd", "image_monthly_usd", "max_drafts_per_day", "draft_concurrency", "image_provider", "writer_model", "fast_model", "vision_model", "classifier_threshold", "ranker_min_feedback", "paywalled_hosts", "primary_source_hosts", "log_retention_days", "item_retention_days", "max_items_per_source"];
  const fields = Object.values(JOB_SETTING_GROUPS).flatMap((g) => g.fields);

  it("every value the old page edited has exactly one home; the retired quality gates have none (D-367)", () => {
    expect(fields.map((f) => f.key).sort()).toEqual([...EDITED].sort());
    expect(Object.keys(JOB_SETTING_GROUPS)).not.toContain("quality");
  });

  it("names only fields the row has", () => {
    const row = Object.keys(newsSettingsSchema.shape);
    for (const f of fields) expect(row, f.key).toContain(f.key);
  });

  it("a group saves only its own part of the row", () => {
    const row = newsSettingsSchema.parse({});
    expect(Object.keys(groupValues(JOB_SETTING_GROUPS.limits, row)).sort()).toEqual(["draft_concurrency", "image_daily_usd", "image_monthly_usd", "max_drafts_per_day"]);
    expect(newsSettingsSchema.safeParse({ ...row, ...groupValues(JOB_SETTING_GROUPS.fetching, row) }).success).toBe(true);
  });

  it("a row saved with quality gates still parses and keeps them (D-367)", () => {
    const stored = { quality: { ...qualitySchema.parse({}), title_max: 70 } };
    expect(newsSettingsSchema.parse(stored).quality.title_max).toBe(70);
  });
});
