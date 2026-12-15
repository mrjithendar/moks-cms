"use client";

import Link from "@/components/admin/AdminLink";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { buttonClass } from "@/components/ui/form";
import { retryCallOf, runEach, type ItemResult, type RetryTarget } from "./retry";

type Option = { value: string; label: string };
type Picked = RetryTarget & { postStatus: string | null };
type BulkAction = "validate" | "schedule" | "category" | "author" | "retry" | "archive";

const LABEL: Record<BulkAction, string> = {
  validate: "Validate",
  schedule: "Schedule",
  category: "Assign category",
  author: "Assign author",
  retry: "Retry eligible failures",
  archive: "Archive",
};

/**
 * Calendar → bulk actions on the selected rows of the list (D-306). Each runs through the route a row's own action
 * uses, so no approval, quality or concurrency check is skipped: validate and schedule go to the topics' bulk route
 * (only the topics each applies to; the others are counted as skipped), category and author to the calendar item's
 * PATCH, a retry to the failed step's own route, archive to the topic's archive (published topics only). It asks first
 * with the count and shows each item's result.
 */
/** Reads the row checkboxes of the list with this id, and keeps up with every change to them. */
function useRowBoxes(listId: string) {
  const [boxes, setBoxes] = useState<HTMLInputElement[]>([]);
  const [, setTick] = useState(0);
  useEffect(() => {
    const list = document.getElementById(listId);
    if (!list) return;
    const read = () => {
      setBoxes([...list.querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-key]')]);
      setTick((t) => t + 1);
    };
    read();
    list.addEventListener("change", read);
    return () => list.removeEventListener("change", read);
  }, [listId]);
  return boxes;
}

/**
 * The list's select-all box, in the first cell of the table's header row, before Title (D-330; the owner, Dec 15:
 * "select should be before title"). It ticks or clears every row on this page.
 */
export function WorkspaceSelectAll({ listId }: { listId: string }) {
  const boxes = useRowBoxes(listId);
  const ticked = boxes.filter((b) => b.checked).length;
  const selectAll = (on: boolean) => {
    boxes.forEach((b) => (b.checked = on));
    document.getElementById(listId)?.dispatchEvent(new Event("change"));
  };
  return (
    <input
      type="checkbox"
      className="align-middle"
      checked={boxes.length > 0 && ticked === boxes.length}
      ref={(el) => {
        if (el) el.indeterminate = ticked > 0 && ticked < boxes.length;
      }}
      onChange={(e) => selectAll(e.target.checked)}
      aria-label="Select every row on this page"
    />
  );
}

export function WorkspaceBulkBar({ listId, categories, authors }: { listId: string; categories: Option[]; authors: Option[] }) {
  const router = useRouter();
  const [picked, setPicked] = useState<Picked[]>([]);
  const [total, setTotal] = useState(0);
  const [action, setAction] = useState<BulkAction>("validate");
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [summary, setSummary] = useState<string | null>(null);
  const [results, setResults] = useState<ItemResult[]>([]);

  useEffect(() => {
    const list = document.getElementById(listId);
    if (!list) return;
    const read = () => {
      const boxes = [...list.querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-key]')];
      setTotal(boxes.length);
      setPicked(
        boxes
          .filter((b) => b.checked)
          .map((b) => ({
            key: b.dataset.key!,
            title: b.dataset.title ?? "",
            calendarId: b.dataset.calendar || null,
            topicId: b.dataset.topic || null,
            stage: b.dataset.stage ?? "",
            pipelineState: b.dataset.pipeline || null,
            postStatus: b.dataset.post || null,
          })),
      );
    };
    read();
    list.addEventListener("change", read);
    return () => list.removeEventListener("change", read);
  }, [listId]);

  // D-330: the bar shows only while rows are ticked or a result is on screen; select-all sits in the table's header.
  if (!total || (!picked.length && !summary && !results.length)) return null;

  const needsValue = action === "category" || action === "author";
  const options = action === "category" ? categories : authors;

  const run = async () => {
    if (!picked.length || (needsValue && !value)) return;
    const what = needsValue ? `${LABEL[action].toLowerCase()} “${options.find((o) => o.value === value)?.label ?? value}” for` : `${LABEL[action].toLowerCase()}`;
    if (!window.confirm(`${needsValue ? `Set ${what}` : `${LABEL[action]}:`} ${picked.length} selected item(s)? Items this does not apply to are skipped.`)) return;
    setBusy(true);
    setSummary(null);
    setResults([]);
    try {
      if (action === "validate" || action === "schedule") {
        const topics = picked.filter((p) => p.topicId);
        const skipped = picked.filter((p) => !p.topicId).map((p) => ({ title: p.title, ok: false, text: "Skipped: it has no topic." }));
        if (!topics.length) {
          setResults(skipped);
          setSummary("None of the selected items has a topic.");
          return;
        }
        const res = await fetch("/api/admin/editorial/topics/bulk", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action, ids: topics.map((t) => t.topicId) }) });
        const data = (await res.json().catch(() => ({}))) as { error?: string; done?: number; skipped?: number; failed?: string[]; href?: string };
        if (!res.ok) setSummary(data.error ?? `HTTP ${res.status}`);
        else {
          setSummary(`${action === "validate" ? "Validation" : "Scheduling"} started for ${data.done ?? 0}; ${(data.skipped ?? 0) + skipped.length} skipped (the action does not apply to them).`);
          setResults([...skipped, ...(data.failed ?? []).map((f) => ({ title: f.split(":")[0] ?? "", ok: false, text: f }))]);
          if (data.href) setSummary((s) => `${s} Open the run: ${data.href}`);
        }
      } else {
        const call = (p: Picked) => {
          if (action === "retry") return retryCallOf(p);
          if (action === "archive") return p.topicId && p.stage === "published" ? { url: `/api/admin/editorial/topics/${p.topicId}`, body: { action: "archive" }, okText: "Archived." } : null;
          if (!p.calendarId) return null;
          return { url: `/api/admin/seo/calendar/${p.calendarId}`, method: "PATCH" as const, body: action === "category" ? { category: value } : { ownerId: value }, okText: "Updated." };
        };
        const out = await runEach(picked, call);
        setResults(out);
        setSummary(`${out.filter((r) => r.ok).length} of ${out.length} done.`);
      }
      router.refresh();
    } finally {
      setBusy(false);
    }
  };

  const select = "min-h-8 rounded-md border border-line-strong bg-surface px-2 text-xs text-fg";
  const href = summary?.match(/(\/admin\/crewai\/runs[^\s]*)$/)?.[1];
  return (
    <div className="border-b border-line bg-surface-muted px-3 py-2" role="region" aria-label="Bulk actions">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        {picked.length > 0 && <span className="font-medium text-fg">{picked.length} selected</span>}
        {picked.length > 0 && (
          <>
            <select className={select} value={action} onChange={(e) => (setAction(e.target.value as BulkAction), setValue(""))} aria-label="Bulk action">
              {(Object.keys(LABEL) as BulkAction[]).map((a) => (
                <option key={a} value={a}>
                  {LABEL[a]}
                </option>
              ))}
            </select>
            {needsValue && (
              <select className={`${select} max-w-48`} value={value} onChange={(e) => setValue(e.target.value)} aria-label={action === "category" ? "Category" : "Author"}>
                <option value="">{action === "category" ? "Choose a category" : "Choose an author"}</option>
                {options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            )}
            <button type="button" className={buttonClass("primary", "sm")} disabled={busy || (needsValue && !value)} onClick={run}>
              {busy ? "Working…" : `Apply to ${picked.length}`}
            </button>
          </>
        )}
      </div>
      {summary && (
        <p role="status" className="mt-2 text-xs text-fg">
          {href ? summary.replace(` Open the run: ${href}`, "") : summary}{" "}
          {href && (
            <Link className="link" href={href}>
              Open the run
            </Link>
          )}
        </p>
      )}
      {results.length > 0 && (
        <ul className="mt-1 max-h-48 space-y-0.5 overflow-y-auto text-xs">
          {results.map((r, i) => (
            <li key={i} className={r.ok ? "text-success" : "text-fg-muted"}>
              <span className="font-medium">{r.title}</span>: {r.text}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
