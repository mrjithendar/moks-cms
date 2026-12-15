"use client";

import Link from "@/components/admin/AdminLink";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Dialog } from "@/components/admin/Dialog";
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
 * The review queue as one vertical card per draft (D-330; the owner, Dec 15: "make vertical end to end and add options
 * below, no horizontal scrolling"): the title and address, then its facts in one wrapping row (kind, status, priority,
 * changes, updated), then the note (a few lines, with Show more), then its options. Nothing scrolls sideways. Selected
 * drafts can be rejected or regenerated together; approving is always one article at a time, from its diff view.
 */
export function ReviewQueue({ items }: { items: QueueItem[] }) {
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const toggleNote = (id: string) =>
    setExpanded((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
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
        <div className="sticky top-chrome z-10 mb-3 flex flex-wrap items-center gap-3 rounded-xl border border-line bg-surface px-3 py-1 text-sm">
          <label className="flex min-h-11 items-center gap-2">
            <input type="checkbox" aria-label="Select all drafts" className="h-4 w-4" checked={allTicked} onChange={(e) => tickAll(e.target.checked)} />
            Select all
          </label>
          <Button variant="secondary" size="sm" disabled={!selected.size || busy} onClick={() => void bulkRegenerate()}>Regenerate {selected.size || ""} selected</Button>
          <Button variant="secondary" size="sm" disabled={!selected.size} onClick={() => setOpen(true)}>Reject {selected.size || ""} selected</Button>
          <span className="text-xs text-fg-subtle">Approval is per article, from its review page.</span>
        </div>
      )}
      <ul className="space-y-3" aria-label="Drafts to review">
        {items.map((i) => {
          const note = i.evidence[0];
          const long = !!note && note.length > 220;
          const shown = expanded.has(i.id);
          const kindText = i.news
            ? null
            : i.kind === "new_article" || i.agent
              ? `${i.kind === "new_article" ? "Editorial crew" : "Optimization crew"}${i.agent ? ` · ${i.agent.outcome === "draft_ready" ? "waiting for your review" : i.agent.status === "running" || i.agent.status === "queued" ? `working${i.agent.node ? ` (${i.agent.node.replace(/_/g, " ")})` : ""}` : (i.agent.outcome ?? i.agent.status).replace(/_/g, " ")}` : ""}`
              : null;
          return (
            <li key={i.id} className={`rounded-xl border bg-surface p-4 shadow-sm ${selected.has(i.id) ? "border-accent ring-1 ring-accent" : "border-line"}`}>
              <div className="flex items-start gap-3">
                {SELECTABLE.includes(i.status) ? (
                  <input type="checkbox" aria-label={`Select ${i.title}`} className="mt-1 h-4 w-4 shrink-0" checked={selected.has(i.id)} onChange={() => toggle(i.id)} />
                ) : (
                  <span aria-hidden="true" className="w-4 shrink-0" />
                )}
                <div className="min-w-0 flex-1">
                  <Link href={`/admin/review/${i.id}`} className="font-semibold text-fg hover:underline [overflow-wrap:anywhere]">{i.title}</Link>
                  <span className="block text-xs text-fg-subtle [overflow-wrap:anywhere]">{i.path}</span>

                  <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs" data-facts="">
                    {i.news ? (
                      <span className="rounded-full bg-sky-100 px-2 py-0.5 font-semibold text-info-strong dark:bg-sky-400/15">News</span>
                    ) : (
                      <span className="font-medium text-fg">{i.kind === "new_article" ? "New article" : "Optimisation"}</span>
                    )}
                    <StatusBadge status={i.status} />
                    <PriorityBadge band={i.band} />
                    <span className="font-medium tabular-nums text-fg">{i.changeCount ? `${i.changeCount} change${i.changeCount === 1 ? "" : "s"}` : i.status === "generating" ? (i.inBatch ? "In this week's batch…" : "Generating…") : "No changes yet"}</span>
                    <span className="text-fg-subtle">Updated {ago(i.generatedAt ?? i.createdAt)}</span>
                  </div>

                  {(kindText || i.news || i.breakdown || i.changeCount > 0 || i.errorFlags > 0) && (
                    <p className="mt-1 text-xs text-fg-subtle">
                      {[
                        kindText,
                        i.news ? `${i.news.job}${i.news.mode === "digest" ? " · digest" : ""}${i.news.score !== null ? ` · score ${i.news.score.toFixed(2)}` : ""} · ${i.news.ageHours < 1 ? "just now" : i.news.ageHours < 48 ? `${i.news.ageHours} h old` : `${Math.round(i.news.ageHours / 24)} days old: may be stale`}` : null,
                        i.breakdown || null,
                        i.changeCount > 0 ? `~${i.reviewMinutes} min to review` : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                      {i.errorFlags > 0 && <span className="font-medium text-danger"> · {i.errorFlags} change{i.errorFlags === 1 ? " needs" : "s need"} attention</span>}
                    </p>
                  )}

                  {note && (
                    <div className="mt-2 text-sm text-fg-muted">
                      <p className={`[overflow-wrap:anywhere] ${long && !shown ? "line-clamp-3" : ""}`}>{note}</p>
                      {long && (
                        <button type="button" className="mt-0.5 text-xs font-medium text-accent-text hover:underline" aria-expanded={shown} onClick={() => toggleNote(i.id)}>
                          {shown ? "Show less" : "Show more"}
                        </button>
                      )}
                    </div>
                  )}
                  {i.status === "generation_failed" && i.failureReason && <p className="mt-1 text-sm text-danger [overflow-wrap:anywhere]">{i.failureReason}</p>}

                  <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3">
                    <Link href={`/admin/review/${i.id}`} className={buttonClass("primary", "sm")} aria-label={`Open ${i.title}`}>Open to review</Link>
                    {SELECTABLE.includes(i.status) && (
                      <button type="button" className={buttonClass("ghost", "sm")} aria-pressed={selected.has(i.id)} onClick={() => toggle(i.id)}>
                        {selected.has(i.id) ? "Selected" : "Select"}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      <Dialog open={open} onClose={() => setOpen(false)} title={`Reject ${selected.size} draft${selected.size === 1 ? "" : "s"}?`} size="md" footer={<div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button><Button variant="danger" loading={busy} onClick={bulkReject}>Reject</Button></div>}>
        <p className="text-sm text-fg-muted">Nothing is published. The recommendations stay open, so a future draft can address them differently.</p>
        <label className="mt-3 grid gap-1 text-sm text-fg">Reason (optional, used to improve future drafts)
          <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={2000} className="rounded-md border border-line-strong bg-surface p-2 text-sm" />
        </label>
      </Dialog>
    </div>
  );
}
