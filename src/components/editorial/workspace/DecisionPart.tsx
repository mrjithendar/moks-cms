import Link from "@/components/admin/AdminLink";
import { ApiButton } from "@/components/seo/ApiButton";
import { DECISION_LABELS } from "@/lib/editorial/decision";
import type { StoredDecision } from "@/lib/editorial/decision-store";

/**
 * KAN-163 (D-386): the item's content decision in its Calendar details, with the one action that fits it. A topic's
 * decision is shown as it was made at validation; an article's (decided by the daily maintenance scan) can be proposed,
 * and a merge or retire proposal waits for an admin's confirmation. Nothing here unpublishes or redirects anything.
 */

const INPUT_LABELS: Record<string, string> = {
  ageDays: "Days since publication",
  clicks28: "Clicks, first 28 days",
  clicks56: "Clicks, days 29–56",
  clicksKept: "Share of clicks kept",
  latestClicks: "Clicks, latest window",
  latestImpressions: "Impressions, latest window",
  latestPosition: "Average position, latest window",
  sharedQueries: "Search queries shared with another article",
  maintenance: "Maintenance status",
  verificationFailures: "Failed verification checks",
  referringDomains: "Sites linking to it",
  validationStatus: "Validation",
  verdict: "Search Console verdict",
  intentOverlap: "Intent overlap",
  intentScore: "Intent overlap score",
};

/** Where a proposal's suggestion is listed (the review queue's category filter). */
const REC_CATEGORY: Partial<Record<StoredDecision["decision"], string>> = { update: "content_update", expand: "striking_distance", refresh: "content_decay", merge: "cannibalization" };

const shown = (v: string | number | boolean | null) => (v === null ? "not measured" : typeof v === "boolean" ? (v ? "yes" : "no") : String(v));

export function decisionTitle(d: StoredDecision): string {
  const p = d.proposal;
  const state = p && p.decision === d.decision ? (p.state === "awaiting_confirmation" ? " (awaiting confirmation)" : p.state === "proposed" ? " (proposed)" : p.state === "confirmed" ? " (confirmed)" : "") : "";
  return `Content decision: ${DECISION_LABELS[d.decision]}${state}`;
}

export function DecisionPart({ calendarId, d, tz }: { calendarId: string | null; d: StoredDecision; tz: string }) {
  const url = calendarId ? `/api/admin/editorial/items/${encodeURIComponent(calendarId)}/decision` : null;
  const p = d.proposal && d.proposal.decision === d.decision ? d.proposal : null;
  const open = p && (p.state === "proposed" || p.state === "awaiting_confirmation");
  const canPropose = !!url && d.subject === "article" && d.decision !== "create" && !!d.postId && !open && p?.state !== "confirmed";
  const rows = Object.entries(d.inputs).filter(([k]) => k in INPUT_LABELS);
  return (
    <div className="space-y-2">
      <p className="text-fg">{d.reason}</p>
      {d.needsConfirmation && <p>Merge and retire are proposals only: an admin confirms, and nothing is unpublished, merged or redirected automatically. Do that by hand in Content once confirmed.</p>}
      {rows.length > 0 && (
        <dl className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
          {rows.map(([k, v]) => (
            <div key={k} className="flex min-w-0 justify-between gap-2">
              <dt className="truncate">{INPUT_LABELS[k]}</dt>
              <dd className="shrink-0 text-fg">{shown(v)}</dd>
            </div>
          ))}
        </dl>
      )}
      {d.at && <p className="text-xs">Decided {new Date(d.at).toLocaleString("en-GB", { timeZone: tz, day: "numeric", month: "short", year: "numeric" })} ({d.subject === "article" ? "from the published article" : "at topic validation"}).</p>}
      {p && (
        <p>
          {p.state === "awaiting_confirmation" ? "Proposed, waiting for an admin to confirm." : p.state === "proposed" ? "Proposed." : p.state === "confirmed" ? `Confirmed by ${p.confirmedBy ?? "an admin"}.` : "Proposal dismissed."}
          {p.recommendationId && (
            <>
              {" "}
              <Link href={`/admin/recommendations?category=${REC_CATEGORY[p.decision] ?? ""}`} className="underline">
                Open the suggestions
              </Link>
            </>
          )}
        </p>
      )}
      {url && (canPropose || open) && (
        <div className="flex flex-wrap gap-2">
          {canPropose && (
            <ApiButton
              url={url}
              body={{ action: "propose" }}
              label={`Propose ${DECISION_LABELS[d.decision].toLowerCase()}`}
              confirm={d.needsConfirmation ? `Propose to ${d.decision} this article? An admin confirms before anything is done, and nothing is changed automatically.` : undefined}
            />
          )}
          {open && p!.state === "awaiting_confirmation" && <ApiButton url={url} body={{ action: "confirm" }} label="Confirm" variant="primary" confirm={`Confirm the ${d.decision} proposal? This records your confirmation only; do the ${d.decision} by hand in Content.`} />}
          {open && <ApiButton url={url} body={{ action: "dismiss" }} label="Dismiss" />}
        </div>
      )}
    </div>
  );
}
