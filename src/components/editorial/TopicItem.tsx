import Link from "@/components/admin/AdminLink";
import { PILL_TONES } from "@/components/admin/ui";
import { TopicEditor } from "@/components/editorial/TopicEditor";
import { TopicAssessment } from "@/components/editorial/TopicAssessment";
import { TopicDecision, TopicDelete, TopicRegenerate, TopicSchedule } from "@/components/editorial/TopicRowActions";
import { topicAssessmentOf } from "@/lib/editorial/opportunity";
import { ApiButton } from "@/components/seo/ApiButton";
import { buttonClass } from "@/components/ui/form";
import { linkedValidatable } from "@/lib/editorial/calendar-topics";
import { shownTitle, STAGE_LABELS, type TopicRow } from "@/lib/editorial/topic-lifecycle";
import { personsTopic, suggestedTitle } from "@/lib/editorial/titles";
import { TOPIC_SOURCE_LABEL, topicSourceKey } from "@/lib/editorial/source-labels";

/**
 * One topic with its actions and Details (D-213). Drawn by Calendar → Topics as a list row and by the Calendar
 * workspace's row details (D-305) without its checkbox, where the row itself is selected.
 */

const SOURCE_LABEL = TOPIC_SOURCE_LABEL;
const when = (iso: string | null, tz: string) => (iso ? new Date(iso).toLocaleString("en-GB", { timeZone: tz, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "");
/** Where a routed topic's suggestion is (D-161, D-178): Content audit for an article to update, Technical SEO when articles compete. */
const routedTo = (v: { outcome?: string; routedTo?: string } | null | undefined) => (v?.routedTo === "technical" || v?.outcome === "technical" ? { href: "/admin/technical#topic-validation-h", label: "Technical SEO" } : { href: "/admin/content-audit", label: "Content audit" });

function StagePill({ t }: { t: TopicRow }) {
  const s = STAGE_LABELS[t.stage];
  return <span className={`inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset ${PILL_TONES[s.tone]}`}>{s.label}</span>;
}

/** One topic: a compact line (title, stage, the facts that matter) with its actions; the rest opens under Details. */
export function TopicItem({ t, tz, today, categories, selectable = true }: { t: TopicRow; tz: string; today: string; categories: { slug: string; label: string }[]; selectable?: boolean }) {
  // D-280 (KAN-118): one title, the same as Calendar and the post; the validator's other words only under Details.
  const title = shownTitle(t);
  const suggested = suggestedTitle(t, title);
  const cal = t.calendar && t.calendar.status !== "dropped" ? t.calendar : null;
  const editable = t.status === "new" || t.status === "rejected" || t.status === "routed";
  const keyword = t.keywords[0] ?? "";
  // D-343: scored with the owner's current weights by readTopics; the defaults when a caller built the row itself.
  const assessment = t.assessment ?? topicAssessmentOf(t);
  const facts = [
    t.validationScore !== null ? `validation ${Math.round(t.validationScore * 100)}%` : null,
    t.score !== null ? `rank score ${Math.round(t.score * 100)}%` : null,
    assessment.opportunity?.score != null ? `opportunity ${Math.round(assessment.opportunity.score * 100)}%` : null,
    keyword ? `keyword “${keyword}”` : null,
    cal?.category ?? t.category,
    `seen ${t.seenCount}×`,
    `first ${when(t.firstSeenAt, tz)}`,
    cal?.targetDate ? `publishes ${cal.targetDate}${cal.targetTime ? ` ${cal.targetTime}` : ""}` : t.scheduledFor ? `publishes ${when(t.scheduledFor, tz)}` : null,
  ].filter(Boolean);
  const reviewHref = cal?.reviewDraftId ? `/admin/review/${cal.reviewDraftId}` : cal?.postId && (t.stage === "review" || t.stage === "checks_failed") ? `/admin/posts/${cal.postId}` : null;
  const Row = selectable ? "li" : "div";
  return (
    <Row id={selectable ? `topic-${t.id}` : undefined} className="flex gap-3 py-3">
      {selectable && <input type="checkbox" name="topic" value={t.id} aria-label={`Select “${title}”`} className="mt-1.5 shrink-0" />}
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <StagePill t={t} />
          <p className="min-w-0 text-sm font-medium text-fg [overflow-wrap:anywhere]">
            {title}
            {t.timeSensitive && <span className="ml-2 rounded-full bg-info-soft px-2 py-0.5 text-xs font-medium text-info">news</span>}
          </p>
        </div>
        <p className="text-xs text-fg-subtle [overflow-wrap:anywhere]">
          {facts.join(" · ")}
          {cal && (
            <>
              {" · "}
              <Link className="underline" href={`/admin/calendar?open=c:${cal.id}`}>
                calendar entry
              </Link>
            </>
          )}
          {cal?.postId && (
            <>
              {" · "}
              <Link className="underline" href={`/admin/posts/${cal.postId}`}>
                post
              </Link>
            </>
          )}
        </p>
        {(t.stage === "draft_failed" || t.stage === "checks_failed") && cal?.pipelineNote && <p className="text-sm text-danger-strong [overflow-wrap:anywhere]">{cal.pipelineNote}</p>}
        {(t.stage === "invalid" || t.stage === "failed" || t.stage === "held") && (t.validationExplanation || t.validationError) && <p className="text-sm text-fg-muted [overflow-wrap:anywhere]">{t.validationError ?? t.validationExplanation}</p>}
        {/* KAN-160 (D-385): why the topic was routed or merged, or, on a person's own topic, what it overlaps. */}
        {t.validation?.intentOverlap && !(t.stage === "invalid" || t.stage === "failed" || t.stage === "held") && (
          <p className={`text-sm [overflow-wrap:anywhere] ${t.validation.intentOverlap.outcome === "kept" ? "text-warning-strong" : "text-fg-muted"}`}>{t.validation.intentOverlap.reason}</p>
        )}
        {t.status === "routed" && (
          <p className="text-sm">
            Suggested in{" "}
            <Link className="underline" href={routedTo(t.validation).href}>
              {routedTo(t.validation).label}
            </Link>
            {t.validation?.target?.path && (
              <>
                {" "}for{" "}
                <a className="underline" href={t.validation.target.path} target="_blank" rel="noopener noreferrer">
                  {t.validation.target.path}
                </a>
              </>
            )}
            .
          </p>
        )}

        <div className="flex flex-wrap items-start gap-2">
          {reviewHref && (
            <Link className={buttonClass("primary", "sm")} href={reviewHref}>
              Open review
            </Link>
          )}
          {t.status === "new" && t.validationStatus === "valid" && !t.calendarId && <ApiButton url={`/api/admin/editorial/topics/${t.id}`} body={{ action: "schedule" }} label="Schedule" confirm="Rank this topic and give it a calendar date now?" followHref />}
          {t.status === "new" && t.validationStatus !== "valid" && (
            <ApiButton url={`/api/admin/editorial/topics/${t.id}`} body={{ action: "validate" }} label={t.validationStatus === "new" ? "Validate" : "Validate again"} variant="secondary" confirm="Have the Editorial Strategist validate this topic now? Nothing is scheduled." followHref />
          )}
          {linkedValidatable(t) && (
            <ApiButton url={`/api/admin/editorial/topics/${t.id}`} body={{ action: "validate" }} label="Validate" variant="secondary" confirm="This topic went on the calendar without being validated. Take it off the calendar and have the Editorial Strategist validate it now? Valid, it comes back on its date (or the next free slot) and is drafted." followHref />
          )}
          {t.status === "new" && <TopicDecision id={t.id} action="reject" />}
          {(t.status === "rejected" || t.status === "routed" || t.stage === "removed") && <ApiButton url={`/api/admin/editorial/topics/${t.id}`} body={{ action: "restore" }} label="Restore" variant="ghost" />}
          {(t.status === "routed" || t.status === "rejected" || (t.status === "new" && (t.validationStatus === "held" || t.validationStatus === "failed"))) && (
            <TopicDecision id={t.id} action="override" />
          )}
          {t.stage === "published" && <ApiButton url={`/api/admin/editorial/topics/${t.id}`} body={{ action: "archive" }} label="Archive" variant="ghost" confirm="Archive this topic? Its article stays live; the topic moves to Status → Archived." />}
          {t.stage === "archived" && <ApiButton url={`/api/admin/editorial/topics/${t.id}`} body={{ action: "unarchive" }} label="Unarchive" variant="ghost" />}
          {t.stage !== "trashed" && <TopicDelete id={t.id} onCalendar={Boolean(cal)} published={t.stage === "published" || t.stage === "archived"} />}
          {t.stage === "trashed" && <ApiButton url={`/api/admin/editorial/topics/${t.id}`} body={{ action: "untrash" }} label="Restore" variant="secondary" />}
          {t.stage === "trashed" && <ApiButton url={`/api/admin/editorial/topics/${t.id}`} body={{ action: "delete_forever" }} label="Delete forever" variant="ghost" confirm="Delete this topic for good? Its calendar entry and its article (in the trash) are deleted for good too. This cannot be undone." />}
        </div>
        {cal && t.stage !== "published" && t.stage !== "archived" && t.stage !== "trashed" && (
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            <TopicSchedule calendarId={cal.id} date={cal.targetDate} time={cal.targetTime} today={today} />
            {/* D-223: the crew never writes or rewrites an article pushed from Git. */}
            {!t.sources.some((src) => topicSourceKey(src) === "git") && <TopicRegenerate calendarId={cal.id} hasDraft={Boolean(cal.postId) && t.stage !== "planned"} />}
          </div>
        )}
        {editable && <TopicEditor id={t.id} title={title} description={t.improvedDescription || t.summary} keyword={keyword} category={t.category ?? ""} angle={t.angle ?? ""} categories={categories} />}

        <details className="text-xs text-fg-muted">
          <summary className="cursor-pointer">Details</summary>
          <div className="mt-1 space-y-1">
            {suggested && <p className="[overflow-wrap:anywhere]">Suggested title: {suggested}</p>}
            {!personsTopic(t) && t.title !== title && <p className="[overflow-wrap:anywhere]">Found as: {t.title}</p>}
            {t.sources.length > 0 && (
              <p className="[overflow-wrap:anywhere]">
                Sources:{" "}
                {t.sources.slice(0, 6).map((s, i) => (
                  <span key={i}>
                    {i ? ", " : ""}
                    {s.url ? (
                      <a className="underline" href={s.url} target="_blank" rel="noopener noreferrer">
                        {SOURCE_LABEL[topicSourceKey(s)] ?? s.kind}
                        {s.publisher ? ` (${s.publisher})` : ""}
                      </a>
                    ) : (
                      topicSourceKey(s) === "git" ? SOURCE_LABEL.git : `${SOURCE_LABEL[s.kind] ?? s.kind}${s.ref ? `: ${s.ref}` : ""}`
                    )}
                  </span>
                ))}
              </p>
            )}
            {t.validationExplanation && <p className="text-sm text-fg">{t.validationExplanation}</p>}
            {t.improvedDescription && <p className="text-sm">{t.improvedDescription}</p>}
            {(t.angle || t.audience) && (
              <p>
                {t.angle && <>Angle: {t.angle}</>}
                {t.angle && t.audience && " · "}
                {t.audience && <>For: {t.audience}</>}
              </p>
            )}
            {t.validationEvidence.length > 0 && (
              <p className="[overflow-wrap:anywhere]">
                Evidence:{" "}
                {t.validationEvidence.slice(0, 6).map((e, i) => (
                  <span key={e.url}>
                    {i ? ", " : ""}
                    <a className="underline" href={e.url} target="_blank" rel="noopener noreferrer">
                      {e.title || new URL(e.url).hostname}
                    </a>
                  </span>
                ))}
              </p>
            )}
            {t.explanation && <p>{t.explanation}</p>}
            {t.validation?.research?.facts?.length ? (
              <div>
                <p className="font-medium">What the research checked ({t.validation.research.facts.length})</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-5">
                  {t.validation.research.facts.map((f, i) => (
                    <li key={i} className="[overflow-wrap:anywhere]">{f}</li>
                  ))}
                  {(t.validation.research.caveats ?? []).map((f, i) => (
                    <li key={`c${i}`} className="[overflow-wrap:anywhere]">To check: {f}</li>
                  ))}
                </ul>
                {t.validation.research.runId && (
                  <Link className="underline" href={`/admin/crewai/runs/${t.validation.research.runId}`}>
                    research run
                  </Link>
                )}
              </div>
            ) : null}
            {t.validation?.override && !assessment.editorDecision && <p>Added anyway by {t.validation.override.by}{t.validation.override.reason ? `: ${t.validation.override.reason}` : ""}.</p>}
            <TopicAssessment a={assessment} />
            {t.summary && <p className="[overflow-wrap:anywhere]">{t.summary.slice(0, 300)}</p>}
            <p>Last seen {when(t.lastSeenAt, tz)}.</p>
          </div>
        </details>
      </div>
    </Row>
  );
}
