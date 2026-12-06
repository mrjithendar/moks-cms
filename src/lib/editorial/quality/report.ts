import { getDb } from "@/db";
import { CHECK_BY_ID, CHECKS } from "./checks";
import { loadCalendar, loadPost } from "./facts";
import { qualityGate } from "./gate";
import { QualityError, currentHash } from "./service";
import { getQualitySettings } from "./settings";
import { recentRuns, runAudits, runChecks } from "./store";
import { CHECK_CATEGORIES, type QualityGate, type QualityRun, type StoredCheck, type VisualAuditRow } from "./types";

/** The quality report of one calendar item (Editorial calendar → Pipeline → the item): what the reviewer reads. */

export type QualityReport = {
  item: { id: string; title: string; pipelineState: string; status: string; postId: string | null; postTitle: string | null; postPath: string | null; postStatus: string | null };
  enabled: boolean;
  gate: QualityGate;
  run: (QualityRun & { current: boolean }) | null;
  /** Every check of the latest run by category, in the catalogue's order. A check not reported yet is listed as pending. */
  categories: { category: StoredCheck["category"]; checks: (StoredCheck | { checkId: string; label: string; category: StoredCheck["category"]; mandatory: boolean; source: StoredCheck["source"]; status: "pending" })[] }[];
  audits: VisualAuditRow[];
  history: { id: string; startedAt: string; finishedAt: string | null; trigger: QualityRun["trigger"]; status: QualityRun["status"]; readiness: QualityRun["readiness"]; summary: QualityRun["summary"]; approvedBy: string | null; approvedAt: string | null; current: boolean }[];
};

export async function getQualityReport(calendarId: string): Promise<QualityReport> {
  const db = await getDb();
  const item = await loadCalendar(db, { calendarId });
  if (!item) throw new QualityError("Calendar item not found.", 404);
  const post = item.post_id ? await loadPost(db, item.post_id) : null;
  const [settings, gate, runs, hash] = await Promise.all([getQualitySettings(db), qualityGate({ calendarId, postId: item.post_id }, db), recentRuns(db, { calendarId }, 10), item.post_id ? currentHash(db, item.post_id) : Promise.resolve(null)]);
  const latest = runs[0] ?? null;
  const [checks, audits] = latest ? await Promise.all([runChecks(db, latest.id), runAudits(db, latest.id)]) : [[], []];
  const by = new Map(checks.map((c) => [c.checkId, c]));
  const categories = CHECK_CATEGORIES.map((category) => ({
    category,
    checks: CHECKS.filter((d) => d.category === category).map((d) => by.get(d.id) ?? { checkId: d.id, label: d.label, category: d.category, mandatory: d.mandatory, source: d.source, status: "pending" as const }),
  }));
  // A check id the catalogue no longer has (an older version) still shows, at the end of its category.
  for (const c of checks) if (!CHECK_BY_ID.has(c.checkId)) categories.find((x) => x.category === c.category)?.checks.push(c);
  return {
    item: { id: item.id, title: item.title, pipelineState: item.pipeline_state, status: item.status, postId: item.post_id, postTitle: post?.title ?? null, postPath: post?.path ?? null, postStatus: post?.status ?? null },
    enabled: settings.enabled,
    gate,
    run: latest ? { ...latest, current: !!hash && hash === latest.contentHash } : null,
    categories: latest ? categories : [],
    audits,
    history: runs.map((r) => ({ id: r.id, startedAt: r.startedAt, finishedAt: r.finishedAt, trigger: r.trigger, status: r.status, readiness: r.readiness, summary: r.summary, approvedBy: r.approvedBy, approvedAt: r.approvedAt, current: !!hash && hash === r.contentHash })),
  };
}
