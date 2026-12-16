import { parseResultsQuery, resultsView, WINDOWS, type OutcomeWindow } from "@/lib/editorial/feedback";
import { cohortCsvCells, COHORT_CSV_HEADER, ROI_CSV_HEADER, roiCsvCells } from "@/lib/editorial/roi";
import { seoRoute } from "@/lib/seo-intel/http";

export const dynamic = "force-dynamic";

/** Spreadsheet-safe cell: formulas (= + - @) are prefixed with ' (CSV injection), as in the keywords export. */
const cell = (v: unknown) => {
  const s = v === null || v === undefined ? "" : typeof v === "number" ? (Number.isFinite(v) ? String(Number(v.toFixed(6))) : "") : String(v);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

const WINDOW_FIELDS = ["start", "end", "clicks", "impressions", "ctr", "position", "sessions", "engaged_sessions", "key_events", "ranking_keywords"] as const;
const windowCells = (w: OutcomeWindow | null) => (w ? [w.start, w.end, w.clicks, w.impressions, w.ctr, w.position, w.sessions, w.engagedSessions, w.keyEvents, w.rankingKeywords ?? null] : WINDOW_FIELDS.map(() => null));

/**
 * GET /api/admin/editorial/results/export?…the Results page's filters and sort… (D-216, KAN-64): the filtered calendar
 * articles as CSV, every number of every window, then each article's ROI (KAN-173, D-399: total AI cost, 28/90-day
 * clicks, cost per organic click with a note when there is none, GA4 key events, decay). With `kind=cohorts`, one row
 * per cohort (all, each source, category and month published) instead. Admins only (seoRoute).
 */
export const GET = seoRoute("editorial-results-export", { rate: { max: 20, windowSeconds: 600 } }, async (_req, ctx) => {
  const v = await resultsView(parseResultsQuery(ctx.query));
  const headers = (name: string) => ({ "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}-${v.query.period}-${v.today}.csv"`, "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" });
  if (ctx.query.get("kind") === "cohorts") {
    const out = [COHORT_CSV_HEADER.join(",")];
    out.push(cohortCsvCells("all", v.roi.totals).map(cell).join(","));
    for (const [k, list] of [["source", v.roi.bySource], ["category", v.roi.byCategory], ["month", v.roi.byMonth]] as const) for (const c of list) out.push(cohortCsvCells(k, c).map(cell).join(","));
    return new Response(`${out.join("\n")}\n`, { headers: headers("editorial-roi-cohorts") });
  }
  const header = ["title", "path", "published_at", "collection", "category", "sources", "predicted", "method", "vs_prediction", "suggested_action", "generation_cost_usd", "refresh_cost_usd", "ai_cited_answers", "ai_answers", "ai_citations_lost", ...WINDOWS.flatMap((w) => WINDOW_FIELDS.map((f) => `${w.key}_${f}`)), ...ROI_CSV_HEADER];
  const lines = [header.join(",")];
  for (const r of v.rows) {
    const sources = (r.sourceKinds.length ? r.sourceKinds : [r.source ?? ""]).join(" ");
    lines.push([r.title, r.path, r.publishedAt, r.collection, r.category, sources, r.predicted, r.method, v.flags[r.calendarId] ?? "", v.actions[r.calendarId]?.action ?? "", r.cost.generationUsd, r.cost.refreshUsd, v.aiCitations[r.calendarId]?.citedAnswers ?? 0, v.aiCitations[r.calendarId]?.answers ?? 0, v.aiCitations[r.calendarId]?.lost.length ?? 0, ...WINDOWS.flatMap((w) => windowCells(r[w.key])), ...(v.roi.byArticle[r.calendarId] ? roiCsvCells(v.roi.byArticle[r.calendarId]!) : ROI_CSV_HEADER.map(() => null))].map(cell).join(","));
  }
  return new Response(`${lines.join("\n")}\n`, { headers: headers("editorial-results") });
});
