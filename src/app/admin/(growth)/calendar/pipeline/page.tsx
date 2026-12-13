import Link from "next/link";
import { AdminHeader, Card } from "@/components/admin/ui";
import { calendarSettingsHref } from "@/components/editorial/CalendarViews";
import { PublicationPanel } from "@/components/editorial/PublicationPanel";
import { StuckItemsBanner } from "@/components/editorial/StuckItemsBanner";
import { ApiButton } from "@/components/seo/ApiButton";
import { buttonClass } from "@/components/ui/form";
import { pipelineRows, type PipelineRow } from "@/lib/editorial/overview";
import { FIELD_LABELS, LIFECYCLE_FIELDS, LIFECYCLE_LABELS } from "@/lib/editorial/lifecycle";
import { editorialTimeZone, FAILED_STATES, STATE_LABELS, type PipelineState } from "@/lib/editorial/pipeline";
import { getStuckSettings, stuckItems } from "@/lib/editorial/stuck-alerts";

export const metadata = { title: "Editorial pipeline" };
export const dynamic = "force-dynamic";

const GROUPS: { id: string; label: string; states: PipelineState[] }[] = [
  { id: "attention", label: "Needs attention", states: [...FAILED_STATES] },
  { id: "progress", label: "In progress", states: ["topic_selected", "calendar_created", "article_research", "article_drafted", "images_generated"] },
  { id: "review", label: "Ready for review", states: ["ready_for_review"] },
  { id: "ready", label: "Ready (validated)", states: ["content_validated"] },
  { id: "scheduled", label: "Scheduled", states: ["scheduled"] },
  { id: "published", label: "Published (last 14 days)", states: ["published"] },
];
/** States with a quality report to read (D-180): checked, waiting for review, failed its checks, or approved. */
const QUALITY_STATES: ReadonlySet<PipelineState> = new Set(["images_generated", "ready_for_review", "validation_failed", "content_validated", "scheduled"]);

const when = (iso: string | null, tz: string) => (iso ? new Date(iso).toLocaleString("en-GB", { timeZone: tz, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "");

function Row({ r, tz }: { r: PipelineRow; tz: string }) {
  const failed = FAILED_STATES.has(r.state);
  const running = r.runStatus === "running" || r.runStatus === "queued";
  return (
    <li className="space-y-1 py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-fg [overflow-wrap:anywhere]">
            <Link className="hover:underline" href={`/admin/calendar?phase=all#item-${r.id}`}>
              {r.title}
            </Link>
          </p>
          <p className="text-xs text-fg-subtle">
            {r.source === "git" && <span className="mr-1.5 rounded bg-surface-muted px-1.5 py-0.5 font-medium text-fg-muted">from Git</span>}
            <span className={failed ? "font-semibold text-danger" : "font-medium text-fg-muted"}>{STATE_LABELS[r.state]}</span> since {when(r.stateAt, tz)}
            {r.publishAt && ` · ${r.state === "published" ? "published" : "publishes"} ${when(r.publishAt, tz)}${r.scheduleOrigin === "automation" ? " (automatic)" : ""}`}
            {r.postId && ` · cover ${r.cover ? "✓" : "missing"}`}
            {r.images.inserted + r.images.failed + r.images.pending > 0 && ` · images: ${r.images.inserted} added${r.images.pending ? `, ${r.images.pending} running` : ""}${r.images.failed ? `, ${r.images.failed} failed` : ""}`}
            {typeof r.score === "number" && ` · topic score ${Math.round(r.score * 100)}%`}
            {r.runId && (
              <>
                {" · "}
                <Link className="underline" href={`/admin/crewai/runs/${r.runId}`}>
                  writing run {r.runStatus}
                </Link>
              </>
            )}
          </p>
          <p className="text-xs text-fg-subtle">
            {LIFECYCLE_FIELDS.map((f, i) => (
              <span key={f}>
                {i > 0 && " · "}
                {FIELD_LABELS[f]}: {(LIFECYCLE_LABELS[f] as Record<string, string>)[r.lifecycle[f]] ?? r.lifecycle[f]}
              </span>
            ))}
            {r.lifecycle.publication !== "published" && r.lifecycle.draft === "approved" && !r.approvalCurrent && " · approval out of date"}
          </p>
          {r.note && <p className={`text-sm ${failed ? "text-red-800 dark:text-red-200" : "text-fg-muted"}`}>{r.note}</p>}
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          {(r.state === "generation_failed" || r.state === "research_failed") && <ApiButton url={`/api/admin/seo/calendar/${r.id}/draft`} label="Generate again" confirm="Start the SEO agent on this draft again?" />}
          {r.state === "image_generation_failed" && <ApiButton url={`/api/admin/editorial/items/${r.id}`} body={{ action: "retry_images" }} label="Retry images" />}
          {r.postId && QUALITY_STATES.has(r.state) && (
            <Link className={buttonClass(r.state === "ready_for_review" ? "primary" : "secondary", "sm")} href={`/admin/calendar/pipeline/${r.id}`}>
              {r.state === "ready_for_review" ? "Review" : "Quality report"}
            </Link>
          )}
          {running && r.runId && <ApiButton url={`/api/admin/crewai/runs/${r.runId}`} body={{ action: "cancel" }} label="Cancel" variant="ghost" confirm="Stop this writing run? The draft is marked failed; you can generate it again." />}
          {r.postId && (
            <Link className={buttonClass("secondary", "sm")} href={`/admin/posts/${r.postId}`}>
              {r.postStatus === "published" ? "Open post" : "Preview / edit"}
            </Link>
          )}
        </div>
      </div>
      <PublicationPanel id={r.id} timeZone={tz} />
      {r.events.length > 0 && (
        <details className="text-xs text-fg-muted">
          <summary className="cursor-pointer">History</summary>
          <ol className="mt-1 space-y-0.5 border-l border-line pl-3">
            {r.events.map((e, i) => (
              <li key={i}>
                {when(e.at, tz)} · {STATE_LABELS[e.state as PipelineState] ?? e.state} · {e.actor}
                {e.note ? ` · ${e.note}` : ""}
              </li>
            ))}
          </ol>
        </details>
      )}
    </li>
  );
}

/**
 * Editorial → Pipeline (D-155): every item by where it is in the pipeline. The automation overview is on the Calendar
 * since D-212 (its numbers link to the groups here, by their ids: #attention, #progress, #review, #ready, #scheduled).
 */
export default async function PipelinePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const tz = editorialTimeZone();
  const stuckSettings = await getStuckSettings();
  const [rows, stuck] = await Promise.all([pipelineRows(), stuckItems(stuckSettings)]);
  // The overview's old address (?days=) opens it on the Calendar.
  const overviewHref = `/admin/calendar${sp.days === "30" ? "?days=30" : ""}#overview-h`;
  return (
    <>
      <AdminHeader title="Editorial pipeline" description="Where every calendar item is: topic, research and writing, images, checks, schedule and publication, with what failed and why." actions={<Link href={calendarSettingsHref("editorial-publishing")} className={buttonClass("secondary")}>Settings</Link>} />
      <StuckItemsBanner items={stuck} afterHours={stuckSettings.afterHours} settingsHref={calendarSettingsHref("stuck-alerts")} />
      <p className="mb-4 text-sm text-fg-muted">
        What the automation did, and what needs you, is in the{" "}
        <Link className="underline" href={overviewHref}>
          automation overview on the Calendar
        </Link>
        .
      </p>
      <div className="space-y-6">
        {GROUPS.map((g) => {
          const mine = rows.filter((r) => g.states.includes(r.state));
          return (
            <section key={g.id} id={g.id} aria-labelledby={`${g.id}-h`}>
            <Card>
              <h2 id={`${g.id}-h`} className="text-base font-semibold text-fg">
                {g.label} <span className="text-sm font-normal text-fg-subtle">({mine.length})</span>
              </h2>
              {mine.length === 0 ? <p className="mt-1 text-sm text-fg-muted">Nothing here.</p> : <ul className="mt-2 divide-y divide-line">{mine.map((r) => <Row key={r.id} r={r} tz={tz} />)}</ul>}
            </Card>
            </section>
          );
        })}
      </div>
    </>
  );
}
