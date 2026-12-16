import Link from "@/components/admin/AdminLink";
import type { ReactNode } from "react";
import { MODE_HELP, MODE_LABELS, type EditorialSettings } from "@/lib/editorial/policy";
import type { MaintenanceAttention } from "@/lib/editorial/maintenance";
import type { BrokenPost, DriftPost } from "@/lib/editorial/reverify";
import type { StuckItem } from "@/lib/editorial/stuck-alerts";
import { PauseAutomationButton } from "./PauseAutomationButton";

export type AttentionInput = {
  settings: EditorialSettings;
  /** Items at a failed pipeline step now. */
  failed: number;
  /** D-192: items stuck past the owner's threshold (null threshold = off). */
  stuck: StuckItem[];
  stuckAfterHours: number | null;
  /** Dated items whose date has passed while their post is not scheduled, and where they are listed. */
  pastDue: number;
  pastDueHref: string;
  /** Drafts the checks passed that wait for a person (pipeline state ready_for_review). */
  readyToReview: number;
  /**
   * D-219: articles pushed from Git that have no date. Git items are never dated automatically (D-199), so they wait
   * under Unscheduled, which the landing tab (Scheduled) does not show; this row is how they are found.
   */
  gitUndated?: { id: string; title: string; href: string }[];
  gitUndatedHref?: string;
  /** D-291: live posts whose lab-verified commands broke at the weekly re-verification (the post itself is unchanged). */
  reverifyBroken?: BrokenPost[];
  /** D-299: live posts whose commands still pass but printed something else than their golden output (a warning). */
  reverifyDrift?: DriftPost[];
  /** D-356: live articles content maintenance found outdated, with a moved or broken reference, or a correction waiting. */
  maintenance?: MaintenanceAttention[];
  policyHref: string;
  stuckHref: string;
  /** KAN-162: where the emergency control is (the Calendar's Emergency control panel). */
  modeHref?: string;
  /** Where the failed items and the drafts waiting for review are listed (the Calendar's own filters since D-306). */
  failedHref?: string;
  reviewHref?: string;
};

type Row = { id: string; tone: "danger" | "warning" | "info"; text: ReactNode; action: ReactNode; detail?: ReactNode };

/** What needs a person, one row per kind (D-212). Pure, so the rows are tested without rendering. */
export function attentionRows(a: AttentionInput): Row[] {
  const rows: Row[] = [];
  const s = (n: number, one: string, many: string) => (n === 1 ? one : many);
  // KAN-162 (D-395): the emergency control is not Normal. First, since it overrides everything below.
  if (a.settings.mode !== "normal")
    rows.push({
      id: "mode",
      tone: "danger",
      text: (
        <>
          <strong className="font-semibold">Emergency control: {MODE_LABELS[a.settings.mode]}</strong>
          {a.settings.modeReason ? ` (${a.settings.modeReason})` : ""}. {MODE_HELP[a.settings.mode]}
        </>
      ),
      action: <Link className="font-medium underline" href={a.modeHref ?? "/admin/calendar?panels=planner,control#emergency-control"}>Change it</Link>,
    });
  if (a.settings.paused)
    rows.push({
      id: "paused",
      tone: "danger",
      text: (
        <>
          <strong className="font-semibold">Automatic publishing is paused</strong>
          {a.settings.pauseReason ? `: ${a.settings.pauseReason}` : "."} Posts the automation scheduled wait; posts a person scheduled still go out.
          {a.settings.pauseStopsWork ? " Automatic writing and images wait too." : ""}
        </>
      ),
      action: <PauseAutomationButton paused />,
    });
  if (a.settings.policy === null)
    rows.push({
      id: "policy",
      tone: "warning",
      text: <>No publishing policy is chosen, so nothing is scheduled or published automatically.</>,
      action: <Link className="font-medium underline" href={a.policyHref}>Choose one</Link>,
    });
  if (a.failed > 0)
    rows.push({
      id: "failed",
      tone: "danger",
      text: <>{a.failed} {s(a.failed, "item is", "items are")} at a failed step.</>,
      action: <Link className="font-medium underline" href={a.failedHref ?? "/admin/calendar?status=failed#list-h"}>Show {s(a.failed, "it", "them")}</Link>,
    });
  if (a.stuckAfterHours !== null && a.stuck.length > 0) {
    const shown = a.stuck.slice(0, 10);
    rows.push({
      id: "stuck",
      tone: "warning",
      text: (
        <>
          {a.stuck.length} {s(a.stuck.length, "item has", "items have")} been stuck for more than {a.stuckAfterHours} hour{a.stuckAfterHours === 1 ? "" : "s"}.{" "}
          <Link className="underline" href={a.stuckHref}>Threshold</Link>
        </>
      ),
      action: <Link className="font-medium underline" href={a.failedHref ?? "/admin/calendar?status=failed#list-h"}>Show failed items</Link>,
      detail: (
        <details className="mt-1">
          <summary className="cursor-pointer text-xs">Which</summary>
          <ul className="mt-1 space-y-1 text-xs">
            {shown.map((i) => (
              <li key={i.id} className="[overflow-wrap:anywhere]">
                <Link className="font-medium underline" href={i.href}>{i.title}</Link> · {i.kind === "failed" ? "failed: " : ""}
                {i.step} for {i.hours} h{i.reason ? ` · ${i.reason.slice(0, 240)}` : ""}
              </li>
            ))}
            {a.stuck.length > shown.length && <li>…and {a.stuck.length - shown.length} more on the Pipeline.</li>}
          </ul>
        </details>
      ),
    });
  }
  const broken = a.reverifyBroken ?? [];
  if (broken.length > 0) {
    const shown = broken.slice(0, 10);
    rows.push({
      id: "reverify",
      tone: "danger",
      text: (
        <>
          {broken.length} live {s(broken.length, "post has", "posts have")} commands that passed the lab before and fail now (weekly re-verification). {s(broken.length, "It stays", "They stay")} published and unchanged: fix the article, then press Re-verify in the editor.
        </>
      ),
      action: <Link className="font-medium underline" href={broken[0]!.href}>Open {broken.length === 1 ? "it" : "the first"}</Link>,
      detail: (
        <details className="mt-1">
          <summary className="cursor-pointer text-xs">Which</summary>
          <ul className="mt-1 space-y-1 text-xs">
            {shown.map((i) => (
              <li key={i.id} className="[overflow-wrap:anywhere]">
                <Link className="font-medium underline" href={i.href}>{i.title}</Link> · {i.broken} {s(i.broken, "command", "commands")} broke{i.first ? `: ${i.first}` : ""}
              </li>
            ))}
            {broken.length > shown.length && <li>…and {broken.length - shown.length} more.</li>}
          </ul>
        </details>
      ),
    });
  }
  const drift = a.reverifyDrift ?? [];
  if (drift.length > 0) {
    const shown = drift.slice(0, 10);
    rows.push({
      id: "reverify-drift",
      tone: "warning",
      text: (
        <>
          {drift.length} live {s(drift.length, "post has", "posts have")} commands that still work but printed something else than their last good lab output (weekly re-verification). Check the new output in the editor: accept it, or fix the article.
        </>
      ),
      action: <Link className="font-medium underline" href={drift[0]!.href}>Open {drift.length === 1 ? "it" : "the first"}</Link>,
      detail: (
        <details className="mt-1">
          <summary className="cursor-pointer text-xs">Which</summary>
          <ul className="mt-1 space-y-1 text-xs">
            {shown.map((i) => (
              <li key={i.id} className="[overflow-wrap:anywhere]">
                <Link className="font-medium underline" href={i.href}>{i.title}</Link> · {i.drift} {s(i.drift, "command prints", "commands print")} something else{i.first ? `: ${i.first}` : ""}
              </li>
            ))}
            {drift.length > shown.length && <li>…and {drift.length - shown.length} more.</li>}
          </ul>
        </details>
      ),
    });
  }
  const maint = a.maintenance ?? [];
  if (maint.length > 0) {
    const shown = maint.slice(0, 10);
    const waiting = maint.filter((m) => m.status === "awaiting_approval").length;
    rows.push({
      id: "maintenance",
      tone: "warning",
      text: (
        <>
          {maint.length} live {s(maint.length, "article needs", "articles need")} maintenance (content maintenance){waiting ? `, ${waiting} with a tested correction waiting for your approval` : ""}. Nothing changes in a live article until you approve a correction.
        </>
      ),
      action: <Link className="font-medium underline" href={maint[0]!.href}>Open {maint.length === 1 ? "it" : "the first"}</Link>,
      detail: (
        <details className="mt-1">
          <summary className="cursor-pointer text-xs">Which</summary>
          <ul className="mt-1 space-y-1 text-xs">
            {shown.map((i) => (
              <li key={i.id} className="[overflow-wrap:anywhere]">
                <Link className="font-medium underline" href={i.href}>{i.title}</Link> · {i.label}{i.reason ? `: ${i.reason}` : ""}
              </li>
            ))}
            {maint.length > shown.length && <li>…and {maint.length - shown.length} more.</li>}
          </ul>
        </details>
      ),
    });
  }
  if (a.pastDue > 0)
    rows.push({
      id: "past",
      tone: "warning",
      text: <>{a.pastDue} {s(a.pastDue, "item is", "items are")} past {s(a.pastDue, "its", "their")} date and not scheduled: choose a new date, finish the draft or delete the idea.</>,
      action: <Link className="font-medium underline" href={a.pastDueHref}>Show {s(a.pastDue, "it", "them")}</Link>,
    });
  const git = a.gitUndated ?? [];
  if (git.length > 0) {
    const shown = git.slice(0, 10);
    rows.push({
      id: "git",
      tone: "info",
      text: (
        <>
          {git.length} {s(git.length, "article", "articles")} pushed from Git {s(git.length, "has", "have")} no date yet, so {s(git.length, "it is", "they are")} listed under Unscheduled, not here: give {s(git.length, "it", "each")} a date with Schedule.
        </>
      ),
      action: <Link className="font-medium underline" href={a.gitUndatedHref ?? "?phase=unscheduled&source=git"}>Show {s(git.length, "it", "them")}</Link>,
      detail: (
        <details className="mt-1">
          <summary className="cursor-pointer text-xs">Which</summary>
          <ul className="mt-1 space-y-1 text-xs">
            {shown.map((i) => (
              <li key={i.id} className="[overflow-wrap:anywhere]">
                <Link className="font-medium underline" href={i.href}>{i.title}</Link>
              </li>
            ))}
            {git.length > shown.length && <li>…and {git.length - shown.length} more under Unscheduled.</li>}
          </ul>
        </details>
      ),
    });
  }
  if (a.readyToReview > 0)
    rows.push({
      id: "review",
      tone: "info",
      text: <>{a.readyToReview} {s(a.readyToReview, "draft is", "drafts are")} ready for your review.</>,
      action: <Link className="font-medium underline" href={a.reviewHref ?? "/admin/calendar?status=awaiting_review#list-h"}>Review {s(a.readyToReview, "it", "them")}</Link>,
    });
  return rows;
}

const TONE: Record<Row["tone"], string> = {
  danger: "border-l-danger",
  warning: "border-l-warning",
  info: "border-l-accent",
};

/**
 * Needs attention (D-212): one card instead of the automation, stuck-items and past-date banners, one row per kind with
 * its count and one action. Nothing is drawn when nothing needs a person.
 */
export function NeedsAttention(props: AttentionInput) {
  const rows = attentionRows(props);
  if (!rows.length) return null;
  return (
    <section aria-labelledby="attention-h" role="status" className="mb-4 rounded-xl border border-line bg-surface p-4 shadow-sm sm:p-5">
      <h2 id="attention-h" className="text-base font-semibold text-fg">
        Needs attention
      </h2>
      <ul className="mt-2 space-y-2">
        {rows.map((r) => (
          <li key={r.id} data-attention={r.id} className={`rounded-md border-l-4 bg-surface-muted px-3 py-2 text-sm text-fg ${TONE[r.tone]}`}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <p className="min-w-0 flex-1">{r.text}</p>
              <span className="shrink-0">{r.action}</span>
            </div>
            {r.detail}
          </li>
        ))}
      </ul>
    </section>
  );
}
