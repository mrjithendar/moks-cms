import Link from "next/link";
import { Stat } from "@/components/admin/ui";
import type { Overview } from "@/lib/editorial/overview";

const when = (iso: string | null, tz: string) => (iso ? new Date(iso).toLocaleString("en-GB", { timeZone: tz, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "never");

/** The automation overview (D-155): last and next discovery, and what the pipeline did in the chosen window. */
export function AutomationOverview({ o, timeZone, windows }: { o: Overview; timeZone: string; windows: { days: number; href: string }[] }) {
  return (
    <section aria-labelledby="overview-h" className="mb-6 rounded-xl border border-line bg-surface p-4 shadow-sm sm:p-5">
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
      <p className="mt-1 text-sm text-fg-muted">
        Last topic discovery: {o.lastDiscovery ? `${when(o.lastDiscovery.at, timeZone)} (${o.lastDiscovery.status}${o.lastDiscovery.topics !== null ? `, ${o.lastDiscovery.topics} topics` : ""})` : "never"} · Next scheduled: {o.nextDiscovery ? when(o.nextDiscovery, timeZone) : "none (add a schedule in AI & automation → Schedules)"}
        {o.lastSelection && (
          <>
            {" · "}Last scheduling:{" "}
            <Link className="underline" href={`/admin/crewai/runs/${o.lastSelection.runId}`}>
              {when(o.lastSelection.at, timeZone)} ({o.lastSelection.status})
            </Link>
          </>
        )}
      </p>
      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
        <Stat label="Topics discovered" value={o.topicsDiscovered} hint={o.topicsValidated ? `${o.topicsValidated} validated` : undefined} />
        <Stat label="Topics scheduled" value={o.topicsSelected} hint={[o.topicsRouted ? `${o.topicsRouted} sent to update an article` : "", o.topicsRejected ? `${o.topicsRejected} rejected` : ""].filter(Boolean).join(", ") || undefined} />
        <Stat label="Articles generated" value={o.articlesGenerated} />
        <Stat label="Images generated" value={o.imagesGenerated} hint="drafts whose images are done" />
        <Stat label="Articles scheduled" value={o.articlesScheduled} />
        <Stat label="Articles published" value={o.articlesPublished} />
        <Stat label="Failed jobs" value={o.failedJobs} hint="discovery, validation, scheduling, writing, images" />
        <Stat label="Need attention" value={o.itemsNeedingAttention} hint={o.stuckItems ? `items at a failed step now; ${o.stuckItems} stuck` : "items at a failed step now"} />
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
