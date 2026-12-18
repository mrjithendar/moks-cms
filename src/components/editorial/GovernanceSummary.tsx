/**
 * Editorial → Calendar → Publication (D-354): the item's publishing status in the governance policy's words (one of
 * the ten: Draft … Archived) and its immutable publishing record, newest first. Pure, so the panel and the tests
 * share it; the server already decides the status and sends the words.
 */
export type GovernanceData = {
  status: string;
  label: string;
  audit: { id: string; event: string; actor: string; postVersion: number | null; detail: Record<string, unknown>; at: string }[];
};

const TONE: Record<string, string> = {
  published: "text-emerald-700 dark:text-emerald-300",
  approved: "text-emerald-700 dark:text-emerald-300",
  failed: "text-red-700 dark:text-red-300",
  changes_requested: "text-amber-700 dark:text-amber-300",
};

/** The status line, shown first in the panel. */
export function GovernanceStatusLine({ governance }: { governance: Pick<GovernanceData, "status" | "label"> }) {
  return (
    <p>
      <span className="text-fg-subtle">Publishing status: </span>
      <span data-status={governance.status} className={`font-medium ${TONE[governance.status] ?? "text-fg"}`}>
        {governance.label}
      </span>
    </p>
  );
}

/** The immutable publishing record, newest first, shown after the lifecycle history. Nothing when it is empty. */
export function PublishingRecord({ audit, eventLabels, formatAt }: { audit: GovernanceData["audit"]; eventLabels: Record<string, string>; formatAt: (iso: string) => string }) {
  if (audit.length === 0) return null;
  return (
    <div>
      <p className="font-medium text-fg">Publishing record</p>
      <ol className="space-y-0.5">
        {audit.map((r) => (
          <li key={r.id}>
            {formatAt(r.at)} · {eventLabels[r.event] ?? r.event} · {r.actor}
            {r.postVersion !== null ? ` · version ${r.postVersion}` : ""}
            {typeof r.detail?.reason === "string" && r.detail.reason ? ` · ${r.detail.reason}` : ""}
          </li>
        ))}
      </ol>
    </div>
  );
}
