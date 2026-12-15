import { sql } from "drizzle-orm";
import { TopicRankingCard, type RankedRow } from "@/components/editorial/TopicRankingCard";
import { getDb } from "@/db";
import { rowsOf } from "@/db/rows";
import { getCategories } from "@/lib/categories";
import { activeTopicModel, getRankingSettings } from "@/lib/editorial/ranking";

/** Editorial → Editorial Settings → Discovery → Ranking and Scheduling → Topic ranking (D-151, D-178): the fixed weights, the owner's rules, and the valid topics as ranked. */
export default async function TopicRankingSection() {
  const db = await getDb();
  const [settings, categories, model, rows] = await Promise.all([
    getRankingSettings(),
    getCategories(),
    activeTopicModel(db).catch(() => null),
    db
      .execute(sql`
        select id, case when jsonb_typeof(signals -> 'manual') = 'object' or jsonb_typeof(signals -> 'edited') = 'object' then title else coalesce(improved_title, title) end as title, status, validation_status, score, model_version, explanation, time_sensitive, sources, calendar_id, last_seen_at
        from seo_topic_candidates where (status = 'new' and validation_status = 'valid') or status = 'scheduled'
        order by (status = 'new') desc, score desc nulls last, last_seen_at desc limit 40`)
      .then((r) => rowsOf<{ id: string; title: string; status: string; validation_status: string; score: number | null; model_version: string | null; explanation: string | null; time_sensitive: boolean; sources: unknown; calendar_id: string | null; last_seen_at: string }>(r))
      .catch(() => []),
  ]);
  const ranked: RankedRow[] = rows.map((r) => ({
    id: r.id,
    title: r.title,
    status: r.status,
    validationStatus: r.validation_status,
    score: r.score === null ? null : Number(r.score),
    method: r.model_version,
    explanation: r.explanation,
    timeSensitive: r.time_sensitive,
    sourceKinds: [...new Set((Array.isArray(r.sources) ? (r.sources as { kind?: string }[]) : []).map((s) => String(s.kind ?? "")))].filter(Boolean),
    calendarId: r.calendar_id,
  }));
  return <TopicRankingCard initial={settings} categories={categories.map((c) => ({ slug: c.slug, label: c.label }))} model={model ? { version: model.version, metrics: model.metrics, nSamples: model.nSamples } : null} ranked={ranked} />;
}
