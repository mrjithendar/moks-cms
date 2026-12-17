import { sql } from "drizzle-orm";
import Link from "@/components/admin/AdminLink";
import type { ReactNode } from "react";
import { getDb } from "@/db";
import { rowsOf } from "@/db/rows";
import { PILL_TONES } from "@/components/admin/ui";
import { TopicItem } from "@/components/editorial/TopicItem";
import { CalendarActions, type LinkablePostOption } from "@/components/seo/CalendarActions";
import { CalendarItemFields, type CalendarBrief } from "@/components/seo/CalendarItemFields";
import { fmtInt } from "@/components/seo/ui";
import { getCategories } from "@/lib/categories";
import { getItem, listLinkablePosts, type CalendarItem } from "@/lib/seo-intel/calendar";
import { findSimilarTitles } from "@/lib/seo-intel/editorial";
import { getSessionUser } from "@/lib/session";
import { FAILED_STATES, STATE_LABELS, type PipelineState } from "@/lib/editorial/pipeline";
import { FIELD_LABELS, LIFECYCLE_FIELDS, LIFECYCLE_LABELS } from "@/lib/editorial/lifecycle";
import { pipelineRows, type PipelineRow } from "@/lib/editorial/overview";
import { PublicationPanel } from "@/components/editorial/PublicationPanel";
import { QualityPanel } from "@/components/editorial/QualityPanel";
import { ResearchEvidence } from "@/components/editorial/ResearchEvidence";
import { getLatestResearch } from "@/lib/editorial/research-briefs";
import { hasResearchCheckpoint } from "@/lib/editorial/checkpoints";
import { claimPage, researchOverview, type ClaimPage, type ResearchOverview } from "@/lib/editorial/research-evidence";
import { getQualityReport, type QualityReport } from "@/lib/editorial/quality/report";
import { QualityError } from "@/lib/editorial/quality/service";
import { ApiButton } from "@/components/seo/ApiButton";
import { buttonClass } from "@/components/ui/form";
import { readTopics, type TopicRow } from "@/lib/editorial/topic-lifecycle";
import { reverifyForPost, type ReverifyStatus } from "@/lib/editorial/reverify";
import { ReverifyPanel } from "@/app/admin/posts/[id]/ReverifyPanel";
import { MaintenancePanel } from "@/app/admin/posts/[id]/MaintenancePanel";
import { maintenanceForPost, type MaintenanceView } from "@/lib/editorial/maintenance";
import { outcomeForItem, windowStatus, WINDOWS, type ItemOutcome } from "@/lib/editorial/feedback";
import { itemCost, type ItemCost } from "@/lib/editorial/costs";
import { ItemCostDetails, money } from "./CostParts";
import { canSeeTraces } from "@/lib/editorial/lineage";
import { timelineOf, type TimelinePage } from "@/lib/editorial/timeline";
import { TimelineSection } from "./TimelineSection";
import { DecisionPart, decisionTitle } from "./DecisionPart";
import { loadDecision, type StoredDecision } from "@/lib/editorial/decision-store";
import { actionHref, actionPlace } from "@/lib/editorial/outcome-actions";
import { rowDetailRecords, summarizeStages, type StageSummary, type WorkspaceRow } from "@/lib/editorial/workspace";

/**
 * Calendar → a row's details (D-306), loaded only for the row a person opened (`?open=`). Since Phase 03 (D-342) the
 * parts follow the owner's order and names, each shown only when it has something to show: Discovery evidence,
 * validation and ranking (the topic), Research, Brief and SEO, Drafts and images (the pipeline), Content maintenance (D-356), Lab verification,
 * Quality checks and approval, Publishing and performance, and Execution history (the recorded flow runs and pipeline
 * states), then AI cost (D-394) and Timeline (KAN-180, D-392: every run with its cost, lifecycle change, pipeline state and
 * admin action in time order, paged). Every action is the one the item already had (CalendarActions, the topic's own buttons), so approval,
 * quality and concurrency checks stay where they were.
 */

const fmt = (iso: string | null, tz: string) =>
  iso ? new Date(iso).toLocaleString("en-GB", { timeZone: tz, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "";

const duration = (ms: number | null) => {
  if (ms === null) return "";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 120) return `${m} min`;
  return `${Math.round(m / 60)} h`;
};

const STAGE_TONE: Record<StageSummary["status"], keyof typeof PILL_TONES> = {
  running: "info",
  queued: "neutral",
  succeeded: "success",
  done: "success",
  failed: "danger",
  cancelled: "neutral",
};
const STAGE_STATUS: Record<StageSummary["status"], string> = {
  running: "Running",
  queued: "Queued",
  succeeded: "Succeeded",
  done: "Done",
  failed: "Failed",
  cancelled: "Cancelled",
};

function Part({ title, children, open = false }: { title: string; children: ReactNode; open?: boolean }) {
  return (
    <details open={open} className="group rounded-lg border border-line bg-surface">
      <summary className="cursor-pointer list-none px-3 py-2 text-sm font-semibold text-fg marker:hidden">
        <span className="mr-1 inline-block transition-transform group-open:rotate-90" aria-hidden>
          ›
        </span>
        {title}
      </summary>
      <div className="border-t border-line px-3 py-3 text-sm text-fg-muted">{children}</div>
    </details>
  );
}

function Stages({ stages, tz }: { stages: StageSummary[]; tz: string }) {
  if (!stages.length) return <p>No workflow has run for this item yet.</p>;
  return (
    <ol className="space-y-2">
      {stages.map((s) => {
        const run = s.runs[0];
        const failure = s.status === "failed" ? (run?.error ?? s.events.find((e) => /_failed$/.test(e.state))?.note ?? null) : null;
        return (
          <li key={s.id} className="rounded-md border border-line px-3 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-fg">{s.label}</span>
              <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset ${PILL_TONES[STAGE_TONE[s.status]]}`}>{STAGE_STATUS[s.status]}</span>
            </div>
            <p className="mt-1 text-xs text-fg-subtle [overflow-wrap:anywhere]">
              {[
                s.startedAt && `started ${fmt(s.startedAt, tz)}`,
                s.completedAt && `finished ${fmt(s.completedAt, tz)}`,
                s.durationMs !== null && `took ${duration(s.durationMs)}`,
                run && `flow ${run.flow}`,
                run && run.maxAttempts > 1 && `attempt ${run.attempt} of ${run.maxAttempts}`,
                run?.step && s.status === "running" && `now: ${run.step}`,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            {failure && <p className="mt-1 text-xs text-danger [overflow-wrap:anywhere]">{failure}</p>}
            {run && (
              <p className="mt-1 text-xs">
                <Link className="link" href={`/admin/crewai/runs/${run.runId}`}>
                  Run {run.runId.slice(0, 8)}: logs and steps
                </Link>
                {s.runs.length > 1 && <span className="text-fg-subtle"> · {s.runs.length - 1} earlier run(s)</span>}
              </p>
            )}
            {!run && s.events[0]?.note && <p className="mt-1 text-xs text-fg-subtle [overflow-wrap:anywhere]">{s.events[0].note}</p>}
          </li>
        );
      })}
    </ol>
  );
}

/** An entry planned from a ranked topic (D-151): why it was chosen, its keywords, opportunity and research sources. */
function TopicBrief({ brief }: { brief: Record<string, unknown> }) {
  const topic = brief.topic as { score?: number | null; method?: string | null; explanation?: string | null; planned?: string } | undefined;
  const secondary = Array.isArray(brief.secondaryKeywords) ? (brief.secondaryKeywords as string[]) : [];
  const sources = Array.isArray(brief.sources) ? (brief.sources as { title?: string; url: string }[]) : [];
  if (!topic && !sources.length && typeof brief.seoOpportunity !== "string") return null;
  return (
    <div className="space-y-1">
      {topic && (
        <p className="font-medium text-fg">
          From topic discovery{typeof topic.score === "number" ? `: score ${Math.round(topic.score * 100)}%` : ""}
          {topic.method && topic.method !== "weights" ? ` (${topic.method})` : ""}
          {topic.planned === "fallback" ? " · planned without the planning crew" : ""}
        </p>
      )}
      {topic?.explanation && <p>{topic.explanation}</p>}
      {secondary.length > 0 && <p>Secondary keywords: {secondary.join(", ")}</p>}
      {typeof brief.seoOpportunity === "string" && brief.seoOpportunity && <p>Opportunity: {brief.seoOpportunity}</p>}
      {sources.length > 0 && (
        <p>
          Sources:{" "}
          {sources.slice(0, 8).map((src, i) => {
            let host = src.url;
            try {
              host = new URL(src.url).hostname;
            } catch {
              /* keep the address */
            }
            return (
              <span key={src.url}>
                {i ? ", " : ""}
                <a className="link" href={src.url} target="_blank" rel="noopener noreferrer">
                  {src.title || host}
                </a>
              </span>
            );
          })}
        </p>
      )}
    </div>
  );
}

/** States with a quality report to read (D-180): checked, waiting for review, failed its checks, or approved. */
const QUALITY_STATES: ReadonlySet<PipelineState> = new Set(["images_generated", "ready_for_review", "validation_failed", "content_validated", "scheduled"]);

/**
 * The item's quality report (D-180; was its own page, /admin/calendar/pipeline/{id}, until D-314): the gates, the visual
 * audit, and Approve / Check again, with the same checks as before.
 */
function QualityPart({ id, report, postId, open }: { id: string; report: QualityReport; postId: string | null; open: boolean }) {
  return (
    <section id={`quality-${id}`} className="scroll-mt-24">
      <Part title="Quality checks and approval" open={open}>
        {postId && (
          <p className="mb-2">
            <Link className="underline" href={`/admin/posts/${postId}`}>
              Preview / edit the article
            </Link>
          </p>
        )}
        <QualityPanel report={report} />
      </Part>
    </section>
  );
}

/**
 * Where the item is in the pipeline (what Editorial → Pipeline showed per item before D-313): its state and since
 * when, the five lifecycle fields, images and cover, the quality report or review, the writing run, and the
 * publication panel (loaded when opened).
 */
function PipelinePart({ r, tz }: { r: PipelineRow; tz: string }) {
  const running = r.runStatus === "running" || r.runStatus === "queued";
  const imgs = r.images.inserted + r.images.failed + r.images.pending;
  return (
    <Part title={`Drafts and images: ${STATE_LABELS[r.state]}`} open={r.state === "ready_for_review" || r.state === "image_generation_failed"}>
      <p>
        {STATE_LABELS[r.state]} since {fmt(r.stateAt, tz)}
        {r.postId && ` · cover ${r.cover ? "added" : "missing"}`}
        {imgs > 0 && ` · images: ${r.images.inserted} added${r.images.pending ? `, ${r.images.pending} running` : ""}${r.images.failed ? `, ${r.images.failed} failed` : ""}`}
      </p>
      <p className="mt-1">
        {LIFECYCLE_FIELDS.map((f, i) => (
          <span key={f}>
            {i > 0 && " · "}
            {FIELD_LABELS[f]}: {(LIFECYCLE_LABELS[f] as Record<string, string>)[r.lifecycle[f]] ?? r.lifecycle[f]}
          </span>
        ))}
        {r.lifecycle.publication !== "published" && r.lifecycle.draft === "approved" && !r.approvalCurrent && " · approval out of date"}
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        {r.postId && QUALITY_STATES.has(r.state) && (
          <a className={buttonClass(r.state === "ready_for_review" ? "primary" : "secondary", "sm")} href={`#quality-${r.id}`}>
            {r.state === "ready_for_review" ? "Review" : "Quality report"}
          </a>
        )}
        {r.state === "image_generation_failed" && <ApiButton url={`/api/admin/editorial/items/${r.id}`} body={{ action: "retry_images" }} label="Retry images" />}
        {running && r.runId && <ApiButton url={`/api/admin/crewai/runs/${r.runId}`} body={{ action: "cancel" }} label="Cancel writing run" variant="ghost" confirm="Stop this writing run? The draft is marked failed; you can generate it again." />}
      </div>
      <div className="mt-2">
        <PublicationPanel id={r.id} timeZone={tz} />
      </div>
    </Part>
  );
}

/** Why a dated item's post is not scheduled yet (the stored note, or what its draft state means). */
function pendingNote(i: CalendarItem): string | null {
  if (i.phase !== "scheduled" || i.draft === "scheduled") return null;
  if (i.draft === "ready" && i.scheduleNote) return i.overdue ? `Its date (${i.targetDate}) has passed. ${i.scheduleNote}` : i.scheduleNote;
  const why: Record<string, string> = {
    none: "Planned for this date, but there is no draft yet. Generate it.",
    outline: "Planned for this date, but the draft is only an outline. Generate it.",
    writing: "Planned for this date. The SEO agent is writing the draft; its cover image follows.",
    failed: "Planned for this date, but the draft failed. Generate it again or regenerate with comments.",
    ready: i.pipelineNote ?? "Planned for this date. Review it, regenerate with comments if needed, or press Schedule to publish it then.",
  };
  const note = why[i.draft] ?? null;
  return note && i.overdue ? `Its date (${i.targetDate}) has passed: choose a new date, or delete the item. ${note}` : note;
}

type Option = { slug: string; label: string };
type CalendarData = { item: CalendarItem; pipeline: PipelineRow | null; quality: QualityReport | null; research: { overview: ResearchOverview; first: ClaimPage } | null; reverify: ReverifyStatus | null; maintenance: MaintenanceView | null; outcome: ItemOutcome | null; canResume: boolean; categories: Option[]; owners: { id: string; name: string }[]; linkablePosts: LinkablePostOption[]; published: { id: string; title: string; path: string | null }[] };

function CalendarRecord({ data, tz, today, topicPart }: { data: CalendarData; tz: string; today: string; topicPart: ReactNode }) {
  const { item, categories, owners, linkablePosts, published } = data;
  const brief = item.brief as CalendarBrief & { internalLinks?: { title: string; path: string }[]; reviewComments?: { text: string; at?: string; by?: string }[] };
  const keyword = typeof brief.primaryKeyword === "string" ? brief.primaryKeyword.trim() : "";
  const similar = item.phase === "published" ? [] : findSimilarTitles(item.title, published.filter((p) => p.id !== item.postId));
  const blocking = item.flagDetails.filter((f) => f.severity === "error");
  const failed = FAILED_STATES.has(item.pipelineState as PipelineState);
  const note = pendingNote(item);
  const research = <TopicBrief brief={item.brief} />;
  return (
    <>
      {note && <p className="rounded-md border border-warning-line bg-warning-soft px-3 py-2 text-sm text-warning-strong">{note}</p>}
      {failed && (item.pipelineNote || item.agentFailure || item.lastPublishError) && (
        <p className="text-sm text-danger [overflow-wrap:anywhere]">Last failure: {item.agentFailure ?? item.pipelineNote ?? item.lastPublishError}</p>
      )}
      <CalendarActions
        item={{
          id: item.id,
          fromGit: item.source === "git",
          gitParked: item.source === "git" && typeof item.brief.git_parked === "string" && (item.pipelineState === "calendar_created" || item.pipelineState === "topic_selected"),
          draft: item.draft,
          postId: item.postId,
          postPath: item.postPath,
          targetDate: item.targetDate,
          targetTime: item.targetTime,
          agentRunStep: item.agentRunStep,
          agentStartedAt: item.agentStartedAt,
          reviewComments: Array.isArray(brief.reviewComments) ? brief.reviewComments : [],
          canResume: data.canResume,
        }}
        linkablePosts={linkablePosts}
        today={today}
      />
      {topicPart}
      {(data.research || item.brief.topic || Array.isArray(item.brief.sources)) && (
        <Part title={data.research ? `Research: ${data.research.overview.verified} of ${data.research.overview.claims} claim(s) verified` : "Research"}>
          {research}
          {data.research && (
            <div className={item.brief.topic || Array.isArray(item.brief.sources) ? "mt-3 border-t border-line pt-3" : ""}>
              <ResearchEvidence calendarId={item.id} overview={data.research.overview} first={data.research.first} tz={tz} />
            </div>
          )}
        </Part>
      )}
      <Part title="Brief and SEO">
        <CalendarItemFields
          id={item.id}
          title={item.title}
          cluster={item.cluster}
          category={item.category}
          ownerId={item.ownerId}
          owners={owners}
          categories={categories}
          brief={brief}
          published={item.phase === "published"}
        />
        {keyword && (
          <p className="mt-3">
            Target keyword: <Link className="link" href={`/admin/keywords?q=${encodeURIComponent(keyword)}`}>{keyword}</Link> (how it does in search, in Keywords)
          </p>
        )}
        {brief.internalLinks?.length ? <p className="mt-2">Link to: {brief.internalLinks.map((l) => l.title).join("; ")}</p> : null}
        {similar.length > 0 && (
          <p className="mt-2 text-warning-strong">
            Possible overlap with published article(s):{" "}
            {similar.map((p, i) => (
              <span key={p.id}>
                {i > 0 && ", "}
                {p.path ? (
                  <Link className="underline" href={p.path} target="_blank" rel="noopener">
                    {p.title}
                  </Link>
                ) : (
                  p.title
                )}
              </span>
            ))}
            . Differentiate the angle or update the existing article instead.
          </p>
        )}
      </Part>
      {(item.flagErrors > 0 || item.flagWarnings > 0) && item.draft !== "published" && (
        <Part title={`Fact-check: ${item.flagErrors} error(s), ${item.flagWarnings} warning(s)`} open={item.flagErrors > 0}>
          <p>Fact-check notes from the SEO agent.</p>
          {blocking.length > 0 && (
            <ul className="mt-1 list-disc space-y-0.5 pl-4 text-danger">
              {blocking.slice(0, 5).map((f, i) => (
                <li key={i}>{f.message}</li>
              ))}
              {blocking.length > 5 && <li>+{blocking.length - 5} more error(s) in the post editor</li>}
            </ul>
          )}
        </Part>
      )}
      {data.pipeline && <PipelinePart r={data.pipeline} tz={tz} />}
      {item.postId && item.phase === "published" && (
        <Part title="Content maintenance" open={!!data.maintenance && !["current", "verification_due"].includes(data.maintenance.status)}>
          <MaintenancePanel postId={item.postId} view={data.maintenance} />
        </Part>
      )}
      {data.reverify && item.postId && (
        <Part title="Lab verification" open={data.reverify.verdict === "broken"}>
          <ReverifyPanel postId={item.postId} status={data.reverify} />
        </Part>
      )}
      {data.pipeline && data.quality && <QualityPart id={data.pipeline.id} report={data.quality} postId={data.pipeline.postId} open={data.pipeline.state === "ready_for_review"} />}
      {item.postId && (
        <Part title={item.phase === "published" ? (data.outcome?.action ? `Publishing and performance: ${data.outcome.action.label}` : "Publishing and performance") : "Publishing"} open={!!data.outcome?.action}>
          <p>
            Post: <Link className="link" href={`/admin/posts/${item.postId}`}>{item.postTitle ?? item.postId}</Link> ({item.postStatus})
            {item.postScheduledFor && <> · publishes {fmt(item.postScheduledFor, tz)}</>}
            {item.postPath && item.phase === "published" && (
              <>
                {" · "}
                <Link className="link" href={item.postPath} target="_blank" rel="noopener">
                  View
                </Link>
              </>
            )}
          </p>
          {item.phase === "published" && (
            <p className="mt-1">
              Clicks since publish (Search Console): {fmtInt(item.clicksSincePublish)}
              {item.ga4Engaged28d !== null && <> · engaged sessions (GA4 28d): {fmtInt(item.ga4Engaged28d)}</>}
            </p>
          )}
          {data.outcome && <ItemResults outcome={data.outcome} today={today} />}
        </Part>
      )}
    </>
  );
}

const pos = (v: number) => v.toLocaleString("en-GB", { maximumFractionDigits: 1 });

/**
 * The article's report inside its Calendar item (D-370): each measured window as the Results page counts it, then the
 * suggested next step with its reason and a link to where the editor acts on it. Nothing here runs or changes anything.
 */
export function ItemResults({ outcome, today }: { outcome: ItemOutcome; today: string }) {
  const { row, action } = outcome;
  const href = action ? actionHref(action.action, row.postId) : null;
  return (
    <div className="mt-3 space-y-2" data-testid="item-results">
      <ul className="space-y-1 text-xs">
        {WINDOWS.map((w) => {
          const m = row[w.key];
          const st = windowStatus(row, w.key, today);
          return (
            <li key={w.key} className="[overflow-wrap:anywhere]">
              <span className="font-medium text-fg">{w.label}:</span>{" "}
              {m ? (
                <>
                  {fmtInt(m.clicks)} clicks · {fmtInt(m.impressions)} impressions{m.position !== null && <> · position {pos(m.position)}</>}
                  {m.sessions !== null && <> · {fmtInt(m.sessions)} sessions (GA4)</>}
                </>
              ) : st.state === "due" ? (
                <span className="text-fg-subtle">measured on {st.on}</span>
              ) : st.state === "waiting" ? (
                <span className="text-fg-subtle">waiting for Search Console data through {st.through}</span>
              ) : null}
            </li>
          );
        })}
      </ul>
      {action ? (
        <p className="rounded-md bg-accent-soft px-3 py-2 text-xs text-fg-muted">
          <span className="font-medium text-accent-text">Suggested next step: {action.label}.</span> {action.reason}
          {href && (
            <>
              {" "}
              <Link className="link" href={href}>
                {actionPlace(action.action)}
              </Link>
            </>
          )}
        </p>
      ) : (
        <p className="text-xs text-fg-subtle">No suggested next step: there is too little Search Console data yet, or nothing stands out.</p>
      )}
    </div>
  );
}

/** `cost`: the item's AI cost over its whole lineage (KAN-159, D-394); null for a topic with no Calendar item, or when it could not be read. */
/** `timeline` (KAN-180, D-392): the newest page of the row's execution timeline, `key` the row's key for paging it. */
/** `decision`: the content decision (KAN-163, D-386), the item's own or the topic's; null when none was made yet. */
export type RecordDetailsData = { calendar: CalendarData | null; topic: TopicRow | null; categories: Option[]; stages: StageSummary[]; cost?: ItemCost | null; timeline?: TimelinePage | null; key?: string; decision?: StoredDecision | null };

/** What one open row's details need: two queries for its runs and events, then its item or topic (only for that row). */
export async function loadRecordDetails(row: WorkspaceRow): Promise<RecordDetailsData> {
  const db = await getDb();
  const [records, item, topic, categories] = await Promise.all([
    rowDetailRecords({ calendarId: row.calendarId, topicId: row.topicId }, db),
    row.calendarId ? getItem(row.calendarId) : Promise.resolve(undefined),
    row.topicId ? readTopics({ ids: [row.topicId] }, db).then((r) => r.rows[0] ?? null) : Promise.resolve(null),
    getCategories().then((cs) => cs.map((c) => ({ slug: c.slug, label: c.label }))),
  ]);
  let calendar: CalendarData | null = null;
  if (item) {
    const [owners, linkablePosts, published, pipeline] = await Promise.all([
      db.execute(sql`select id, coalesce(nullif(name, ''), email) as name from "user" where role in ('admin', 'author') order by name`).then((r) => rowsOf<{ id: string; name: string }>(r)),
      listLinkablePosts() as Promise<LinkablePostOption[]>,
      item.phase === "published"
        ? Promise.resolve([] as CalendarData["published"])
        : db
            .execute(sql`select id, title, '/' || collection || '/' || slug as path from post where status = 'published' and deleted_at is null and collection = 'blog'`)
            .then((r) => rowsOf<CalendarData["published"][number]>(r)),
      pipelineRows(db, { id: item.id }).then((r) => r[0] ?? null),
    ]);
    // The quality report only where the old Pipeline page offered it (a post in a state that has gates to show).
    const quality =
      pipeline?.postId && QUALITY_STATES.has(pipeline.state)
        ? await getQualityReport(item.id).catch((e) => {
            if (e instanceof QualityError && e.status === 404) return null;
            throw e;
          })
        : null;
    // Lab verification (D-291): a published post's weekly re-run of its lab-verified commands, where it has any.
    const reverify = item.postId && item.phase === "published" ? await reverifyForPost(item.postId, db).catch(() => null) : null;
    // Phase 07 (D-361): the latest research brief with its evidence records, the first page of claims.
    const brief = await getLatestResearch(item.id, null, db).catch(() => null);
    const research = brief ? { overview: researchOverview(brief), first: claimPage(brief, { limit: 20 }) } : null;
    // Content maintenance (D-356): the published article's dependencies, signals and tested corrections.
    const maintenance = item.postId && item.phase === "published" ? await maintenanceForPost(item.postId, db).catch(() => null) : null;
    // The Results page's report for this article (D-370): its 7, 28, 56 and 90-day windows and the suggested next step.
    const outcome = item.phase === "published" ? await outcomeForItem(item.id, db).catch(() => null) : null;
    // D-391 (KAN-177): "Resume from failed stage" only for a failed draft whose research finished (a checkpoint exists).
    const canResume = item.draft === "failed" && item.source !== "git" ? await hasResearchCheckpoint(db, item.id).catch(() => false) : false;
    calendar = { item, pipeline, quality, research, reverify, maintenance, outcome, canResume, categories, owners, linkablePosts, published };
  }
  // KAN-159 (D-394): what the item's AI work cost, failed runs and retried attempts included. Read-only.
  const cost = item ? await itemCost(item.id, db).catch(() => null) : null;
  // KAN-180 (D-392): the newest page of the execution timeline (runs with cost, lifecycle, pipeline, admin actions).
  // KAN-205 (D-410): with each run's stage details; trace ids and links only for a real admin.
  const traceLinks = canSeeTraces(await getSessionUser().catch(() => null));
  const timeline = await timelineOf({ calendarId: row.calendarId, topicId: row.topicId }, { page: null, traceLinks }, db).catch(() => null);
  // KAN-163 (D-386): the content decision and its reason. Read-only here; its actions are in DecisionPart.
  const decision = await loadDecision({ calendarId: item ? item.id : null, topicId: row.topicId }, db).catch(() => null);
  return { calendar, topic, categories, stages: summarizeStages(records.runs, records.events), cost, timeline, key: row.key, decision };
}

export function RecordDetails({ data, tz, today }: { data: RecordDetailsData; tz: string; today: string }) {
  const { calendar, topic, categories, stages, cost, timeline, key, decision } = data;
  // The topic: its discovery evidence, the validation verdict and reason, and its ranking score.
  const topicPart = topic && (
    <Part title={calendar ? "Discovery evidence, validation and ranking" : "Discovery evidence, validation, ranking and actions"} open={!calendar}>
      <TopicItem t={topic} tz={tz} today={today} categories={categories} selectable={false} />
    </Part>
  );
  return (
    <div className="space-y-3">
      {decision && (
        <Part title={decisionTitle(decision)} open={decision.proposal?.state === "awaiting_confirmation"}>
          <DecisionPart calendarId={calendar?.item.id ?? null} d={decision} tz={tz} />
        </Part>
      )}
      {calendar ? <CalendarRecord data={calendar} tz={tz} today={today} topicPart={topicPart} /> : topicPart}
      {!calendar && !topic && <p>This item is no longer there. Reload the page.</p>}
      <Part title={`Execution history (${stages.length})`} open={stages.some((s) => s.status === "failed" || s.status === "running")}>
        <Stages stages={stages} tz={tz} />
      </Part>
      {cost && (
        <Part title={cost.runs || cost.directUsd ? `AI cost: ${money(cost.totalUsd)}` : "AI cost"}>
          <ItemCostDetails cost={cost} tz={tz} />
        </Part>
      )}
      {timeline && key && (
        <Part title={`Timeline (${timeline.total})`}>
          <TimelineSection rowKey={key} first={timeline} tz={tz} />
        </Part>
      )}
    </div>
  );
}
