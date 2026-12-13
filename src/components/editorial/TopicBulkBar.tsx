"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/form";

type Action = "validate" | "reject" | "delete" | "schedule";
const LABELS: Record<Action, string> = { validate: "Validate", schedule: "Schedule", reject: "Reject", delete: "Delete" };
const CONFIRM: Record<Action, (n: number) => string> = {
  validate: (n) => `Have the Editorial Strategist validate ${n} selected topic(s)? Only topics not valid yet, or invalid ones, are sent; nothing is scheduled.`,
  schedule: (n) => `Rank ${n} selected topic(s) and give the valid ones calendar dates now?`,
  reject: (n) => `Reject ${n} selected topic(s)? Only topics not decided yet change.`,
  delete: (n) => `Delete ${n} selected topic(s)? A topic on the calendar takes its entry with it (drafts closed, a never-published post to the trash). Published topics are skipped.`,
};

/**
 * Topics → bulk actions (D-213, KAN-63). The rows' checkboxes (name="topic") live in the server-drawn list `listId`;
 * this bar reads them, so the list itself stays a server component.
 */
export function TopicBulkBar({ listId }: { listId: string }) {
  const router = useRouter();
  const [count, setCount] = useState(0);
  const [busy, setBusy] = useState<Action | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; href?: string } | null>(null);

  const boxes = () => [...(document.getElementById(listId)?.querySelectorAll<HTMLInputElement>('input[name="topic"]') ?? [])];
  useEffect(() => {
    const list = document.getElementById(listId);
    const update = () => setCount(boxes().filter((b) => b.checked).length);
    list?.addEventListener("change", update);
    update();
    return () => list?.removeEventListener("change", update);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listId]);

  const all = count > 0 && count === boxes().length;
  const toggleAll = () => {
    const next = !all;
    for (const b of boxes()) b.checked = next;
    setCount(next ? boxes().length : 0);
  };

  const run = async (action: Action) => {
    const ids = boxes().filter((b) => b.checked).map((b) => b.value);
    if (!ids.length || !window.confirm(CONFIRM[action](ids.length))) return;
    setBusy(action);
    setMsg(null);
    try {
      const res = await fetch("/api/admin/editorial/topics/bulk", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ids }) });
      const data = (await res.json().catch(() => ({}))) as { error?: string; done?: number; skipped?: number; failed?: string[]; href?: string };
      if (!res.ok) setMsg({ ok: false, text: data.error ?? `HTTP ${res.status}` });
      else {
        const parts = [`${LABELS[action]}: ${data.done ?? 0} topic(s)`, data.skipped ? `${data.skipped} skipped (the action does not apply to them)` : "", data.failed?.length ? `${data.failed.length} failed: ${data.failed.slice(0, 3).join("; ")}` : ""].filter(Boolean);
        setMsg({ ok: !data.failed?.length, text: `${parts.join(" · ")}.`, href: data.href });
        for (const b of boxes()) b.checked = false;
        setCount(0);
        router.refresh();
      }
    } catch {
      setMsg({ ok: false, text: "Network error." });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mb-3 flex flex-wrap items-center gap-2 rounded-md border border-line bg-surface-muted px-3 py-2 text-sm">
      <label className="inline-flex min-h-9 items-center gap-2 text-fg-muted">
        <input type="checkbox" checked={all} onChange={toggleAll} aria-label="Select every topic on this page" />
        {count ? `${count} selected` : "Select"}
      </label>
      {(Object.keys(LABELS) as Action[]).map((a) => (
        <Button key={a} type="button" size="sm" variant={a === "delete" || a === "reject" ? "ghost" : "secondary"} disabled={!count || busy !== null} loading={busy === a} onClick={() => run(a)}>
          {LABELS[a]}
        </Button>
      ))}
      {msg && (
        <span role={msg.ok ? "status" : "alert"} className={`text-xs [overflow-wrap:anywhere] ${msg.ok ? "text-fg-muted" : "text-danger-strong"}`}>
          {msg.text}
          {msg.href && (
            <>
              {" "}
              <a className="underline" href={msg.href}>
                Open the run
              </a>
            </>
          )}
        </span>
      )}
    </div>
  );
}
