"use client";

import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import { Button } from "@/components/ui/form";
import { GovernanceStatusLine, PublishingRecord, type GovernanceData } from "./GovernanceSummary";
import { ChecklistView, type ChecklistData, type RequestData } from "./ReadinessChecklist";

/**
 * Editorial → Pipeline: one item's publication (D-181). Loaded when opened: the five lifecycle fields, each
 * publication requirement that is not met (in words), the publication attempts with their live checks, the lifecycle
 * history, and the person actions (approve, reject with a reason, mark the topic validated with a reason, retry,
 * cancel, check the live page again). The server decides every action again; a refused one shows why.
 * D-192: the readiness checklist (the seven requirements for Publish now, each ok / waiting / blocked), Publish now
 * (disabled only while something is blocked, with the reason as its hint; queued when it only waits for images, checks
 * or the draft) and a pending publish request with Withdraw.
 * D-354: Roll back to an earlier version this item published (a reason is asked; the live check runs again), and the
 * publishing status in the governance policy's words with the immutable publishing record (GovernanceSummary.tsx).
 */
type Reason = { code: string; requirement: number; kind: "wait" | "hold" | "refuse"; message: string };
type Attempt = { id: string; attempt: number; trigger: string; executor: string; status: string; requestedBy: string | null; publicUrl: string | null; publishedAt: string | null; createdAt: string; error: string | null; verification: { state: string; attempts: number; checks?: { key: string; ok: boolean; detail: string }[] } | null };
type Event = { id: number; field: string; from: string | null; to: string; actor: string; reason: string | null; at: string; detail: Record<string, unknown> };
type View = {
  lifecycle: Record<string, unknown> & { approval: { by: string; at: string; source: string; current: boolean } | null; rejection: { by: string; reason: string | null } | null; validationOverride: { by: string; reason: string } | null; cancellation: { by: string; reason: string | null } | null; publicationUrl: string | null };
  eligibility: { eligible: boolean; reasons: Reason[] };
  publications: Attempt[];
  events: Event[];
  requireApproval: boolean;
  checklist: ChecklistData;
  request: RequestData;
  actions: { approve: boolean; reject: boolean; validate: boolean; retry: boolean; cancel: boolean; verify: boolean; publish: boolean; withdraw: boolean; rollback: boolean };
  rollback: { currentVersion: number | null; targets: { version: number; at: string; by: string }[] };
  governance: GovernanceData;
  labels: { fields: Record<string, string>; states: Record<string, Record<string, string>>; audit: Record<string, string> };
};

const FIELDS = ["topic", "validation", "draft", "asset", "publication"] as const;
const at = (iso: string | null, tz: string) => (iso ? new Date(iso).toLocaleString("en-GB", { timeZone: tz, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : "");

export function PublicationPanel({ id, timeZone }: { id: string; timeZone: string }) {
  const router = useRouter();
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const url = `/api/admin/editorial/items/${id}/publication`;

  const load = useCallback(async () => {
    setError(null);
    const res = await fetch(url, { cache: "no-store" });
    const data = (await res.json().catch(() => ({}))) as View & { error?: string };
    if (!res.ok) setError(data.error ?? `HTTP ${res.status}`);
    else setView(data);
  }, [url]);

  const act = async (action: string, extra: Record<string, unknown> = {}) => {
    setBusy(action);
    setMsg(null);
    try {
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ...extra }) });
      const data = (await res.json().catch(() => ({}))) as { error?: string; issues?: string[]; verification?: { state: string } | null; queued?: { message: string } | null; restoredVersion?: number; version?: number };
      if (!res.ok) setMsg({ ok: false, text: [data.error ?? `HTTP ${res.status}`, ...(data.issues ?? [])].join(" ") });
      else if (data.restoredVersion !== undefined) setMsg({ ok: true, text: `Rolled back to version ${data.restoredVersion} (now version ${data.version}).${data.verification ? ` Live check: ${data.verification.state}.` : ""}` });
      else setMsg({ ok: true, text: data.queued ? `Queued: ${data.queued.message}` : data.verification ? `Live check: ${data.verification.state}.` : "Done." });
      await load();
      router.refresh();
    } catch {
      setMsg({ ok: false, text: "Network error." });
    } finally {
      setBusy(null);
    }
  };

  const withReason = (action: string, question: string, required: boolean) => {
    const reason = window.prompt(question);
    if (reason === null) return;
    if (required && !reason.trim()) return setMsg({ ok: false, text: "A reason is required." });
    void act(action, { reason: reason.trim() || null });
  };

  const rollback = (version: number) => {
    const reason = window.prompt(`Roll the live post back to version ${version}? It goes live at once as a new version, with your approval. Why?`);
    if (reason === null) return;
    if (!reason.trim()) return setMsg({ ok: false, text: "A reason is required." });
    void act(`rollback-${version}`, { action: "rollback", version, expectedVersion: view?.rollback.currentVersion, reason: reason.trim() });
  };

  const label = (field: string, state: string | null) => (state ? (view?.labels.states[field]?.[state] ?? state) : "—");

  return (
    <details
      className="text-xs text-fg-muted"
      onToggle={(e) => {
        if ((e.currentTarget as HTMLDetailsElement).open && !view) void load();
      }}
    >
      <summary className="cursor-pointer">Publication</summary>
      <div className="mt-2 space-y-3 border-l border-line pl-3">
        {error && <p className="text-red-700 dark:text-red-300">{error}</p>}
        {!view && !error && <p>Loading…</p>}
        {view && (
          <>
            <GovernanceStatusLine governance={view.governance} />
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-5">
              {FIELDS.map((f) => (
                <div key={f}>
                  <dt className="text-fg-subtle">{view.labels.fields[f] ?? f}</dt>
                  <dd className="font-medium text-fg">{label(f, String(view.lifecycle[f] ?? ""))}</dd>
                </div>
              ))}
            </dl>
            <p>
              {view.lifecycle.approval
                ? `Approved by ${view.lifecycle.approval.by} ${at(view.lifecycle.approval.at, timeZone)} (${view.lifecycle.approval.source})${view.lifecycle.approval.current ? "" : ", but the post changed since: it needs a new approval"}.`
                : view.requireApproval
                  ? "Not approved yet: a person's approval is required to publish (Settings → Publishing)."
                  : "No approval recorded (not required: Settings → Publishing)."}
              {view.lifecycle.validationOverride && ` Topic marked validated by ${view.lifecycle.validationOverride.by}: ${view.lifecycle.validationOverride.reason}.`}
              {view.lifecycle.rejection && ` Rejected by ${view.lifecycle.rejection.by}${view.lifecycle.rejection.reason ? `: ${view.lifecycle.rejection.reason}` : ""}.`}
              {view.lifecycle.cancellation && ` Publication cancelled by ${view.lifecycle.cancellation.by}${view.lifecycle.cancellation.reason ? `: ${view.lifecycle.cancellation.reason}` : ""}.`}
              {view.lifecycle.publicationUrl && (
                <>
                  {" "}
                  Live at{" "}
                  <a className="underline" href={view.lifecycle.publicationUrl}>
                    {view.lifecycle.publicationUrl}
                  </a>
                  .
                </>
              )}
            </p>
            <ChecklistView checklist={view.checklist} request={view.request} />
            {view.lifecycle.publication === "scheduled" && !view.eligibility.eligible && (
              <p className="text-fg-muted">At its scheduled time: {view.eligibility.reasons.map((r) => r.message).join(" · ")}</p>
            )}
            <div className="flex flex-wrap gap-2">
              {view.actions.publish && (
                <span title={view.checklist.blocked ? (view.checklist.hint ?? undefined) : undefined}>
                  <Button type="button" size="sm" loading={busy === "publish"} disabled={view.checklist.blocked} onClick={() => void act("publish")}>
                    Publish now
                  </Button>
                </span>
              )}
              {view.actions.withdraw && (
                <Button type="button" size="sm" variant="ghost" loading={busy === "withdraw"} onClick={() => void act("withdraw")}>
                  Withdraw publish request
                </Button>
              )}
              {view.actions.approve && (
                <Button type="button" size="sm" loading={busy === "approve"} onClick={() => void act("approve")}>
                  Approve for publication
                </Button>
              )}
              {view.actions.validate && (
                <Button type="button" size="sm" variant="secondary" loading={busy === "validate"} onClick={() => withReason("validate", "Why does this topic count as validated?", true)}>
                  Mark topic validated
                </Button>
              )}
              {view.actions.reject && (
                <Button type="button" size="sm" variant="secondary" loading={busy === "reject"} onClick={() => withReason("reject", "Why is the draft rejected? (the writer sees this)", true)}>
                  Reject draft
                </Button>
              )}
              {view.actions.retry && (
                <Button type="button" size="sm" variant="secondary" loading={busy === "retry"} onClick={() => void act("retry")}>
                  Retry publishing
                </Button>
              )}
              {view.actions.cancel && (
                <Button type="button" size="sm" variant="ghost" loading={busy === "cancel"} onClick={() => withReason("cancel", "Cancel this publication? The post goes back to draft. Reason (optional):", false)}>
                  Cancel publication
                </Button>
              )}
              {view.actions.verify && (
                <Button type="button" size="sm" variant="ghost" loading={busy === "verify"} onClick={() => void act("verify")}>
                  Check live page
                </Button>
              )}
            </div>
            {view.actions.rollback && (
              <div>
                <p className="font-medium text-fg">Earlier published versions</p>
                <ul className="space-y-1">
                  {view.rollback.targets.map((t) => (
                    <li key={t.version} className="flex flex-wrap items-center gap-2">
                      <span>
                        Version {t.version} · {at(t.at, timeZone)} · {t.by}
                      </span>
                      <Button type="button" size="sm" variant="ghost" loading={busy === `rollback-${t.version}`} onClick={() => rollback(t.version)}>
                        Roll back to this version
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {msg && (
              <p role="status" className={msg.ok ? "text-emerald-700 dark:text-emerald-300" : "text-red-700 dark:text-red-300"}>
                {msg.text}
              </p>
            )}
            {view.publications.length > 0 && (
              <div>
                <p className="font-medium text-fg">Attempts</p>
                <ol className="space-y-0.5">
                  {view.publications.map((p) => (
                    <li key={p.id}>
                      #{p.attempt} · {at(p.createdAt, timeZone)} · {p.trigger} · {p.executor === "flow" ? "publish_flow" : "web app"} · {p.status}
                      {p.requestedBy ? ` · ${p.requestedBy}` : ""}
                      {p.verification && p.verification.state !== "pending" ? ` · live check ${p.verification.state}` : ""}
                      {p.verification?.checks?.some((c) => !c.ok) ? ` (${p.verification.checks.filter((c) => !c.ok).map((c) => `${c.key}: ${c.detail}`).join("; ")})` : ""}
                      {p.error ? ` · ${p.error}` : ""}
                    </li>
                  ))}
                </ol>
              </div>
            )}
            {view.events.length > 0 && (
              <div>
                <p className="font-medium text-fg">Lifecycle history</p>
                <ol className="space-y-0.5">
                  {view.events.map((e) => (
                    <li key={e.id}>
                      {at(e.at, timeZone)} · {view.labels.fields[e.field] ?? e.field}: {e.from === e.to ? label(e.field, e.to) : `${label(e.field, e.from)} → ${label(e.field, e.to)}`} · {e.actor}
                      {e.reason ? ` · ${e.reason}` : ""}
                      {e.detail?.outOfOrder ? " · (out of order)" : ""}
                    </li>
                  ))}
                </ol>
              </div>
            )}
            <PublishingRecord audit={view.governance.audit} eventLabels={view.labels.audit} formatAt={(iso) => at(iso, timeZone)} />
          </>
        )}
      </div>
    </details>
  );
}
