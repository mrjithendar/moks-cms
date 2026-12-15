import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { planDashboard } from "@/lib/editorial/plan-dashboard";

const row = (
  stage: string,
  scheduledDate: string | null,
  category: string | null = "devops",
  source = "manual",
) =>
  ({ stage, scheduledDate, category, source }) as Parameters<
    typeof planDashboard
  >[0][number];

describe("Calendar → Plan dashboard (D-330)", () => {
  const days = [
    "2026-12-14",
    "2026-12-15",
    "2026-12-16",
    "2026-12-17",
    "2026-12-18",
    "2026-12-19",
    "2026-12-20",
  ];
  const labels = {
    category: (k: string) => k.toUpperCase(),
    source: (k: string) => `src:${k}`,
  };

  it("counts only the dated items of the range, split into published, still to come and past their date", () => {
    const d = planDashboard(
      [
        row("published", "2026-12-14"),
        row("draft_failed", "2026-12-14", "ai"),
        row("approved", "2026-12-15", null, "ask"),
        row("drafting", "2026-12-18", "ai"),
        row("approved", "2026-12-30"), // outside the week
        row("planned", null), // no date
      ],
      days,
      "2026-12-15",
      labels,
    );
    expect(d).toMatchObject({
      total: 4,
      published: 1,
      upcoming: 2,
      overdue: 1,
    });
    expect(d.byStage.map((s) => [s.label, s.count])).toEqual([
      ["Approved", 1],
      ["Draft failed", 1],
      ["Drafting", 1],
      ["Published", 1],
    ]);
    expect(d.byCategory.map((s) => [s.label, s.count])).toEqual([
      ["AI", 2],
      ["DEVOPS", 1],
      ["None", 1],
    ]);
    expect(d.bySource.map((s) => [s.label, s.count])).toEqual([
      ["src:manual", 3],
      ["src:ask", 1],
    ]);
    expect(d.perDay[0]).toEqual({ date: "2026-12-14", published: 1, other: 1 });
    // Gaps are only from today on: the 14th is past, the 15th and 18th have items.
    expect(d.gaps).toEqual([
      "2026-12-16",
      "2026-12-17",
      "2026-12-19",
      "2026-12-20",
    ]);
  });

  it("is empty when nothing is dated in the range", () => {
    const d = planDashboard(
      [row("approved", "2027-01-05")],
      days,
      "2026-12-15",
      labels,
    );
    expect(d.total).toBe(0);
    expect(d.byStage).toEqual([]);
  });
});

describe("Calendar open items: one box, select-all before Title (D-330)", () => {
  const page = readFileSync("src/app/admin/(growth)/calendar/page.tsx", "utf8");
  it("puts the filters, the bulk actions and the table in one box", () => {
    const box = page.indexOf("data-list-box");
    expect(box).toBeGreaterThan(0);
    expect(box).toBeLessThan(page.indexOf('aria-label="Filter the list"'));
    expect(page.indexOf('aria-label="Filter the list"')).toBeLessThan(
      page.indexOf("<WorkspaceBulkBar"),
    );
    expect(page.indexOf("<WorkspaceBulkBar")).toBeLessThan(
      page.indexOf('id="calendar-list"'),
    );
    expect(page).not.toMatch(/overflow-x-auto rounded-xl border/);
  });
  it("has the select-all box in the header row's first cell, before Title", () => {
    const head = page.slice(page.indexOf("<thead"), page.indexOf("</thead>"));
    expect(head.indexOf("<WorkspaceSelectAll")).toBeGreaterThan(0);
    expect(head.indexOf("<WorkspaceSelectAll")).toBeLessThan(
      head.indexOf("Title"),
    );
    const bar = readFileSync(
      "src/components/editorial/workspace/WorkspaceBulkBar.tsx",
      "utf8",
    );
    expect(bar).not.toContain('"Select all"');
  });
});
