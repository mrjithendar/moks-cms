import { parseResultsQuery, resultsView, WINDOWS, type OutcomeWindow } from "@/lib/editorial/feedback";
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
 * articles as CSV, every number of every window. Admins only (seoRoute).
 */
export const GET = seoRoute("editorial-results-export", { rate: { max: 20, windowSeconds: 600 } }, async (_req, ctx) => {
  const v = await resultsView(parseResultsQuery(ctx.query));
  const header = ["title", "path", "published_at", "collection", "category", "sources", "predicted", "method", "vs_prediction", "suggested_action", "generation_cost_usd", "refresh_cost_usd", "ai_cited_answers", "ai_answers", "ai_citations_lost", ...WINDOWS.flatMap((w) => WINDOW_FIELDS.map((f) => `${w.key}_${f}`))];
  const lines = [header.join(",")];
  for (const r of v.rows) {
    const sources = (r.sourceKinds.length ? r.sourceKinds : [r.source ?? ""]).join(" ");
    lines.push([r.title, r.path, r.publishedAt, r.collection, r.category, sources, r.predicted, r.method, v.flags[r.calendarId] ?? "", v.actions[r.calendarId]?.action ?? "", r.cost.generationUsd, r.cost.refreshUsd, v.aiCitations[r.calendarId]?.citedAnswers ?? 0, v.aiCitations[r.calendarId]?.answers ?? 0, v.aiCitations[r.calendarId]?.lost.length ?? 0, ...WINDOWS.flatMap((w) => windowCells(r[w.key]))].map(cell).join(","));
  }
  return new Response(`${lines.join("\n")}\n`, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="editorial-results-${v.query.period}-${v.today}.csv"`, "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex" },
  });
});
