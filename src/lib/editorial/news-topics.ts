import { sql } from "drizzle-orm";
import { getDb, type Db } from "@/db";
import { rowsOf } from "@/db/rows";
import { log } from "../log";

/**
 * D-353 (Phase 05, the owner's choice "Same path"): a story a news job picks becomes a topic like any discovered one. It is
 * stored in seo_topic_candidates through discovery's own intake (saveCandidates: source items recorded once, the same
 * story merged into the topic it already is, a repeat of the calendar or of a recent article kept under Topics → Invalid),
 * then validated by validate_calendar_topic_flow and, when valid, ranked and capped by schedule_topic_flow with every
 * other valid topic. Nothing here puts it on the calendar or drafts it.
 */
export type NewsTopicInput = {
  jobId: string;
  jobName: string;
  runId: string;
  clusterIds: string[];
  mode: "single" | "digest";
  output: "news" | "article";
  author?: string | null;
  title: string;
  summary: string;
  category?: string | null;
  tags: string[];
  sources: { title: string; url: string; publisher: string }[];
  score: number;
};

export type NewsTopicOutcome = "validating" | "existing" | "invalid" | "skipped";

export type NewsTopicResult = {
  candidateId: string | null;
  existing: boolean;
  outcome: NewsTopicOutcome;
  status: string | null;
  validationStatus: string | null;
  calendarId: string | null;
  reason: string | null;
  validation: { runId: string | null; error?: string } | null;
};

type Kickoff = (flow: "validate_calendar_topic_flow", inputs: Record<string, unknown>) => Promise<{ run_id: string }>;

/** The discovery candidate a news job's story stands for (pure): one source per cluster (the cluster id is the item, as in discovery), plus each article. */
export function newsCandidate(b: NewsTopicInput, now: Date) {
  const at = now.toISOString();
  const first = b.sources[0];
  const publishers = new Set(b.sources.map((s) => s.publisher || hostOf(s.url)).filter(Boolean));
  return {
    title: b.title,
    summary: b.summary,
    keywords: b.tags.slice(0, 30),
    category: b.category ?? null,
    // A news story takes the earliest slot and the news collection; an "article" job writes an evergreen blog post.
    timeSensitive: b.output === "news",
    sources: [
      ...b.clusterIds.map((ref) => ({ kind: "news" as const, ref, title: b.title.slice(0, 300), ...(first ? { url: first.url, publisher: first.publisher || hostOf(first.url) } : {}), at })),
      ...b.sources.map((s) => ({ kind: "news" as const, title: (s.title || s.url).slice(0, 300), url: s.url, publisher: (s.publisher || hostOf(s.url)).slice(0, 200), at })),
    ].slice(0, 40),
    signals: {
      // The ranking's own news signal (topic_ranking.py reads news_source_count, as for discovery's news topics).
      news_source_count: publishers.size,
      news_item_count: b.sources.length,
      news_urls: b.sources.map((s) => s.url).slice(0, 8),
      news_topic_slugs: b.tags.slice(0, 10),
      newsJob: { jobId: b.jobId, jobName: b.jobName, runId: b.runId || null, clusterIds: b.clusterIds, mode: b.mode, output: b.output, author: b.author ?? null, score: b.score },
    },
  };
}

/**
 * Phase 06: the news job a topic came from (pure), from the topic's signals as newsCandidate stored them; null for any
 * other topic. A merged story keeps the job of the topic it joined.
 */
export function newsJobOf(signals: Record<string, unknown> | null | undefined): { jobId: string; jobName: string; output: "news" | "article"; author: string | null } | null {
  const j = (signals ?? {}).newsJob as Record<string, unknown> | undefined;
  if (!j || typeof j !== "object" || typeof j.jobId !== "string") return null;
  return { jobId: j.jobId, jobName: typeof j.jobName === "string" ? j.jobName : "", output: j.output === "article" ? "article" : "news", author: typeof j.author === "string" && j.author.trim() ? j.author.trim() : null };
}

/** The CMS user a news job's author slug stands for (an admin or an author), or null: the news desk's own rule. */
export async function newsAuthorUserId(db: Db, authorSlug: string | null): Promise<string | null> {
  if (!authorSlug) return null;
  const [u] = rowsOf<{ id: string }>(await db.execute(sql`select u.id from author_profile p join "user" u on u.id = p.user_id where p.slug = ${authorSlug} and u.role in ('admin', 'author') limit 1`));
  return u?.id ?? null;
}

const hostOf = (u: string) => {
  try {
    return new URL(u).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
};

/**
 * Store a news job's story as a topic and start validation. `legacyFingerprint` is the calendar fingerprint the earlier
 * path used (news:<job>:<clusters>): a story that path already put on the calendar is reported as that entry, so a
 * retried news run never adds it twice.
 */
export async function addNewsTopic(b: NewsTopicInput, legacyFingerprint: string, now = new Date(), deps: { kickoff?: Kickoff; db?: Db } = {}): Promise<NewsTopicResult> {
  const db = deps.db ?? (await getDb());
  const [legacy] = rowsOf<{ id: string }>(await db.execute(sql`select id from seo_editorial_calendar where fingerprint = ${legacyFingerprint} limit 1`));
  if (legacy) return { candidateId: null, existing: true, outcome: "existing", status: "scheduled", validationStatus: null, calendarId: legacy.id, reason: "Already on the calendar.", validation: null };

  const { saveCandidates } = await import("./discovery");
  const category = b.category ? (rowsOf<{ slug: string }>(await db.execute(sql`select slug from category where slug = ${b.category}`))[0]?.slug ?? null) : null;
  const runId = (b.runId || `news-job:${b.jobId}`).slice(0, 100);
  const saved = await saveCandidates({ runId, candidates: [newsCandidate({ ...b, category }, now)] });

  // The topic this story is now: the one it created, or the one a cluster or the title already became.
  const [row] = rowsOf<{ id: string; status: string; validation_status: string; calendar_id: string | null; validation_explanation: string | null }>(
    await db.execute(sql`
      select t.id, t.status, t.validation_status, t.calendar_id, t.validation_explanation from seo_topic_candidates t
      where t.id = any(${`{${[...saved.createdIds, ...saved.invalidIds].join(",")}}`}::uuid[])
        or t.id in (select candidate_id from seo_topic_source_items where source = 'news' and item_key = any(${`{${b.clusterIds.map((c) => `"${c.replace(/["\\]/g, "")}"`).join(",")}}`}::text[]) and candidate_id is not null)
      order by (t.id = any(${`{${saved.createdIds.join(",")}}`}::uuid[])) desc, t.updated_at desc limit 1`),
  );
  if (!row) {
    log.info("news topic not added: its stories were looked at before", { operation: "news_topic", outcome: "skipped", runId });
    return { candidateId: null, existing: true, outcome: "skipped", status: null, validationStatus: null, calendarId: null, reason: "These stories were looked at before and not kept.", validation: null };
  }
  const created = saved.createdIds.includes(row.id);
  if (saved.invalidIds.includes(row.id)) {
    log.info("news topic kept as invalid before validation", { operation: "news_topic", outcome: "invalid", candidateId: row.id });
    return { candidateId: row.id, existing: false, outcome: "invalid", status: row.status, validationStatus: row.validation_status, calendarId: null, reason: row.validation_explanation, validation: null };
  }
  const waiting = row.status === "new" && row.validation_status === "new";
  // Validation for every topic waiting, as after a discovery run (no candidate_ids): when it leaves valid topics,
  // schedule_topic_flow follows and ranks this one with the others under the per-run cap. A run already going returns
  // as it is; a topic it did not claim waits for the next run (the next news run starts one).
  const validation = waiting ? await startValidation(deps.kickoff) : null;
  log.info("news topic sent to validation", { operation: "news_topic", outcome: created ? "created" : "merged", candidateId: row.id, runId: validation?.runId ?? null });
  return {
    candidateId: row.id,
    existing: !created,
    outcome: created || waiting ? "validating" : "existing",
    status: row.status,
    validationStatus: row.validation_status,
    calendarId: row.calendar_id,
    reason: null,
    validation,
  };
}

async function startValidation(start?: Kickoff): Promise<{ runId: string | null; error?: string }> {
  try {
    start ??= async (flow, inputs) => (await import("../seo-agent/client")).kickoff(flow, inputs, { actor: "news_job_flow" });
    const r = await start("validate_calendar_topic_flow", { actor: "news_job_flow" });
    return { runId: r.run_id };
  } catch (err) {
    log.warn("news topic stored but validation did not start; the next validation run takes it", { operation: "news_topic", err });
    return { runId: null, error: (err instanceof Error ? err.message : String(err)).slice(0, 300) };
  }
}
