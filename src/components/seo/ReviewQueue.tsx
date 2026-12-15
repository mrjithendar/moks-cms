"use client";

import Link from "@/components/admin/AdminLink";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Dialog } from "@/components/admin/Dialog";
import { Table, td, th } from "@/components/admin/ui";
import { Alert, Button, buttonClass } from "@/components/ui/form";
import { PriorityBadge, StatusBadge } from "./badges";

export type QueueItem = {
  id: string;
  title: string;
  path: string;
  collection: string;
  status: string;
  categories: string[];
  changeCount: number;
  accepted: number;
  breakdown: string;
  priority: number;
  band: string;
  evidence: string[];
  generatedAt: string | null;
  createdAt: string;
  reviewMinutes: number;
  failureReason: string | null;
  errorFlags: number;
  inBatch: boolean;
  /** v3: "new_article" drafts come from the editorial crew. */
  kind?: string;
  /** News desk drafts: job, selection score, age (news gets stale). */
  news?: { job: string; score: number | null; mode: string; ageHours: number } | null;
  /** The latest CrewAI flow run for this draft (status + current step), from seo_flow_runs. */
  agent?: { status: string; node: string | null; outcome: string | null } | null;
};

/** Drafts that can be ticked: regenerated (waiting or failed) or rejected (also scheduled). */
const SELECTABLE = ["ready_for_review", "generation_failed", "scheduled"];

const ago = (iso: string | null) => {
  if (!iso) return "—";
  const d = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 86_400_000));
  return d === 0 ? "today" : d === 1 ? "yesterday" : `${d} days ago`;
};

/**
 * The review queue as a table with aligned columns (Title, Kind, Status, Priority, Changes, Updated and Open); on a narrow
 * screen it scrolls sideways inside its frame. Selected drafts can be rejected or regenerated together; approving is
 * always one article at a time, from its diff view.
 */
export function ReviewQueue({ items }: { items: QueueItem[] }) {
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const selectable = items.filter((i) => SELECTABLE.includes(i.status));
  const allTicked = selected.size > 0 && selected.size === selectable.length;
  const tickAll = (on: boolean) => setSelected(on ? new Set(selectable.map((i) => i.id)) : new Set());
  const toggle = (id: string) => setSelected((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  });

  async function bulkRegenerate() {
    const ids = [...selected].filter((id) => items.find((i) => i.id === id && ["ready_for_review", "generation_failed"].includes(i.status)));
    if (!ids.length) return setMsg({ ok: false, text: "Only drafts waiting for review or failed can be regenerated." });
    if (!window.confirm(`Regenerate ${ids.length} draft${ids.length === 1 ? "" : "s"}? Their pending changes are replaced by a fresh AI review (a model cost each).`)) return;
    setBusy(true);
    const res = await fetch("/api/admin/seo/review/bulk-regenerate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: ids.slice(0, 25) }) }).catch(() => null);
    const data = (await res?.json().catch(() => ({}))) as { regenerated?: number; skipped?: { reason: string }[]; error?: string };
    setBusy(false);
    if (res?.ok) {
      setMsg({ ok: true, text: `Regenerating ${data.regenerated} draft${data.regenerated === 1 ? "" : "s"}.${data.skipped?.length ? ` ${data.skipped.length} skipped: ${data.skipped[0]!.reason}` : ""}` });
      setSelected(new Set());
      router.refresh();
    } else setMsg({ ok: false, text: data.error ?? "Could not regenerate." });
  }

  async function bulkReject() {
    setBusy(true);
    const res = await fetch("/api/admin/seo/review/bulk-reject", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: [...selected], reason: reason || null }) }).catch(() => null);
    const data = (await res?.json().catch(() => ({}))) as { rejected?: number; error?: string };
    setBusy(false);
    setOpen(false);
    if (res?.ok) {
      setMsg({ ok: true, text: `Rejected ${data.rejected} draft${data.rejected === 1 ? "" : "s"}.` });
      setSelected(new Set());
      router.refresh();
    } else setMsg({ ok: false, text: data.error ?? "Could not reject." });
  }

  return (
    <div>
      {msg && <div className="mb-3"><Alert tone={msg.ok ? "success" : "error"}>{msg.text}</Alert></div>}
      {selectable.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-3 text-sm">
          <label className="flex min-h-11 items-center gap-2">
            <input type="checkbox" className="h-4 w-4" checked={allTicked} onChange={(e) => tickAll(e.target.checked)} />
            Select all
          </label>
          <Button variant="secondary" size="sm" disabled={!selected.size || busy} onClick={() => void bulkRegenerate()}>Regenerate {selected.size || ""} selected</Button>
          <Button variant="secondary" size="sm" disabled={!selected.size} onClick={() => setOpen(true)}>Reject {selected.size || ""} selected</Button>
          <span className="text-xs text-fg-subtle">Approval is per article, from its review page.</span>
        </div>
      )}
      <Table
        head={
          <tr>
            <th className={`${th} w-10`}>
              {selectable.length > 0 && <input type="checkbox" aria-label="Select all drafts" className="h-4 w-4" checked={allTicked} onChange={(e) => tickAll(e.target.checked)} />}
            </th>
            <th className={th}>Title</th>
            <th className={th}>Kind</th>
            <th className={th}>Status</th>
            <th className={th}>Priority</th>
            <th className={th}>Changes</th>
            <th className={th}>Updated</th>
            <th className={th}><span className="sr-only">Action</span></th>
          </tr>
        }
      >
        {items.map((i) => (
          <tr key={i.id}>
            <td className={`${td} w-10`}>
              {SELECTABLE.includes(i.status) && (
                <input type="checkbox" aria-label={`Select ${i.title}`} className="mt-0.5 h-4 w-4" checked={selected.has(i.id)} onChange={() => toggle(i.id)} />
              )}
            </td>
            <td className={`${td} min-w-72 max-w-xl`}>
              <Link href={`/admin/review/${i.id}`} className="font-semibold text-fg hover:underline [overflow-wrap:anywhere]">{i.title}</Link>
              <span className="block truncate text-xs text-fg-subtle">{i.path}</span>
              {i.evidence[0] && <span className="mt-1 line-clamp-2 block text-sm text-fg-muted">{i.evidence[0]}</span>}
              {i.status === "generation_failed" && i.failureReason && <span className="mt-1 block text-sm text-danger">{i.failureReason}</span>}
            </td>
            <td className={`${td} min-w-40`}>
              {i.news ? (
                <>
                  <span className="rounded-full bg-sky-100 px-2 py-0.5 text-xs font-semibold text-info-strong dark:bg-sky-400/15">News</span>
                  <span className="mt-1 block text-xs text-fg-subtle">
                    {i.news.job}{i.news.mode === "digest" ? " · digest" : ""}
                    {i.news.score !== null && <span className="tabular-nums"> · score {i.news.score.toFixed(2)}</span>}
                  </span>
                  <span className={`block text-xs ${i.news.ageHours >= 48 ? "font-medium text-warning-strong" : "text-fg-subtle"}`}>{i.news.ageHours < 1 ? "just now" : i.news.ageHours < 48 ? `${i.news.ageHours} h old` : `${Math.round(i.news.ageHours / 24)} days old: may be stale`}</span>
                </>
              ) : (
                <>
                  <span className="text-sm text-fg">{i.kind === "new_article" ? "New article" : "Optimisation"}</span>
                  {(i.kind === "new_article" || i.agent) && (
                    <span className="block text-xs text-fg-subtle">
                      {i.kind === "new_article" ? "Editorial crew" : "Optimization crew"}
                      {i.agent ? ` · ${i.agent.outcome === "draft_ready" ? "waiting for your review" : i.agent.status === "running" || i.agent.status === "queued" ? `working${i.agent.node ? ` (${i.agent.node.replace(/_/g, " ")})` : ""}` : (i.agent.outcome ?? i.agent.status).replace(/_/g, " ")}` : ""}
                    </span>
                  )}
                </>
              )}
            </td>
            <td className={`${td} whitespace-nowrap`}><StatusBadge status={i.status} /></td>
            <td className={`${td} whitespace-nowrap`}><PriorityBadge band={i.band} /></td>
            <td className={`${td} min-w-36`}>
              <span className="block font-medium text-fg tabular-nums">{i.changeCount ? `${i.changeCount} change${i.changeCount === 1 ? "" : "s"}` : i.status === "generating" ? (i.inBatch ? "In this week's batch…" : "Generating…") : "—"}</span>
              {i.breakdown && <span className="block text-xs text-fg-subtle">{i.breakdown}</span>}
              {i.errorFlags > 0 && <span className="block text-xs font-medium text-danger">{i.errorFlags} change{i.errorFlags === 1 ? " needs" : "s need"} attention</span>}
              {i.changeCount > 0 && <span className="block text-xs text-fg-subtle">~{i.reviewMinutes} min to review</span>}
            </td>
            <td className={`${td} whitespace-nowrap`}>{ago(i.generatedAt ?? i.createdAt)}</td>
            <td className={`${td} text-right`}>
              <Link href={`/admin/review/${i.id}`} className={buttonClass("secondary", "sm")} aria-label={`Open ${i.title}`}>Open</Link>
            </td>
          </tr>
        ))}
      </Table>
      <Dialog open={open} onClose={() => setOpen(false)} title={`Reject ${selected.size} draft${selected.size === 1 ? "" : "s"}?`} size="md" footer={<div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button><Button variant="danger" loading={busy} onClick={bulkReject}>Reject</Button></div>}>
        <p className="text-sm text-fg-muted">Nothing is published. The recommendations stay open, so a future draft can address them differently.</p>
        <label className="mt-3 grid gap-1 text-sm text-fg">Reason (optional, used to improve future drafts)
          <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={2000} className="rounded-md border border-line-strong bg-surface p-2 text-sm" />
        </label>
      </Dialog>
    </div>
  );
}
