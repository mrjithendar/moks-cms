import { STAGE_LABEL, type WorkspaceRow } from "@/lib/editorial/workspace";

type Row = Pick<
  WorkspaceRow,
  "stage" | "scheduledDate" | "category" | "source"
>;
export type Count = { key: string; label: string; count: number };

export type PlanDashboard = {
  /** Dated items in the range (days of the shown week or month, not the padding days of a month view). */
  total: number;
  published: number;
  /** Not published yet and dated today or later. */
  upcoming: number;
  /** Not published and dated before today (still open, or failed). */
  overdue: number;
  byStage: Count[];
  byCategory: Count[];
  bySource: Count[];
  /** Days from today to the end of the range with nothing dated. */
  gaps: string[];
  /** Per day of the range: how many are published and how many are not (yet). */
  perDay: { date: string; published: number; other: number }[];
};

const tally = (
  rows: Row[],
  key: (r: Row) => string | null,
  label: (k: string) => string,
): Count[] => {
  const m = new Map<string, number>();
  for (const r of rows) {
    const k = key(r) ?? "";
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return [...m.entries()]
    .map(([k, count]) => ({ key: k, label: k ? label(k) : "None", count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
};

/**
 * Calendar → Plan's dashboard (D-330): what the shown week or month holds, from the same dated items the plan draws.
 * Every figure is a count of real items; nothing is estimated.
 */
export function planDashboard(
  rows: Row[],
  days: string[],
  today: string,
  labels: { category: (k: string) => string; source: (k: string) => string },
): PlanDashboard {
  const inRange = new Set(days);
  const dated = rows.filter(
    (r) => r.scheduledDate && inRange.has(r.scheduledDate),
  );
  const isPublished = (r: Row) => r.stage === "published";
  const published = dated.filter(isPublished).length;
  const upcoming = dated.filter(
    (r) => !isPublished(r) && r.scheduledDate! >= today,
  ).length;
  const perDay = days.map((date) => {
    const mine = dated.filter((r) => r.scheduledDate === date);
    const p = mine.filter(isPublished).length;
    return { date, published: p, other: mine.length - p };
  });
  return {
    total: dated.length,
    published,
    upcoming,
    overdue: dated.length - published - upcoming,
    byStage: tally(
      dated,
      (r) => r.stage,
      (k) => STAGE_LABEL[k as keyof typeof STAGE_LABEL]?.label ?? k,
    ),
    byCategory: tally(dated, (r) => r.category, labels.category),
    bySource: tally(dated, (r) => r.source, labels.source),
    gaps: perDay
      .filter((d) => d.date >= today && d.published + d.other === 0)
      .map((d) => d.date),
    perDay,
  };
}
