"use client";

import Link from "@/components/admin/AdminLink";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Table, td, th } from "@/components/admin/ui";
import { Alert, Button } from "@/components/ui/form";

type Result = { queued?: number; skipped?: { articleId: string; reason: string }[]; requested?: number; error?: string; issues?: string[] };

async function rescan(body: unknown): Promise<{ ok: boolean; text: string }> {
  const res = await fetch("/api/admin/seo/review/rescan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  const data = ((await res?.json().catch(() => ({}))) ?? {}) as Result;
  if (!res?.ok) return { ok: false, text: [data.error ?? "Could not start the re-review.", ...(data.issues ?? [])].join(" ") };
  const skipped = data.skipped?.length ?? 0;
  return { ok: true, text: `Queued ${data.queued} of ${data.requested} article${data.requested === 1 ? "" : "s"} for re-review.${skipped ? ` ${skipped} skipped (${data.skipped![0]!.reason}${skipped > 1 ? ", …" : ""}).` : ""} Drafts appear under Articles as they finish.` };
}

export type UnreviewedItem = { articleId: string; title: string; path: string; lastReviewedAt: string | null; lastOutcome: string | null; openRecommendations: number; publishedAt: string | null };

const since = (iso: string | null) => {
  if (!iso) return "never";
  const d = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 86_400_000));
  return d === 0 ? "today" : d === 1 ? "yesterday" : `${d} days ago`;
};

/** How many articles one request may send (the endpoint's RESCAN_MAX). */
const MAX = 25;
const plural = (n: number) => `${n} article${n === 1 ? "" : "s"}`;
const COST = "Each one is a review by the AI model, which has a cost. The drafts wait here for your approval.";

/**
 * Published articles nobody reviewed recently, as a table: tick several (at most 25 at a time) and press "Re-review
 * selected", or "Re-review" on one row. Each sends the articles for a fresh review draft
 * (POST /api/admin/seo/review/rescan with their ids), after a confirmation that names the model cost.
 */
export function UnreviewedList({ items }: { items: UnreviewedItem[] }) {
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const send = async (ids: string[], key: string) => {
    if (!window.confirm(`Re-review ${plural(ids.length)}? ${COST}`)) return;
    setBusy(key);
    setMsg(await rescan({ articleIds: ids }));
    setBusy(null);
    setSelected(new Set());
    router.refresh();
  };
  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else if (n.size < MAX) n.add(id);
      return n;
    });
  const firstPage = items.slice(0, MAX).map((i) => i.articleId);
  const allTicked = selected.size > 0 && selected.size === firstPage.length;
  const tickAll = (on: boolean) => setSelected(on ? new Set(firstPage) : new Set());
  return (
    <div>
      {msg && <div className="mb-3"><Alert tone={msg.ok ? "success" : "error"}>{msg.text}</Alert></div>}
      <div className="mb-3 flex flex-wrap items-center gap-3 text-sm">
        <label className="flex min-h-11 items-center gap-2 md:min-h-9">
          <input type="checkbox" className="h-4 w-4" checked={allTicked} onChange={(e) => tickAll(e.target.checked)} />
          Select {items.length > MAX ? `first ${MAX}` : "all"}
        </label>
        <Button size="sm" disabled={!selected.size || busy !== null} loading={busy === "bulk"} onClick={() => void send([...selected], "bulk")}>
          Re-review {selected.size || ""} selected
        </Button>
        <span className="text-xs text-fg-subtle">At most {MAX} at a time. {COST}</span>
      </div>
      <Table
        head={
          <tr>
            <th className={`${th} w-10`}>
              <input type="checkbox" aria-label={`Select ${items.length > MAX ? `the first ${MAX}` : "all"} articles`} className="h-4 w-4" checked={allTicked} onChange={(e) => tickAll(e.target.checked)} />
            </th>
            <th className={th}>Article</th>
            <th className={th}>Last reviewed</th>
            <th className={th}>Last outcome</th>
            <th className={`${th} text-right`}>Open recommendations</th>
            <th className={th}><span className="sr-only">Action</span></th>
          </tr>
        }
      >
        {items.map((i) => (
          <tr key={i.articleId}>
            <td className={`${td} w-10`}>
              <input type="checkbox" aria-label={`Select ${i.title}`} className="mt-0.5 h-4 w-4" checked={selected.has(i.articleId)} onChange={() => toggle(i.articleId)} />
            </td>
            <td className={`${td} min-w-64`}>
              <Link href={i.path} target="_blank" rel="noopener" className="font-semibold text-fg hover:underline [overflow-wrap:anywhere]">{i.title}</Link>
              <span className="block text-xs text-fg-subtle [overflow-wrap:anywhere]">{i.path}</span>
            </td>
            <td className={`${td} whitespace-nowrap`}>{since(i.lastReviewedAt)}</td>
            <td className={`${td} whitespace-nowrap`}>{i.lastOutcome ? i.lastOutcome.replace(/_/g, " ") : "—"}</td>
            <td className={`${td} text-right tabular-nums`}>{i.openRecommendations}</td>
            <td className={`${td} text-right`}>
              <Button size="sm" variant="secondary" disabled={busy !== null && busy !== i.articleId} loading={busy === i.articleId} onClick={() => void send([i.articleId], i.articleId)}>Re-review</Button>
            </td>
          </tr>
        ))}
      </Table>
    </div>
  );
}
