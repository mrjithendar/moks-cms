import Link from "@/components/admin/AdminLink";
import { Alert } from "@/components/ui/form";
import type { QualitySummary as Summary } from "@/lib/editorial/quality/report";

/**
 * The post's latest quality check in one box (Phase 11, D-350): critical failures first (they hold approval and
 * publishing whatever the score), then the score and the claims that still block. The full report, the claims and the
 * section rewrites are on the Calendar record.
 */
export function QualitySummary({ summary }: { summary: Summary }) {
  const { blockers, blockingClaims, score, current, calendarId, status } = summary;
  const blocked = blockers.length > 0 || blockingClaims > 0;
  const tone = status === "running" ? "info" : blocked || summary.readiness !== "ready_for_review" ? "error" : "success";
  return (
    <Alert tone={tone}>
      <p className="font-medium">
        {status === "running"
          ? "Quality check running."
          : blocked
            ? "Quality check: approval and publishing are held."
            : summary.readiness === "ready_for_review"
              ? "Quality check passed."
              : "Quality check: some mandatory checks did not pass."}
        {score !== null && status !== "running" ? ` Score ${score}/100 (a summary; it never overrides a failed check).` : ""}
        {!current && " These results are about an earlier version: saving checks it again."}
      </p>
      {blockers.length > 0 && (
        <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">
          {blockers.map((b) => (
            <li key={b.checkId}>
              <span className="font-medium">{b.label}</span>: {b.explanation}
            </li>
          ))}
        </ul>
      )}
      {blockingClaims > 0 && (
        <p className="mt-1 text-sm">
          {blockingClaims} factual claim{blockingClaims === 1 ? "" : "s"} without evidence. Add the source or Lab output, change the sentence, or accept it after checking it yourself.
        </p>
      )}
      {calendarId && (
        <p className="mt-1 text-sm">
          <Link className="underline" href={`/admin/calendar?open=c:${calendarId}`}>
            Open the quality report and claims
          </Link>
        </p>
      )}
    </Alert>
  );
}
