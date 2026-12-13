import Link from "next/link";
import type { ReactNode } from "react";
import type { Overview } from "@/lib/editorial/overview";
import { POLICY_LABELS, type EditorialSettings } from "@/lib/editorial/policy";
import { PauseAutomationButton } from "./PauseAutomationButton";

const when = (iso: string | null, tz: string) => (iso ? new Date(iso).toLocaleString("en-GB", { timeZone: tz, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "never");

/**
 * Where each number of the overview is listed (D-212): the topic counts open Topics with the matching filter, the
 * article counts the Pipeline group (or the calendar's own view) holding those items.
 */
export const OVERVIEW_LINKS = {
  topicsDiscovered: "/admin/calendar/topics?status=all",
  topicsScheduled: "/admin/calendar/topics?status=scheduled",
  articlesGenerated: "/admin/calendar/pipeline#progress",
  imagesGenerated: "/admin/calendar/pipeline#progress",
  articlesScheduled: "/admin/calendar/pipeline#scheduled",
  articlesPublished: "/admin/calendar?phase=published",
  failedJobs: "/admin/calendar/pipeline#attention",
  needAttention: "/admin/calendar/pipeline#attention",
} as const;

/** A number of the overview that opens the list it counts. */
function LinkStat({ label, value, hint, href }: { label: string; value: number; hint?: ReactNode; href: string }) {
  return (
    <Link href={href} className="group block rounded-xl border border-line bg-surface p-4 shadow-sm hover:border-accent focus-visible:outline-accent">
      <span className="block text-sm text-fg-subtle group-hover:text-fg">{label}</span>
      <span className="mt-1 block text-2xl font-semibold tracking-tight text-fg tabular-nums">{value}</span>
      {hint && <span className="mt-1 block text-xs text-fg-subtle">{hint}</span>}
    </Link>
  );
}

/**
 * The automation overview at the top of Editorial → Calendar (D-155, moved from Pipeline by D-212): the publishing
 * policy in force, last and next discovery, and what the pipeline did in the chosen window; every number links to
 * the list it counts.
 */
export function AutomationOverview({ o, timeZone, windows, settings, settingsHref }: { o: Overview; timeZone: string; windows: { days: number; href: string }[]; settings: EditorialSettings; settingsHref: string }) {
  return (
    <section aria-labelledby="overview-h" className="mb-4 rounded-xl border border-line bg-surface p-4 shadow-sm sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="overview-h" className="text-base font-semibold text-fg">
          Automation overview
        </h2>
        <p className="flex gap-2 text-sm">
          {windows.map((w) => (
            <Link key={w.days} href={w.href} aria-current={w.days === o.windowDays ? "true" : undefined} className={w.days === o.windowDays ? "font-semibold text-fg" : "text-fg-muted underline"}>
              last {w.days} days
            </Link>
          ))}
        </p>
      </div>
      <div className="mt-1 flex flex-wrap items-start justify-between gap-2">
        <p className="min-w-0 text-sm text-fg-muted">
          Publishing policy: {settings.policy === null ? "not chosen" : POLICY_LABELS[settings.policy]}
          {settings.paused ? " (paused)" : ""}.{" "}
          <Link className="underline" href={settingsHref}>
            Change
          </Link>
          {" · "}Last topic discovery: {o.lastDiscovery ? `${when(o.lastDiscovery.at, timeZone)} (${o.lastDiscovery.status}${o.lastDiscovery.topics !== null ? `, ${o.lastDiscovery.topics} topics` : ""})` : "never"} · Next scheduled: {o.nextDiscovery ? when(o.nextDiscovery, timeZone) : "none (add a schedule in AI & automation → Schedules)"}
          {o.lastSelection && (
            <>
              {" · "}Last scheduling:{" "}
              <Link className="underline" href={`/admin/crewai/runs/${o.lastSelection.runId}`}>
                {when(o.lastSelection.at, timeZone)} ({o.lastSelection.status})
              </Link>
            </>
          )}
        </p>
        {/* Pausing is always at hand while the automation may publish; resuming is in Needs attention. */}
        {settings.policy === "auto" && !settings.paused && <PauseAutomationButton paused={false} />}
      </div>
      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4 2xl:grid-cols-8">
        <LinkStat label="Topics discovered" value={o.topicsDiscovered} href={OVERVIEW_LINKS.topicsDiscovered} hint={o.topicsValidated ? `${o.topicsValidated} validated` : undefined} />
        <LinkStat label="Topics scheduled" value={o.topicsSelected} href={OVERVIEW_LINKS.topicsScheduled} hint={[o.topicsRouted ? `${o.topicsRouted} sent to update an article` : "", o.topicsRejected ? `${o.topicsRejected} rejected` : ""].filter(Boolean).join(", ") || undefined} />
        <LinkStat label="Articles generated" value={o.articlesGenerated} href={OVERVIEW_LINKS.articlesGenerated} />
        <LinkStat label="Images generated" value={o.imagesGenerated} href={OVERVIEW_LINKS.imagesGenerated} hint="drafts whose images are done" />
        <LinkStat label="Articles scheduled" value={o.articlesScheduled} href={OVERVIEW_LINKS.articlesScheduled} />
        <LinkStat label="Articles published" value={o.articlesPublished} href={OVERVIEW_LINKS.articlesPublished} />
        <LinkStat label="Failed jobs" value={o.failedJobs} href={OVERVIEW_LINKS.failedJobs} hint="discovery, validation, scheduling, writing, images" />
        <LinkStat label="Need attention" value={o.itemsNeedingAttention} href={OVERVIEW_LINKS.needAttention} hint={o.stuckItems ? `items at a failed step now; ${o.stuckItems} stuck` : "items at a failed step now"} />
      </div>
      <p className="mt-3 text-sm text-fg-muted">
        Research failed in the last {o.researchFailures.days} days:{" "}
        {o.researchFailures.insufficient + o.researchFailures.truncated + o.researchFailures.other === 0
          ? "none"
          : `${o.researchFailures.insufficient} too few independent (official) sources · ${o.researchFailures.truncated} cut off at the researcher's output limit · ${o.researchFailures.other} other`}
        .
      </p>
    </section>
  );
}
